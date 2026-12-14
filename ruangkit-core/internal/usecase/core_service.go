package usecase

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

const maxLogRingSize = 500

// EnvSeed provides optional first-boot environment defaults when SQLite tables are empty.
type EnvSeed struct {
	CoreName           string
	MqttBrokerURL      string
	MqttUsername       string
	MqttPassword       string
	CloudMqttBrokerURL string
	CloudMqttUsername  string
	CloudMqttPassword  string
	CloudMqttCoreKey   string
	CloudCoalesceMs    int
	TuyaRegion         string
	TuyaClientID       string
	TuyaSecret         string
	TuyaUID            string
	ZigbeeBroker       string
	ZigbeeUsername     string
	ZigbeePassword     string
	ZigbeeTopic        string
}

// CoreService coordinates Local MQTT, Cloud MQTT Uplink, Tuya Cloud, Tuya Local, Zigbee2MQTT, SQLite persistence, and Cloud WS subscribers.
type CoreService struct {
	startedAt   time.Time
	mu          sync.RWMutex
	store       domain.CoreStore
	coreName    string
	logs        []domain.LogEntry
	logSeq      atomic.Uint64
	discovered []domain.TuyaDiscoveredDevice

	mqtt      domain.MqttDriver
	cloudMqtt domain.CloudMqttDriver
	tuyaCloud domain.TuyaCloudDriver
	tuyaLocal domain.TuyaLocalDriver
	zigbee    domain.ZigbeeDriver
}

func NewCoreService(store domain.CoreStore) *CoreService {
	svc := &CoreService{
		startedAt:  time.Now().UTC(),
		store:      store,
		coreName:   "Home Core",
		logs:       make([]domain.LogEntry, 0, maxLogRingSize),
		discovered: make([]domain.TuyaDiscoveredDevice, 0),
	}
	if store != nil {
		if savedLogs, err := store.QueryLogs("all", "all", maxLogRingSize); err == nil && len(savedLogs) > 0 {
			svc.logs = savedLogs
		}
	}
	return svc
}

func (s *CoreService) AttachAllDrivers(
	mqtt domain.MqttDriver,
	cloudMqtt domain.CloudMqttDriver,
	tuyaCloud domain.TuyaCloudDriver,
	tuyaLocal domain.TuyaLocalDriver,
	zigbee domain.ZigbeeDriver,
) {
	s.mqtt = mqtt
	s.cloudMqtt = cloudMqtt
	s.tuyaCloud = tuyaCloud
	s.tuyaLocal = tuyaLocal
	s.zigbee = zigbee

	if mqtt != nil {
		mqtt.OnPacket(func(pkt domain.MqttPacketEvent) {
			if s.cloudMqtt != nil {
				s.cloudMqtt.EnqueueTelemetry("mqtt:"+pkt.Topic, domain.TelemetryBatchItem{
					Kind:          "mqtt",
					Topic:         pkt.Topic,
					PayloadText:   pkt.PayloadText,
					ReceivedAtIso: pkt.ReceivedAtIso,
				})
			}
		})
	}

	if cloudMqtt != nil {
		cloudMqtt.OnStatus(func(st domain.CloudMqttStatus) {
			if st.Status == "connected" {
				go func() {
					snap := s.Snapshot()
					_ = cloudMqtt.PublishState(context.Background(), true, &snap)
				}()
			}
		})
		cloudMqtt.OnCommand(func(cmd domain.CloudCommandMessage) {
			go s.handleCloudCommand(cmd)
		})
	}

	if tuyaLocal != nil {
		tuyaLocal.OnData(func(evt domain.TuyaLocalDataEvent) {
			if s.store != nil {
				_ = s.store.UpdateTuyaLocalState(evt.DeviceID, evt.DPS, evt.Online)
			}
			if s.cloudMqtt != nil {
				online := evt.Online
				s.cloudMqtt.EnqueueTelemetry("tuya_local:"+evt.DeviceID, domain.TelemetryBatchItem{
					Kind:          "tuya_local",
					DeviceID:      evt.DeviceID,
					DPS:           evt.DPS,
					Online:        &online,
					ReceivedAtIso: evt.ReceivedAtIso,
				})
			}
		})
		tuyaLocal.OnConnection(func(deviceID string, online bool) {
			if s.store != nil {
				_ = s.store.UpdateTuyaLocalState(deviceID, nil, online)
			}
			tp := domain.CreateTraceparent()
			state := "offline"
			level := domain.LogWarn
			if online {
				state = "online"
				level = domain.LogInfo
			}
			s.Emit(level, domain.ModTuyaLocal, "TCP 6668 "+state, deviceID, tp)
			if s.cloudMqtt != nil {
				on := online
				s.cloudMqtt.EnqueueTelemetry("tuya_conn:"+deviceID, domain.TelemetryBatchItem{
					Kind:          "tuya_conn",
					DeviceID:      deviceID,
					Online:        &on,
					ReceivedAtIso: domain.NowISO(),
				})
			}
		})
	}

	if zigbee != nil {
		zigbee.OnDeviceEvent(func(evt domain.ZigbeeDeviceEvent) {
			if s.store != nil {
				_ = s.store.UpsertZigbeeDevice(evt)
			}
			if s.cloudMqtt != nil {
				online := evt.Online
				s.cloudMqtt.EnqueueTelemetry("zigbee:"+evt.IEEEAddress, domain.TelemetryBatchItem{
					Kind:          "zigbee",
					IEEEAddress:   evt.IEEEAddress,
					FriendlyName:  evt.FriendlyName,
					Model:         evt.Model,
					Metrics:       evt.Metrics,
					Online:        &online,
					ReceivedAtIso: evt.ReceivedAtIso,
				})
			}
		})
	}
}

