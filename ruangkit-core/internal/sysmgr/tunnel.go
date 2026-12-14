package sysmgr

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// ErrNgrokAuthRequired indicates ngrok requires a free authtoken from dashboard.ngrok.com.
var ErrNgrokAuthRequired = errors.New("ngrok requires a free authtoken (NGROK_AUTHTOKEN)")

// FindNgrokBin locates ngrok in PATH or the native RuangKitCore BinDir.
func FindNgrokBin(layout Layout) string {
	if p, err := exec.LookPath("ngrok"); err == nil {
		return p
	}
	name := "ngrok"
	if runtime.GOOS == "windows" {
		name = "ngrok.exe"
	}
	local := filepath.Join(layout.BinDir, name)
	if _, err := os.Stat(local); err == nil {
		return local
	}
	return ""
}

// InstallNgrok downloads and installs the official ngrok v3 binary into layout.BinDir.
func InstallNgrok(ctx context.Context, layout Layout) (string, error) {
	if err := layout.EnsureDirs(); err != nil {
		return "", err
	}
	if p := FindNgrokBin(layout); p != "" {
		return "ngrok already installed at " + p, nil
	}

	asset := ""
	isZip := true
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "linux/amd64":
		asset = "ngrok-v3-stable-linux-amd64.tgz"
		isZip = false
	case "linux/arm64":
		asset = "ngrok-v3-stable-linux-arm64.tgz"
		isZip = false
	case "darwin/arm64":
		asset = "ngrok-v3-stable-darwin-arm64.zip"
		isZip = true
	case "darwin/amd64":
		asset = "ngrok-v3-stable-darwin-amd64.zip"
		isZip = true
	case "windows/amd64":
		asset = "ngrok-v3-stable-windows-amd64.zip"
		isZip = true
	case "windows/arm64":
		asset = "ngrok-v3-stable-windows-arm64.zip"
		isZip = true
	default:
		return "", fmt.Errorf("unsupported OS/arch for auto ngrok download (%s/%s)", runtime.GOOS, runtime.GOARCH)
	}

	dlURL := "https://bin.equinox.io/c/bNyj1mQVY4c/" + asset
	archivePath := filepath.Join(layout.BinDir, ".rk-dl-"+asset)
	defer func() { _ = os.Remove(archivePath) }()

	if err := downloadFile(ctx, dlURL, archivePath, 0o600); err != nil {
		// Fallback to OS package manager if direct download is blocked
		if runtime.GOOS == "darwin" {
			if pmErr := installOSPackage(ctx, "ngrok/ngrok/ngrok"); pmErr == nil {
				return "Installed ngrok via Homebrew", nil
			}
		} else if runtime.GOOS == "windows" {
			if pmErr := installOSPackage(ctx, "Ngrok.Ngrok"); pmErr == nil {
				return "Installed ngrok via winget", nil
			}
		}
		return "", fmt.Errorf("download ngrok: %w", err)
	}

	binName := "ngrok"
	if runtime.GOOS == "windows" {
		binName = "ngrok.exe"
	}
	dst := filepath.Join(layout.BinDir, binName)

	if isZip {
		if err := extractBinaryFromZip(archivePath, binName, dst); err != nil {
			return "", fmt.Errorf("extract ngrok zip: %w", err)
		}
	} else {
		if err := extractBinaryFromTgz(archivePath, binName, dst); err != nil {
			return "", fmt.Errorf("extract ngrok tgz: %w", err)
		}
	}

	return "Installed ngrok to " + dst, nil
}

func extractBinaryFromZip(archivePath, targetName, dst string) error {
	r, err := zip.OpenReader(archivePath)
	if err != nil {
		return err
	}
	defer func() { _ = r.Close() }()

	for _, f := range r.File {
		if f.FileInfo().IsDir() {
			continue
		}
		if strings.EqualFold(filepath.Base(f.Name), targetName) {
			rc, err := f.Open()
			if err != nil {
				return err
			}
			err = writeExecutableFile(rc, dst)
			_ = rc.Close()
			return err
		}
	}
	return fmt.Errorf("%s not found in zip archive", targetName)
}

func extractBinaryFromTgz(archivePath, targetName, dst string) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer func() { _ = gz.Close() }()

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag == tar.TypeReg && strings.EqualFold(filepath.Base(hdr.Name), targetName) {
			return writeExecutableFile(tr, dst)
		}
	}
	return fmt.Errorf("%s not found in tgz archive", targetName)
}

