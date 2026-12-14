package sysmgr

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
)

// InstallerSeedConfig can be bundled beside the installer (e.g. inside macOS .app or Linux .deb)
// to pre-fill non-secret Cloud URLs without modifying the compiled binary.
type InstallerSeedConfig struct {
	CloudBaseURL string `json:"cloudBaseUrl"`
	CloudMqttURL string `json:"cloudMqttUrl"`
}

// IsSetupExecutable returns true when the binary was invoked as a clickable Setup/Installer executable
// (e.g. RuangKitCore-Setup-windows-amd64.exe or RuangKitCore-Setup-linux-amd64).
func IsSetupExecutable(arg0 string) bool {
	base := strings.ToLower(filepath.Base(strings.TrimSpace(arg0)))
	return strings.Contains(base, "setup") || strings.Contains(base, "installer")
}

// InstallerWizardResult tells main.go whether to immediately launch the interactive TUI after install.
type InstallerWizardResult struct {
	ExitCode  int
	LaunchTUI bool
	EnvPath   string
}

// RunInstallerWizard guides the user through a native zero-Docker click-to-install flow:
// 1) Installs the executable into the OS bin directory and adds it to PATH
// 2) Creates a native Desktop / Applications launcher shortcut that opens `ruangkit-core tui`
// 3) Initializes native DataDir and .env (0600) with generated secrets
// 4) Optionally installs Core OS service, Mosquitto (127.0.0.1:1883), and Zigbee2MQTT
// 5) Immediately hands off to `ruangkit-core tui` in the same terminal window.
func RunInstallerWizard(args []string, stdin io.Reader, stdout, stderr io.Writer) InstallerWizardResult {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	fs.SetOutput(stderr)
	cloudURLFlag := fs.String("cloud-url", "", "RuangKit Cloud URL for updates")
	cloudMqttFlag := fs.String("cloud-mqtt", "", "Cloud MQTT Broker URL")
	configPathFlag := fs.String("config", "", "Optional path to installer-config.json")
	noTUI := fs.Bool("no-tui", false, "Exit after install without opening TUI")
	unattended := fs.Bool("yes", false, "Accept defaults non-interactively")
	if err := fs.Parse(args); err != nil {
		return InstallerWizardResult{ExitCode: 2}
	}

	layout := ResolveLayout("")
	seed := loadSeedConfig(*configPathFlag)
	cloudURL := firstNonEmpty(strings.TrimSpace(*cloudURLFlag), seed.CloudBaseURL, os.Getenv("RUANGKIT_UPDATE_URL"))
	cloudMqtt := firstNonEmpty(strings.TrimSpace(*cloudMqttFlag), seed.CloudMqttURL, os.Getenv("CLOUD_MQTT_URL"))

	_, _ = fmt.Fprintln(stdout, "")
	_, _ = fmt.Fprintf(stdout, "============================================================\n")
	_, _ = fmt.Fprintf(stdout, "  RuangKitCore v%s — Native Installer (%s/%s)\n", domain.CoreVersion, layout.OS, layout.Arch)
	_, _ = fmt.Fprintf(stdout, "  Zero Docker · Native Service (%s) · Built-in TUI\n", ServiceManagerName())
	_, _ = fmt.Fprintf(stdout, "============================================================\n\n")

	if err := layout.EnsureDirs(); err != nil {
		_, _ = fmt.Fprintf(stderr, "[ERROR] Failed creating data directory: %v\n", err)
		return InstallerWizardResult{ExitCode: 1}
	}

	// Step 1: Install binary into native bin dir
	if err := installSelfBinary(layout); err != nil {
		_, _ = fmt.Fprintf(stderr, "[ERROR] Failed installing binary: %v\n", err)
		return InstallerWizardResult{ExitCode: 1}
	}
	_, _ = fmt.Fprintf(stdout, "[1/4] Installed binary -> %s\n", layout.BinaryPath)

	// Step 2: Ensure PATH + native Desktop/Applications shortcut
	if pathMsg := ensureBinOnPath(layout); pathMsg != "" {
		_, _ = fmt.Fprintf(stdout, "      %s\n", pathMsg)
	}
	if shortcutMsg := createDesktopLauncher(layout); shortcutMsg != "" {
		_, _ = fmt.Fprintf(stdout, "[2/4] %s\n", shortcutMsg)
	} else {
		_, _ = fmt.Fprintf(stdout, "[2/4] CLI ready: run `ruangkit-core tui` anytime\n")
	}

	// Step 3: Initialize native .env (mode 0600)
	doc, err := envfile.Load(layout.EnvPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "[ERROR] Load .env failed: %v\n", err)
		return InstallerWizardResult{ExitCode: 1}
	}
	if strings.TrimSpace(doc.Get("CORE_AUTH_TOKEN")) == "" || doc.Get("CORE_AUTH_TOKEN") == "replace-with-strong-random-token" {
		_ = doc.Set("CORE_AUTH_TOKEN", envfile.GenerateAuthToken())
	}
	if strings.TrimSpace(doc.Get("CLOUD_MQTT_CORE_KEY")) == "" {
		_ = doc.Set("CLOUD_MQTT_CORE_KEY", envfile.GenerateCoreKey())
	}
	if strings.TrimSpace(doc.Get("CORE_DB_PATH")) == "" || doc.Get("CORE_DB_PATH") == "./data/ruangkit-core.db" {
		_ = doc.Set("CORE_DB_PATH", layout.DBPath)
	}
	if strings.TrimSpace(doc.Get("LOCAL_MQTT_URL")) == "" || doc.Get("LOCAL_MQTT_URL") == "mqtt://mosquitto:1883" {
		_ = doc.Set("LOCAL_MQTT_URL", "mqtt://127.0.0.1:1883")
	}
	if strings.TrimSpace(doc.Get("ZIGBEE_MQTT_URL")) == "" || doc.Get("ZIGBEE_MQTT_URL") == "mqtt://mosquitto:1883" {
		_ = doc.Set("ZIGBEE_MQTT_URL", "mqtt://127.0.0.1:1883")
	}
	if cloudURL != "" {
		_ = doc.Set("RUANGKIT_UPDATE_URL", cloudURL)
	}
	if cloudMqtt != "" {
		_ = doc.Set("CLOUD_MQTT_URL", cloudMqtt)
	}
	if err := doc.Save(); err != nil {
		_, _ = fmt.Fprintf(stderr, "[ERROR] Save .env failed: %v\n", err)
		return InstallerWizardResult{ExitCode: 1}
	}
	_, _ = fmt.Fprintf(stdout, "[3/4] Config ready   -> %s\n", doc.Path)
	_, _ = fmt.Fprintf(stdout, "      CoreKey:   %s\n", doc.Get("CLOUD_MQTT_CORE_KEY"))
	_, _ = fmt.Fprintf(stdout, "      AuthToken: %s\n\n", doc.Get("CORE_AUTH_TOKEN"))

	// Step 4: Quick optional component selection (Service, Mosquitto, Zigbee2MQTT)
	reader := bufio.NewReader(stdin)
	installCoreSvc := true
	installMosq := false
	installZ2M := false

	if !*unattended {
		_, _ = fmt.Fprintln(stdout, "[4/4] Quick Setup (press Enter for default — you can also manage addons later in TUI Tab [6]):")
		installCoreSvc = promptYesNo(reader, stdout, "      Install & start RuangKitCore background service?", true)
		installMosq = promptYesNo(reader, stdout, "      Install local Mosquitto MQTT broker (127.0.0.1:1883)?", false)
		installZ2M = promptYesNo(reader, stdout, "      Install native Zigbee2MQTT (requires Node.js & git)?", false)
		_, _ = fmt.Fprintln(stdout, "")
	}

	ctx := context.Background()
	if installCoreSvc {
		if msg, err := InstallService(ctx, layout, CoreServiceSpec(layout)); err != nil {
			_, _ = fmt.Fprintf(stdout, "      [WARN] Core service: %v (you can start it from TUI Tab [6])\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "      [OK] %s\n", msg)
		}
	}
	if installMosq {
		if msg, err := InstallAddon(ctx, layout, AddonMosquitto); err != nil {
			_, _ = fmt.Fprintf(stdout, "      [WARN] Mosquitto: %v\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "      [OK] %s\n", msg)
		}
	}
	if installZ2M {
		if msg, err := InstallAddon(ctx, layout, AddonZigbee2MQTT); err != nil {
			_, _ = fmt.Fprintf(stdout, "      [WARN] Zigbee2MQTT: %v\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "      [OK] %s\n", msg)
		}
	}

	_, _ = fmt.Fprintln(stdout, "\nInstall complete! Opening RuangKitCore TUI (Tab [6] manages Addons & Updates)...")
	return InstallerWizardResult{
		ExitCode:  0,
		LaunchTUI: !*noTUI,
		EnvPath:   doc.Path,
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func promptYesNo(r *bufio.Reader, out io.Writer, question string, defaultYes bool) bool {
	hint := "[y/N]"
	if defaultYes {
		hint = "[Y/n]"
	}
	_, _ = fmt.Fprintf(out, "%s %s: ", question, hint)
	line, err := r.ReadString('\n')
	if err != nil && strings.TrimSpace(line) == "" {
		return defaultYes
	}
	ans := strings.ToLower(strings.TrimSpace(line))
	if ans == "" {
		return defaultYes
	}
	return ans == "y" || ans == "yes"
}

func loadSeedConfig(explicitPath string) InstallerSeedConfig {
	var candidates []string
	if strings.TrimSpace(explicitPath) != "" {
		candidates = append(candidates, strings.TrimSpace(explicitPath))
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates,
			filepath.Join(exeDir, "installer-config.json"),
			filepath.Join(exeDir, "..", "Resources", "installer-config.json"),
		)
	}
	for _, p := range candidates {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var cfg InstallerSeedConfig
		if err := json.Unmarshal(raw, &cfg); err == nil {
			return cfg
		}
	}
	return InstallerSeedConfig{}
}

func installSelfBinary(layout Layout) error {
	src, err := os.Executable()
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(src); err == nil {
		src = resolved
	}
	dst := layout.BinaryPath
	if samePath(src, dst) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	staged := dst + ".new"
	if err := copyFile(src, staged, 0o755); err != nil {
		return err
	}
	backup := dst + ".old"
	_ = os.Remove(backup)
	if _, err := os.Stat(dst); err == nil {
		_ = os.Rename(dst, backup)
	}
	if err := os.Rename(staged, dst); err != nil {
		_ = os.Rename(backup, dst)
		_ = os.Remove(staged)
		return err
	}
	_ = os.Remove(backup)
	return nil
}

func samePath(a, b string) bool {
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

func copyFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Chmod(mode); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func ensureBinOnPath(layout Layout) string {
	switch runtime.GOOS {
	case "windows":
		ps := fmt.Sprintf(
			`$b = %q; $p = [Environment]::GetEnvironmentVariable('Path','User'); if ([string]::IsNullOrWhiteSpace($p) -or ($p -split ';' | Where-Object { $_ -ieq $b }).Count -eq 0) { $n = if ([string]::IsNullOrWhiteSpace($p)) { $b } else { "$p;$b" }; [Environment]::SetEnvironmentVariable('Path',$n,'User') }`,
			layout.BinDir,
		)
		if _, err := runCmd(context.Background(), "powershell", "-NoProfile", "-Command", ps); err == nil {
			return "Added " + layout.BinDir + " to Windows User PATH"
		}
		return ""
	default:
		exportLine := fmt.Sprintf(`export PATH="%s:$PATH"`, layout.BinDir)
		updated := false
		for _, rc := range []string{".zshrc", ".bashrc", ".profile"} {
			p := filepath.Join(layout.HomeDir, rc)
			raw, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			if strings.Contains(string(raw), layout.BinDir) {
				continue
			}
			f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0o644)
			if err == nil {
				_, _ = fmt.Fprintf(f, "\n# Added by RuangKitCore installer\n%s\n", exportLine)
				_ = f.Close()
				updated = true
			}
		}
		if updated {
			return "Added " + layout.BinDir + " to shell PATH"
		}
		return ""
	}
}

func createDesktopLauncher(layout Layout) string {
	switch runtime.GOOS {
	case "windows":
		ps := fmt.Sprintf(`
$ws = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'RuangKitCore.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'RuangKitCore.lnk')
)
foreach ($t in $targets) {
  $s = $ws.CreateShortcut($t)
  $s.TargetPath = %q
  $s.Arguments = 'tui'
  $s.WorkingDirectory = %q
  $s.Description = 'RuangKitCore Interactive TUI'
  $s.Save()
}`, layout.BinaryPath, layout.DataDir)
		if _, err := runCmd(context.Background(), "powershell", "-NoProfile", "-Command", ps); err == nil {
			return "Created Desktop & Start Menu shortcuts (RuangKitCore)"
		}
		return ""

	case "darwin":
		appDir := filepath.Join(layout.HomeDir, "Applications", "RuangKitCore.app")
		macOSDir := filepath.Join(appDir, "Contents", "MacOS")
		if err := os.MkdirAll(macOSDir, 0o755); err != nil {
			return ""
		}
		plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>RuangKitCore</string>
  <key>CFBundleDisplayName</key><string>RuangKitCore</string>
  <key>CFBundleIdentifier</key><string>io.ruangkit.core.tui</string>
  <key>CFBundleVersion</key><string>` + domain.CoreVersion + `</string>
  <key>CFBundleExecutable</key><string>launch-tui</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`
		launcher := fmt.Sprintf("#!/bin/sh\nosascript -e 'tell application \"Terminal\" to do script \"\\\"%s\\\" tui\"' -e 'tell application \"Terminal\" to activate'\n", layout.BinaryPath)
		_ = os.WriteFile(filepath.Join(appDir, "Contents", "Info.plist"), []byte(plist), 0o644)
		_ = os.WriteFile(filepath.Join(macOSDir, "launch-tui"), []byte(launcher), 0o755)
		return "Created macOS app shortcut -> " + appDir

	default:
		appsDir := filepath.Join(layout.HomeDir, ".local", "share", "applications")
		if err := os.MkdirAll(appsDir, 0o755); err != nil {
			return ""
		}
		desktopPath := filepath.Join(appsDir, "ruangkit-core.desktop")
		entry := fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=RuangKitCore
Comment=RuangKitCore Edge IoT Gateway TUI
Exec=%s tui
Terminal=true
Categories=Utility;Network;
`, layout.BinaryPath)
		if err := os.WriteFile(desktopPath, []byte(entry), 0o644); err == nil {
			return "Created Linux desktop launcher -> " + desktopPath
		}
		return ""
	}
}
