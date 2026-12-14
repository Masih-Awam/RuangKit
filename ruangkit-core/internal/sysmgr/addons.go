package sysmgr

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

// AddonID enumerates allowlisted native Edge IoT addons (zero Docker).
type AddonID string

const (
	AddonCore        AddonID = "ruangkit-core"
	AddonMosquitto   AddonID = "mosquitto"
	AddonZigbee2MQTT AddonID = "zigbee2mqtt"
	AddonCloudflared AddonID = "cloudflared"
	AddonNgrok       AddonID = "ngrok"
)

// AddonInfo holds live status of a native component for CLI & TUI display.
type AddonInfo struct {
	ID          AddonID
	Name        string
	Description string
	Installed   bool
	Running     bool
	Version     string
	InstallPath string
	StatusText  string
}

// DetectSerialPorts scans host USB serial ports for Zigbee coordinators without Docker passthrough.
func DetectSerialPorts() []string {
	var patterns []string
	switch runtime.GOOS {
	case "darwin":
		patterns = []string{"/dev/cu.usbserial*", "/dev/cu.usbmodem*", "/dev/cu.SLAB_USBtoUART*"}
	case "windows":
		// Query active COM ports via PowerShell when available
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		out, err := runCmd(ctx, "powershell", "-NoProfile", "-Command", "[System.IO.Ports.SerialPort]::GetPortNames()")
		if err == nil && out != "" {
			lines := strings.Split(out, "\n")
			var ports []string
			for _, ln := range lines {
				if p := strings.TrimSpace(ln); p != "" {
					ports = append(ports, p)
				}
			}
			sort.Strings(ports)
			return ports
		}
		return nil
	default:
		patterns = []string{"/dev/serial/by-id/*", "/dev/ttyACM*", "/dev/ttyUSB*"}
	}

	seen := map[string]bool{}
	var found []string
	for _, pat := range patterns {
		matches, _ := filepath.Glob(pat)
		for _, m := range matches {
			if !seen[m] {
				seen[m] = true
				found = append(found, m)
			}
		}
	}
	sort.Strings(found)
	return found
}

// ListAddons returns current install/running state of Core service + all native addons.
func ListAddons(ctx context.Context, layout Layout) []AddonInfo {
	coreSvc := GetServiceStatus(ctx, layout, "ruangkit-core")
	mosqBin, _ := exec.LookPath("mosquitto")
	mosqSvc := GetServiceStatus(ctx, layout, "ruangkit-mosquitto")
	z2mDir := filepath.Join(layout.AddonsDir, "zigbee2mqtt")
	_, z2mErr := os.Stat(filepath.Join(z2mDir, "package.json"))
	z2mSvc := GetServiceStatus(ctx, layout, "ruangkit-zigbee2mqtt")
	cfBin := findCloudflaredBin(layout)
	cfSvc := GetServiceStatus(ctx, layout, "ruangkit-cloudflared")

	mosqInstalled := mosqBin != "" || mosqSvc.Installed
	mosqStatus := mosqSvc.Detail
	if mosqInstalled && !mosqSvc.Installed {
		mosqStatus = "binary present (service not installed)"
	}

	z2mInstalled := z2mErr == nil
	z2mStatus := z2mSvc.Detail
	if z2mInstalled && !z2mSvc.Installed {
		z2mStatus = "installed in addons/ (service stopped)"
	}

	cfInstalled := cfBin != ""
	cfStatus := cfSvc.Detail
	if cfInstalled && !cfSvc.Installed {
		cfStatus = "binary ready (" + cfBin + ")"
	}

	ngrokBin := FindNgrokBin(layout)
	ngrokInstalled := ngrokBin != ""
	ngrokURL := queryNgrokAPIURL()
	ngrokRunning := ngrokURL != ""
	ngrokStatus := "not installed"
	if ngrokRunning {
		ngrokStatus = "live (" + ngrokURL + ")"
	} else if ngrokInstalled {
		ngrokStatus = "binary ready (" + ngrokBin + ")"
	}

	return []AddonInfo{
		{
			ID:          AddonCore,
			Name:        "RuangKitCore Service",
			Description: "Native background daemon (" + ServiceManagerName() + ", zero Docker)",
			Installed:   coreSvc.Installed,
			Running:     coreSvc.Running,
			InstallPath: layout.CurrentExecutable(),
			StatusText:  coreSvc.Detail,
		},
		{
			ID:          AddonMosquitto,
			Name:        "Mosquitto Local MQTT",
			Description: "Loopback-only MQTT broker (127.0.0.1:1883) for Z2M & LAN sensors",
			Installed:   mosqInstalled,
			Running:     mosqSvc.Running,
			InstallPath: mosqBin,
			StatusText:  mosqStatus,
		},
		{
			ID:          AddonZigbee2MQTT,
			Name:        "Zigbee2MQTT (Native)",
			Description: "Direct Node.js Zigbee bridge + USB dongle auto-detect (no Docker)",
			Installed:   z2mInstalled,
			Running:     z2mSvc.Running,
			InstallPath: z2mDir,
			StatusText:  z2mStatus,
		},
		{
			ID:          AddonCloudflared,
			Name:        "Cloudflare Tunnel",
			Description: "Optional HTTPS tunnel for Direct Core Management without port-forwarding",
			Installed:   cfInstalled,
			Running:     cfSvc.Running,
			InstallPath: cfBin,
			StatusText:  cfStatus,
		},
		{
			ID:          AddonNgrok,
			Name:        "ngrok Free Tunnel",
			Description: "Instant HTTPS test URL for Core REST API (use [n] on Overview)",
			Installed:   ngrokInstalled,
			Running:     ngrokRunning,
			InstallPath: ngrokBin,
			StatusText:  ngrokStatus,
		},
	}
}

