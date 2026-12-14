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