func (s *CoreService) handleCloudCommand(cmd domain.CloudCommandMessage) {
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()

	tp := cmd.Traceparent
	if !domain.IsValidTraceparent(tp) {
		tp = domain.CreateTraceparent()
	}

	var execErr error
	switch cmd.Action {
	case "mqtt:publish":
		topic, _ := cmd.Payload["topic"].(string)
		body, _ := cmd.Payload["payload"].(map[string]any)
		if strings.TrimSpace(topic) == "" {
			execErr = fmt.Errorf("topic required")
		} else {
			execErr = s.PublishMQTT(ctx, topic, body, tp)
		}
	case "mqtt:configure":
		brokerURL, _ := cmd.Payload["brokerUrl"].(string)
		user, _ := cmd.Payload["username"].(string)
		pass, _ := cmd.Payload["password"].(string)
		execErr = s.ConfigureMQTT(brokerURL, user, pass, tp)
	case "tuya:dps":
		devID, _ := cmd.Payload["deviceId"].(string)
		dpIdxFloat, _ := cmd.Payload["dpIndex"].(float64)
		dpIdx := int(dpIdxFloat)
		if dpIdx <= 0 {
			dpIdx = 1
		}
		execErr = s.SetTuyaLocalDps(ctx, devID, dpIdx, cmd.Payload["value"], tp)
	case "tuya:local:connect":
		raw, _ := json.Marshal(cmd.Payload)
		var req domain.TuyaLocalConnectRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			execErr = err
		} else {
			_, execErr = s.ConnectTuyaLocal(ctx, req, tp)
		}
	case "tuya:local:disconnect":
		devID, _ := cmd.Payload["deviceId"].(string)
		if strings.TrimSpace(devID) == "" {
			execErr = fmt.Errorf("deviceId required")
		} else {
			s.DisconnectTuyaLocal(devID, tp)
		}
	case "tuya:local:discover":
		_, execErr = s.DiscoverTuyaLAN(ctx, tp)
		if execErr == nil && s.cloudMqtt != nil {
			snap := s.Snapshot()
			_ = s.cloudMqtt.PublishState(ctx, true, &snap)
		}
	case "tuya:cloud:configure":
		region, _ := cmd.Payload["region"].(string)
		cid, _ := cmd.Payload["clientId"].(string)
		csec, _ := cmd.Payload["clientSecret"].(string)
		uid, _ := cmd.Payload["uid"].(string)
		_, execErr = s.ConfigureTuyaCloud(ctx, region, cid, csec, uid, tp)
		if execErr == nil && s.cloudMqtt != nil {
			snap := s.Snapshot()
			_ = s.cloudMqtt.PublishState(ctx, true, &snap)
		}
	case "tuya:cloud:sync":
		_, execErr = s.SyncTuyaCloud(ctx, tp)
		if execErr == nil && s.cloudMqtt != nil {
			snap := s.Snapshot()
			_ = s.cloudMqtt.PublishState(ctx, true, &snap)
		}
	case "tuya:cloud:command":
		devID, _ := cmd.Payload["deviceId"].(string)
		rawCmds, _ := json.Marshal(cmd.Payload["commands"])
		var cmds []domain.TuyaCloudStatusItem
		if err := json.Unmarshal(rawCmds, &cmds); err != nil {
			execErr = err
		} else {
			execErr = s.SendTuyaCloudCommands(ctx, devID, cmds, tp)
		}
	case "zigbee:permit-join":
		sec := 60
		if f, ok := cmd.Payload["seconds"].(float64); ok && int(f) > 0 {
			sec = int(f)
		}
		execErr = s.PermitZigbeeJoin(ctx, sec, tp)
	case "zigbee:command":
		dev, _ := cmd.Payload["device"].(string)
		body, _ := cmd.Payload["payload"].(map[string]any)
		execErr = s.SendZigbeeCommand(ctx, dev, body, tp)
	case "state:sync":
		if s.cloudMqtt != nil {
			snap := s.Snapshot()
			execErr = s.cloudMqtt.PublishState(ctx, true, &snap)
		}
	default:
		execErr = fmt.Errorf("unknown cloud command: %s", cmd.Action)
	}

	ack := domain.CloudCommandAck{
		RequestID: cmd.RequestID,
		Action:    cmd.Action,
		OK:        execErr == nil,
		TraceID:   domain.ExtractTraceID(tp),
		Timestamp: domain.NowISO(),
	}
	if execErr != nil {
		ack.Error = execErr.Error()
		s.Emit(domain.LogError, domain.ModCloudMQTT, "Cloud cmd "+cmd.Action+" failed: "+execErr.Error(), "", tp)
	}
	if s.cloudMqtt != nil {
		_ = s.cloudMqtt.PublishAck(ctx, ack)
	}
}

