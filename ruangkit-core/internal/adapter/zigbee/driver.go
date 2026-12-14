package zigbee

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
	BaseTopic string
}

type Driver struct {
	cfg     Config
	logSink domain.LogSink

	mu        sync.RWMutex
	client    mqtt.Client
	connected bool
	permitSec int
	devices   map[string]domain.ZigbeeDeviceEvent
	cbs       []func(domain.ZigbeeDeviceEvent)
}

func NewDriver(cfg Config, logSink domain.LogSink) *Driver {
	if cfg.BaseTopic == "" {
		cfg.BaseTopic = "zigbee2mqtt"
	}
	d := &Driver{
		cfg:     cfg,
		logSink: logSink,
		devices: make(map[string]domain.ZigbeeDeviceEvent),
	}
	if cfg.BrokerURL != "" {
		_ = d.Configure(cfg.BrokerURL, cfg.Username, cfg.Password, cfg.BaseTopic, domain.CreateTraceparent())
	}
	return d
}

func (d *Driver) Configure(brokerURL, username, password, baseTopic, traceparent string) error {
	trimmedURL := strings.TrimSpace(brokerURL)
	if trimmedURL == "" {
		return errors.New("Zigbee MQTT broker URL required")
	}
	if strings.TrimSpace(baseTopic) == "" {
		baseTopic = "zigbee2mqtt"
	}

	d.mu.Lock()
	if d.client != nil && d.client.IsConnected() {
		d.client.Disconnect(150)
	}
	d.cfg.BrokerURL = trimmedURL
	if username != "" {
		d.cfg.Username = username
	}
	if password != "" {
		d.cfg.Password = password
	}
	d.cfg.BaseTopic = strings.TrimSpace(baseTopic)
	d.connected = false
	d.mu.Unlock()

	d.connect(traceparent)
	return nil
}

func (d *Driver) RestoreDevices(events []domain.ZigbeeDeviceEvent) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, evt := range events {
		cp := evt
		cp.Online = false
		if cp.Metrics == nil {
			cp.Metrics = make(map[string]any)
		}
		d.devices[evt.IEEEAddress] = cp
	}
}

func (d *Driver) connect(traceparent string) {
	d.mu.RLock()
	cfg := d.cfg
	d.mu.RUnlock()

	opts := mqtt.NewClientOptions().
		AddBroker(cfg.BrokerURL).
		SetClientID(fmt.Sprintf("ruangkit-core-zb-%d", time.Now().Unix()%10000)).
		SetAutoReconnect(true).
		SetConnectRetry(true).
		SetKeepAlive(30 * time.Second)

	if cfg.Username != "" {
		opts.SetUsername(cfg.Username)
		opts.SetPassword(cfg.Password)
	}

	opts.OnConnect = func(c mqtt.Client) {
		d.mu.Lock()
		d.connected = true
		base := d.cfg.BaseTopic
		d.mu.Unlock()
		if d.logSink != nil {
			d.logSink.Emit(domain.LogInfo, domain.ModZigbee, "Connected to Zigbee2MQTT broker "+cfg.BrokerURL, "", traceparent)
		}
		c.Subscribe(base+"/#", 1, d.handleMessage)
	}

	opts.OnConnectionLost = func(_ mqtt.Client, err error) {
		d.mu.Lock()
		d.connected = false
		d.mu.Unlock()
		if d.logSink != nil {
			d.logSink.Emit(domain.LogWarn, domain.ModZigbee, fmt.Sprintf("Zigbee MQTT disconnected: %v", err), "", traceparent)
		}
	}

	c := mqtt.NewClient(opts)
	d.mu.Lock()
	d.client = c
	d.mu.Unlock()
	tok := c.Connect()
	go func() {
		if tok.WaitTimeout(8*time.Second) && tok.Error() != nil && d.logSink != nil {
			d.logSink.Emit(domain.LogError, domain.ModZigbee, "Zigbee connect error: "+tok.Error().Error(), "", traceparent)
		}
	}()
}

