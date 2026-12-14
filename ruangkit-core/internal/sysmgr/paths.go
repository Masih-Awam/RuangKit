package sysmgr

import (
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
		if _, err := os.Stat(".env"); err == nil {
			abs, err := filepath.Abs(".env")
			if err == nil {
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