// Bootstrap restores persisted Local MQTT, Cloud MQTT Uplink, Tuya Cloud, Tuya Local, and Zigbee state from SQLite.
func (s *CoreService) Bootstrap(ctx context.Context, seed EnvSeed) {
	tp := domain.CreateTraceparent()
	if strings.TrimSpace(seed.CoreName) != "" {
		s.mu.Lock()
		s.coreName = strings.TrimSpace(seed.CoreName)
		s.mu.Unlock()
	}

	// 1. Local MQTT Config (Internal Core-only Broker)
	if s.mqtt != nil {
		var cfg *domain.MqttConfigRecord
		if s.store != nil {
			cfg, _ = s.store.GetMqttConfig()
		}
		if cfg == nil && seed.MqttBrokerURL != "" {
			cfg = &domain.MqttConfigRecord{
				BrokerURL: seed.MqttBrokerURL,
				Username:  seed.MqttUsername,
				Password:  seed.MqttPassword,
			}
			if s.store != nil {
				_ = s.store.SaveMqttConfig(*cfg)
			}
		}
		if cfg != nil && cfg.BrokerURL != "" {
			_ = s.mqtt.Configure(cfg.BrokerURL, cfg.Username, cfg.Password, tp)
		}
	}

	// 2. Cloud MQTT Uplink Config (RuangKit Cloud <-> RuangKitCore Broker)
	if s.cloudMqtt != nil {
		var cloudCfg *domain.CloudMqttConfigRecord
		if s.store != nil {
			cloudCfg, _ = s.store.GetCloudMqttConfig()
		}
		if cloudCfg == nil && seed.CloudMqttBrokerURL != "" {
			key := strings.TrimSpace(seed.CloudMqttCoreKey)
			if !domain.IsValidCoreKey(key) {
				key = s.cloudMqtt.GetStatus().CoreKey
			}
			cloudCfg = &domain.CloudMqttConfigRecord{
				BrokerURL:  seed.CloudMqttBrokerURL,
				Username:   seed.CloudMqttUsername,
				Password:   seed.CloudMqttPassword,
				CoreKey:    key,
				CoalesceMs: seed.CloudCoalesceMs,
			}
			if s.store != nil {
				_ = s.store.SaveCloudMqttConfig(*cloudCfg)
			}
		}
		if cloudCfg != nil && cloudCfg.BrokerURL != "" {
			_ = s.cloudMqtt.Configure(
				cloudCfg.BrokerURL,
				cloudCfg.Username,
				cloudCfg.Password,
				cloudCfg.CoreKey,
				cloudCfg.CoalesceMs,
				tp,
			)
		}
	}

	// 3. Tuya Cloud cached devices + credentials
	if s.tuyaCloud != nil {
		if s.store != nil {
			if cachedDevs, cachedKeys, err := s.store.LoadTuyaCloudDevices(); err == nil && len(cachedDevs) > 0 {
				s.tuyaCloud.RestoreDevices(cachedDevs, cachedKeys)
			}
		}
		var tcCfg *domain.TuyaCloudConfigRecord
		if s.store != nil {
			tcCfg, _ = s.store.GetTuyaCloudConfig()
		}
		if tcCfg == nil && seed.TuyaClientID != "" && seed.TuyaSecret != "" {
			tcCfg = &domain.TuyaCloudConfigRecord{
				Region:       seed.TuyaRegion,
				ClientID:     seed.TuyaClientID,
				ClientSecret: seed.TuyaSecret,
				UID:          seed.TuyaUID,
			}
			if s.store != nil {
				_ = s.store.SaveTuyaCloudConfig(*tcCfg)
			}
		}
		if tcCfg != nil && tcCfg.ClientID != "" && tcCfg.ClientSecret != "" {
			go func(c domain.TuyaCloudConfigRecord) {
				if err := s.tuyaCloud.Configure(c.Region, c.ClientID, c.ClientSecret, c.UID, tp); err == nil {
					if synced, err := s.tuyaCloud.SyncDevices(ctx, tp); err == nil && s.store != nil {
						_ = s.store.SaveTuyaCloudDevices(synced, s.tuyaCloud.GetLocalKeysSnapshot())
					}
				}
			}(*tcCfg)
		}
	}

	// 4. Tuya Local paired devices
	if s.tuyaLocal != nil && s.store != nil {
		if locals, err := s.store.ListTuyaLocalDevices(); err == nil && len(locals) > 0 {
			s.tuyaLocal.RestoreDevices(locals)
			for _, rec := range locals {
				if rec.IP == "" || rec.LocalKey == "" {
					continue
				}
				r := rec
				go func() {
					dialCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
					defer cancel()
					dps, err := s.tuyaLocal.ConnectDevice(dialCtx, domain.TuyaLocalConnectRequest{
						DeviceID: r.DeviceID,
						LocalKey: r.LocalKey,
						IP:       r.IP,
						Version:  r.Version,
						Name:     r.Name,
						DpIndex:  r.DpIndex,
						DpCode:   r.DpCode,
					}, tp)
					if err != nil {
						s.tuyaLocal.RestoreDevices([]domain.TuyaLocalDeviceRecord{r})
						_ = s.store.UpdateTuyaLocalState(r.DeviceID, r.DPS, false)
						return
					}
					if len(dps) > 0 {
						_ = s.store.UpdateTuyaLocalState(r.DeviceID, dps, true)
					} else {
						_ = s.store.UpdateTuyaLocalState(r.DeviceID, nil, true)
					}
				}()
			}
		}
	}

	// 5. Zigbee bridge config + cached devices
	if s.zigbee != nil {
		if s.store != nil {
			if zDevs, err := s.store.ListZigbeeDevices(); err == nil && len(zDevs) > 0 {
				s.zigbee.RestoreDevices(zDevs)
			}
		}
		var zbCfg *domain.ZigbeeConfigRecord
		if s.store != nil {
			zbCfg, _ = s.store.GetZigbeeConfig()
		}
		if zbCfg == nil && seed.ZigbeeBroker != "" {
			zbCfg = &domain.ZigbeeConfigRecord{
				BrokerURL: seed.ZigbeeBroker,
				Username:  seed.ZigbeeUsername,
				Password:  seed.ZigbeePassword,
				BaseTopic: seed.ZigbeeTopic,
			}
			if s.store != nil {
				_ = s.store.SaveZigbeeConfig(*zbCfg)
			}
		}
		if zbCfg != nil && zbCfg.BrokerURL != "" {
			_ = s.zigbee.Configure(zbCfg.BrokerURL, zbCfg.Username, zbCfg.Password, zbCfg.BaseTopic, tp)
		}
	}
}

