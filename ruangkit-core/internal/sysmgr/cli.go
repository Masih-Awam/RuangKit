package sysmgr

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
)

// RunServiceCLI handles `ruangkit-core service <install|start|stop|restart|status|uninstall>`.
func RunServiceCLI(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		_, _ = fmt.Fprintln(stdout, "Usage: ruangkit-core service <install|start|stop|restart|status|uninstall> [--env .env]")
		return 0
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	fs := flag.NewFlagSet("service "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	envPath := fs.String("env", "", "Path to .env file")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}

	layout := ResolveLayout(*envPath)
	ctx := context.Background()

	switch sub {
	case "install":
		msg, err := InstallService(ctx, layout, CoreServiceSpec(layout))
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "service install error: %v\n", err)
			return 1
		}
		_, _ = fmt.Fprintln(stdout, msg)
		return 0
	case "uninstall":
		msg, err := UninstallService(ctx, layout, "ruangkit-core")
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "service uninstall error: %v\n", err)
			return 1
		}
		_, _ = fmt.Fprintln(stdout, msg)
		return 0
	case "start", "stop", "restart":
		msg, err := ControlService(ctx, layout, "ruangkit-core", sub)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "service %s error: %v\n", sub, err)
			return 1
		}
		_, _ = fmt.Fprintln(stdout, msg)
		return 0
	case "status":
		st := GetServiceStatus(ctx, layout, "ruangkit-core")
		_, _ = fmt.Fprintf(stdout, "Service:   %s (%s)\nInstalled: %v\nRunning:   %v\nDetail:    %s\nDataDir:   %s\nEnvFile:   %s\n",
			st.Name, st.Manager, st.Installed, st.Running, st.Detail, layout.DataDir, layout.EnvPath)
		return 0
	default:
		_, _ = fmt.Fprintf(stderr, "unknown service action %q\n", sub)
		return 2
	}
}

// RunAddonCLI handles `ruangkit-core addon <list|install|start|stop|restart|update|uninstall> [name]`.
func RunAddonCLI(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		_, _ = fmt.Fprintln(stdout, "Usage: ruangkit-core addon <list|install|start|stop|restart|update|uninstall> [mosquitto|zigbee2mqtt|cloudflared]")
		return 0
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	fs := flag.NewFlagSet("addon "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	envPath := fs.String("env", "", "Path to .env file")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}

	layout := ResolveLayout(*envPath)
	ctx := context.Background()

	if sub == "list" || sub == "status" {
		items := ListAddons(ctx, layout)
		_, _ = fmt.Fprintf(stdout, "Native Addons (%s/%s | manager=%s | zero Docker):\n", layout.OS, layout.Arch, ServiceManagerName())
		for _, item := range items {
			state := "not-installed"
			if item.Running {
				state = "running"
			} else if item.Installed {
				state = "stopped"
			}
			_, _ = fmt.Fprintf(stdout, "  %-16s [%-13s] %s — %s\n", item.ID, state, item.Name, item.StatusText)
		}
		if ports := DetectSerialPorts(); len(ports) > 0 {
			_, _ = fmt.Fprintf(stdout, "\nDetected USB/Serial Ports: %s\n", strings.Join(ports, ", "))
		}
		return 0
	}

	rem := fs.Args()
	if len(rem) < 1 {
		_, _ = fmt.Fprintf(stderr, "addon name required (mosquitto | zigbee2mqtt | cloudflared)\n")
		return 2
	}
	id := AddonID(strings.ToLower(strings.TrimSpace(rem[0])))

	var (
		msg string
		err error
	)
	switch sub {
	case "install":
		msg, err = InstallAddon(ctx, layout, id)
	case "start", "stop", "restart":
		msg, err = ControlAddon(ctx, layout, id, sub)
	case "update":
		msg, err = UpdateAddon(ctx, layout, id)
	case "uninstall", "remove":
		msg, err = UninstallAddon(ctx, layout, id)
	default:
		_, _ = fmt.Fprintf(stderr, "unknown addon subcommand %q\n", sub)
		return 2
	}
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "addon %s %s failed: %v\n", sub, id, err)
		return 1
	}
	_, _ = fmt.Fprintln(stdout, msg)
	return 0
}

