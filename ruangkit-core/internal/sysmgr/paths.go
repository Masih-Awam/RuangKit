package sysmgr

import (
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Layout describes cross-platform native installation paths (zero Docker).
type Layout struct {
	OS         string
	Arch       string
	HomeDir    string
	DataDir    string
	BinDir     string
	BinaryPath string
	EnvPath    string
	DBPath     string
	AddonsDir  string
	LogsDir    string
	IsRoot     bool
}

// ResolveLayout computes the native filesystem layout for Linux, macOS, and Windows.
func ResolveLayout(explicitEnvPath string) Layout {
	home, _ := os.UserHomeDir()
	isRoot := runtime.GOOS != "windows" && os.Geteuid() == 0

	var dataDir, binDir string
	switch runtime.GOOS {
	case "windows":
		localApp := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
		if localApp == "" && home != "" {
			localApp = filepath.Join(home, "AppData", "Local")
		}
		if localApp == "" {
			localApp = "."
		}
		dataDir = filepath.Join(localApp, "RuangKitCore")
		binDir = filepath.Join(dataDir, "bin")
	case "darwin":
		if isRoot {
			dataDir = "/Library/Application Support/RuangKitCore"
			binDir = "/usr/local/bin"
		} else {
			dataDir = filepath.Join(home, "Library", "Application Support", "RuangKitCore")
			binDir = filepath.Join(home, ".local", "bin")
		}
	default: // linux and other unix
		if isRoot {
			dataDir = "/var/lib/ruangkit-core"
			binDir = "/usr/local/bin"
		} else {
			xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME"))
			if xdg == "" {
				xdg = filepath.Join(home, ".local", "share")
			}
			dataDir = filepath.Join(xdg, "ruangkit-core")
			binDir = filepath.Join(home, ".local", "bin")
		}
	}

	if override := strings.TrimSpace(os.Getenv("RUANGKIT_HOME")); override != "" {
		dataDir = filepath.Clean(override)
	}

	binName := "ruangkit-core"
	if runtime.GOOS == "windows" {
		binName = "ruangkit-core.exe"
	}

	envPath := strings.TrimSpace(explicitEnvPath)
	if envPath == "" {
		_, hasGoMod := os.Stat("go.mod")
		_, hasLocalEnv := os.Stat(".env")
		if hasGoMod == nil && hasLocalEnv == nil {
			if abs, err := filepath.Abs(".env"); err == nil {
				envPath = abs
			} else {
				envPath = ".env"
			}
		} else {
			envPath = filepath.Join(dataDir, ".env")
		}
	} else if abs, err := filepath.Abs(envPath); err == nil {
		envPath = abs
	}

	return Layout{
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		HomeDir:    home,
		DataDir:    dataDir,
		BinDir:     binDir,
		BinaryPath: filepath.Join(binDir, binName),
		EnvPath:    envPath,
		DBPath:     filepath.Join(dataDir, "data", "ruangkit-core.db"),
		AddonsDir:  filepath.Join(dataDir, "addons"),
		LogsDir:    filepath.Join(dataDir, "logs"),
		IsRoot:     isRoot,
	}
}

// MigrateLegacyDBIfNeeded copies a previous relative ./data/ruangkit-core.db into the canonical
// persistent layout.DBPath when upgrading, only if layout.DBPath does not yet exist.
func MigrateLegacyDBIfNeeded(layout Layout) {
	if _, err := os.Stat(layout.DBPath); err == nil {
		return
	}
	legacy := filepath.Join("data", "ruangkit-core.db")
	info, err := os.Stat(legacy)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return
	}
	legacyAbs, _ := filepath.Abs(legacy)
	targetAbs, _ := filepath.Abs(layout.DBPath)
	if legacyAbs == targetAbs {
		return
	}
	if err := os.MkdirAll(filepath.Dir(layout.DBPath), 0o750); err != nil {
		return
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		src := legacy + suffix
		if _, err := os.Stat(src); err != nil {
			continue
		}
		_ = copyDBFileIfMissing(src, layout.DBPath+suffix)
	}
}

func copyDBFileIfMissing(src, dst string) error {
	if _, err := os.Stat(dst); err == nil {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}

// EnsureDirs prepares native directories with safe permissions.
func (l Layout) EnsureDirs() error {
	dirs := []string{
		l.DataDir,
		l.BinDir,
		filepath.Dir(l.DBPath),
		l.AddonsDir,
		l.LogsDir,
	}
	for _, d := range dirs {
		if err := os.MkdirAll(d, 0o750); err != nil {
			return err
		}
	}
	return nil
}

// CurrentExecutable returns the resolved path to the currently running ruangkit-core binary,
// falling back to Layout.BinaryPath if unavailable.
func (l Layout) CurrentExecutable() string {
	if exe, err := os.Executable(); err == nil && exe != "" {
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			return resolved
		}
		return exe
	}
	return l.BinaryPath
}