// Emit appends an ISO 8601 + W3C traced log entry, persists to SQLite, and fans out to Cloud WS sessions.
func (s *CoreService) Emit(level domain.LogLevel, module domain.LogModule, message, deviceID, traceparent string) {
	if !domain.IsValidTraceparent(traceparent) {
		traceparent = domain.CreateTraceparent()
	}
	seq := s.logSeq.Add(1)
	entry := domain.LogEntry{
		ID:          fmt.Sprintf("core-%d-%d", time.Now().UnixMilli(), seq),
		Timestamp:   domain.NowISO(),
		Level:       level,
		Module:      module,
		Message:     message,
		DeviceID:    deviceID,
		Traceparent: traceparent,
	}

	s.mu.Lock()
	s.logs = append([]domain.LogEntry{entry}, s.logs...)
	if len(s.logs) > maxLogRingSize {
		s.logs = s.logs[:maxLogRingSize]
	}
	s.mu.Unlock()

	if s.store != nil {
		_ = s.store.AppendLog(entry)
	}

	// Forward only warnings, errors, or Cloud/System lifecycle events over Cloud MQTT to prevent WAN spam.
	if s.cloudMqtt != nil && (level == domain.LogWarn || level == domain.LogError || (level == domain.LogInfo && (module == domain.ModSystem || module == domain.ModCloudMQTT))) {
		entryCopy := entry
		s.cloudMqtt.EnqueueTelemetry("log:"+string(module)+":"+string(level), domain.TelemetryBatchItem{
			Kind:          "log",
			Log:           &entryCopy,
			ReceivedAtIso: entry.Timestamp,
		})
	}
}

