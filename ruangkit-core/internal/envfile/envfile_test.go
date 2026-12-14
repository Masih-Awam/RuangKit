package envfile

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadSaveValidateAndInjectionGuard(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")

	doc, err := Load(envPath)
	if err != nil {
		t.Fatalf("Load non-existent failed: %v", err)
	}
	if doc.Exists {
		t.Fatalf("expected Exists=false before save")
	}

	if err := doc.Set("CORE_PORT", "9090"); err != nil {
		t.Fatalf("valid port rejected: %v", err)
	}
	if err := doc.Set("CORE_NAME", "Living Room Core #1"); err != nil {
		t.Fatalf("valid name rejected: %v", err)
	}
	if err := doc.Set("CORE_AUTH_TOKEN", "rkc_test_secret_123456"); err != nil {
		t.Fatalf("valid token rejected: %v", err)
	}
	if err := doc.Set("CLOUD_MQTT_CORE_KEY", "core-living-01"); err != nil {
		t.Fatalf("valid core key rejected: %v", err)
	}

	// Reject newline injection
	if err := doc.Set("CORE_NAME", "bad\nCORE_PORT=9999"); err == nil {
		t.Fatalf("expected newline injection error")
	}
	// Reject invalid port
	if err := doc.Set("CORE_PORT", "70000"); err == nil {
		t.Fatalf("expected port range error")
	}
	// Reject invalid broker URL
	if err := doc.Set("CLOUD_MQTT_URL", "http://example.com"); err == nil {
		t.Fatalf("expected unsupported MQTT scheme error")
	}

	if err := doc.Save(); err != nil {
		t.Fatalf("Save failed: %v", err)
	}

	info, err := os.Stat(envPath)
	if err != nil {
		t.Fatalf("Stat failed: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("expected 0600 permissions, got %o", perm)
	}

	reloaded, err := Load(envPath)
	if err != nil {
		t.Fatalf("Reload failed: %v", err)
	}
	if !reloaded.Exists {
		t.Fatalf("expected Exists=true after save")
	}
	if reloaded.Get("CORE_PORT") != "9090" {
		t.Fatalf("expected CORE_PORT=9090, got %q", reloaded.Get("CORE_PORT"))
	}
	if reloaded.Get("CORE_NAME") != "Living Room Core #1" {
		t.Fatalf("expected quoted CORE_NAME roundtrip, got %q", reloaded.Get("CORE_NAME"))
	}
	if reloaded.Get("CORE_AUTH_TOKEN") != "rkc_test_secret_123456" {
		t.Fatalf("token roundtrip mismatch")
	}
}

func TestRunCLISubcommandsAndMasking(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")

	var out, errBuf bytes.Buffer
	code := RunCLI([]string{"init", "--env", envPath}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("env init failed (%d): %s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "Initialized") {
		t.Fatalf("unexpected init output: %s", out.String())
	}

	out.Reset()
	code = RunCLI([]string{"set", "--env", envPath, "CORE_PORT=8123", "TUYA_REGION=sg"}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("env set failed (%d): %s", code, errBuf.String())
	}

	out.Reset()
	code = RunCLI([]string{"list", "--env", envPath}, &out, &errBuf)
	if code != 0 {
		t.Fatalf("env list failed (%d): %s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "8123") || !strings.Contains(out.String(), "••••••") {
		t.Fatalf("expected masked secret and updated port in list output:\n%s", out.String())
	}
}