// InstallAddon installs and configures an allowlisted native addon for Linux, macOS, or Windows.
func InstallAddon(ctx context.Context, layout Layout, id AddonID) (string, error) {
	if err := layout.EnsureDirs(); err != nil {
		return "", err
	}
	switch id {
	case AddonCore:
		return InstallService(ctx, layout, CoreServiceSpec(layout))
	case AddonMosquitto:
		return installMosquitto(ctx, layout)
	case AddonZigbee2MQTT:
		return installZigbee2MQTT(ctx, layout)
	case AddonCloudflared:
		return installCloudflared(ctx, layout)
	case AddonNgrok:
		return InstallNgrok(ctx, layout)
	default:
		return "", fmt.Errorf("unknown addon %q (allowed: ruangkit-core, mosquitto, zigbee2mqtt, cloudflared, ngrok)", id)
	}
}

// ControlAddon runs start, stop, or restart on a managed native addon.
func ControlAddon(ctx context.Context, layout Layout, id AddonID, action string) (string, error) {
	svcName, err := addonServiceName(id)
	if err != nil {
		return "", err
	}
	return ControlService(ctx, layout, svcName, action)
}

// UninstallAddon stops and removes the service (and addon files for Zigbee2MQTT).
func UninstallAddon(ctx context.Context, layout Layout, id AddonID) (string, error) {
	svcName, err := addonServiceName(id)
	if err != nil {
		return "", err
	}
	msg, err := UninstallService(ctx, layout, svcName)
	if err != nil {
		return msg, err
	}
	if id == AddonZigbee2MQTT {
		_ = os.RemoveAll(filepath.Join(layout.AddonsDir, "zigbee2mqtt"))
	}
	return msg, nil
}

