package transport

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	sqlitestore "github.com/ruangkit/core/internal/adapter/sqlite"
	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/usecase"
)

func TestBearerAuthAndRFCStatuses(t *testing.T) {
	store, err := sqlitestore.NewStore(":memory:")
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	defer func() { _ = store.Close() }()

	_ = store.SaveMqttConfig(domain.MqttConfigRecord{
		BrokerURL: "mqtts://broker.devoutsys.com:8883",
		Username:  "sensio",
		Password:  "super-secret-pass",
	})

	core := usecase.NewCoreService(store)
	srv := NewServer("super-secret-token", core).Handler()

	// 200 OK on root headless service descriptor (no browser UI)
	reqUI := httptest.NewRequest(http.MethodGet, "/", nil)
	recUI := httptest.NewRecorder()
	srv.ServeHTTP(recUI, reqUI)
	if recUI.Code != http.StatusOK {
		t.Fatalf("expected 200 on /, got %d", recUI.Code)
	}
	var rootMeta map[string]any
	if err := json.NewDecoder(recUI.Body).Decode(&rootMeta); err != nil {
		t.Fatalf("expected JSON body on /, got error: %v", err)
	}
	if rootMeta["mode"] != "headless" {
		t.Fatalf("expected mode=headless on /, got %v", rootMeta["mode"])
	}
	if rootMeta["openapi"] != "/openapi.json" {
		t.Fatalf("expected openapi=/openapi.json on /, got %v", rootMeta["openapi"])
	}

	// 200 OK on /openapi.json covering REST & Non-REST endpoints
	reqSpec := httptest.NewRequest(http.MethodGet, "/openapi.json", nil)
	recSpec := httptest.NewRecorder()
	srv.ServeHTTP(recSpec, reqSpec)
	if recSpec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /openapi.json, got %d", recSpec.Code)
	}
	var spec map[string]any
	if err := json.NewDecoder(recSpec.Body).Decode(&spec); err != nil {
		t.Fatalf("expected JSON body on /openapi.json, got error: %v", err)
	}
	if spec["openapi"] != "3.1.0" {
		t.Fatalf("expected openapi 3.1.0, got %v", spec["openapi"])
	}
	specPaths, ok := spec["paths"].(map[string]any)
	if !ok || len(specPaths) < 19 {
		t.Fatalf("expected all Core REST paths in OpenAPI spec, got %d", len(specPaths))
	}
	for _, requiredPath := range []string{"/health", "/openapi.json", "/api/v1/cloud-mqtt/configure", "/api/v1/tuya/devices/{id}"} {
		if _, exists := specPaths[requiredPath]; !exists {
			t.Fatalf("missing OpenAPI path %s", requiredPath)
		}
	}
	if _, ok := spec["webhooks"].(map[string]any); !ok {
		t.Fatalf("expected webhooks section for Cloud MQTT contracts")
	}
	if _, ok := spec["x-non-rest-channels"].(map[string]any); !ok {
		t.Fatalf("expected x-non-rest-channels section for MQTT/Zigbee/Tuya/TUI contracts")
	}

	// 401 without token
	req := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/problem+json" {
		t.Fatalf("expected RFC 9457 problem+json, got %s", ct)
	}

	// 415 Unsupported Media Type when Content-Type != application/json
	req415 := httptest.NewRequest(http.MethodPost, "/api/v1/mqtt/configure", bytes.NewBufferString("brokerUrl=test"))
	req415.Header.Set("Authorization", "Bearer super-secret-token")
	req415.Header.Set("Content-Type", "text/plain")
	rec415 := httptest.NewRecorder()
	srv.ServeHTTP(rec415, req415)
	if rec415.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for text/plain, got %d", rec415.Code)
	}

	// 422 Unprocessable Content on validation error
	req422 := httptest.NewRequest(http.MethodPost, "/api/v1/mqtt/configure", bytes.NewBufferString(`{"brokerUrl":""}`))
	req422.Header.Set("Authorization", "Bearer super-secret-token")
	req422.Header.Set("Content-Type", "application/json")
	rec422 := httptest.NewRecorder()
	srv.ServeHTTP(rec422, req422)
	if rec422.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for empty brokerUrl, got %d", rec422.Code)
	}

	// 200 OK on state
	reqOk := httptest.NewRequest(http.MethodGet, "/api/v1/state", nil)
	reqOk.Header.Set("Authorization", "Bearer super-secret-token")
	recOk := httptest.NewRecorder()
	srv.ServeHTTP(recOk, reqOk)
	if recOk.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid Bearer, got %d", recOk.Code)
	}

	// 200 OK on /api/v1/admin/db with password redacted
	reqDb := httptest.NewRequest(http.MethodGet, "/api/v1/admin/db?table=mqtt_config", nil)
	reqDb.Header.Set("Authorization", "Bearer super-secret-token")
	recDb := httptest.NewRecorder()
	srv.ServeHTTP(recDb, reqDb)
	if recDb.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/v1/admin/db, got %d", recDb.Code)
	}
	var insp domain.DbInspection
	_ = json.NewDecoder(recDb.Body).Decode(&insp)
	if len(insp.Rows) != 1 || insp.Rows[0]["password"] != "[REDACTED]" {
		t.Fatalf("expected redacted password in db inspector, got %+v", insp.Rows)
	}

	// 200 OK on /api/v1/admin/console
	reqCon := httptest.NewRequest(http.MethodPost, "/api/v1/admin/console", bytes.NewBufferString(`{"command":"db tables"}`))
	reqCon.Header.Set("Authorization", "Bearer super-secret-token")
	reqCon.Header.Set("Content-Type", "application/json")
	recCon := httptest.NewRecorder()
	srv.ServeHTTP(recCon, reqCon)
	if recCon.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/v1/admin/console, got %d", recCon.Code)
	}

	// 422 on /api/v1/cloud-mqtt/configure when brokerUrl empty
	reqCloud422 := httptest.NewRequest(http.MethodPost, "/api/v1/cloud-mqtt/configure", bytes.NewBufferString(`{"brokerUrl":""}`))
	reqCloud422.Header.Set("Authorization", "Bearer super-secret-token")
	reqCloud422.Header.Set("Content-Type", "application/json")
	recCloud422 := httptest.NewRecorder()
	srv.ServeHTTP(recCloud422, reqCloud422)
	if recCloud422.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for empty cloud brokerUrl, got %d", recCloud422.Code)
	}
}
