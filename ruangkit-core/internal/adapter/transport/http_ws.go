package transport

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/usecase"
)

type Server struct {
	authToken string
	core      *usecase.CoreService
}

func NewServer(authToken string, core *usecase.CoreService) *Server {
	return &Server{
		authToken: strings.TrimSpace(authToken),
		core:      core,
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.handleRootMeta)
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /openapi.json", s.handleOpenAPI)
	mux.HandleFunc("GET /api/v1/state", s.withAuth(s.handleGetState))
	mux.HandleFunc("GET /api/v1/logs", s.withAuth(s.handleGetLogs))
	mux.HandleFunc("GET /api/v1/admin/db", s.withAuth(s.handleAdminDB))
	mux.HandleFunc("POST /api/v1/admin/console", s.withAuth(s.withJSON(s.handleAdminConsole)))

	// Local MQTT endpoints (Internal Core Broker)
	mux.HandleFunc("POST /api/v1/mqtt/configure", s.withAuth(s.withJSON(s.handleMqttConfigure)))
	mux.HandleFunc("POST /api/v1/mqtt/publish", s.withAuth(s.withJSON(s.handleMqttPublish)))

	// Cloud MQTT Uplink endpoints (RuangKit Cloud <-> RuangKitCore Broker)
	mux.HandleFunc("POST /api/v1/cloud-mqtt/configure", s.withAuth(s.withJSON(s.handleCloudMqttConfigure)))

	// Tuya Cloud endpoints
	mux.HandleFunc("POST /api/v1/tuya/cloud/configure", s.withAuth(s.withJSON(s.handleTuyaCloudConfigure)))
	mux.HandleFunc("POST /api/v1/tuya/cloud/sync", s.withAuth(s.withJSON(s.handleTuyaCloudSync)))
	mux.HandleFunc("POST /api/v1/tuya/cloud/command", s.withAuth(s.withJSON(s.handleTuyaCloudCommand)))

	// Tuya Local endpoints
	mux.HandleFunc("POST /api/v1/tuya/discover", s.withAuth(s.withJSON(s.handleTuyaDiscover)))
	mux.HandleFunc("POST /api/v1/tuya/connect", s.withAuth(s.withJSON(s.handleTuyaConnect)))
	mux.HandleFunc("POST /api/v1/tuya/dps", s.withAuth(s.withJSON(s.handleTuyaDps)))
	mux.HandleFunc("DELETE /api/v1/tuya/devices/{id}", s.withAuth(s.handleTuyaDisconnect))

	// Zigbee endpoints
	mux.HandleFunc("POST /api/v1/zigbee/configure", s.withAuth(s.withJSON(s.handleZigbeeConfigure)))
	mux.HandleFunc("POST /api/v1/zigbee/permit-join", s.withAuth(s.withJSON(s.handleZigbeePermitJoin)))
	mux.HandleFunc("POST /api/v1/zigbee/command", s.withAuth(s.withJSON(s.handleZigbeeCommand)))

	return s.traceMiddleware(mux)
}

func (s *Server) traceMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tp := r.Header.Get("traceparent")
		if !domain.IsValidTraceparent(tp) {
			tp = domain.CreateTraceparent()
		}
		r.Header.Set("traceparent", tp)
		w.Header().Set("traceparent", tp)
		next.ServeHTTP(w, r)
	})
}

func (s *Server) checkBearer(r *http.Request) bool {
	if s.authToken == "" {
		return false
	}
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return false
	}
	token := strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
	if len(token) != len(s.authToken) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.authToken)) == 1
}

func (s *Server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.checkBearer(r) {
			s.writeProblem(w, r, http.StatusUnauthorized, "Unauthorized", "Valid Bearer CORE_AUTH_TOKEN required.", "unauthorized", nil)
			return
		}
		next(w, r)
	}
}

