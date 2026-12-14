package sysmgr

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

// InstallerManifest mirrors RuangKit Cloud GET /api/installer/core/manifest.
type InstallerManifest struct {
	Version        string                 `json:"version"`
	ReleasedAt     string                 `json:"releasedAt"`
	CloudBaseURL   string                 `json:"cloudBaseUrl"`
	BundleTarGzURL string                 `json:"bundleTarGzUrl"`
	BundleZipURL   string                 `json:"bundleZipUrl"`
	Binaries       []ManifestBinaryTarget `json:"binaries"`
}

type ManifestBinaryTarget struct {
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	Filename  string `json:"filename"`
	Available bool   `json:"available"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256,omitempty"`
}

type UpdateCheckResult struct {
	CurrentVersion  string
	LatestVersion   string
	UpdateAvailable bool
	BinaryAvailable bool
	DownloadURL     string
	ExpectedSHA256  string
	BundleTarGzURL  string
	SourceURL       string
}

// ResolveUpdateBaseURL resolves an explicit override URL or falls back to the built-in DefaultUpdateURL.
func ResolveUpdateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return strings.TrimRight(domain.DefaultUpdateURL, "/"), nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid update URL %q", trimmed)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("update URL must use http or https (got %q)", u.Scheme)
	}
	return strings.TrimRight(trimmed, "/"), nil
}

func buildManifestCandidates(cleanBase string) []string {
	lower := strings.ToLower(cleanBase)
	if strings.HasSuffix(lower, ".json") {
		return []string{cleanBase}
	}
	if strings.Contains(lower, "storage.googleapis.com") {
		return []string{
			cleanBase + "/manifest.json",
			cleanBase + "/api/installer/core/manifest",
		}
	}
	return []string{
		cleanBase + "/api/installer/core/manifest",
		cleanBase + "/manifest.json",
	}
}

func manifestBaseURL(manifestURL string) string {
	u, err := url.Parse(manifestURL)
	if err != nil {
		return strings.TrimRight(manifestURL, "/")
	}
	if idx := strings.LastIndex(u.Path, "/"); idx > 0 {
		u.Path = u.Path[:idx]
	} else {
		u.Path = ""
	}
	u.RawQuery = ""
	u.Fragment = ""
	return strings.TrimRight(u.String(), "/")
}

// CheckForUpdate queries the built-in RuangKitCore manifest (or optional custom URL override) for the latest version.
func CheckForUpdate(ctx context.Context, baseURL string) (UpdateCheckResult, error) {
	cleanBase, err := ResolveUpdateBaseURL(baseURL)
	if err != nil {
		return UpdateCheckResult{}, err
	}

	candidates := buildManifestCandidates(cleanBase)
	defaultBase := strings.TrimRight(domain.DefaultUpdateURL, "/")
	if cleanBase != defaultBase {
		candidates = append(candidates, defaultBase+"/manifest.json")
	}

	client := &http.Client{Timeout: 15 * time.Second}
	var lastErr error
	for _, manifestURL := range candidates {
		manifest, err := fetchManifest(ctx, client, manifestURL)
		if err != nil {
			lastErr = err
			continue
		}
		relBase := manifestBaseURL(manifestURL)
		res := UpdateCheckResult{
			CurrentVersion:  domain.CoreVersion,
			LatestVersion:   manifest.Version,
			UpdateAvailable: manifest.Version != "" && manifest.Version != domain.CoreVersion,
			BundleTarGzURL:  resolveManifestURL(relBase, manifest.BundleTarGzURL),
			SourceURL:       manifestURL,
		}
		for _, b := range manifest.Binaries {
			if b.OS == runtime.GOOS && b.Arch == runtime.GOARCH && b.Available && b.URL != "" {
				res.BinaryAvailable = true
				res.DownloadURL = resolveManifestURL(relBase, b.URL)
				res.ExpectedSHA256 = b.SHA256
				break
			}
		}
		return res, nil
	}
	if lastErr == nil {
		lastErr = errors.New("no manifest endpoints available")
	}
	return UpdateCheckResult{}, lastErr
}

func fetchManifest(ctx context.Context, client *http.Client, manifestURL string) (InstallerManifest, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return InstallerManifest{}, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Pragma", "no-cache")

	resp, err := client.Do(req)
	if err != nil {
		return InstallerManifest{}, fmt.Errorf("fetch manifest (%s): %w", manifestURL, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return InstallerManifest{}, fmt.Errorf("manifest endpoint %s returned HTTP %d", manifestURL, resp.StatusCode)
	}

	var manifest InstallerManifest
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1024*1024)).Decode(&manifest); err != nil {
		return InstallerManifest{}, fmt.Errorf("decode manifest (%s): %w", manifestURL, err)
	}
	return manifest, nil
}

func resolveManifestURL(base, maybeRel string) string {
	trimmed := strings.TrimSpace(maybeRel)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		return trimmed
	}
	if strings.HasPrefix(trimmed, "/") {
		return base + trimmed
	}
	return base + "/" + trimmed
}

