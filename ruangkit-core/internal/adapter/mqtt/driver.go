package mqttadapter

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

type Config struct {
	BrokerURL string
	Username  string
	Password  string
}

type Driver struct {
	mu       sync.RWMutex
	client   mqtt.Client
	status   domain.MqttStatus
	latest   map[string]domain.MqttPacketEvent
	pktCbs   []func(domain.MqttPacketEvent)
	statCbs  []func(domain.MqttStatus)
	logSink  domain.LogSink
	username string
	password string
}

func NewDriver(cfg Config, logSink domain.LogSink) *Driver {
	d := &Driver{
		logSink: logSink,
		latest:  make(map[string]domain.MqttPacketEvent),
		status: domain.MqttStatus{
			Status:          "needs_credentials",
			BrokerURL:       cfg.BrokerURL,
			UsernameSet:     cfg.Username != "",
			ProtocolVersion: 5,
			TopicsSeen:      []string{},
		},
	}
	if cfg.BrokerURL != "" {
		_ = d.Configure(cfg.BrokerURL, cfg.Username, cfg.Password, domain.CreateTraceparent())
	}
	return d
}

func validateBrokerURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", errors.New("invalid MQTT broker URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "mqtt" && scheme != "mqtts" && scheme != "ws" && scheme != "wss" {
		return "", errors.New("protocol must be mqtts://, mqtt://, wss://, or ws://")
	}
	if u.Host == "" {
		return "", errors.New("broker host required")
	}
	// Map mqtts -> tls / ssl for paho.mqtt.golang
	pahoURL := *u
	switch scheme {
	case "mqtts":
		pahoURL.Scheme = "ssl"
	case "mqtt":
		pahoURL.Scheme = "tcp"
	}
	return pahoURL.String(), nil
}

func (d *Driver) Configure(brokerURL, username, password, traceparent string) error {
	pahoURL, err := validateBrokerURL(brokerURL)
	if err != nil {
		return err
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
	d.status.UsernameSet = d.username != ""
	d.status.Status = "connecting"
	d.status.Error = ""
	userCopy := d.username
	passCopy := d.password
	d.mu.Unlock()
	d.emitStatus()

	opts := mqtt.NewClientOptions().
		AddBroker(pahoURL).
		SetClientID(fmt.Sprintf("ruangkit-core-mqtt-%d", time.Now().Unix()%10000)).
		SetAutoReconnect(true).
		SetKeepAlive(30 * time.Second).
		SetConnectTimeout(8 * time.Second)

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
			d.logSink.Emit(domain.LogInfo, domain.ModMQTT, "Connected to broker "+brokerURL, "", traceparent)
		}
		c.Subscribe("#", 1, d.handlePacket)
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
			d.logSink.Emit(domain.LogWarn, domain.ModMQTT, fmt.Sprintf("Disconnected: %v", connErr), "", traceparent)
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
			if strings.Contains(strings.ToLower(errMsg), "not authorized") || strings.Contains(strings.ToLower(errMsg), "bad user") {
				d.status.Status = "needs_credentials"
			} else {
				d.status.Status = "error"
			}
			d.status.Error = errMsg
			d.mu.Unlock()
			d.emitStatus()
			if d.logSink != nil {
				d.logSink.Emit(domain.LogError, domain.ModMQTT, "MQTT auth/connect failed: "+errMsg, "", traceparent)
			}
		}
	}()
	return nil
}

func (d *Driver) handlePacket(_ mqtt.Client, msg mqtt.Message) {
	topic := msg.Topic()
	if strings.HasSuffix(topic, "/set") || strings.HasPrefix(topic, "$SYS") {
		return
	}
	now := domain.NowISO()
	pkt := domain.MqttPacketEvent{
		Topic:         topic,
		PayloadText:   string(msg.Payload()),
		ReceivedAtIso: now,
	}

	d.mu.Lock()
	d.latest[topic] = pkt
	d.status.MessageCount++
	d.status.LastMessageIso = now
	seen := false
	for _, t := range d.status.TopicsSeen {
		if t == topic {
			seen = true
			break
		}
	}
	if !seen && len(d.status.TopicsSeen) < 100 {
		d.status.TopicsSeen = append(d.status.TopicsSeen, topic)
	}
	cbs := make([]func(domain.MqttPacketEvent), len(d.pktCbs))
	copy(cbs, d.pktCbs)
	d.mu.Unlock()

	for _, cb := range cbs {
		cb(pkt)
	}
}

func (d *Driver) Publish(ctx context.Context, topic string, payload map[string]any, traceparent string, qos byte) error {
	d.mu.RLock()
	c := d.client
	connected := d.status.Status == "connected"
	d.mu.RUnlock()
	if c == nil || !connected {
		return errors.New("MQTT broker not connected on RuangKitCore")
	}

	out := make(map[string]any, len(payload)+1)
	for k, v := range payload {
		out[k] = v
	}
	out["_trace"] = map[string]string{"traceparent": traceparent}

	raw, err := json.Marshal(out)
	if err != nil {
		return err
	}
	tok := c.Publish(topic, qos, false, raw)
	if !tok.WaitTimeout(4*time.Second) || tok.Error() != nil {
		return fmt.Errorf("mqtt publish failed: %v", tok.Error())
	}
	return nil
}

func (d *Driver) GetStatus() domain.MqttStatus {
	d.mu.RLock()
	defer d.mu.RUnlock()
	topics := make([]string, len(d.status.TopicsSeen))
	copy(topics, d.status.TopicsSeen)
	cp := d.status
	cp.TopicsSeen = topics
	return cp
}

func (d *Driver) GetRetainedSnapshots() []domain.MqttPacketEvent {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]domain.MqttPacketEvent, 0, len(d.latest))
	for _, p := range d.latest {
		out = append(out, p)
	}
	return out
}

func (d *Driver) OnPacket(cb func(domain.MqttPacketEvent)) {
	d.mu.Lock()
	d.pktCbs = append(d.pktCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) OnStatus(cb func(domain.MqttStatus)) {
	d.mu.Lock()
	d.statCbs = append(d.statCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) emitStatus() {
	snap := d.GetStatus()
	d.mu.RLock()
	cbs := make([]func(domain.MqttStatus), len(d.statCbs))
	copy(cbs, d.statCbs)
	d.mu.RUnlock()
	for _, cb := range cbs {
		cb(snap)
	}
}

func (d *Driver) Close() {
	d.mu.RLock()
	c := d.client
	d.mu.RUnlock()
	if c != nil && c.IsConnected() {
		c.Disconnect(200)
	}
}
