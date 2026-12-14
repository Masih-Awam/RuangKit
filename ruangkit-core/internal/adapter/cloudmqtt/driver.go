package cloudmqtt

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/ruangkit/core/internal/domain"
)

const (
	defaultCoalesceMs = 120
	maxPendingKeys    = 2048
	maxBatchItems     = 64
)

type Config struct {
	BrokerURL  string
	Username   string
	Password   string
	CoreKey    string
	CoalesceMs int
}

// Driver maintains a resilient outbound TLS/MQTT connection to the Cloud MQTT Broker
// with a bounded per-key coalescing buffer so high-volume local sensor traffic never saturates WAN.
type Driver struct {
	mu       sync.RWMutex
	client   mqtt.Client
	status   domain.CloudMqttStatus
	username string
	password string
	logSink  domain.LogSink

	cmdCbs  []func(domain.CloudCommandMessage)
	statCbs []func(domain.CloudMqttStatus)

	queueMu sync.Mutex
	pending map[string]domain.TelemetryBatchItem
	order   []string
	wakeCh  chan struct{}
	stopCh  chan struct{}
	closed  bool
}

func NewDriver(cfg Config, logSink domain.LogSink) *Driver {
	coreKey := strings.TrimSpace(cfg.CoreKey)
	if !domain.IsValidCoreKey(coreKey) {
		coreKey = domain.GenerateCoreKey()
	}
	coalesceMs := cfg.CoalesceMs
	if coalesceMs <= 0 {
		coalesceMs = defaultCoalesceMs
	}

	d := &Driver{
		logSink: logSink,
		pending: make(map[string]domain.TelemetryBatchItem, 128),
		order:   make([]string, 0, 128),
		wakeCh:  make(chan struct{}, 1),
		stopCh:  make(chan struct{}),
		status: domain.CloudMqttStatus{
			Status:      "unconfigured",
			BrokerURL:   strings.TrimSpace(cfg.BrokerURL),
			CoreKey:     coreKey,
			UsernameSet: cfg.Username != "",
			CoalesceMs:  coalesceMs,
		},
	}

	go d.flushLoop()

	if cfg.BrokerURL != "" {
		_ = d.Configure(cfg.BrokerURL, cfg.Username, cfg.Password, coreKey, coalesceMs, domain.CreateTraceparent())
	}
	return d
}

func validateCloudBrokerURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", errors.New("invalid Cloud MQTT broker URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "mqtt" && scheme != "mqtts" && scheme != "ws" && scheme != "wss" {
		return "", errors.New("protocol must be mqtts://, mqtt://, wss://, or ws://")
	}
	if u.Host == "" {
		return "", errors.New("broker host required")
	}
	pahoURL := *u
	switch scheme {
	case "mqtts":
		pahoURL.Scheme = "ssl"
	case "mqtt":
		pahoURL.Scheme = "tcp"
	}
	return pahoURL.String(), nil
}

func (d *Driver) topicState(coreKey string) string {
	return "ruangkit/v1/cores/" + coreKey + "/state"
}

func (d *Driver) topicTelemetry(coreKey string) string {
	return "ruangkit/v1/cores/" + coreKey + "/telemetry"
}

func (d *Driver) topicCmd(coreKey string) string {
	return "ruangkit/v1/cores/" + coreKey + "/cmd"
}

func (d *Driver) topicAck(coreKey string) string {
	return "ruangkit/v1/cores/" + coreKey + "/ack"
}