// SelfUpdate downloads the latest RuangKitCore binary (or rebuilds from the source bundle if Go is available),
// cleanly stops/restarts any active OS service so SQLite WAL flushes safely, and atomically swaps the binary.
func SelfUpdate(ctx context.Context, layout Layout, baseURL string) (string, error) {
	check, err := CheckForUpdate(ctx, baseURL)
	if err != nil {
		return "", err
	}

	targetBin := layout.BinaryPath
	if err := layout.EnsureDirs(); err != nil {
		return "", err
	}

	stagedBin := targetBin + ".new"
	defer func() { _ = os.Remove(stagedBin) }()

	if check.BinaryAvailable && check.DownloadURL != "" {
		if err := downloadFile(ctx, check.DownloadURL, stagedBin, 0o755); err != nil {
			return "", fmt.Errorf("download binary: %w", err)
		}
		if check.ExpectedSHA256 != "" {
			got, err := fileSHA256(stagedBin)
			if err != nil {
				return "", err
			}
			if !strings.EqualFold(got, check.ExpectedSHA256) {
				return "", fmt.Errorf("SHA-256 checksum mismatch (got %s, want %s)", got, check.ExpectedSHA256)
			}
		}
	} else if check.BundleTarGzURL != "" {
		if _, err := exec.LookPath("go"); err != nil {
			return "", fmt.Errorf("no prebuilt binary for %s/%s and Go toolchain not found; publish release binaries or install Go 1.22+", runtime.GOOS, runtime.GOARCH)
		}
		if err := buildFromTarGzBundle(ctx, check.BundleTarGzURL, stagedBin); err != nil {
			return "", err
		}
	} else {
		return "", errors.New("manifest did not provide a binary or source bundle URL")
	}

	svc := GetServiceStatus(ctx, layout, "ruangkit-core")
	wasRunning := svc.Installed && svc.Running
	if wasRunning {
		_, _ = ControlService(ctx, layout, "ruangkit-core", "stop")
	}

	// Atomically replace target binary (Windows requires renaming running .exe aside first).
	backupBin := targetBin + ".old"
	_ = os.Remove(backupBin)
	if _, err := os.Stat(targetBin); err == nil {
		if err := os.Rename(targetBin, backupBin); err != nil {
			if wasRunning {
				_, _ = ControlService(ctx, layout, "ruangkit-core", "start")
			}
			return "", fmt.Errorf("backup current binary: %w", err)
		}
	}
	if err := os.Rename(stagedBin, targetBin); err != nil {
		_ = os.Rename(backupBin, targetBin)
		if wasRunning {
			_, _ = ControlService(ctx, layout, "ruangkit-core", "start")
		}
		return "", fmt.Errorf("activate new binary: %w", err)
	}
	_ = os.Remove(backupBin)

	if wasRunning {
		_, _ = ControlService(ctx, layout, "ruangkit-core", "start")
		return fmt.Sprintf("Updated RuangKitCore to v%s (%s) and restarted service", check.LatestVersion, targetBin), nil
	}
	return fmt.Sprintf("Updated RuangKitCore to v%s (%s)", check.LatestVersion, targetBin), nil
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func buildFromTarGzBundle(ctx context.Context, bundleURL, outBin string) error {
	tmpDir, err := os.MkdirTemp("", "rk-update-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	archivePath := filepath.Join(tmpDir, "bundle.tar.gz")
	if err := downloadFile(ctx, bundleURL, archivePath, 0o600); err != nil {
		return fmt.Errorf("download source bundle: %w", err)
	}

	srcDir := filepath.Join(tmpDir, "src")
	if err := extractTarGzSafe(archivePath, srcDir); err != nil {
		return fmt.Errorf("extract source bundle: %w", err)
	}

	buildDir := srcDir
	if _, err := os.Stat(filepath.Join(srcDir, "ruangkit-core", "go.mod")); err == nil {
		buildDir = filepath.Join(srcDir, "ruangkit-core")
	}

	cCtx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(cCtx, "go", "build", "-trimpath", "-ldflags=-s -w", "-o", outBin, "./cmd/ruangkit-core")
	cmd.Dir = buildDir
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("go build failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	return os.Chmod(outBin, 0o755)
}

func extractTarGzSafe(archivePath, dstDir string) error {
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

	cleanBase := filepath.Clean(dstDir)
	if err := os.MkdirAll(cleanBase, 0o750); err != nil {
		return err
	}

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeDir {
			continue
		}
		target := filepath.Join(cleanBase, filepath.Clean(hdr.Name))
		if target != cleanBase && !strings.HasPrefix(target, cleanBase+string(os.PathSeparator)) {
			return fmt.Errorf("blocked unsafe archive path: %s", hdr.Name)
		}
		if hdr.Typeflag == tar.TypeDir {
			if err := os.MkdirAll(target, 0o750); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
			return err
		}
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, io.LimitReader(tr, 32*1024*1024)); err != nil {
			_ = out.Close()
			return err
		}
		_ = out.Close()
	}
	return nil
}