func (s *Server) withJSON(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ct := strings.ToLower(r.Header.Get("Content-Type"))
		if !strings.Contains(ct, "application/json") {
			s.writeProblem(w, r, http.StatusUnsupportedMediaType, "Unsupported Media Type", "Content-Type: application/json required.", "unsupported-media-type", nil)
			return
		}
		next(w, r)
	}
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (s *Server) writeProblem(w http.ResponseWriter, r *http.Request, status int, title, detail, slug string, fieldErrors map[string]string) {
	tp := r.Header.Get("traceparent")
	if status >= 500 {
		s.core.Emit(domain.LogError, domain.ModHTTP, detail, r.URL.Path, tp)
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(domain.NewProblem(status, title, detail, slug, r.URL.Path, tp, fieldErrors))
}

func (s *Server) handleRootMeta(w http.ResponseWriter, r *http.Request) {
	snap := s.core.Snapshot()
	s.writeJSON(w, http.StatusOK, map[string]any{
		"service":   "ruangkit-core",
		"mode":      "headless",
		"version":   snap.Version,
		"coreKey":   snap.CoreKey,
		"coreName":  snap.CoreName,
		"uptimeSec": snap.UptimeSec,
		"cli":       "ruangkit-core tui",
		"openapi":   "/openapi.json",
		"endpoints": []string{
			"GET /health",
			"GET /openapi.json",
			"GET /api/v1/state",
			"GET /api/v1/logs",
			"GET /api/v1/admin/db",
			"POST /api/v1/admin/console",
			"POST /api/v1/cloud-mqtt/configure",
			"POST /api/v1/mqtt/configure",
			"POST /api/v1/mqtt/publish",
			"POST /api/v1/tuya/cloud/configure",
			"POST /api/v1/tuya/cloud/sync",
			"POST /api/v1/tuya/cloud/command",
			"POST /api/v1/tuya/discover",
			"POST /api/v1/tuya/connect",
			"POST /api/v1/tuya/dps",
			"DELETE /api/v1/tuya/devices/{id}",
			"POST /api/v1/zigbee/configure",
			"POST /api/v1/zigbee/permit-join",
			"POST /api/v1/zigbee/command",
		},
	})
}

func (s *Server) handleOpenAPI(w http.ResponseWriter, r *http.Request) {
	s.writeJSON(w, http.StatusOK, BuildOpenAPISpec())
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	snap := s.core.Snapshot()
	s.writeJSON(w, http.StatusOK, map[string]any{
		"status":          "ok",
		"service":         "ruangkit-core",
		"version":         snap.Version,
		"coreKey":         snap.CoreKey,
		"uptimeSec":       snap.UptimeSec,
		"openapi":         "/openapi.json",
		"mqtt":            snap.MqttStatus.Status,
		"cloudMqtt":       snap.CloudMqttStatus.Status,
		"tuyaCloud":       snap.TuyaCloudStatus.CloudStatus,
		"tuyaLocalOnline": snap.TuyaLocalOnline,
		"zigbeeOnline":    snap.ZigbeeOnline,
		"timestamp":       domain.NowISO(),
	})
}

func (s *Server) handleGetState(w http.ResponseWriter, r *http.Request) {
	s.writeJSON(w, http.StatusOK, s.core.Snapshot())
}

func (s *Server) handleGetLogs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	module := q.Get("module")
	level := q.Get("level")
	limit, _ := strconv.Atoi(q.Get("limit"))
	s.writeJSON(w, http.StatusOK, map[string]any{
		"logs": s.core.QueryLogs(module, level, limit),
	})
}

func (s *Server) handleAdminDB(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	table := q.Get("table")
	limit, _ := strconv.Atoi(q.Get("limit"))
	insp, err := s.core.InspectDatabase(table, limit)
	if err != nil {
		s.writeProblem(w, r, http.StatusInternalServerError, "DB Error", err.Error(), "db-error", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, insp)
}

func (s *Server) handleAdminConsole(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		Command string `json:"command"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.Command) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Command required.", "validation", map[string]string{
			"command": "Command required.",
		})
		return
	}
	res := s.core.ExecuteConsole(r.Context(), body.Command, tp)
	s.writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMqttConfigure(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		BrokerURL string `json:"brokerUrl"`
		Username  string `json:"username"`
		Password  string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.BrokerURL) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Broker URL required.", "validation", map[string]string{
			"brokerUrl": "Broker URL required.",
		})
		return
	}
	if err := s.core.ConfigureMQTT(body.BrokerURL, body.Username, body.Password, tp); err != nil {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", err.Error(), "validation", map[string]string{
			"brokerUrl": err.Error(),
		})
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mqttStatus": s.core.Snapshot().MqttStatus})
}

func (s *Server) handleCloudMqttConfigure(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		BrokerURL  string `json:"brokerUrl"`
		Username   string `json:"username"`
		Password   string `json:"password"`
		CoreKey    string `json:"coreKey"`
		CoalesceMs int    `json:"coalesceMs"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.BrokerURL) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Cloud Broker URL required.", "validation", map[string]string{
			"brokerUrl": "Broker URL required.",
		})
		return
	}
	if err := s.core.ConfigureCloudMQTT(body.BrokerURL, body.Username, body.Password, body.CoreKey, body.CoalesceMs, tp); err != nil {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", err.Error(), "validation", map[string]string{
			"brokerUrl": err.Error(),
		})
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "cloudMqttStatus": s.core.Snapshot().CloudMqttStatus})
}

func (s *Server) handleMqttPublish(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		Topic   string         `json:"topic"`
		Payload map[string]any `json:"payload"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.Topic) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "MQTT topic required.", "validation", map[string]string{
			"topic": "Topic required.",
		})
		return
	}
	if err := s.core.PublishMQTT(r.Context(), body.Topic, body.Payload, tp); err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "MQTT Error", err.Error(), "mqtt-publish-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTuyaCloudConfigure(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		Region       string `json:"region"`
		ClientID     string `json:"clientId"`
		ClientSecret string `json:"clientSecret"`
		UID          string `json:"uid"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	fields := map[string]string{}
	if strings.TrimSpace(body.ClientID) == "" {
		fields["clientId"] = "Access ID required."
	}
	if strings.TrimSpace(body.ClientSecret) == "" {
		fields["clientSecret"] = "Access Secret required."
	}
	if len(fields) > 0 {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Invalid Tuya credentials.", "validation", fields)
		return
	}

	devs, err := s.core.ConfigureTuyaCloud(r.Context(), body.Region, body.ClientID, body.ClientSecret, body.UID, tp)
	if err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Tuya Cloud Error", err.Error(), "tuya-cloud-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"devices": devs})
}

