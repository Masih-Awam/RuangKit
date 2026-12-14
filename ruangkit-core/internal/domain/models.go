package domain

import (
	"crypto/rand"
	"encoding/hex"
	"regexp"
	"time"
)

const CoreVersion = "1.3.0"

// DefaultUpdateURL is the built-in public RuangKitCore release bucket/manifest base URL
// so `ruangkit-core update` and TUI self-update work automatically without configuring .env.
const DefaultUpdateURL = "https://storage.googleapis.com/farismnrr-storage/ruangkit-core"

// NowISO returns an ISO 8601 UTC timestamp with millisecond precision.
func NowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

var traceparentRe = regexp.MustCompile(`^00-[0-9a-fA-F]{32}-[0-9a-fA-F]{16}-[0-9a-fA-F]{2}$`)
var coreKeyRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{3,48}$`)

func IsValidTraceparent(v string) bool {
	return traceparentRe.MatchString(v)
}

func IsValidCoreKey(v string) bool {
	return coreKeyRe.MatchString(v)
}

func GenerateCoreKey() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return "core-" + hex.EncodeToString(b)
}

func CreateTraceparent() string {
	traceID := make([]byte, 16)
	spanID := make([]byte, 8)
	_, _ = rand.Read(traceID)
	_, _ = rand.Read(spanID)
	return "00-" + hex.EncodeToString(traceID) + "-" + hex.EncodeToString(spanID) + "-01"
}

func ExtractTraceID(tp string) string {
	if len(tp) >= 11 && tp[:3] == "00-" {
		return tp[3:11]
	}
	return "--------"
}

// ProblemDetail represents RFC 9457 application/problem+json error responses.
type ProblemDetail struct {
	Type        string            `json:"type"`
	Title       string            `json:"title"`
	Status      int               `json:"status"`
	Detail      string            `json:"detail"`
	Instance    string            `json:"instance,omitempty"`
	TraceID     string            `json:"traceId,omitempty"`
	FieldErrors map[string]string `json:"fieldErrors,omitempty"`
}

func NewProblem(status int, title, detail, slug, instance, traceparent string, fieldErrors map[string]string) ProblemDetail {
	safeDetail := detail
	if status >= 500 {
		safeDetail = "Core internal service error. Inspect Core logs with Trace ID."
	}
	return ProblemDetail{
		Type:        "https://ruangkit.io/problems/" + slug,
		Title:       title,
		Status:      status,
		Detail:      safeDetail,
		Instance:    instance,
		TraceID:     ExtractTraceID(traceparent),
		FieldErrors: fieldErrors,
	}
}

type LogLevel string

const (
	LogDebug LogLevel = "debug"
	LogInfo  LogLevel = "info"
	LogWarn  LogLevel = "warn"
	LogError LogLevel = "error"
)

type LogModule string

const (
	ModTuyaLocal LogModule = "tuya-local"
	ModTuyaCloud LogModule = "tuya-cloud"
	ModZigbee    LogModule = "zigbee"
	ModMQTT      LogModule = "mqtt"
	ModCloudMQTT LogModule = "cloud-mqtt"
	ModHTTP      LogModule = "http"
	ModSystem    LogModule = "system"
)

type LogEntry struct {
	ID          string    `json:"id"`
	Timestamp   string    `json:"timestamp"`
	Level       LogLevel  `json:"level"`
	Module      LogModule `json:"module"`
	Message     string    `json:"message"`
	DeviceID    string    `json:"deviceId,omitempty"`
	Traceparent string    `json:"traceparent,omitempty"`
}

type MqttStatus struct {
	Status          string   `json:"status"`
	BrokerURL       string   `json:"brokerUrl"`
	UsernameSet     bool     `json:"usernameSet"`
	ProtocolVersion int      `json:"protocolVersion"`
	MessageCount    int64    `json:"messageCount"`
	TopicsSeen      []string `json:"topicsSeen"`
	LastMessageIso  string   `json:"lastMessageIso,omitempty"`
	Error           string   `json:"error,omitempty"`
}

type CloudMqttStatus struct {
	Status         string `json:"status"`
	BrokerURL      string `json:"brokerUrl"`
	CoreKey        string `json:"coreKey"`
	UsernameSet    bool   `json:"usernameSet"`
	CoalesceMs     int    `json:"coalesceMs"`
	BridgedCount   int64  `json:"bridgedCount"`
	DroppedCount   int64  `json:"droppedCount"`
	CommandsCount  int64  `json:"commandsCount"`
	LastPublishIso string `json:"lastPublishIso,omitempty"`
	Error          string `json:"error,omitempty"`
}

type TelemetryBatchItem struct {
	Kind          string         `json:"kind"` // mqtt | zigbee | tuya_local | tuya_conn | log
	Topic         string         `json:"topic,omitempty"`
	PayloadText   string         `json:"payloadText,omitempty"`
	DeviceID      string         `json:"deviceId,omitempty"`
	DPS           map[string]any `json:"dps,omitempty"`
	IEEEAddress   string         `json:"ieeeAddress,omitempty"`
	FriendlyName  string         `json:"friendlyName,omitempty"`
	Model         string         `json:"model,omitempty"`
	Metrics       map[string]any `json:"metrics,omitempty"`
	Online        *bool          `json:"online,omitempty"`
	Log           *LogEntry      `json:"log,omitempty"`
	ReceivedAtIso string         `json:"receivedAtIso"`
}

type CloudCommandMessage struct {
	RequestID   string         `json:"requestId"`
	Action      string         `json:"action"`
	Payload     map[string]any `json:"payload"`
	Traceparent string         `json:"traceparent"`
	SentAtIso   string         `json:"sentAtIso"`
}

type CloudCommandAck struct {
	RequestID string `json:"requestId"`
	CoreKey   string `json:"coreKey"`
	Action    string `json:"action"`
	OK        bool   `json:"ok"`
	Error     string `json:"error,omitempty"`
	TraceID   string `json:"traceId"`
	Timestamp string `json:"timestamp"`
}

type MqttPacketEvent struct {
	Topic         string `json:"topic"`
	PayloadText   string `json:"payloadText"`
	ReceivedAtIso string `json:"receivedAtIso"`
}

type TuyaCloudStatusItem struct {
	Code  string `json:"code"`
	Value any    `json:"value"`
}

type TuyaCloudDeviceSnapshot struct {
	ID          string                `json:"id"`
	Name        string                `json:"name"`
	Category    string                `json:"category"`
	ProductName string                `json:"productName,omitempty"`
	Online      bool                  `json:"online"`
	IP          string                `json:"ip,omitempty"`
	HasLocalKey bool                  `json:"hasLocalKey"`
	Status      []TuyaCloudStatusItem `json:"status"`
}

type TuyaCloudStatus struct {
	CloudStatus string `json:"cloudStatus"`
	Region      string `json:"region"`
	PulsarState string `json:"pulsarStatus"`
	ClientIDSet bool   `json:"clientIdSet"`
	LastSyncIso string `json:"lastSyncIso,omitempty"`
	Error       string `json:"error,omitempty"`
}

type TuyaLocalConnectRequest struct {
	DeviceID string `json:"deviceId"`
	LocalKey string `json:"localKey"`
	IP       string `json:"ip,omitempty"`
	Version  string `json:"version"`
	Name     string `json:"name,omitempty"`
	DpIndex  int    `json:"dpIndex,omitempty"`
	DpCode   string `json:"dpCode,omitempty"`
}

type TuyaDiscoveredDevice struct {
	ID         string `json:"id"`
	IP         string `json:"ip"`
	Version    string `json:"version"`
	ProductKey string `json:"productKey,omitempty"`
}

type TuyaLocalDeviceSnapshot struct {
	DeviceID string         `json:"deviceId"`
	Name     string         `json:"name,omitempty"`
	IP       string         `json:"ip,omitempty"`
	Version  string         `json:"version"`
	DpIndex  int            `json:"dpIndex,omitempty"`
	DpCode   string         `json:"dpCode,omitempty"`
	Online   bool           `json:"online"`
	DPS      map[string]any `json:"dps"`
}

type TuyaLocalDataEvent struct {
	DeviceID      string         `json:"deviceId"`
	DPS           map[string]any `json:"dps"`
	Online        bool           `json:"online"`
	ReceivedAtIso string         `json:"receivedAtIso"`
}

type ZigbeeDeviceEvent struct {
	IEEEAddress   string         `json:"ieeeAddress"`
	FriendlyName  string         `json:"friendlyName"`
	Online        bool           `json:"online"`
	Metrics       map[string]any `json:"metrics"`
	Model         string         `json:"model,omitempty"`
	ReceivedAtIso string         `json:"receivedAtIso"`
}

type CoreSnapshot struct {
	Version                 string                    `json:"version"`
	CoreKey                 string                    `json:"coreKey,omitempty"`
	CoreName                string                    `json:"coreName,omitempty"`
	UptimeSec               int64                     `json:"uptimeSec"`
	MqttStatus              MqttStatus                `json:"mqttStatus"`
	CloudMqttStatus         CloudMqttStatus           `json:"cloudMqttStatus"`
	MqttPackets             []MqttPacketEvent         `json:"mqttPackets"`
	TuyaCloudStatus         TuyaCloudStatus           `json:"tuyaCloudStatus"`
	TuyaCloudDevices        []TuyaCloudDeviceSnapshot `json:"tuyaCloudDevices"`
	TuyaLocalOnline         int                       `json:"tuyaLocalOnline"`
	DiscoveredLan           []TuyaDiscoveredDevice    `json:"discoveredLan"`
	TuyaDevices             []TuyaLocalDeviceSnapshot `json:"tuyaDevices"`
	ZigbeeOnline            bool                      `json:"zigbeeOnline"`
	ZigbeePermitJoinSeconds int                       `json:"zigbeePermitJoinSeconds"`
	ZigbeeDevices           []ZigbeeDeviceEvent       `json:"zigbeeDevices"`
	Logs                    []LogEntry                `json:"logs"`
}

type DbTableSummary struct {
	Name     string `json:"name"`
	RowCount int    `json:"rowCount"`
}

type DbInspection struct {
	DBPath      string           `json:"dbPath"`
	SizeBytes   int64            `json:"sizeBytes"`
	Tables      []DbTableSummary `json:"tables"`
	ActiveTable string           `json:"activeTable"`
	Rows        []map[string]any `json:"rows"`
}

type ConsoleResult struct {
	Command   string `json:"command"`
	Output    string `json:"output"`
	ExitCode  int    `json:"exitCode"`
	Timestamp string `json:"timestamp"`
	TraceID   string `json:"traceId"`
}