// RunUpdateCLI handles `ruangkit-core update [--check] [--url https://...]`.
func RunUpdateCLI(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("update", flag.ContinueOnError)
	fs.SetOutput(stderr)
	checkOnly := fs.Bool("check", false, "Only check if a newer version is available")
	updateURL := fs.String("url", "", "Optional custom update URL (built-in auto-update URL is used by default)")
	envPath := fs.String("env", "", "Path to .env file")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	layout := ResolveLayout(*envPath)
	baseURL := strings.TrimSpace(*updateURL)
	if baseURL == "" {
		baseURL = strings.TrimSpace(os.Getenv("RUANGKIT_UPDATE_URL"))
	}
	if baseURL == "" {
		if doc, err := envfile.Load(layout.EnvPath); err == nil {
			baseURL = strings.TrimSpace(doc.Get("RUANGKIT_UPDATE_URL"))
		}
	}

	ctx := context.Background()
	if *checkOnly {
		res, err := CheckForUpdate(ctx, baseURL)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "update check failed: %v\n", err)
			return 1
		}
		_, _ = fmt.Fprintf(stdout, "Current: v%s | Latest: v%s | Update available: %v | Prebuilt binary: %v | Source: %s\n",
			res.CurrentVersion, res.LatestVersion, res.UpdateAvailable, res.BinaryAvailable, res.SourceURL)
		return 0
	}

	msg, err := SelfUpdate(ctx, layout, baseURL)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "update failed: %v\n", err)
		return 1
	}
	_, _ = fmt.Fprintln(stdout, msg)
	return 0
}

// RunSetupCLI bootstraps native directories, initializes .env (0600), and optionally installs the OS service.
func RunSetupCLI(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("setup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	envPath := fs.String("env", "", "Path to .env file")
	cloudURL := fs.String("cloud-url", "", "Optional RuangKit Cloud URL (accepted for compatibility; updates use built-in URL)")
	cloudMqtt := fs.String("cloud-mqtt", "", "Cloud MQTT Broker URL (e.g. mqtts://broker.example.com:8883)")
	installSvc := fs.Bool("service", false, "Install and start native OS background service")
	withMosquitto := fs.Bool("mosquitto", false, "Also install native Mosquitto local broker (127.0.0.1:1883)")
	withZ2M := fs.Bool("zigbee2mqtt", false, "Also install native Zigbee2MQTT (no Docker)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	_ = cloudURL

	layout := ResolveLayout(*envPath)
	if err := layout.EnsureDirs(); err != nil {
		_, _ = fmt.Fprintf(stderr, "setup dir error: %v\n", err)
		return 1
	}
	MigrateLegacyDBIfNeeded(layout)

	doc, err := envfile.Load(layout.EnvPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "load env error: %v\n", err)
		return 1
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
	if strings.TrimSpace(*cloudMqtt) != "" {
		_ = doc.Set("CLOUD_MQTT_URL", strings.TrimSpace(*cloudMqtt))
	}
	if err := doc.Save(); err != nil {
		_, _ = fmt.Fprintf(stderr, "save env error: %v\n", err)
		return 1
	}

	_, _ = fmt.Fprintf(stdout, "RuangKitCore v%s native setup ready (%s/%s)\n", domain.CoreVersion, layout.OS, layout.Arch)
	_, _ = fmt.Fprintf(stdout, "  DataDir:   %s\n", layout.DataDir)
	_, _ = fmt.Fprintf(stdout, "  EnvFile:   %s (mode 0600)\n", doc.Path)
	_, _ = fmt.Fprintf(stdout, "  DBFile:    %s\n", doc.Get("CORE_DB_PATH"))
	_, _ = fmt.Fprintf(stdout, "  CoreKey:   %s\n", doc.Get("CLOUD_MQTT_CORE_KEY"))
	_, _ = fmt.Fprintf(stdout, "  AuthToken: %s\n", doc.Get("CORE_AUTH_TOKEN"))

	ctx := context.Background()
	if *withMosquitto {
		msg, err := InstallAddon(ctx, layout, AddonMosquitto)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "  Mosquitto warning: %v\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "  Mosquitto: %s\n", msg)
		}
	}
	if *withZ2M {
		msg, err := InstallAddon(ctx, layout, AddonZigbee2MQTT)
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "  Zigbee2MQTT warning: %v\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "  Zigbee2MQTT: %s\n", msg)
		}
	}
	if *installSvc {
		msg, err := InstallService(ctx, layout, CoreServiceSpec(layout))
		if err != nil {
			_, _ = fmt.Fprintf(stderr, "  Service warning: %v\n", err)
		} else {
			_, _ = fmt.Fprintf(stdout, "  Service: %s\n", msg)
		}
	}
	_, _ = fmt.Fprintln(stdout, "\nNext: launch interactive TUI with `ruangkit-core tui` (Tab [6] manages Addons, Z2M & Updates).")
	return 0
}
