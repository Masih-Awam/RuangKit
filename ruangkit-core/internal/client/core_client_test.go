package client

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	sqlitestore "github.com/ruangkit/core/internal/adapter/sqlite"
	"github.com/ruangkit/core/internal/adapter/transport"
	"github.com/ruangkit/core/internal/usecase"
)

func TestCoreClientAgainstLiveHandler(t *testing.T) {
	store, err := sqlitestore.NewStore(":memory:")
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	defer func() { _ = store.Close() }()

	core := usecase.NewCoreService(store)
	srv := httptest.NewServer(transport.NewServer("tok-live-123", core).Handler())
	defer srv.Close()

	c := New(srv.URL, "tok-live-123")
	ctx := context.Background()

	health, err := c.Health(ctx)
	if err != nil {
		t.Fatalf("Health failed: %v", err)
	}
	if health["status"] != "ok" {
		t.Fatalf("unexpected health status: %v", health)
	}

	snap, err := c.State(ctx)
	if err != nil {
		t.Fatalf("State failed: %v", err)
	}
	if snap.CoreName == "" {
		t.Fatalf("expected coreName in snapshot")
	}

	res, err := c.RunConsole(ctx, "db tables")
	if err != nil {
		t.Fatalf("RunConsole failed: %v", err)
	}
	if !strings.Contains(res.Output, "core_logs") {
		t.Fatalf("expected core_logs in db tables output, got: %s", res.Output)
	}

	// Verify RFC 9457 error propagation for bad token
	bad := New(srv.URL, "wrong-token")
	if _, err := bad.State(ctx); err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("expected 401 error for wrong token, got: %v", err)
	}
}