// UpdateAddon updates an installed addon (currently supports zigbee2mqtt git pull + rebuild).
func UpdateAddon(ctx context.Context, layout Layout, id AddonID) (string, error) {
	if id != AddonZigbee2MQTT {
		return "", fmt.Errorf("update supported for zigbee2mqtt (use `ruangkit-core update` for Core)")
	}
	z2mDir := filepath.Join(layout.AddonsDir, "zigbee2mqtt")
	if _, err := os.Stat(filepath.Join(z2mDir, ".git")); err != nil {
		return "", errors.New("zigbee2mqtt is not installed yet; install it first")
	}
	_, _ = ControlService(ctx, layout, "ruangkit-zigbee2mqtt", "stop")
	if out, err := runCmdInDir(ctx, z2mDir, "git", "pull", "--ff-only"); err != nil {
		return out, fmt.Errorf("git pull zigbee2mqtt: %w (%s)", err, out)
	}
	if err := buildZigbee2MQTT(ctx, z2mDir); err != nil {
		return "", err
	}
	_, _ = ControlService(ctx, layout, "ruangkit-zigbee2mqtt", "start")
	return "Updated and restarted Zigbee2MQTT in " + z2mDir, nil
}

func addonServiceName(id AddonID) (string, error) {
	switch id {
	case AddonCore:
		return "ruangkit-core", nil
	case AddonMosquitto:
		return "ruangkit-mosquitto", nil
	case AddonZigbee2MQTT:
		return "ruangkit-zigbee2mqtt", nil
	case AddonCloudflared:
		return "ruangkit-cloudflared", nil
	default:
		return "", fmt.Errorf("unknown addon %q", id)
	}
}