func (s *CoreService) QueryLogs(module, level string, limit int) []domain.LogEntry {
	if limit <= 0 || limit > maxLogRingSize {
		limit = 100
	}
	if s.store != nil {
		if rows, err := s.store.QueryLogs(module, level, limit); err == nil {
			return rows
		}
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	out := make([]domain.LogEntry, 0, limit)
	for _, entry := range s.logs {
		if module != "" && module != "all" && string(entry.Module) != module {
			continue
		}
		if level != "" && level != "all" && string(entry.Level) != level {
			continue
		}
		out = append(out, entry)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func (s *CoreService) Snapshot() domain.CoreSnapshot {
	s.mu.RLock()
	coreName := s.coreName
	discoveredCopy := make([]domain.TuyaDiscoveredDevice, len(s.discovered))
	copy(discoveredCopy, s.discovered)
	logsLimit := 120
	if len(s.logs) < logsLimit {
		logsLimit = len(s.logs)
	}
	logsCopy := make([]domain.LogEntry, logsLimit)
	copy(logsCopy, s.logs[:logsLimit])
	s.mu.RUnlock()

	mqttStat := domain.MqttStatus{Status: "needs_credentials", ProtocolVersion: 5, TopicsSeen: []string{}}
	mqttPkts := []domain.MqttPacketEvent{}
	if s.mqtt != nil {
		mqttStat = s.mqtt.GetStatus()
		mqttPkts = s.mqtt.GetRetainedSnapshots()
	}

	cloudStat := domain.CloudMqttStatus{Status: "unconfigured", CoalesceMs: 120}
	if s.cloudMqtt != nil {
		cloudStat = s.cloudMqtt.GetStatus()
	}

	tuyaCloudStat := domain.TuyaCloudStatus{CloudStatus: "needs_credentials", Region: "sg", PulsarState: "disconnected"}
	tuyaCloudDevs := []domain.TuyaCloudDeviceSnapshot{}
	if s.tuyaCloud != nil {
		tuyaCloudStat = s.tuyaCloud.GetStatus()
		tuyaCloudDevs = s.tuyaCloud.GetDevices()
	}

	tuyaSnaps := []domain.TuyaLocalDeviceSnapshot{}
	tuyaOnline := 0
	if s.tuyaLocal != nil {
		tuyaSnaps = s.tuyaLocal.GetSnapshots()
		tuyaOnline = s.tuyaLocal.OnlineCount()
	}

	zbDevices := []domain.ZigbeeDeviceEvent{}
	zbOnline := false
	zbPermit := 0
	if s.zigbee != nil {
		zbDevices = s.zigbee.GetDevices()
		zbOnline = s.zigbee.IsConnected()
		zbPermit = s.zigbee.PermitJoinSeconds()
	}

	return domain.CoreSnapshot{
		Version:                 domain.CoreVersion,
		CoreKey:                 cloudStat.CoreKey,
		CoreName:                coreName,
		UptimeSec:               int64(time.Since(s.startedAt).Seconds()),
		MqttStatus:              mqttStat,
		CloudMqttStatus:         cloudStat,
		MqttPackets:             mqttPkts,
		TuyaCloudStatus:         tuyaCloudStat,
		TuyaCloudDevices:        tuyaCloudDevs,
		TuyaLocalOnline:         tuyaOnline,
		DiscoveredLan:           discoveredCopy,
		TuyaDevices:             tuyaSnaps,
		ZigbeeOnline:            zbOnline,
		ZigbeePermitJoinSeconds: zbPermit,
		ZigbeeDevices:           zbDevices,
		Logs:                    logsCopy,
	}
}

func (s *CoreService) ConfigureMQTT(brokerURL, username, password, traceparent string) error {
	if s.mqtt == nil {
		return fmt.Errorf("local mqtt driver unavailable")
	}
	if err := s.mqtt.Configure(brokerURL, username, password, traceparent); err != nil {
		return err
	}
	if s.store != nil {
		if err := s.store.SaveMqttConfig(domain.MqttConfigRecord{
			BrokerURL: brokerURL,
			Username:  username,
			Password:  password,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *CoreService) ConfigureCloudMQTT(brokerURL, username, password, coreKey string, coalesceMs int, traceparent string) error {
	if s.cloudMqtt == nil {
		return fmt.Errorf("cloud mqtt driver unavailable")
	}
	if err := s.cloudMqtt.Configure(brokerURL, username, password, coreKey, coalesceMs, traceparent); err != nil {
		return err
	}
	st := s.cloudMqtt.GetStatus()
	if s.store != nil {
		if err := s.store.SaveCloudMqttConfig(domain.CloudMqttConfigRecord{
			BrokerURL:  st.BrokerURL,
			Username:   username,
			Password:   password,
			CoreKey:    st.CoreKey,
			CoalesceMs: st.CoalesceMs,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *CoreService) PublishMQTT(ctx context.Context, topic string, payload map[string]any, traceparent string) error {
	if s.mqtt == nil {
		return fmt.Errorf("mqtt driver unavailable")
	}
	if err := s.mqtt.Publish(ctx, topic, payload, traceparent, 1); err != nil {
		s.Emit(domain.LogError, domain.ModMQTT, "Publish failed: "+err.Error(), topic, traceparent)
		return err
	}
	s.Emit(domain.LogInfo, domain.ModMQTT, "Published local MQTT command", topic, traceparent)
	return nil
}

func (s *CoreService) ConfigureTuyaCloud(ctx context.Context, region, clientID, clientSecret, uid, traceparent string) ([]domain.TuyaCloudDeviceSnapshot, error) {
	if s.tuyaCloud == nil {
		return nil, fmt.Errorf("tuya cloud driver unavailable")
	}
	if err := s.tuyaCloud.Configure(region, clientID, clientSecret, uid, traceparent); err != nil {
		s.Emit(domain.LogError, domain.ModTuyaCloud, "OpenAPI auth failed: "+err.Error(), "", traceparent)
		return nil, err
	}
	if s.store != nil {
		_ = s.store.SaveTuyaCloudConfig(domain.TuyaCloudConfigRecord{
			Region:       region,
			ClientID:     clientID,
			ClientSecret: clientSecret,
			UID:          uid,
		})
	}
	devs, err := s.tuyaCloud.SyncDevices(ctx, traceparent)
	if err == nil && s.store != nil {
		_ = s.store.SaveTuyaCloudDevices(devs, s.tuyaCloud.GetLocalKeysSnapshot())
	}
	return devs, err
}

func (s *CoreService) SyncTuyaCloud(ctx context.Context, traceparent string) ([]domain.TuyaCloudDeviceSnapshot, error) {
	if s.tuyaCloud == nil {
		return nil, fmt.Errorf("tuya cloud driver unavailable")
	}
	devs, err := s.tuyaCloud.SyncDevices(ctx, traceparent)
	if err == nil && s.store != nil {
		_ = s.store.SaveTuyaCloudDevices(devs, s.tuyaCloud.GetLocalKeysSnapshot())
	}
	return devs, err
}

func (s *CoreService) SendTuyaCloudCommands(ctx context.Context, deviceID string, commands []domain.TuyaCloudStatusItem, traceparent string) error {
	if s.tuyaCloud == nil {
		return fmt.Errorf("tuya cloud driver unavailable")
	}
	return s.tuyaCloud.SendCommands(ctx, deviceID, commands, traceparent)
}

func (s *CoreService) DiscoverTuyaLAN(ctx context.Context, traceparent string) ([]domain.TuyaDiscoveredDevice, error) {
	return s.DiscoverTuyaLANWithTimeout(ctx, 0, traceparent)
}

func (s *CoreService) DiscoverTuyaLANWithTimeout(ctx context.Context, timeoutSec int, traceparent string) ([]domain.TuyaDiscoveredDevice, error) {
	if s.tuyaLocal == nil {
		return nil, fmt.Errorf("tuya local driver unavailable")
	}
	var requested time.Duration
	if timeoutSec > 0 {
		requested = time.Duration(timeoutSec) * time.Second
	}
	logWindow := requested
	if logWindow <= 0 {
		logWindow = 9 * time.Second
	} else if logWindow < 3*time.Second {
		logWindow = 3 * time.Second
	} else if logWindow > 20*time.Second {
		logWindow = 20 * time.Second
	}
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, fmt.Sprintf("Starting UDP 6666/6667 LAN discovery (%s window)", logWindow), "", traceparent)
	found, err := s.tuyaLocal.DiscoverLANWithTimeout(ctx, requested)
	if err != nil {
		s.Emit(domain.LogError, domain.ModTuyaLocal, "LAN scan failed: "+err.Error(), "", traceparent)
		return nil, err
	}
	s.mu.Lock()
	s.discovered = found
	s.mu.Unlock()
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, fmt.Sprintf("LAN scan found %d devices", len(found)), "", traceparent)
	return found, nil
}

func (s *CoreService) ConnectTuyaLocal(ctx context.Context, req domain.TuyaLocalConnectRequest, traceparent string) (map[string]any, error) {
	if s.tuyaLocal == nil {
		return nil, fmt.Errorf("tuya local driver unavailable")
	}
	if req.LocalKey == "" && s.tuyaCloud != nil {
		req.LocalKey = s.tuyaCloud.GetLocalKey(req.DeviceID)
	}
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, fmt.Sprintf("Connecting TCP 6668 (%s v%s)", req.IP, req.Version), req.DeviceID, traceparent)
	dps, err := s.tuyaLocal.ConnectDevice(ctx, req, traceparent)
	if err != nil {
		s.Emit(domain.LogError, domain.ModTuyaLocal, "Connect failed: "+err.Error(), req.DeviceID, traceparent)
		return nil, err
	}
	if s.store != nil {
		resolvedIP := req.IP
		resolvedVer := req.Version
		for _, snap := range s.tuyaLocal.GetSnapshots() {
			if snap.DeviceID == req.DeviceID {
				if snap.IP != "" {
					resolvedIP = snap.IP
				}
				if snap.Version != "" {
					resolvedVer = snap.Version
				}
				break
			}
		}
		_ = s.store.UpsertTuyaLocalDevice(domain.TuyaLocalDeviceRecord{
			DeviceID: req.DeviceID,
			LocalKey: req.LocalKey,
			IP:       resolvedIP,
			Version:  resolvedVer,
			Name:     req.Name,
			DpIndex:  req.DpIndex,
			DpCode:   req.DpCode,
			DPS:      dps,
			Online:   true,
		})
	}
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, fmt.Sprintf("Connected (%d DPs read)", len(dps)), req.DeviceID, traceparent)
	return dps, nil
}

func (s *CoreService) DisconnectTuyaLocal(deviceID, traceparent string) {
	if s.tuyaLocal != nil {
		s.tuyaLocal.DisconnectDevice(deviceID)
	}
	if s.store != nil {
		_ = s.store.DeleteTuyaLocalDevice(deviceID)
	}
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, "Removed Tuya Local device", deviceID, traceparent)
}

func (s *CoreService) SetTuyaLocalDps(ctx context.Context, deviceID string, dpIndex int, value any, traceparent string) error {
	if s.tuyaLocal == nil {
		return fmt.Errorf("tuya local driver unavailable")
	}
	if err := s.tuyaLocal.SetDps(ctx, deviceID, dpIndex, value, traceparent); err != nil {
		s.Emit(domain.LogError, domain.ModTuyaLocal, fmt.Sprintf("DP %d command failed: %v", dpIndex, err), deviceID, traceparent)
		return err
	}
	if s.store != nil {
		for _, snap := range s.tuyaLocal.GetSnapshots() {
			if snap.DeviceID == deviceID {
				_ = s.store.UpdateTuyaLocalState(deviceID, snap.DPS, snap.Online)
				break
			}
		}
	}
	s.Emit(domain.LogInfo, domain.ModTuyaLocal, fmt.Sprintf("DP %d -> %v", dpIndex, value), deviceID, traceparent)
	return nil
}

func (s *CoreService) ConfigureZigbee(brokerURL, username, password, baseTopic, traceparent string) error {
	if s.zigbee == nil {
		return fmt.Errorf("zigbee bridge driver unavailable")
	}
	if err := s.zigbee.Configure(brokerURL, username, password, baseTopic, traceparent); err != nil {
		return err
	}
	if s.store != nil {
		if err := s.store.SaveZigbeeConfig(domain.ZigbeeConfigRecord{
			BrokerURL: brokerURL,
			Username:  username,
			Password:  password,
			BaseTopic: baseTopic,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *CoreService) PermitZigbeeJoin(ctx context.Context, seconds int, traceparent string) error {
	if s.zigbee == nil {
		return fmt.Errorf("zigbee bridge driver unavailable")
	}
	if err := s.zigbee.PermitJoin(ctx, seconds, traceparent); err != nil {
		s.Emit(domain.LogError, domain.ModZigbee, "Permit join failed: "+err.Error(), "", traceparent)
		return err
	}
	s.Emit(domain.LogInfo, domain.ModZigbee, fmt.Sprintf("Permit join opened for %ds", seconds), "", traceparent)
	return nil
}

func (s *CoreService) SendZigbeeCommand(ctx context.Context, deviceOrTopic string, payload map[string]any, traceparent string) error {
	if s.zigbee == nil {
		return fmt.Errorf("zigbee bridge driver unavailable")
	}
	if err := s.zigbee.SendCommand(ctx, deviceOrTopic, payload, traceparent); err != nil {
		s.Emit(domain.LogError, domain.ModZigbee, "Command failed: "+err.Error(), deviceOrTopic, traceparent)
		return err
	}
	s.Emit(domain.LogInfo, domain.ModZigbee, fmt.Sprintf("Published Zigbee command (%d keys)", len(payload)), deviceOrTopic, traceparent)
	return nil
}

func (s *CoreService) InspectDatabase(table string, limit int) (domain.DbInspection, error) {
	if s.store == nil {
		return domain.DbInspection{
			DBPath:      ":memory:",
			Tables:      []domain.DbTableSummary{},
			ActiveTable: table,
			Rows:        []map[string]any{},
		}, nil
	}
	return s.store.InspectDatabase(table, limit)
}

// ExecuteConsole runs safe, allowlisted diagnostic commands (zero OS shell execution).
func (s *CoreService) ExecuteConsole(ctx context.Context, rawCmd, traceparent string) domain.ConsoleResult {
	if !domain.IsValidTraceparent(traceparent) {
		traceparent = domain.CreateTraceparent()
	}
	trimmed := strings.TrimSpace(rawCmd)
	fields := strings.Fields(trimmed)
	res := domain.ConsoleResult{
		Command:   trimmed,
		Timestamp: domain.NowISO(),
		TraceID:   domain.ExtractTraceID(traceparent),
	}
	if len(fields) == 0 {
		res.ExitCode = 2
		res.Output = "Empty command. Type 'help' for commands."
		return res
	}

	cmd := strings.ToLower(fields[0])
	arg1 := ""
	arg2 := ""
	arg3 := ""
	if len(fields) > 1 {
		arg1 = fields[1]
	}
	if len(fields) > 2 {
		arg2 = fields[2]
	}
	if len(fields) > 3 {
		arg3 = fields[3]
	}

	switch cmd {
	case "help", "?":
		res.Output = strings.Join([]string{
			"RuangKitCore Console (safe allowlisted commands):",
			"  status                 Core health, Cloud MQTT, Local MQTT, Tuya & Zigbee summary",
			"  logs [mod] [lvl] [n]   Read Core logs (e.g. logs all error 20)",
			"  db tables              List SQLite tables & row counts",
			"  db read <table> [n]    Read sanitized SQLite rows (secrets masked)",
			"  mqtt status            Local MQTT broker state & topics",
			"  cloud-mqtt status      Cloud MQTT uplink broker state, coreKey & batch counters",
			"  tuya scan              Scan LAN UDP 6666/6667 for Tuya devices",
			"  tuya list              List paired Tuya Local devices",
			"  tuya cloud             List cached Tuya Cloud devices",
			"  z2m list               List Zigbee2MQTT bridge devices",
			"  z2m permit [sec]       Open Zigbee2MQTT permit_join window",
		}, "\n")
	case "status", "health":
		snap := s.Snapshot()
		res.Output = fmt.Sprintf(
			"RuangKitCore v%s | key=%s | uptime %ds\nCloud MQTT: %s (%s, bridged=%d, dropped=%d)\nLocal MQTT: %s (%s, msgs=%d)\nTuya Cloud: %s (region=%s, devices=%d)\nTuya Local: %d online / %d saved\nZigbee2MQTT: online=%v (devices=%d, permit=%ds)",
			snap.Version, snap.CoreKey, snap.UptimeSec,
			snap.CloudMqttStatus.Status, snap.CloudMqttStatus.BrokerURL, snap.CloudMqttStatus.BridgedCount, snap.CloudMqttStatus.DroppedCount,
			snap.MqttStatus.Status, snap.MqttStatus.BrokerURL, snap.MqttStatus.MessageCount,
			snap.TuyaCloudStatus.CloudStatus, snap.TuyaCloudStatus.Region, len(snap.TuyaCloudDevices),
			snap.TuyaLocalOnline, len(snap.TuyaDevices),
			snap.ZigbeeOnline, len(snap.ZigbeeDevices), snap.ZigbeePermitJoinSeconds,
		)
	case "logs":
		mod := arg1
		if mod == "" {
			mod = "all"
		}
		lvl := arg2
		if lvl == "" {
			lvl = "all"
		}
		limit := 25
		if arg3 != "" {
			if n, err := strconv.Atoi(arg3); err == nil && n > 0 {
				limit = n
			}
		}
		rows := s.QueryLogs(mod, lvl, limit)
		if len(rows) == 0 {
			res.Output = "(no matching logs)"
			break
		}
		var b strings.Builder
		for _, r := range rows {
			dev := r.DeviceID
			if dev == "" {
				dev = "-"
			}
			fmt.Fprintf(&b, "%s [%s/%s] (%s) %s | %s\n", r.Timestamp, r.Level, r.Module, dev, r.Message, domain.ExtractTraceID(r.Traceparent))
		}
		res.Output = strings.TrimRight(b.String(), "\n")
	case "db":
		sub := strings.ToLower(arg1)
		switch sub {
		case "", "tables":
			insp, err := s.InspectDatabase("core_logs", 5)
			if err != nil {
				res.ExitCode = 1
				res.Output = "DB error: " + err.Error()
				break
			}
			var b strings.Builder
			fmt.Fprintf(&b, "SQLite: %s (%d bytes)\n", insp.DBPath, insp.SizeBytes)
			for _, t := range insp.Tables {
				fmt.Fprintf(&b, "  %-20s %d rows\n", t.Name, t.RowCount)
			}
			res.Output = strings.TrimRight(b.String(), "\n")
		case "read", "dump":
			if arg2 == "" {
				res.ExitCode = 2
				res.Output = "Usage: db read <table> [limit]"
				break
			}
			limit := 20
			if arg3 != "" {
				if n, err := strconv.Atoi(arg3); err == nil && n > 0 {
					limit = n
				}
			}
			insp, err := s.InspectDatabase(arg2, limit)
			if err != nil {
				res.ExitCode = 1
				res.Output = "DB error: " + err.Error()
				break
			}
			raw, _ := json.MarshalIndent(insp.Rows, "", "  ")
			res.Output = fmt.Sprintf("[%s] (%d rows)\n%s", insp.ActiveTable, len(insp.Rows), string(raw))
		default:
			res.ExitCode = 2
			res.Output = "Unknown db subcommand. Use: db tables | db read <table> [limit]"
		}
	case "mqtt":
		snap := s.Snapshot()
		raw, _ := json.MarshalIndent(snap.MqttStatus, "", "  ")
		res.Output = string(raw)
	case "cloud-mqtt", "cloud":
		snap := s.Snapshot()
		raw, _ := json.MarshalIndent(snap.CloudMqttStatus, "", "  ")
		res.Output = string(raw)
	case "tuya":
		sub := strings.ToLower(arg1)
		switch sub {
		case "scan":
			found, err := s.DiscoverTuyaLAN(ctx, traceparent)
			if err != nil {
				res.ExitCode = 1
				res.Output = "Tuya scan error: " + err.Error()
				break
			}
			raw, _ := json.MarshalIndent(found, "", "  ")
			res.Output = fmt.Sprintf("Discovered %d LAN device(s):\n%s", len(found), string(raw))
		case "cloud":
			snap := s.Snapshot()
			raw, _ := json.MarshalIndent(snap.TuyaCloudDevices, "", "  ")
			res.Output = string(raw)
		case "", "list":
			snap := s.Snapshot()
			raw, _ := json.MarshalIndent(snap.TuyaDevices, "", "  ")
			res.Output = string(raw)
		default:
			res.ExitCode = 2
			res.Output = "Unknown tuya subcommand. Use: tuya scan | tuya list | tuya cloud"
		}
	case "z2m", "zigbee":
		sub := strings.ToLower(arg1)
		switch sub {
		case "permit":
			sec := 60
			if arg2 != "" {
				if n, err := strconv.Atoi(arg2); err == nil && n > 0 && n <= 254 {
					sec = n
				}
			}
			if err := s.PermitZigbeeJoin(ctx, sec, traceparent); err != nil {
				res.ExitCode = 1
				res.Output = "Permit join error: " + err.Error()
				break
			}
			res.Output = fmt.Sprintf("Zigbee permit_join opened for %ds", sec)
		case "", "list":
			snap := s.Snapshot()
			raw, _ := json.MarshalIndent(map[string]any{
				"online":  snap.ZigbeeOnline,
				"devices": snap.ZigbeeDevices,
			}, "", "  ")
			res.Output = string(raw)
		default:
			res.ExitCode = 2
			res.Output = "Unknown z2m subcommand. Use: z2m list | z2m permit [sec]"
		}
	default:
		res.ExitCode = 2
		res.Output = fmt.Sprintf("Command not allowed: %s. Type 'help' for safe commands.", cmd)
	}

	return res
}