func (s *Server) handleTuyaCloudSync(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	devs, err := s.core.SyncTuyaCloud(r.Context(), tp)
	if err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Tuya Sync Error", err.Error(), "tuya-sync-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"devices": devs})
}

func (s *Server) handleTuyaCloudCommand(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		DeviceID string                       `json:"deviceId"`
		Commands []domain.TuyaCloudStatusItem `json:"commands"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.DeviceID) == "" || len(body.Commands) == 0 {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "deviceId and commands required.", "validation", nil)
		return
	}
	if err := s.core.SendTuyaCloudCommands(r.Context(), body.DeviceID, body.Commands, tp); err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Tuya Command Error", err.Error(), "tuya-command-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTuyaDiscover(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		TimeoutSec int `json:"timeoutSec"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if body.TimeoutSec <= 0 {
		if qSec, err := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("timeoutSec"))); err == nil && qSec > 0 {
			body.TimeoutSec = qSec
		}
	}
	devices, err := s.core.DiscoverTuyaLANWithTimeout(r.Context(), body.TimeoutSec, tp)
	if err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Discovery Failed", err.Error(), "tuya-discover-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"devices": devices})
}

func (s *Server) handleTuyaConnect(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var req domain.TuyaLocalConnectRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&req); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	fields := map[string]string{}
	if strings.TrimSpace(req.DeviceID) == "" {
		fields["deviceId"] = "Device ID required."
	}
	if req.LocalKey != "" && len(req.LocalKey) != 16 {
		fields["localKey"] = "Local Key must be 16 characters."
	}
	if len(fields) > 0 {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Check Tuya Local fields.", "validation", fields)
		return
	}

	dps, err := s.core.ConnectTuyaLocal(r.Context(), req, tp)
	if err != nil {
		s.writeProblem(w, r, http.StatusConflict, "Tuya Connect Failed", err.Error(), "tuya-connect-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"dps": dps})
}

func (s *Server) handleTuyaDps(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		DeviceID string `json:"deviceId"`
		DpIndex  int    `json:"dpIndex"`
		Value    any    `json:"value"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if body.DeviceID == "" || body.DpIndex <= 0 {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Error", "deviceId and dpIndex required.", "validation", nil)
		return
	}
	if err := s.core.SetTuyaLocalDps(r.Context(), body.DeviceID, body.DpIndex, body.Value, tp); err != nil {
		s.writeProblem(w, r, http.StatusConflict, "Tuya Device Offline", err.Error(), "tuya-dps-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTuyaDisconnect(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Error", "Device id required.", "validation", nil)
		return
	}
	s.core.DisconnectTuyaLocal(id, r.Header.Get("traceparent"))
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleZigbeeConfigure(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		BrokerURL string `json:"brokerUrl"`
		Username  string `json:"username"`
		Password  string `json:"password"`
		BaseTopic string `json:"baseTopic"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.BrokerURL) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Zigbee broker URL required.", "validation", map[string]string{
			"brokerUrl": "Broker URL required.",
		})
		return
	}
	if err := s.core.ConfigureZigbee(body.BrokerURL, body.Username, body.Password, body.BaseTopic, tp); err != nil {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", err.Error(), "validation", map[string]string{
			"brokerUrl": err.Error(),
		})
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleZigbeePermitJoin(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		Seconds int `json:"seconds"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&body)
	if body.Seconds <= 0 {
		body.Seconds = 60
	}
	if err := s.core.PermitZigbeeJoin(r.Context(), body.Seconds, tp); err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Zigbee Failed", err.Error(), "zigbee-permit-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "seconds": body.Seconds})
}

func (s *Server) handleZigbeeCommand(w http.ResponseWriter, r *http.Request) {
	tp := r.Header.Get("traceparent")
	var body struct {
		Device  string         `json:"device"`
		Payload map[string]any `json:"payload"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&body); err != nil {
		s.writeProblem(w, r, http.StatusBadRequest, "Invalid JSON", "Valid JSON request required.", "invalid-json", nil)
		return
	}
	if strings.TrimSpace(body.Device) == "" {
		s.writeProblem(w, r, http.StatusUnprocessableEntity, "Validation Failed", "Target device required.", "validation", map[string]string{
			"device": "Device required.",
		})
		return
	}
	if err := s.core.SendZigbeeCommand(r.Context(), body.Device, body.Payload, tp); err != nil {
		s.writeProblem(w, r, http.StatusBadGateway, "Zigbee Command Failed", err.Error(), "zigbee-command-failed", nil)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