func (d *Driver) Configure(brokerURL, username, password, coreKey string, coalesceMs int, traceparent string) error {
	pahoURL, err := validateCloudBrokerURL(brokerURL)
	if err != nil {
		return err
	}

	cleanKey := strings.TrimSpace(coreKey)
	if cleanKey == "" {
		d.mu.RLock()
		cleanKey = d.status.CoreKey
		d.mu.RUnlock()
	}
	if !domain.IsValidCoreKey(cleanKey) {
		return errors.New("coreKey must be 3-48 chars [a-zA-Z0-9_-]")
	}
	if coalesceMs <= 0 {
		coalesceMs = defaultCoalesceMs
	} else if coalesceMs > 5000 {
		coalesceMs = 5000
	}

	d.mu.Lock()
	if d.client != nil && d.client.IsConnected() {
		d.client.Disconnect(150)
	}
	if username != "" {
		d.username = username
	}
	if password != "" {
		d.password = password
	}
	d.status.BrokerURL = strings.TrimSpace(brokerURL)
	d.status.CoreKey = cleanKey
	d.status.UsernameSet = d.username != ""
	d.status.CoalesceMs = coalesceMs
	d.status.Status = "connecting"
	d.status.Error = ""
	userCopy := d.username
	passCopy := d.password
	d.mu.Unlock()
	d.emitStatus()

	lwtPayload, _ := json.Marshal(map[string]any{
		"online":    false,
		"coreKey":   cleanKey,
		"timestamp": domain.NowISO(),
	})

	opts := mqtt.NewClientOptions().
		AddBroker(pahoURL).
		SetClientID(fmt.Sprintf("rk-core-%s-%d", cleanKey, time.Now().Unix()%10000)).
		SetAutoReconnect(true).
		SetKeepAlive(30 * time.Second).
		SetConnectTimeout(8 * time.Second).
		SetWill(d.topicState(cleanKey), string(lwtPayload), 1, true)

	if userCopy != "" {
		opts.SetUsername(userCopy)
	}
	if passCopy != "" {
		opts.SetPassword(passCopy)
	}

	opts.OnConnect = func(c mqtt.Client) {
		d.mu.Lock()
		d.status.Status = "connected"
		d.status.Error = ""
		d.mu.Unlock()
		d.emitStatus()

		if d.logSink != nil {
			d.logSink.Emit(domain.LogInfo, domain.ModCloudMQTT, "Cloud Broker connected ("+cleanKey+")", cleanKey, traceparent)
		}

		c.Subscribe(d.topicCmd(cleanKey), 1, func(_ mqtt.Client, msg mqtt.Message) {
			var cmd domain.CloudCommandMessage
			if err := json.Unmarshal(msg.Payload(), &cmd); err != nil {
				return
			}
			if !domain.IsValidTraceparent(cmd.Traceparent) {
				cmd.Traceparent = domain.CreateTraceparent()
			}
			d.mu.Lock()
			d.status.CommandsCount++
			cbs := make([]func(domain.CloudCommandMessage), len(d.cmdCbs))
			copy(cbs, d.cmdCbs)
			d.mu.Unlock()
			for _, cb := range cbs {
				cb(cmd)
			}
		})
	}

	opts.OnConnectionLost = func(_ mqtt.Client, connErr error) {
		d.mu.Lock()
		d.status.Status = "disconnected"
		if connErr != nil {
			d.status.Error = connErr.Error()
		}
		d.mu.Unlock()
		d.emitStatus()
		if d.logSink != nil {
			d.logSink.Emit(domain.LogWarn, domain.ModCloudMQTT, fmt.Sprintf("Cloud Broker lost: %v", connErr), cleanKey, traceparent)
		}
	}

	c := mqtt.NewClient(opts)
	d.mu.Lock()
	d.client = c
	d.mu.Unlock()

	tok := c.Connect()
	go func() {
		if tok.WaitTimeout(8*time.Second) && tok.Error() != nil {
			errMsg := tok.Error().Error()
			d.mu.Lock()
			d.status.Status = "error"
			d.status.Error = errMsg
			d.mu.Unlock()
			d.emitStatus()
			if d.logSink != nil {
				d.logSink.Emit(domain.LogError, domain.ModCloudMQTT, "Cloud Broker connect failed: "+errMsg, cleanKey, traceparent)
			}
		}
	}()
	return nil
}

// EnqueueTelemetry coalesces frequent updates by dedupeKey inside a bounded ring buffer.
func (d *Driver) EnqueueTelemetry(dedupeKey string, item domain.TelemetryBatchItem) {
	d.mu.RLock()
	configured := d.status.BrokerURL != ""
	d.mu.RUnlock()
	if !configured {
		return
	}
	if dedupeKey == "" {
		dedupeKey = item.Kind + ":" + item.Topic + ":" + item.DeviceID + ":" + item.IEEEAddress
	}

	var dropped uint64
	d.queueMu.Lock()
	if _, exists := d.pending[dedupeKey]; !exists {
		for len(d.order) >= maxPendingKeys {
			oldest := d.order[0]
			d.order = d.order[1:]
			delete(d.pending, oldest)
			dropped++
		}
		d.order = append(d.order, dedupeKey)
	}
	d.pending[dedupeKey] = item
	d.queueMu.Unlock()

	if dropped > 0 {
		d.mu.Lock()
		d.status.DroppedCount += int64(dropped)
		d.mu.Unlock()
	}

	select {
	case d.wakeCh <- struct{}{}:
	default:
	}
}

func (d *Driver) flushLoop() {
	for {
		d.mu.RLock()
		waitMs := d.status.CoalesceMs
		d.mu.RUnlock()
		if waitMs <= 0 {
			waitMs = defaultCoalesceMs
		}

		select {
		case <-d.stopCh:
			return
		case <-d.wakeCh:
			timer := time.NewTimer(time.Duration(waitMs) * time.Millisecond)
			select {
			case <-d.stopCh:
				timer.Stop()
				return
			case <-timer.C:
			}
			d.flushOnce()
		}
	}
}