func runCmdInDir(ctx context.Context, dir, name string, args ...string) (string, error) {
	cCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(cCtx, name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func installMosquitto(ctx context.Context, layout Layout) (string, error) {
	mosqBin, err := exec.LookPath("mosquitto")
	if err != nil {
		if installErr := installOSPackage(ctx, "mosquitto"); installErr != nil {
			return "", installErr
		}
		mosqBin, err = exec.LookPath("mosquitto")
		if err != nil {
			// Check common Windows & macOS Homebrew paths
			candidates := []string{
				"/opt/homebrew/sbin/mosquitto",
				"/usr/local/sbin/mosquitto",
				`C:\Program Files\mosquitto\mosquitto.exe`,
			}
			for _, c := range candidates {
				if _, sErr := os.Stat(c); sErr == nil {
					mosqBin = c
					err = nil
					break
				}
			}
		}
		if err != nil {
			return "", errors.New("mosquitto installed but binary not found in PATH; restart shell or check package manager")
		}
	}

	mosqDir := filepath.Join(layout.AddonsDir, "mosquitto")
	if err := os.MkdirAll(mosqDir, 0o750); err != nil {
		return "", err
	}
	confPath := filepath.Join(mosqDir, "mosquitto.conf")
	dataPath := filepath.Join(mosqDir, "data")
	_ = os.MkdirAll(dataPath, 0o750)
	conf := fmt.Sprintf("# RuangKitCore Native Loopback-Only Mosquitto Config\nlistener 1883 127.0.0.1\nallow_anonymous true\npersistence true\npersistence_location %s/\n", filepath.ToSlash(dataPath))
	if err := os.WriteFile(confPath, []byte(conf), 0o640); err != nil {
		return "", err
	}

	msg, err := InstallService(ctx, layout, ServiceSpec{
		Name:        "ruangkit-mosquitto",
		Description: "RuangKitCore Local MQTT Broker (Loopback 127.0.0.1:1883)",
		ExecPath:    mosqBin,
		Args:        []string{"-c", confPath},
		WorkDir:     mosqDir,
		LogFile:     filepath.Join(layout.LogsDir, "mosquitto.log"),
	})
	if err != nil {
		return msg, err
	}
	return "Mosquitto ready on mqtt://127.0.0.1:1883 (" + msg + ")", nil
}

func installZigbee2MQTT(ctx context.Context, layout Layout) (string, error) {
	nodeBin, err := exec.LookPath("node")
	if err != nil {
		return "", errors.New("node.js 18+ is required for native Zigbee2MQTT (install Node.js LTS from nodejs.org or via brew/apt/winget)")
	}
	if _, err := exec.LookPath("git"); err != nil {
		return "", errors.New("git is required to install native Zigbee2MQTT")
	}

	z2mDir := filepath.Join(layout.AddonsDir, "zigbee2mqtt")
	if _, err := os.Stat(filepath.Join(z2mDir, "package.json")); err != nil {
		if out, cloneErr := runCmdInDir(ctx, layout.AddonsDir, "git", "clone", "--depth", "1", "https://github.com/Koenkk/zigbee2mqtt.git", z2mDir); cloneErr != nil {
			return out, fmt.Errorf("git clone zigbee2mqtt: %w (%s)", cloneErr, out)
		}
	}

	if err := buildZigbee2MQTT(ctx, z2mDir); err != nil {
		return "", err
	}

	dataDir := filepath.Join(z2mDir, "data")
	if err := os.MkdirAll(dataDir, 0o750); err != nil {
		return "", err
	}
	cfgPath := filepath.Join(dataDir, "configuration.yaml")
	if _, err := os.Stat(cfgPath); errors.Is(err, os.ErrNotExist) {
		serialPort := "tcp://127.0.0.1:6638"
		if detected := DetectSerialPorts(); len(detected) > 0 {
			serialPort = detected[0]
		}
		yamlCfg := fmt.Sprintf(`homeassistant:
  enabled: false
permit_join: false
mqtt:
  base_topic: zigbee2mqtt
  server: mqtt://127.0.0.1:1883
serial:
  port: %s
frontend:
  enabled: true
  port: 8081
advanced:
  log_level: info
`, serialPort)
		if err := os.WriteFile(cfgPath, []byte(yamlCfg), 0o640); err != nil {
			return "", err
		}
	}

	msg, err := InstallService(ctx, layout, ServiceSpec{
		Name:        "ruangkit-zigbee2mqtt",
		Description: "RuangKitCore Native Zigbee2MQTT Bridge",
		ExecPath:    nodeBin,
		Args:        []string{filepath.Join(z2mDir, "index.js")},
		WorkDir:     z2mDir,
		LogFile:     filepath.Join(layout.LogsDir, "zigbee2mqtt.log"),
	})
	if err != nil {
		return msg, err
	}
	return "Zigbee2MQTT installed & started (" + msg + "). Config: " + cfgPath, nil
}

func buildZigbee2MQTT(ctx context.Context, z2mDir string) error {
	if _, err := exec.LookPath("pnpm"); err == nil {
		if out, err := runCmdInDir(ctx, z2mDir, "pnpm", "install", "--frozen-lockfile"); err != nil {
			return fmt.Errorf("pnpm install zigbee2mqtt: %w (%s)", err, out)
		}
		if out, err := runCmdInDir(ctx, z2mDir, "pnpm", "run", "build"); err != nil {
			return fmt.Errorf("pnpm build zigbee2mqtt: %w (%s)", err, out)
		}
		return nil
	}
	if _, err := exec.LookPath("npm"); err == nil {
		if out, err := runCmdInDir(ctx, z2mDir, "npm", "ci"); err != nil {
			return fmt.Errorf("npm ci zigbee2mqtt: %w (%s)", err, out)
		}
		if out, err := runCmdInDir(ctx, z2mDir, "npm", "run", "build"); err != nil {
			return fmt.Errorf("npm build zigbee2mqtt: %w (%s)", err, out)
		}
		return nil
	}
	return errors.New("pnpm or npm is required to build Zigbee2MQTT")
}

func findCloudflaredBin(layout Layout) string {
	if p, err := exec.LookPath("cloudflared"); err == nil {
		return p
	}
	name := "cloudflared"
	if runtime.GOOS == "windows" {
		name = "cloudflared.exe"
	}
	local := filepath.Join(layout.BinDir, name)
	if _, err := os.Stat(local); err == nil {
		return local
	}
	return ""
}

func installCloudflared(ctx context.Context, layout Layout) (string, error) {
	if p := findCloudflaredBin(layout); p != "" {
		return "cloudflared already installed at " + p, nil
	}
	// Try OS package manager first on macOS/Windows, or direct official release binary on Linux/Windows
	if runtime.GOOS == "darwin" {
		if err := installOSPackage(ctx, "cloudflared"); err == nil {
			return "Installed cloudflared via Homebrew", nil
		}
	}
	if runtime.GOOS == "windows" {
		if err := installOSPackage(ctx, "Cloudflare.cloudflared"); err == nil {
			return "Installed cloudflared via winget", nil
		}
	}

	asset := ""
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "linux/amd64":
		asset = "cloudflared-linux-amd64"
	case "linux/arm64":
		asset = "cloudflared-linux-arm64"
	case "windows/amd64":
		asset = "cloudflared-windows-amd64.exe"
	default:
		return "", fmt.Errorf("install cloudflared manually for %s/%s via cloudflare.com", runtime.GOOS, runtime.GOARCH)
	}

	dlURL := "https://github.com/cloudflare/cloudflared/releases/latest/download/" + asset
	dstName := "cloudflared"
	if runtime.GOOS == "windows" {
		dstName = "cloudflared.exe"
	}
	dst := filepath.Join(layout.BinDir, dstName)
	if err := downloadFile(ctx, dlURL, dst, 0o755); err != nil {
		return "", err
	}
	return "Downloaded cloudflared to " + dst, nil
}

func installOSPackage(ctx context.Context, pkg string) error {
	switch runtime.GOOS {
	case "darwin":
		if _, err := exec.LookPath("brew"); err != nil {
			return errors.New("Homebrew (brew) is required on macOS to auto-install " + pkg)
		}
		out, err := runCmd(ctx, "brew", "install", pkg)
		if err != nil {
			return fmt.Errorf("brew install %s: %w (%s)", pkg, err, out)
		}
		return nil
	case "windows":
		if _, err := exec.LookPath("winget"); err == nil {
			wingetID := pkg
			if pkg == "mosquitto" {
				wingetID = "EclipseFoundation.Mosquitto"
			}
			out, err := runCmd(ctx, "winget", "install", "--id", wingetID, "--accept-source-agreements", "--accept-package-agreements", "--silent")
			if err == nil {
				return nil
			}
			return fmt.Errorf("winget install %s: %w (%s)", wingetID, err, out)
		}
		if _, err := exec.LookPath("choco"); err == nil {
			out, err := runCmd(ctx, "choco", "install", pkg, "-y")
			if err != nil {
				return fmt.Errorf("choco install %s: %w (%s)", pkg, err, out)
			}
			return nil
		}
		return errors.New("winget or chocolatey required on Windows to auto-install " + pkg)
	default:
		type pm struct {
			bin  string
			args []string
		}
		candidates := []pm{
			{bin: "apt-get", args: []string{"install", "-y", pkg}},
			{bin: "dnf", args: []string{"install", "-y", pkg}},
			{bin: "pacman", args: []string{"-S", "--noconfirm", pkg}},
			{bin: "apk", args: []string{"add", "--no-cache", pkg}},
		}
		for _, c := range candidates {
			if _, err := exec.LookPath(c.bin); err == nil {
				if os.Geteuid() != 0 {
					if _, sErr := exec.LookPath("sudo"); sErr == nil {
						out, err := runCmd(ctx, "sudo", append([]string{"-n", c.bin}, c.args...)...)
						if err != nil {
							return fmt.Errorf("sudo %s install %s failed (run installer with sudo or install `%s` manually): %s", c.bin, pkg, pkg, out)
						}
						return nil
					}
					return fmt.Errorf("root privileges required to install %s via %s", pkg, c.bin)
				}
				out, err := runCmd(ctx, c.bin, c.args...)
				if err != nil {
					return fmt.Errorf("%s install %s: %w (%s)", c.bin, pkg, err, out)
				}
				return nil
			}
		}
		return errors.New("no supported Linux package manager (apt-get/dnf/pacman/apk) found")
	}
}

func downloadFile(ctx context.Context, rawURL, dst string, mode os.FileMode) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 2 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("download %s returned HTTP %d", rawURL, resp.StatusCode)
	}

	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".rk-dl-*")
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

	if _, err := io.Copy(tmp, io.LimitReader(resp.Body, 256*1024*1024)); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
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
