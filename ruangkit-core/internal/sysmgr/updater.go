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
}

func validateUpdateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("update server URL required (set RUANGKIT_UPDATE_URL or pass --url https://your-ruangkit-cloud)")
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

// CheckForUpdate queries RuangKit Cloud /api/installer/core/manifest for the latest version.
func CheckForUpdate(ctx context.Context, baseURL string) (UpdateCheckResult, error) {
	cleanBase, err := validateUpdateBaseURL(baseURL)
	if err != nil {
		return UpdateCheckResult{}, err
	}
	manifestURL := cleanBase + "/api/installer/core/manifest"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return UpdateCheckResult{}, err
	}
	req.Header.Set("Accept", "application/json")

	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return UpdateCheckResult{}, fmt.Errorf("fetch manifest: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return UpdateCheckResult{}, fmt.Errorf("manifest endpoint returned HTTP %d", resp.StatusCode)
	}

	var manifest InstallerManifest
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1024*1024)).Decode(&manifest); err != nil {
		return UpdateCheckResult{}, fmt.Errorf("decode manifest: %w", err)
	}

	res := UpdateCheckResult{
		CurrentVersion:  domain.CoreVersion,
		LatestVersion:   manifest.Version,
		UpdateAvailable: manifest.Version != "" && manifest.Version != domain.CoreVersion,
		BundleTarGzURL:  resolveManifestURL(cleanBase, manifest.BundleTarGzURL),
	}
	for _, b := range manifest.Binaries {
		if b.OS == runtime.GOOS && b.Arch == runtime.GOARCH && b.Available && b.URL != "" {
			res.BinaryAvailable = true
			res.DownloadURL = resolveManifestURL(cleanBase, b.URL)
			res.ExpectedSHA256 = b.SHA256
			break
		}
	}
	return res, nil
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

// SelfUpdate downloads the latest RuangKitCore binary (or rebuilds from the Cloud source bundle if Go is available),
// atomically swaps the installed binary, and restarts the native OS service if active.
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
			return "", fmt.Errorf("no prebuilt binary for %s/%s and Go toolchain not found; publish release binaries in ruangkit-core/dist or install Go 1.22+", runtime.GOOS, runtime.GOARCH)
		}
		if err := buildFromTarGzBundle(ctx, check.BundleTarGzURL, stagedBin); err != nil {
			return "", err
		}
	} else {
		return "", errors.New("manifest did not provide a binary or source bundle URL")
	}

	// Atomically replace target binary (Windows requires renaming running .exe aside first).
	backupBin := targetBin + ".old"
	_ = os.Remove(backupBin)
	if _, err := os.Stat(targetBin); err == nil {
		if err := os.Rename(targetBin, backupBin); err != nil {
			return "", fmt.Errorf("backup current binary: %w", err)
		}
	}
	if err := os.Rename(stagedBin, targetBin); err != nil {
		_ = os.Rename(backupBin, targetBin)
		return "", fmt.Errorf("activate new binary: %w", err)
	}
	_ = os.Remove(backupBin)

	svc := GetServiceStatus(ctx, layout, "ruangkit-core")
	if svc.Installed && svc.Running {
		_, _ = ControlService(ctx, layout, "ruangkit-core", "restart")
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
