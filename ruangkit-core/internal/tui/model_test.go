package tui

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/ruangkit/core/internal/envfile"
)

func TestTUIEnvEditGenerateAndRender(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	doc, err := envfile.Load(envPath)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}

	st := NewState(doc, "http://127.0.0.1:8080", "")

	// Switch to TabEnv ('2')
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: '2'}, 20)
	if st.ActiveTab != TabEnv {
		t.Fatalf("expected TabEnv, got %v", st.ActiveTab)
	}

	// Move down twice to CORE_AUTH_TOKEN (index 2)
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	if st.EnvFields[st.EnvCursor].Key != "CORE_AUTH_TOKEN" {
		t.Fatalf("expected cursor at CORE_AUTH_TOKEN, got %s", st.EnvFields[st.EnvCursor].Key)
	}

	// Generate token with 'g'
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: 'g'}, 20)
	if !strings.HasPrefix(st.EnvDoc.Get("CORE_AUTH_TOKEN"), "rkc_") {
		t.Fatalf("expected generated rkc_ token, got %q", st.EnvDoc.Get("CORE_AUTH_TOKEN"))
	}
	if !st.EnvDirty {
		t.Fatalf("expected EnvDirty=true after token generation")
	}

	// Save with 's'
	req := st.HandleKey(KeyEvent{Code: KeyRune, Rune: 's'}, 20)
	if req == nil || req.Kind != OpReconnectClient {
		t.Fatalf("expected OpReconnectClient after saving .env, got %+v", req)
	}
	if st.EnvDirty {
		t.Fatalf("expected EnvDirty=false after save")
	}

	// Render check (ensures masked secret and borders without panic)
	out := Render(st, 100, 30)
	if !strings.Contains(out, "RuangKitCore TUI") || !strings.Contains(out, "CORE_AUTH_TOKEN") {
		t.Fatalf("unexpected render output")
	}
	if strings.Contains(out, st.EnvDoc.Get("CORE_AUTH_TOKEN")) {
		t.Fatalf("secret token should be masked by default in render")
	}

	// Parse ANSI arrow sequence
	if parseKeyBytes([]byte("\x1b[A")).Code != KeyUp {
		t.Fatalf("expected KeyUp for ESC[A")
	}
	if parseKeyBytes([]byte{27}).Code != KeyEsc {
		t.Fatalf("expected KeyEsc for single ESC byte")
	}
}

func TestTUIBentoOverviewAndQuickActions(t *testing.T) {
	dir := t.TempDir()
	doc, err := envfile.Load(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}

	st := NewState(doc, "http://127.0.0.1:8080", "rkc_test")

	// Wide 4-column Bento render and compact 2x2 render
	wideOut := Render(st, 120, 34)
	if !strings.Contains(wideOut, "Welcome to RuangKitCore Terminal") || !strings.Contains(wideOut, "Live Telemetry") || !strings.Contains(wideOut, "Device Matrix") {
		t.Fatalf("expected Bento overview content in wide render")
	}
	compactOut := Render(st, 80, 24)
	if !strings.Contains(compactOut, "System & Addons") {
		t.Fatalf("expected all Bento cards in compact render")
	}

	// Arrow Right selects Card 1 (.env Config) and Enter jumps to TabEnv
	st.HandleKey(KeyEvent{Code: KeyRight}, 20)
	if st.OverviewCard != 1 {
		t.Fatalf("expected OverviewCard=1, got %d", st.OverviewCard)
	}
	st.HandleKey(KeyEvent{Code: KeyEnter}, 20)
	if st.ActiveTab != TabEnv {
		t.Fatalf("expected TabEnv after opening Card 1, got %v", st.ActiveTab)
	}

	// '/' opens Quick Actions modal; Down -> Down -> Enter jumps to TabLogs
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: '/'}, 20)
	if !st.QuickOpen {
		t.Fatalf("expected QuickOpen=true")
	}
	qaOut := Render(st, 100, 30)
	if !strings.Contains(qaOut, "Quick Actions") {
		t.Fatalf("expected Quick Actions overlay rendered")
	}
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	st.HandleKey(KeyEvent{Code: KeyEnter}, 20)
	if st.QuickOpen || st.ActiveTab != TabLogs {
		t.Fatalf("expected QuickOpen closed and ActiveTab=TabLogs, got open=%v tab=%v", st.QuickOpen, st.ActiveTab)
	}

	// Overview shortcuts 'x' (Serve) and 'n' (ngrok) and live URL rendering
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: '1'}, 20)
	if req := st.HandleKey(KeyEvent{Code: KeyRune, Rune: 'x'}, 20); req == nil || req.Kind != OpToggleServe {
		t.Fatalf("expected OpToggleServe on 'x', got %+v", req)
	}
	if req := st.HandleKey(KeyEvent{Code: KeyRune, Rune: 'n'}, 20); req == nil || req.Kind != OpToggleNgrok {
		t.Fatalf("expected OpToggleNgrok on 'n', got %+v", req)
	}
	st.ServeRunning = true
	st.NgrokRunning = true
	st.NgrokURL = "https://ruangkit-demo.ngrok-free.app"
	tunnelOut := Render(st, 120, 34)
	if !strings.Contains(tunnelOut, "https://ruangkit-demo.ngrok-free.app") || !strings.Contains(tunnelOut, "SERVING") {
		t.Fatalf("expected active serve and ngrok URL in Overview render")
	}
}
