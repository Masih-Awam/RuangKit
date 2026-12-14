package sqlite

import (
	"path/filepath"
	"testing"

	"github.com/ruangkit/core/internal/domain"
)

func TestStorePersistenceAcrossReopen(t *testing.T) {
	tmpDir := t.TempDir()
	dbFile := filepath.Join(tmpDir, "core-test.db")
	// Traversal & non-SQLite filenames must still be blocked
	if got := ResolveSafeDBPath("../../etc/passwd"); filepath.Base(got) != "ruangkit-core.db" {
		t.Fatalf("expected path traversal blocked, got %s", got)
	}
	if got := ResolveSafeDBPath("/tmp/not-a-db.txt"); filepath.Base(got) != "ruangkit-core.db" {
		t.Fatalf("expected non-db extension blocked, got %s", got)
	}
	if got := ResolveSafeDBPath(dbFile); got != filepath.Clean(dbFile) {
		t.Fatalf("expected persistent absolute DB path %s, got %s", dbFile, got)
	}

	diskStore, err := NewStore(dbFile)
	if err != nil {
		t.Fatalf("NewStore(diskFile) failed: %v", err)
	}
	if err := diskStore.SaveMqttConfig(domain.MqttConfigRecord{BrokerURL: "mqtt://127.0.0.1:1883"}); err != nil {
		t.Fatalf("disk SaveMqttConfig failed: %v", err)
	}
	_ = diskStore.Close()

	reopened, err := NewStore(dbFile)
	if err != nil {
		t.Fatalf("reopen NewStore(diskFile) failed: %v", err)
	}
	reloadedCfg, err := reopened.GetMqttConfig()
	if err != nil || reloadedCfg == nil || reloadedCfg.BrokerURL != "mqtt://127.0.0.1:1883" {
		t.Fatalf("expected persisted config after reopen, got %+v err=%v", reloadedCfg, err)
	}
	_ = reopened.Close()

	store, err := NewStore(":memory:")
	if err != nil {
		t.Fatalf("NewStore(:memory:) failed: %v", err)
	}
	defer func() { _ = store.Close() }()

	if err := store.SaveMqttConfig(domain.MqttConfigRecord{
		BrokerURL: "mqtt://mosquitto:1883",
		Username:  "local",
		Password:  "secret",
	}); err != nil {
		t.Fatalf("SaveMqttConfig failed: %v", err)
	}
	mqttCfg, err := store.GetMqttConfig()
	if err != nil || mqttCfg == nil || mqttCfg.BrokerURL != "mqtt://mosquitto:1883" {
		t.Fatalf("unexpected mqttCfg: %+v err=%v", mqttCfg, err)
	}

	if err := store.SaveCloudMqttConfig(domain.CloudMqttConfigRecord{
		BrokerURL:  "mqtts://broker.devoutsys.com:8883",
		Username:   "sensio",
		Password:   "cloud-secret",
		CoreKey:    "core-test01",
		CoalesceMs: 120,
	}); err != nil {
		t.Fatalf("SaveCloudMqttConfig failed: %v", err)
	}
	cloudCfg, err := store.GetCloudMqttConfig()
	if err != nil || cloudCfg == nil || cloudCfg.CoreKey != "core-test01" {
		t.Fatalf("unexpected cloudCfg: %+v err=%v", cloudCfg, err)
	}

	if err := store.SaveTuyaCloudConfig(domain.TuyaCloudConfigRecord{
		Region:       "sg",
		ClientID:     "cid123",
		ClientSecret: "sec123",
		UID:          "uid123",
	}); err != nil {
		t.Fatalf("SaveTuyaCloudConfig failed: %v", err)
	}
	tcCfg, err := store.GetTuyaCloudConfig()
	if err != nil || tcCfg == nil || tcCfg.ClientID != "cid123" {
		t.Fatalf("unexpected tuyaCloudCfg: %+v err=%v", tcCfg, err)
	}

	if err := store.SaveTuyaCloudDevices(
		[]domain.TuyaCloudDeviceSnapshot{{ID: "dev1", Name: "Lamp", Category: "dj", Online: true, HasLocalKey: true}},
		map[string]string{"dev1": "0123456789abcdef"},
	); err != nil {
		t.Fatalf("SaveTuyaCloudDevices failed: %v", err)
	}
	tcDevs, keys, err := store.LoadTuyaCloudDevices()
	if err != nil || len(tcDevs) != 1 || keys["dev1"] != "0123456789abcdef" {
		t.Fatalf("unexpected cloud devices: %+v keys=%+v err=%v", tcDevs, keys, err)
	}

	if err := store.UpsertTuyaLocalDevice(domain.TuyaLocalDeviceRecord{
		DeviceID: "bf001",
		LocalKey: "0123456789abcdef",
		IP:       "192.168.1.50",
		Version:  "3.4",
		Name:     "Desk Plug",
		DpIndex:  1,
		DPS:      map[string]any{"1": true},
		Online:   true,
	}); err != nil {
		t.Fatalf("UpsertTuyaLocalDevice failed: %v", err)
	}
	_ = store.UpdateTuyaLocalState("bf001", map[string]any{"1": false}, false)
	locals, err := store.ListTuyaLocalDevices()
	if err != nil || len(locals) != 1 || locals[0].Online || locals[0].DPS["1"] != false {
		t.Fatalf("unexpected local devices: %+v err=%v", locals, err)
	}
	if err := store.DeleteTuyaLocalDevice("bf001"); err != nil {
		t.Fatalf("DeleteTuyaLocalDevice failed: %v", err)
	}

	if err := store.UpsertZigbeeDevice(domain.ZigbeeDeviceEvent{
		IEEEAddress:  "0x00158d0001",
		FriendlyName: "hall_motion",
		Online:       true,
		Metrics:      map[string]any{"occupancy": true},
	}); err != nil {
		t.Fatalf("UpsertZigbeeDevice failed: %v", err)
	}
	zbs, err := store.ListZigbeeDevices()
	if err != nil || len(zbs) != 1 || zbs[0].FriendlyName != "hall_motion" {
		t.Fatalf("unexpected zigbee devices: %+v err=%v", zbs, err)
	}

	tp := domain.CreateTraceparent()
	_ = store.AppendLog(domain.LogEntry{
		ID:          "l1",
		Timestamp:   domain.NowISO(),
		Level:       domain.LogInfo,
		Module:      domain.ModSystem,
		Message:     "booted",
		Traceparent: tp,
	})
	logs, err := store.QueryLogs("system", "info", 10)
	if err != nil || len(logs) != 1 || logs[0].Traceparent != tp {
		t.Fatalf("unexpected logs: %+v err=%v", logs, err)
	}
}
