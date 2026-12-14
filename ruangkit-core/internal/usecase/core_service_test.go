package usecase

import (
	"context"
	"testing"
	"time"

	sqlitestore "github.com/ruangkit/core/internal/adapter/sqlite"
	"github.com/ruangkit/core/internal/domain"
)

type stubTuyaDriver struct {
	dpsSet      []string
	dataCbs     []func(domain.TuyaLocalDataEvent)
	lastTimeout time.Duration
}

var _ domain.TuyaLocalDriver = (*stubTuyaDriver)(nil)

func (s *stubTuyaDriver) DiscoverLAN(ctx context.Context) ([]domain.TuyaDiscoveredDevice, error) {
	return s.DiscoverLANWithTimeout(ctx, 0)
}
func (s *stubTuyaDriver) DiscoverLANWithTimeout(_ context.Context, timeout time.Duration) ([]domain.TuyaDiscoveredDevice, error) {
	s.lastTimeout = timeout
	return []domain.TuyaDiscoveredDevice{{ID: "bf001", IP: "192.168.1.40", Version: "3.3"}}, nil
}
func (s *stubTuyaDriver) ConnectDevice(context.Context, domain.TuyaLocalConnectRequest, string) (map[string]any, error) {
	return map[string]any{"1": true}, nil
}
func (s *stubTuyaDriver) DisconnectDevice(string) {}
func (s *stubTuyaDriver) SetDps(_ context.Context, id string, _ int, _ any, _ string) error {
	s.dpsSet = append(s.dpsSet, id)
	return nil
}
func (s *stubTuyaDriver) RestoreDevices([]domain.TuyaLocalDeviceRecord) {}
func (s *stubTuyaDriver) GetSnapshots() []domain.TuyaLocalDeviceSnapshot {
	return []domain.TuyaLocalDeviceSnapshot{{
		DeviceID: "bf001",
		IP:       "192.168.1.40",
		Version:  "3.3",
		DpIndex:  1,
		Online:   true,
		DPS:      map[string]any{"1": true},
	}}
}
func (s *stubTuyaDriver) OnlineCount() int { return 1 }
func (s *stubTuyaDriver) OnData(cb func(domain.TuyaLocalDataEvent)) {
	s.dataCbs = append(s.dataCbs, cb)
}
func (s *stubTuyaDriver) OnConnection(func(string, bool)) {}
func (s *stubTuyaDriver) Close()                          {}

type stubCloudMqttDriver struct {
	enqueued []domain.TelemetryBatchItem
	acks     []domain.CloudCommandAck
	cmdCb    func(domain.CloudCommandMessage)
}

func (s *stubCloudMqttDriver) Configure(string, string, string, string, int, string) error {
	return nil
}
func (s *stubCloudMqttDriver) EnqueueTelemetry(_ string, item domain.TelemetryBatchItem) {
	s.enqueued = append(s.enqueued, item)
}
func (s *stubCloudMqttDriver) PublishState(context.Context, bool, *domain.CoreSnapshot) error {
	return nil
}
func (s *stubCloudMqttDriver) PublishAck(_ context.Context, ack domain.CloudCommandAck) error {
	s.acks = append(s.acks, ack)
	return nil
}
func (s *stubCloudMqttDriver) GetStatus() domain.CloudMqttStatus {
	return domain.CloudMqttStatus{Status: "connected", CoreKey: "core-abc123", CoalesceMs: 120}
}
func (s *stubCloudMqttDriver) OnCommand(cb func(domain.CloudCommandMessage)) {
	s.cmdCb = cb
}
func (s *stubCloudMqttDriver) OnStatus(func(domain.CloudMqttStatus)) {}
func (s *stubCloudMqttDriver) Close()                                {}

func TestCoreServiceLogsAndCommandsWithSqlite(t *testing.T) {
	store, err := sqlitestore.NewStore(":memory:")
	if err != nil {
		t.Fatalf("NewStore(:memory:) failed: %v", err)
	}
	defer func() { _ = store.Close() }()

	core := NewCoreService(store)
	stubTuya := &stubTuyaDriver{}
	stubCloud := &stubCloudMqttDriver{}
	core.AttachAllDrivers(nil, stubCloud, nil, stubTuya, nil)

	tp := domain.CreateTraceparent()
	if _, err := core.ConnectTuyaLocal(context.Background(), domain.TuyaLocalConnectRequest{
		DeviceID: "bf001",
		LocalKey: "0123456789abcdef",
		IP:       "192.168.1.40",
		Version:  "3.3",
		Name:     "Desk Switch",
		DpIndex:  1,
	}, tp); err != nil {
		t.Fatalf("ConnectTuyaLocal failed: %v", err)
	}

	if err := core.SetTuyaLocalDps(context.Background(), "bf001", 1, true, tp); err != nil {
		t.Fatalf("SetTuyaLocalDps failed: %v", err)
	}
	if len(stubTuya.dpsSet) != 1 || stubTuya.dpsSet[0] != "bf001" {
		t.Fatalf("expected command forwarded to driver")
	}

	// Verify Tuya local event bridges cleanly to Cloud MQTT uplink queue
	if len(stubTuya.dataCbs) > 0 {
		stubTuya.dataCbs[0](domain.TuyaLocalDataEvent{
			DeviceID:      "bf001",
			DPS:           map[string]any{"1": false},
			Online:        true,
			ReceivedAtIso: domain.NowISO(),
		})
	}
	if len(stubCloud.enqueued) != 1 || stubCloud.enqueued[0].Kind != "tuya_local" {
		t.Fatalf("expected telemetry forwarded to Cloud MQTT driver, got %+v", stubCloud.enqueued)
	}

	// Verify persistence in SQLite store
	locals, err := store.ListTuyaLocalDevices()
	if err != nil || len(locals) != 1 || locals[0].DeviceID != "bf001" {
		t.Fatalf("expected persisted tuya local device in SQLite, got %+v err=%v", locals, err)
	}

	// Verify DiscoverTuyaLANWithTimeout propagates timeout to TuyaLocalDriver
	found, err := core.DiscoverTuyaLANWithTimeout(context.Background(), 12, tp)
	if err != nil || len(found) != 1 || stubTuya.lastTimeout != 12*time.Second {
		t.Fatalf("DiscoverTuyaLANWithTimeout failed: found=%+v timeout=%v err=%v", found, stubTuya.lastTimeout, err)
	}

	// Simulated restart reading from same SQLite store
	restarted := NewCoreService(store)
	logs := restarted.QueryLogs("tuya-local", "info", 10)
	if len(logs) == 0 || logs[0].Traceparent != tp {
		t.Fatalf("expected persisted traced log entry after restart, got %+v", logs)
	}
}