func (d *Driver) flushOnce() {
	d.mu.RLock()
	c := d.client
	connected := d.status.Status == "connected"
	coreKey := d.status.CoreKey
	d.mu.RUnlock()
	if c == nil || !connected || coreKey == "" {
		return
	}

	for {
		d.queueMu.Lock()
		if len(d.order) == 0 {
			d.queueMu.Unlock()
			return
		}
		batchSize := maxBatchItems
		if len(d.order) < batchSize {
			batchSize = len(d.order)
		}
		keys := d.order[:batchSize]
		d.order = d.order[batchSize:]
		batch := make([]domain.TelemetryBatchItem, 0, batchSize)
		for _, k := range keys {
			if item, ok := d.pending[k]; ok {
				batch = append(batch, item)
				delete(d.pending, k)
			}
		}
		d.queueMu.Unlock()

		if len(batch) == 0 {
			return
		}
		now := domain.NowISO()
		payload := map[string]any{
			"coreKey":   coreKey,
			"sentAtIso": now,
			"packets":   batch,
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			continue
		}
		// QoS 0 telemetry uplink prioritizes high throughput & low broker latency
		tok := c.Publish(d.topicTelemetry(coreKey), 0, false, raw)
		if tok.WaitTimeout(3*time.Second) && tok.Error() == nil {
			d.mu.Lock()
			d.status.BridgedCount += int64(len(batch))
			d.status.LastPublishIso = now
			d.mu.Unlock()
		}
	}
}

func (d *Driver) PublishState(_ context.Context, online bool, snapshot *domain.CoreSnapshot) error {
	d.mu.RLock()
	c := d.client
	connected := d.status.Status == "connected"
	coreKey := d.status.CoreKey
	d.mu.RUnlock()
	if c == nil || !connected || coreKey == "" {
		return nil
	}

	body := map[string]any{
		"online":    online,
		"coreKey":   coreKey,
		"timestamp": domain.NowISO(),
	}
	if snapshot != nil {
		body["snapshot"] = snapshot
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	tok := c.Publish(d.topicState(coreKey), 1, true, raw)
	if !tok.WaitTimeout(4*time.Second) || tok.Error() != nil {
		return fmt.Errorf("cloud state publish failed: %v", tok.Error())
	}
	d.mu.Lock()
	d.status.LastPublishIso = domain.NowISO()
	d.mu.Unlock()
	return nil
}

func (d *Driver) PublishAck(_ context.Context, ack domain.CloudCommandAck) error {
	d.mu.RLock()
	c := d.client
	connected := d.status.Status == "connected"
	coreKey := d.status.CoreKey
	d.mu.RUnlock()
	if c == nil || !connected || coreKey == "" {
		return nil
	}
	if ack.CoreKey == "" {
		ack.CoreKey = coreKey
	}
	if ack.Timestamp == "" {
		ack.Timestamp = domain.NowISO()
	}
	raw, err := json.Marshal(ack)
	if err != nil {
		return err
	}
	tok := c.Publish(d.topicAck(coreKey), 1, false, raw)
	if !tok.WaitTimeout(4*time.Second) || tok.Error() != nil {
		return fmt.Errorf("cloud ack publish failed: %v", tok.Error())
	}
	return nil
}

func (d *Driver) GetStatus() domain.CloudMqttStatus {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.status
}

func (d *Driver) OnCommand(cb func(domain.CloudCommandMessage)) {
	d.mu.Lock()
	d.cmdCbs = append(d.cmdCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) OnStatus(cb func(domain.CloudMqttStatus)) {
	d.mu.Lock()
	d.statCbs = append(d.statCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) emitStatus() {
	snap := d.GetStatus()
	d.mu.RLock()
	cbs := make([]func(domain.CloudMqttStatus), len(d.statCbs))
	copy(cbs, d.statCbs)
	d.mu.RUnlock()
	for _, cb := range cbs {
		cb(snap)
	}
}

func (d *Driver) Close() {
	d.mu.Lock()
	if !d.closed {
		d.closed = true
		close(d.stopCh)
	}
	c := d.client
	coreKey := d.status.CoreKey
	d.mu.Unlock()

	if c != nil && c.IsConnected() {
		if coreKey != "" {
			offline, _ := json.Marshal(map[string]any{
				"online":    false,
				"coreKey":   coreKey,
				"timestamp": domain.NowISO(),
			})
			tok := c.Publish(d.topicState(coreKey), 1, true, offline)
			tok.WaitTimeout(1 * time.Second)
		}
		c.Disconnect(200)
	}
}
