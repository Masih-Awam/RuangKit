package tui

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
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
	if !strings.Contains(stripAnsiTest(wideOut), ".======.") || !strings.Contains(stripAnsiTest(wideOut), "oooooo") {
		t.Fatalf("expected Neofetch-style ASCII graphics in Overview render")
	}
	compactOut := Render(st, 80, 24)
	if !strings.Contains(compactOut, "Serve & ngrok") {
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
	if strings.Contains(tunnelOut, "1:Overview") {
		t.Fatalf("expected redundant top tab ribbon to be removed")
	}

	// Entering sub-view shows Back to Overview breadcrumb, and Esc returns to Overview
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: '3'}, 20)
	if st.ActiveTab != TabLogs {
		t.Fatalf("expected TabLogs on '3', got %v", st.ActiveTab)
	}
	logsOut := Render(st, 120, 34)
	if strings.Count(stripAnsiTest(logsOut), "← Overview") != 1 {
		t.Fatalf("expected exactly one ← Overview breadcrumb in sub-view")
	}
	st.HandleKey(KeyEvent{Code: KeyEsc}, 20)
	if st.ActiveTab != TabOverview {
		t.Fatalf("expected Esc to return to TabOverview, got %v", st.ActiveTab)
	}
}

func TestHexPixelAndPNGDecoder(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	lime := color.NRGBA{R: 163, G: 230, B: 53, A: 255}
	cyan := color.NRGBA{R: 56, G: 189, B: 248, A: 255}
	for y := 0; y < 4; y++ {
		for x := 0; x < 4; x++ {
			if y < 2 {
				img.SetNRGBA(x, y, lime)
			} else {
				img.SetNRGBA(x, y, cyan)
			}
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode failed: %v", err)
	}

	grid, err := DecodePNGToHexGrid(buf.Bytes(), 8, 4, "#171C20")
	if err != nil {
		t.Fatalf("DecodePNGToHexGrid failed: %v", err)
	}
	if len(grid) != 4 || len(grid[0]) != 8 {
		t.Fatalf("expected 8x4 hex grid, got %dx%d", len(grid[0]), len(grid))
	}
	if grid[0][0] != "#A3E635" {
		t.Fatalf("expected top-left hex #A3E635, got %s", grid[0][0])
	}

	trueRows := RenderHexGridHalfBlocks(grid, "#171C20", true)
	if len(trueRows) != 2 || visWidth(trueRows[0]) != 8 || !strings.Contains(trueRows[0], "\x1b[48;2;163;230;53m") {
		t.Fatalf("unexpected TrueColor half-block output: %q", trueRows)
	}

	ansiRows := RenderHexGridHalfBlocks(grid, "#171C20", false)
	if len(ansiRows) != 2 || visWidth(ansiRows[0]) != 8 || !strings.Contains(ansiRows[0], "\x1b[48;5;") {
		t.Fatalf("unexpected 256-color half-block output: %q", ansiRows)
	}
}

func TestMultiCharAndBracketedPaste(t *testing.T) {
	token := "2xAbC9dEfG1234567890_ngrokTestToken_9876543210XyZ"

	// 1. Non-bracketed paste burst must emit all runes instead of only the first rune.
	inPaste := false
	evs, consumed := parseKeyEvents([]byte(token), &inPaste)
	if consumed != len(token) {
		t.Fatalf("expected all %d bytes consumed, got %d", len(token), consumed)
	}
	if len(evs) != len(token) {
		t.Fatalf("expected %d key events, got %d", len(token), len(evs))
	}

	// 2. Bracketed paste (\x1b[200~ ... \x1b[201~) must suppress inner \r\n and keep trailing Enter intact.
	bracketed := []byte("\x1b[200~" + token + "\r\n\x1b[201~\r")
	inPaste = false
	bevs, bcons := parseKeyEvents(bracketed, &inPaste)
	if bcons != len(bracketed) || inPaste {
		t.Fatalf("unexpected bracketed paste state: consumed=%d/%d inPaste=%v", bcons, len(bracketed), inPaste)
	}
	if len(bevs) != len(token)+1 {
		t.Fatalf("expected %d token runes + 1 trailing KeyEnter, got %d", len(token), len(bevs))
	}
	if bevs[len(bevs)-1].Code != KeyEnter {
		t.Fatalf("expected final event to be KeyEnter, got %v", bevs[len(bevs)-1].Code)
	}

	// 3. Split CSI bracketed-paste start sequence across Read() calls keeps incomplete prefix buffered.
	inPaste = false
	part1, cons1 := parseKeyEvents([]byte("ab\x1b[200"), &inPaste)
	if len(part1) != 2 || cons1 != 2 {
		t.Fatalf("expected 2 runes consumed before partial CSI, got len=%d cons=%d", len(part1), cons1)
	}
	part2, cons2 := parseKeyEvents([]byte("\x1b[200~xyz\x1b[201~"), &inPaste)
	if len(part2) != 3 || cons2 != 15 || inPaste {
		t.Fatalf("expected 3 runes from completed split paste, got len=%d cons=%d inPaste=%v", len(part2), cons2, inPaste)
	}

	// 4. Feeding burst into PromptNgrokToken preserves the full token and shows char counter when rendered.
	dir := t.TempDir()
	doc, err := envfile.Load(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	st := NewState(doc, "http://127.0.0.1:8080", "rkc_test")
	st.Prompt = PromptState{
		Kind:   PromptNgrokToken,
		Title:  "Free ngrok Authtoken Required",
		Hint:   "Paste token",
		Secret: true,
	}
	for _, ev := range evs {
		st.HandleKey(ev, 20)
	}
	if string(st.Prompt.Buffer) != token {
		t.Fatalf("prompt buffer mismatch: got len=%d (%q), want len=%d", len(st.Prompt.Buffer), string(st.Prompt.Buffer), len(token))
	}
	rendered := Render(st, 90, 28)
	if !strings.Contains(rendered, "(49 chars)") {
		t.Fatalf("expected secret prompt render to display pasted character count")
	}
}

func TestRevealAndCopyHiddenSecrets(t *testing.T) {
	dir := t.TempDir()
	doc, err := envfile.Load(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	fullSecret := "rkc_0123456789abcdef0123456789abcdef0123456789abcdef"
	if err := doc.Set("CORE_AUTH_TOKEN", fullSecret); err != nil {
		t.Fatalf("Set token failed: %v", err)
	}

	st := NewState(doc, "http://127.0.0.1:8080", fullSecret)
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: '2'}, 20)
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	st.HandleKey(KeyEvent{Code: KeyDown}, 20)
	if st.EnvFields[st.EnvCursor].Key != "CORE_AUTH_TOKEN" {
		t.Fatalf("expected cursor on CORE_AUTH_TOKEN, got %s", st.EnvFields[st.EnvCursor].Key)
	}

	// [c] copies the actual plaintext secret even while masked
	copyReq := st.HandleKey(KeyEvent{Code: KeyRune, Rune: 'c'}, 20)
	if copyReq == nil || copyReq.Kind != OpCopyClipboard || copyReq.Arg != fullSecret {
		t.Fatalf("expected OpCopyClipboard with full secret, got %+v", copyReq)
	}

	// [v] reveals the full untruncated token in the inspector panel
	st.HandleKey(KeyEvent{Code: KeyRune, Rune: 'v'}, 20)
	if !st.RevealSecrets {
		t.Fatalf("expected RevealSecrets=true after 'v'")
	}
	revealedOut := stripAnsiTest(Render(st, 110, 32))
	if !strings.Contains(revealedOut, fullSecret) {
		t.Fatalf("expected full untruncated secret visible after [v], got:\n%s", revealedOut)
	}

	// Opening prompt with secret hidden can toggle visibility with Tab and copy with Ctrl+Y
	st.RevealSecrets = false
	st.HandleKey(KeyEvent{Code: KeyEnter}, 20)
	if !st.Prompt.CanToggleSecret || !st.Prompt.Secret {
		t.Fatalf("expected secret prompt with CanToggleSecret=true, got %+v", st.Prompt)
	}
	st.HandleKey(KeyEvent{Code: KeyTab}, 20)
	if st.Prompt.Secret {
		t.Fatalf("expected Tab inside prompt to reveal password")
	}
	promptCopy := st.HandleKey(KeyEvent{Code: KeyCtrlY}, 20)
	if promptCopy == nil || promptCopy.Kind != OpCopyClipboard || promptCopy.Arg != fullSecret {
		t.Fatalf("expected Ctrl+Y in prompt to copy full secret, got %+v", promptCopy)
	}
}

func stripAnsiTest(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		if s[i] == 0x1b && i+1 < len(s) && s[i+1] == '[' {
			j := i + 2
			for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
				j++
			}
			if j < len(s) {
				i = j + 1
				continue
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}