func (d *Driver) handleMessage(_ mqtt.Client, msg mqtt.Message) {
	topic := msg.Topic()
	rel := strings.TrimPrefix(topic, d.cfg.BaseTopic+"/")
	if rel == "" || strings.HasSuffix(rel, "/set") || strings.HasSuffix(rel, "/get") {
		return
	}

	if rel == "bridge/logging" {
		var logMsg map[string]any
		if json.Unmarshal(msg.Payload(), &logMsg) == nil && d.logSink != nil {
			text, _ := logMsg["message"].(string)
			lvl, _ := logMsg["level"].(string)
			var level domain.LogLevel
			switch strings.ToLower(lvl) {
			case "error":
				level = domain.LogError
			case "warning", "warn":
				level = domain.LogWarn
			default:
				// Ignore noisy Z2M info/debug logs (e.g. MQTT publish chatter)
				return
			}
			if text != "" {
				d.logSink.Emit(level, domain.ModZigbee, text, "bridge", "")
			}
		}
		return
	}

	if rel == "bridge/devices" {
		var list []map[string]any
		if json.Unmarshal(msg.Payload(), &list) == nil {
			d.mu.Lock()
			for _, item := range list {
				typ, _ := item["type"].(string)
				if typ == "Coordinator" {
					continue
				}
				ieee, _ := item["ieee_address"].(string)
				fname, _ := item["friendly_name"].(string)
				if ieee == "" {
					continue
				}
				if fname == "" {
					fname = ieee
				}
				prev := d.devices[ieee]
				if prev.Metrics == nil {
					prev.Metrics = make(map[string]any)
				}
				prev.IEEEAddress = ieee
				prev.FriendlyName = fname
				prev.Online = true
				prev.ReceivedAtIso = domain.NowISO()
				d.devices[ieee] = prev
			}
			d.mu.Unlock()
		}
		return
	}

	if strings.HasPrefix(rel, "bridge/") {
		return
	}

	var payload map[string]any
	if err := json.Unmarshal(msg.Payload(), &payload); err != nil {
		return
	}

	metrics := make(map[string]any)
	for k, v := range payload {
		switch v.(type) {
		case float64, bool, string:
			metrics[k] = v
		}
	}

	ieee := rel
	d.mu.Lock()
	for k, existing := range d.devices {
		if existing.FriendlyName == rel || existing.IEEEAddress == rel {
			ieee = k
			break
		}
	}
	evt := domain.ZigbeeDeviceEvent{
		IEEEAddress:   ieee,
		FriendlyName:  rel,
		Online:        true,
		Metrics:       metrics,
		ReceivedAtIso: domain.NowISO(),
	}
	d.devices[ieee] = evt
	cbs := make([]func(domain.ZigbeeDeviceEvent), len(d.cbs))
	copy(cbs, d.cbs)
	d.mu.Unlock()

	for _, cb := range cbs {
		cb(evt)
	}
}

func (d *Driver) IsConnected() bool {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.connected
}

func (d *Driver) PermitJoinSeconds() int {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.permitSec
}

func (d *Driver) GetDevices() []domain.ZigbeeDeviceEvent {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]domain.ZigbeeDeviceEvent, 0, len(d.devices))
	for _, dev := range d.devices {
		out = append(out, dev)
	}
	return out
}

func (d *Driver) OnDeviceEvent(cb func(domain.ZigbeeDeviceEvent)) {
	d.mu.Lock()
	d.cbs = append(d.cbs, cb)
	d.mu.Unlock()
}

func (d *Driver) PermitJoin(ctx context.Context, seconds int, traceparent string) error {
	d.mu.RLock()
	c := d.client
	connected := d.connected
	d.mu.RUnlock()
	if c == nil || !connected {
		return errors.New("zigbee2mqtt broker not connected on RuangKitCore")
	}
	if seconds <= 0 || seconds > 254 {
		seconds = 60
	}
	body, _ := json.Marshal(map[string]any{
		"value": true,
		"time":  seconds,
		"_trace": map[string]string{
			"traceparent": traceparent,
		},
	})
	tok := c.Publish(d.cfg.BaseTopic+"/bridge/request/permit_join", 1, false, body)
	if !tok.WaitTimeout(4*time.Second) || tok.Error() != nil {
		return fmt.Errorf("permit_join publish failed: %v", tok.Error())
	}
	d.mu.Lock()
	d.permitSec = seconds
	d.mu.Unlock()
	return nil
}

func (d *Driver) SendCommand(ctx context.Context, deviceOrTopic string, payload map[string]any, traceparent string) error {
	d.mu.RLock()
	c := d.client
	connected := d.connected
	d.mu.RUnlock()
	if c == nil || !connected {
		return errors.New("zigbee2mqtt broker not connected on RuangKitCore")
	}

	target := strings.TrimSpace(deviceOrTopic)
	if target == "" {
		return errors.New("target Zigbee device or topic required")
	}
	if !strings.HasSuffix(target, "/set") {
		if !strings.HasPrefix(target, d.cfg.BaseTopic+"/") {
			target = d.cfg.BaseTopic + "/" + target + "/set"
		} else {
			target = target + "/set"
		}
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	tok := c.Publish(target, 1, false, body)
	if !tok.WaitTimeout(4*time.Second) || tok.Error() != nil {
		return fmt.Errorf("zigbee command failed: %v", tok.Error())
	}
	return nil
}

func (d *Driver) Close() {
	d.mu.RLock()
	c := d.client
	d.mu.RUnlock()
	if c != nil && c.IsConnected() {
		c.Disconnect(250)
	}
}
