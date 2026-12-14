package tuyacloud

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSyncDevicesWithoutUIDUsesAssociatedUsersAndPreservesEmptyUID(t *testing.T) {
	var seenPaths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")

		switch {
		case r.URL.Path == "/v1.0/token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": map[string]any{
					"access_token": "tok-123",
					"expire_time":  7200,
					"uid":          "bay1763994417681JT46",
				},
			})
		case r.URL.Path == "/v1.0/iot-01/associated-users/devices" && r.URL.Query().Get("last_row_key") == "":
			if r.URL.Query().Get("size") != "20" {
				t.Fatalf("expected size=20, got %s", r.URL.Query().Get("size"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": map[string]any{
					"has_more":     true,
					"last_row_key": "cursor-1",
					"total":        2,
					"devices": []map[string]any{
						{
							"id":           "bf111",
							"name":         "Smart Plug",
							"category":     "cz",
							"product_name": "WiFi Socket 16A",
							"online":       true,
							"ip":           "192.168.1.50",
							"local_key":    "0123456789abcdef",
						},
					},
				},
			})
		case r.URL.Path == "/v1.0/iot-01/associated-users/devices" && r.URL.Query().Get("last_row_key") == "cursor-1":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": map[string]any{
					"has_more": false,
					"devices": []map[string]any{
						{
							"id":          "bf222",
							"name":        "Ceiling Lamp",
							"category":    "dj",
							"productName": "Smart RGB Bulb",
							"online":      false,
							"local_key":   "fedcba9876543210",
							"status": []map[string]any{
								{"code": "switch_led", "value": false},
							},
						},
					},
				},
			})
		case r.URL.Path == "/v1.0/iot-03/devices/bf111/status":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": []map[string]any{
					{"code": "switch_1", "value": true},
				},
			})
		default:
			t.Fatalf("unexpected path requested: %s", r.URL.RequestURI())
		}
	}))
	defer srv.Close()

	d := NewDriver(Config{
		Region: "sg",
	}, nil)
	d.httpClient = srv.Client()
	// Override region endpoint cleanly for httptest
	origSG := regionEndpoints["sg"]
	regionEndpoints["sg"] = srv.URL
	defer func() { regionEndpoints["sg"] = origSG }()

	if err := d.Configure("sg", "cid", "csec", "", "00-00000000000000000000000000000001-0000000000000001-01"); err != nil {
		t.Fatalf("Configure failed: %v", err)
	}
	if d.cfg.UID != "" {
		t.Fatalf("expected cfg.UID to remain empty after token call, got %q", d.cfg.UID)
	}

	devs, err := d.SyncDevices(context.Background(), "00-00000000000000000000000000000001-0000000000000001-01")
	if err != nil {
		t.Fatalf("SyncDevices failed: %v", err)
	}
	if len(devs) != 2 {
		t.Fatalf("expected 2 synced devices, got %d", len(devs))
	}
	if devs[0].ProductName != "WiFi Socket 16A" || !devs[0].HasLocalKey || len(devs[0].Status) != 1 {
		t.Fatalf("unexpected first device: %+v", devs[0])
	}
	if devs[1].ProductName != "Smart RGB Bulb" || !devs[1].HasLocalKey {
		t.Fatalf("unexpected second device: %+v", devs[1])
	}
	for _, p := range seenPaths {
		if strings.Contains(p, "/v1.0/users/") {
			t.Fatalf("must not query /v1.0/users/ with developer UID, saw %s", p)
		}
	}
}

func TestSyncDevicesFallbackPageSize20AndExplicitUID(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/v1.0/token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result":  map[string]any{"access_token": "tok", "expire_time": 7200, "uid": "dev-admin"},
			})
		case r.URL.Path == "/v1.0/iot-01/associated-users/devices":
			_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "msg": "not authorized"})
		case r.URL.Path == "/v2.0/cloud/thing/device":
			if r.URL.Query().Get("page_size") != "20" {
				t.Fatalf("expected fallback page_size=20, got %s", r.URL.Query().Get("page_size"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": map[string]any{
					"list": []map[string]any{
						{"id": "v2-1", "name": "Fallback Switch", "product_name": "Mini Relay"},
					},
				},
			})
		case r.URL.Path == "/v1.0/users/app-user-1/devices":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"result": []map[string]any{
					{"id": "u-1", "name": "User Lamp", "product_name": "Lamp"},
				},
			})
		case strings.HasPrefix(r.URL.Path, "/v1.0/iot-03/devices/"):
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "result": []any{}})
		}
	}))
	defer srv.Close()

	origSG := regionEndpoints["sg"]
	regionEndpoints["sg"] = srv.URL
	defer func() { regionEndpoints["sg"] = origSG }()

	d := NewDriver(Config{Region: "sg"}, nil)
	d.httpClient = srv.Client()
	_ = d.Configure("sg", "cid", "csec", "", "")

	devs, err := d.SyncDevices(context.Background(), "")
	if err != nil || len(devs) != 1 || devs[0].ID != "v2-1" || devs[0].ProductName != "Mini Relay" {
		t.Fatalf("fallback failed: err=%v devs=%+v", err, devs)
	}

	_ = d.Configure("sg", "cid", "csec", "app-user-1", "")
	uDevs, err := d.SyncDevices(context.Background(), "")
	if err != nil || len(uDevs) != 1 || uDevs[0].ID != "u-1" {
		t.Fatalf("explicit UID failed: err=%v devs=%+v", err, uDevs)
	}
}
