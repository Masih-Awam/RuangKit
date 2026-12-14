package domain

import (
	"context"
	"time"
)

// MqttDriver manages the internal Local MQTT broker connection for LAN/Z2M devices on this RuangKitCore node.
type MqttDriver interface {
	Configure(brokerURL, username, password, traceparent string) error
	Publish(ctx context.Context, topic string, payload map[string]any, traceparent string, qos byte) error
	GetStatus() MqttStatus
	GetRetainedSnapshots() []MqttPacketEvent
	OnPacket(func(MqttPacketEvent))
	OnStatus(func(MqttStatus))
	Close()
}

// CloudMqttDriver manages outbound TLS connection to the external Cloud MQTT Broker with telemetry coalescing and downlink command RPC.
type CloudMqttDriver interface {
	Configure(brokerURL, username, password, coreKey string, coalesceMs int, traceparent string) error
	EnqueueTelemetry(dedupeKey string, item TelemetryBatchItem)
	PublishState(ctx context.Context, online bool, snapshot *CoreSnapshot) error
	PublishAck(ctx context.Context, ack CloudCommandAck) error
	GetStatus() CloudMqttStatus
	OnCommand(func(CloudCommandMessage))
	OnStatus(func(CloudMqttStatus))
	Close()
}

// TuyaCloudDriver manages Tuya OpenAPI v2.0 credentials, sync, and commands inside RuangKitCore.
type TuyaCloudDriver interface {
	Configure(region, clientID, clientSecret, uid, traceparent string) error
	SyncDevices(ctx context.Context, traceparent string) ([]TuyaCloudDeviceSnapshot, error)
	SendCommands(ctx context.Context, deviceID string, commands []TuyaCloudStatusItem, traceparent string) error
	RestoreDevices(devices []TuyaCloudDeviceSnapshot, localKeys map[string]string)
	GetLocalKey(deviceID string) string
	GetLocalKeysSnapshot() map[string]string
	GetDevices() []TuyaCloudDeviceSnapshot
	GetStatus() TuyaCloudStatus
	Close()
}

// TuyaLocalDriver manages local LAN TCP 6668 & UDP 6666/6667 device connections.
type TuyaLocalDriver interface {
	DiscoverLAN(ctx context.Context) ([]TuyaDiscoveredDevice, error)
	DiscoverLANWithTimeout(ctx context.Context, timeout time.Duration) ([]TuyaDiscoveredDevice, error)
	ConnectDevice(ctx context.Context, req TuyaLocalConnectRequest, traceparent string) (map[string]any, error)
	DisconnectDevice(deviceID string)
	SetDps(ctx context.Context, deviceID string, dpIndex int, value any, traceparent string) error
	RestoreDevices(records []TuyaLocalDeviceRecord)
	GetSnapshots() []TuyaLocalDeviceSnapshot
	OnlineCount() int
	OnData(func(TuyaLocalDataEvent))
	OnConnection(func(deviceID string, online bool))
	Close()
}

// ZigbeeDriver manages local Zigbee2MQTT bridge telemetry and commands.
type ZigbeeDriver interface {
	Configure(brokerURL, username, password, baseTopic, traceparent string) error
	IsConnected() bool
	PermitJoinSeconds() int
	PermitJoin(ctx context.Context, seconds int, traceparent string) error
	SendCommand(ctx context.Context, deviceOrTopic string, payload map[string]any, traceparent string) error
	RestoreDevices(events []ZigbeeDeviceEvent)
	GetDevices() []ZigbeeDeviceEvent
	OnDeviceEvent(func(ZigbeeDeviceEvent))
	Close()
}

// LogSink emits structured ISO 8601 + W3C traced logs from adapters into the Core buffer.
type LogSink interface {
	Emit(level LogLevel, module LogModule, message, deviceID, traceparent string)
}

type MqttConfigRecord struct {
	BrokerURL string
	Username  string
	Password  string
	UpdatedAt string
}

type CloudMqttConfigRecord struct {
	BrokerURL  string
	Username   string
	Password   string
	CoreKey    string
	CoalesceMs int
	UpdatedAt  string
}

type TuyaCloudConfigRecord struct {
	Region       string
	ClientID     string
	ClientSecret string
	UID          string
	UpdatedAt    string
}

type TuyaLocalDeviceRecord struct {
	DeviceID  string
	LocalKey  string
	IP        string
	Version   string
	Name      string
	DpIndex   int
	DpCode    string
	DPS       map[string]any
	Online    bool
	UpdatedAt string
}

type ZigbeeConfigRecord struct {
	BrokerURL string
	Username  string
	Password  string
	BaseTopic string
	UpdatedAt string
}

// CoreStore persists all RuangKitCore configuration, devices, and logs in SQLite.
type CoreStore interface {
	SaveMqttConfig(cfg MqttConfigRecord) error
	GetMqttConfig() (*MqttConfigRecord, error)

	SaveCloudMqttConfig(cfg CloudMqttConfigRecord) error
	GetCloudMqttConfig() (*CloudMqttConfigRecord, error)

	SaveTuyaCloudConfig(cfg TuyaCloudConfigRecord) error
	GetTuyaCloudConfig() (*TuyaCloudConfigRecord, error)
	SaveTuyaCloudDevices(devices []TuyaCloudDeviceSnapshot, localKeys map[string]string) error
	LoadTuyaCloudDevices() ([]TuyaCloudDeviceSnapshot, map[string]string, error)

	UpsertTuyaLocalDevice(rec TuyaLocalDeviceRecord) error
	UpdateTuyaLocalState(deviceID string, dps map[string]any, online bool) error
	DeleteTuyaLocalDevice(deviceID string) error
	ListTuyaLocalDevices() ([]TuyaLocalDeviceRecord, error)

	SaveZigbeeConfig(cfg ZigbeeConfigRecord) error
	GetZigbeeConfig() (*ZigbeeConfigRecord, error)
	UpsertZigbeeDevice(evt ZigbeeDeviceEvent) error
	ListZigbeeDevices() ([]ZigbeeDeviceEvent, error)

	AppendLog(entry LogEntry) error
	QueryLogs(module, level string, limit int) ([]LogEntry, error)
	InspectDatabase(table string, limit int) (DbInspection, error)

	Close() error
}