func writeExecutableFile(src io.Reader, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".rk-bin-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := io.Copy(tmp, io.LimitReader(src, 128*1024*1024)); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o755); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// ServeSession tracks an in-TUI managed `ruangkit-core serve` child process.
type ServeSession struct {
	mu      sync.Mutex
	cmd     *exec.Cmd
	stopped bool
	doneCh  chan struct{}
	LogPath string
}

// StartServeProcess starts `ruangkit-core serve` cleanly as a background child process.
func StartServeProcess(layout Layout, envOverrides map[string]string) (*ServeSession, error) {
	if err := layout.EnsureDirs(); err != nil {
		return nil, err
	}
	exe := layout.CurrentExecutable()
	logPath := filepath.Join(layout.LogsDir, "ruangkit-core-tui-serve.log")
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o640)
	if err != nil {
		return nil, err
	}

	cmd := exec.Command(exe, "serve")
	cmd.Dir = layout.DataDir
	cmd.Env = mergeEnv(os.Environ(), envOverrides)
	cmd.Stdout = logFile
	cmd.Stderr = logFile

	if err := cmd.Start(); err != nil {
		_ = logFile.Close()
		return nil, fmt.Errorf("start core serve: %w", err)
	}

	sess := &ServeSession{
		cmd:     cmd,
		doneCh:  make(chan struct{}),
		LogPath: logPath,
	}
	go func() {
		_ = cmd.Wait()
		_ = logFile.Close()
		close(sess.doneCh)
	}()

	return sess, nil
}

// Running reports whether the managed serve child process is still alive.
func (s *ServeSession) Running() bool {
	if s == nil {
		return false
	}
	select {
	case <-s.doneCh:
		return false
	default:
		return true
	}
}

// Stop terminates the managed serve process cleanly.
func (s *ServeSession) Stop() {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	s.stopped = true
	cmd := s.cmd
	s.mu.Unlock()

	if cmd != nil && cmd.Process != nil {
		if err := cmd.Process.Signal(os.Interrupt); err != nil {
			_ = cmd.Process.Kill()
			<-s.doneCh
			return
		}
		select {
		case <-s.doneCh:
		case <-time.After(2 * time.Second):
			_ = cmd.Process.Kill()
			<-s.doneCh
		}
	}
}

// NgrokSession tracks an active free ngrok HTTP tunnel process.
type NgrokSession struct {
	mu        sync.Mutex
	cmd       *exec.Cmd
	stopped   bool
	doneCh    chan struct{}
	PublicURL string
	Port      string
	outBuf    *lockedBuffer
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len() > 32*1024 {
		b.buf.Reset()
	}
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// StartNgrok auto-installs ngrok if missing, starts `ngrok http <port>`, and resolves the live HTTPS URL.
func StartNgrok(ctx context.Context, layout Layout, port, authtoken string) (*NgrokSession, error) {
	bin := FindNgrokBin(layout)
	if bin == "" {
		if _, err := InstallNgrok(ctx, layout); err != nil {
			return nil, err
		}
		bin = FindNgrokBin(layout)
		if bin == "" {
			return nil, errors.New("ngrok binary not found after install")
		}
	}

	port = strings.TrimSpace(port)
	if port == "" {
		port = "8080"
	}

	// If ngrok is already running locally on 4040 with an active tunnel, reuse its URL
	if existingURL := queryNgrokAPIURL(); existingURL != "" {
		return &NgrokSession{
			PublicURL: existingURL,
			Port:      port,
			doneCh:    make(chan struct{}),
		}, nil
	}

	tok := strings.TrimSpace(authtoken)
	if tok != "" {
		// Persist authtoken into ngrok v3 config when supported so future/API calls share the same token.
		cfgCtx, cfgCancel := context.WithTimeout(ctx, 4*time.Second)
		_, _ = runCmd(cfgCtx, bin, "config", "add-authtoken", tok)
		cfgCancel()
	}

	args := []string{"http", port, "--log=stdout"}
	overrides := map[string]string{}
	if tok != "" {
		overrides["NGROK_AUTHTOKEN"] = tok
	}

	outBuf := &lockedBuffer{}
	cmd := exec.Command(bin, args...)
	cmd.Env = mergeEnv(os.Environ(), overrides)
	cmd.Stdout = outBuf
	cmd.Stderr = outBuf

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start ngrok: %w", err)
	}

	sess := &NgrokSession{
		cmd:    cmd,
		doneCh: make(chan struct{}),
		Port:   port,
		outBuf: outBuf,
	}
	go func() {
		_ = cmd.Wait()
		close(sess.doneCh)
	}()

	// Poll both ngrok stdout log stream AND local agent API (4040/4041) up to 25 seconds.
	startedAt := time.Now()
	deadline := startedAt.Add(25 * time.Second)
	for time.Now().Before(deadline) {
		logs := outBuf.String()
		if pubURL := extractNgrokURLFromLogs(logs); pubURL != "" {
			sess.PublicURL = pubURL
			return sess, nil
		}
		if pubURL := queryNgrokAPIURLFromLogs(logs); pubURL != "" {
			sess.PublicURL = pubURL
			return sess, nil
		}
		if isNgrokAuthFailure(logs) {
			sess.Stop()
			return nil, ErrNgrokAuthRequired
		}
		if fatalErr := extractNgrokFatalError(logs); fatalErr != "" {
			sess.Stop()
			return nil, errors.New(fatalErr)
		}
		// If ngrok logged a persistent network/session error and hasn't opened after 8s, surface exact reason
		if time.Since(startedAt) > 8*time.Second {
			if softErr := extractNgrokErrorLine(logs); softErr != "" {
				sess.Stop()
				return nil, errors.New(softErr)
			}
		}

		select {
		case <-ctx.Done():
			sess.Stop()
			return nil, ctx.Err()
		case <-sess.doneCh:
			logs = outBuf.String()
			if pubURL := extractNgrokURLFromLogs(logs); pubURL != "" {
				sess.PublicURL = pubURL
				return sess, nil
			}
			if isNgrokAuthFailure(logs) {
				return nil, ErrNgrokAuthRequired
			}
			if msg := extractNgrokErrorLine(logs); msg != "" {
				return nil, errors.New(msg)
			}
			lastLine := tailLine(logs)
			if lastLine == "" {
				lastLine = "ngrok exited before opening tunnel"
			}
			return nil, errors.New(lastLine)
		case <-time.After(300 * time.Millisecond):
		}
	}

	logs := outBuf.String()
	sess.Stop()
	if pubURL := extractNgrokURLFromLogs(logs); pubURL != "" {
		return nil, errors.New("ngrok opened " + pubURL + " but closed before handoff")
	}
	if isNgrokAuthFailure(logs) {
		return nil, ErrNgrokAuthRequired
	}
	if msg := extractNgrokErrorLine(logs); msg != "" {
		return nil, errors.New(msg)
	}
	if lastLine := tailLine(logs); lastLine != "" {
		return nil, errors.New(lastLine)
	}
	return nil, errors.New("timed out connecting to ngrok edge (check internet/firewall)")
}

// Running reports whether the ngrok child process is active (or external session URL exists).
func (n *NgrokSession) Running() bool {
	if n == nil {
		return false
	}
	if n.cmd == nil {
		return n.PublicURL != ""
	}
	select {
	case <-n.doneCh:
		return false
	default:
		return true
	}
}

// Stop terminates the ngrok tunnel cleanly.
func (n *NgrokSession) Stop() {
	if n == nil {
		return
	}
	n.mu.Lock()
	if n.stopped {
		n.mu.Unlock()
		return
	}
	n.stopped = true
	cmd := n.cmd
	n.mu.Unlock()

	if cmd != nil && cmd.Process != nil {
		if err := cmd.Process.Signal(os.Interrupt); err != nil {
			_ = cmd.Process.Kill()
			<-n.doneCh
			return
		}
		select {
		case <-n.doneCh:
		case <-time.After(2 * time.Second):
			_ = cmd.Process.Kill()
			<-n.doneCh
		}
	}
}

func isNgrokAuthFailure(logs string) bool {
	lower := strings.ToLower(logs)
	return strings.Contains(lower, "err_ngrok_4018") ||
		strings.Contains(lower, "err_ngrok_105") ||
		strings.Contains(lower, "err_ngrok_106") ||
		strings.Contains(lower, "authentication failed") ||
		strings.Contains(lower, "invalid authtoken") ||
		strings.Contains(lower, "sign up for an account") ||
		strings.Contains(lower, "authtoken is required")
}

func extractNgrokFatalError(logs string) string {
	lower := strings.ToLower(logs)
	switch {
	case strings.Contains(lower, "err_ngrok_108"):
		return "another ngrok session is active on free plan (ERR_NGROK_108) — stop other ngrok processes"
	case strings.Contains(lower, "err_ngrok_334"):
		return "ngrok endpoint is already online (ERR_NGROK_334)"
	case strings.Contains(lower, "err_ngrok_121"):
		return "ngrok agent version too old — reinstall ngrok in Tab [6]"
	}
	return ""
}

func extractNgrokErrorLine(logs string) string {
	if fatal := extractNgrokFatalError(logs); fatal != "" {
		return fatal
	}
	lines := strings.Split(logs, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		ln := strings.TrimSpace(lines[i])
		if ln == "" {
			continue
		}
		lower := strings.ToLower(ln)
		if idx := strings.Index(ln, `err="`); idx >= 0 {
			rest := ln[idx+5:]
			if end := strings.IndexByte(rest, '"'); end > 0 {
				return strings.TrimSpace(rest[:end])
			}
		}
		if strings.HasPrefix(lower, "error:") || strings.Contains(lower, "err_ngrok_") || strings.Contains(lower, "lvl=eror") || strings.Contains(lower, "lvl=crit") {
			return ln
		}
	}
	return ""
}

func extractNgrokURLFromLogs(logs string) string {
	for _, raw := range strings.Split(logs, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		for _, prefix := range []string{"url=https://", `"url":"https://`, "url=http://"} {
			if idx := strings.Index(line, prefix); idx >= 0 {
				start := idx + len(prefix)
				scheme := "https://"
				if strings.HasPrefix(prefix, "url=http://") {
					scheme = "http://"
				}
				rest := line[start:]
				end := strings.IndexAny(rest, " \t\r\n\"'")
				if end > 0 {
					rest = rest[:end]
				}
				candidate := scheme + rest
				lowerCand := strings.ToLower(candidate)
				if strings.Contains(lowerCand, "ngrok") &&
					!strings.Contains(lowerCand, "api.ngrok.com") &&
					!strings.Contains(lowerCand, "ngrok.com/docs") &&
					!strings.Contains(lowerCand, "dashboard.ngrok.com") {
					return candidate
				}
			}
		}
	}
	return ""
}

func queryNgrokAPIURL() string {
	return queryNgrokAPIURLFromLogs("")
}

func queryNgrokAPIURLFromLogs(logs string) string {
	ports := []string{"4040", "4041", "4042"}
	if idx := strings.Index(logs, "http://127.0.0.1:40"); idx >= 0 && len(logs) >= idx+21 {
		candidatePort := logs[idx+17 : idx+21]
		if candidatePort != "4040" {
			ports = append([]string{candidatePort}, ports...)
		}
	}
	client := &http.Client{Timeout: 800 * time.Millisecond}
	for _, apiPort := range ports {
		resp, err := client.Get("http://127.0.0.1:" + apiPort + "/api/tunnels")
		if err != nil {
			continue
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			continue
		}
		var payload struct {
			Tunnels []struct {
				PublicURL string `json:"public_url"`
				Proto     string `json:"proto"`
			} `json:"tunnels"`
		}
		err = json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&payload)
		_ = resp.Body.Close()
		if err != nil {
			continue
		}
		for _, t := range payload.Tunnels {
			if strings.HasPrefix(t.PublicURL, "https://") {
				return t.PublicURL
			}
		}
		if len(payload.Tunnels) > 0 && payload.Tunnels[0].PublicURL != "" {
			return payload.Tunnels[0].PublicURL
		}
	}
	return ""
}

func mergeEnv(base []string, overrides map[string]string) []string {
	if len(overrides) == 0 {
		return base
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(base)+len(overrides))
	for _, kv := range base {
		eq := strings.IndexByte(kv, '=')
		if eq <= 0 {
			out = append(out, kv)
			continue
		}
		k := kv[:eq]
		if v, ok := overrides[k]; ok {
			out = append(out, k+"="+v)
			seen[k] = true
		} else {
			out = append(out, kv)
		}
	}
	for k, v := range overrides {
		if !seen[k] && v != "" {
			out = append(out, k+"="+v)
		}
	}
	return out
}

func tailLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		t := strings.TrimSpace(lines[i])
		if t != "" {
			return t
		}
	}
	return ""
}
