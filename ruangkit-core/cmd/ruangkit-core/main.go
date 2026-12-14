package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ruangkit/core/internal/adapter/cloudmqtt"
	mqttadapter "github.com/ruangkit/core/internal/adapter/mqtt"
	sqlitestore "github.com/ruangkit/core/internal/adapter/sqlite"
	"github.com/ruangkit/core/internal/adapter/transport"
	"github.com/ruangkit/core/internal/adapter/tuyacloud"
	"github.com/ruangkit/core/internal/adapter/tuyalocal"
	"github.com/ruangkit/core/internal/adapter/zigbee"
	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
	"github.com/ruangkit/core/internal/sysmgr"
	"github.com/ruangkit/core/internal/tui"
	"github.com/ruangkit/core/internal/usecase"
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envIntOr(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}

// seedProcessEnvFromDotEnv loads variables from local or native .env only when not already set in environment.
func seedProcessEnvFromDotEnv() {
	layout := sysmgr.ResolveLayout("")
	doc, err := envfile.Load(layout.EnvPath)
	if err != nil || !doc.Exists {
		return
	}
	for _, spec := range envfile.Schema() {
		if os.Getenv(spec.Key) == "" {
			if val := strings.TrimSpace(doc.Get(spec.Key)); val != "" {
				_ = os.Setenv(spec.Key, val)
			}
		}
	}
	for _, k := range doc.ExtraOrder {
		if os.Getenv(k) == "" {
			if val := strings.TrimSpace(doc.Extra[k]); val != "" {
				_ = os.Setenv(k, val)
			}
		}
	}
}

func printCLIHelp() {
	fmt.Println("RuangKitCore — Native Cross-Platform Edge IoT Gateway (Zero Docker) + Terminal UI")
	fmt.Println("")
	fmt.Println("Usage:")
	fmt.Println("  ruangkit-core [serve]                 Start headless Core daemon (Dual MQTT + local REST)")
	fmt.Println("  ruangkit-core tui [flags]             Launch interactive Terminal UI (.env, devices, addons & updates)")
	fmt.Println("  ruangkit-core install [flags]         Run native click-to-install wizard (PATH, shortcuts, service, TUI)")
	fmt.Println("  ruangkit-core setup [flags]           Initialize native directories, .env, optional OS service & addons")
	fmt.Println("  ruangkit-core service <action>        Manage native OS service (install|start|stop|restart|status|uninstall)")
	fmt.Println("  ruangkit-core addon <action> [name]   Manage native addons (mosquitto|zigbee2mqtt|cloudflared) without Docker")
	fmt.Println("  ruangkit-core update [--check]        Check or apply RuangKitCore self-update from RuangKit Cloud")
	fmt.Println("  ruangkit-core env <subcommand>        Non-interactive .env setup & token generator")
	fmt.Println("  ruangkit-core version                 Print version and native platform")
	fmt.Println("")
	fmt.Println("TUI Flags:")
	fmt.Println("  --env <path>      Path to .env file (default: ./.env or native data dir)")
	fmt.Println("  --url <url>       Live Core URL (default: http://127.0.0.1:<CORE_PORT>)")
	fmt.Println("  --token <token>   Bearer CORE_AUTH_TOKEN")
}

func runInstallerAndMaybeTUI(args []string) {
	res := sysmgr.RunInstallerWizard(args, os.Stdin, os.Stdout, os.Stderr)
	if res.ExitCode != 0 {
		os.Exit(res.ExitCode)
	}
	if res.LaunchTUI {
		tuiArgs := []string{}
		if res.EnvPath != "" {
			tuiArgs = append(tuiArgs, "--env", res.EnvPath)
		}
		os.Exit(tui.RunCLI(tuiArgs, os.Stdout, os.Stderr))
	}
	os.Exit(0)
}

func main() {
	if len(os.Args) == 1 && sysmgr.IsSetupExecutable(os.Args[0]) {
		runInstallerAndMaybeTUI(nil)
		return
	}

	if len(os.Args) > 1 {
		switch strings.ToLower(strings.TrimSpace(os.Args[1])) {
		case "tui":
			os.Exit(tui.RunCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "install", "installer":
			runInstallerAndMaybeTUI(os.Args[2:])
			return
		case "env":
			os.Exit(envfile.RunCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "setup":
			os.Exit(sysmgr.RunSetupCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "service":
			os.Exit(sysmgr.RunServiceCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "addon", "addons":
			os.Exit(sysmgr.RunAddonCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "update":
			os.Exit(sysmgr.RunUpdateCLI(os.Args[2:], os.Stdout, os.Stderr))
		case "version", "-v", "--version":
			layout := sysmgr.ResolveLayout("")
			fmt.Printf("ruangkit-core v%s (%s/%s | service=%s)\n", domain.CoreVersion, layout.OS, layout.Arch, sysmgr.ServiceManagerName())
			return
		case "help", "-h", "--help":
			printCLIHelp()
			return
		case "serve":
			// continue to runServer
		default:
			fmt.Fprintf(os.Stderr, "Unknown subcommand %q\n\n", os.Args[1])
			printCLIHelp()
			os.Exit(2)
		}
	}

	runServer()
}

func runServer() {
	seedProcessEnvFromDotEnv()

	layout := sysmgr.ResolveLayout("")
	sysmgr.MigrateLegacyDBIfNeeded(layout)
	port := envOr("PORT", envOr("CORE_PORT", "8080"))
	authToken := strings.TrimSpace(os.Getenv("CORE_AUTH_TOKEN"))
	if authToken == "" || authToken == "replace-with-strong-random-token" {
		_ = layout.EnsureDirs()
		doc, err := envfile.Load(layout.EnvPath)
		if err == nil {
			existing := strings.TrimSpace(doc.Get("CORE_AUTH_TOKEN"))
			if existing == "" || existing == "replace-with-strong-random-token" {
				authToken = envfile.GenerateAuthToken()
				_ = doc.Set("CORE_AUTH_TOKEN", authToken)
				if strings.TrimSpace(doc.Get("CLOUD_MQTT_CORE_KEY")) == "" {
					_ = doc.Set("CLOUD_MQTT_CORE_KEY", envfile.GenerateCoreKey())
				}
				if strings.TrimSpace(doc.Get("CORE_DB_PATH")) == "" || doc.Get("CORE_DB_PATH") == "./data/ruangkit-core.db" {
					_ = doc.Set("CORE_DB_PATH", layout.DBPath)
				}
				if saveErr := doc.Save(); saveErr == nil {
					log.Printf("Auto-generated CORE_AUTH_TOKEN and saved to %s (mode 0600)", doc.Path)
				} else {
					log.Printf("Auto-generated ephemeral CORE_AUTH_TOKEN (save .env warning: %v)", saveErr)
				}
			} else {
				authToken = existing
			}
		} else {
			authToken = envfile.GenerateAuthToken()
			log.Printf("Auto-generated ephemeral CORE_AUTH_TOKEN (load .env warning: %v)", err)
		}
		_ = os.Setenv("CORE_AUTH_TOKEN", authToken)
		log.Printf("CORE_AUTH_TOKEN=%s", authToken)
	}

	dbPath := strings.TrimSpace(os.Getenv("CORE_DB_PATH"))
	if dbPath == "" || dbPath == "./data/ruangkit-core.db" {
		dbPath = layout.DBPath
	}
	store, err := sqlitestore.NewStore(dbPath)
	if err != nil {
		log.Fatalf("sqlite store init failed: %v", err)
	}

	core := usecase.NewCoreService(store)
	localMqttDriver := mqttadapter.NewDriver(mqttadapter.Config{}, core)
	cloudMqttDriver := cloudmqtt.NewDriver(cloudmqtt.Config{
		CoreKey:    os.Getenv("CLOUD_MQTT_CORE_KEY"),
		CoalesceMs: envIntOr("CLOUD_MQTT_COALESCE_MS", 120),
	}, core)
	tuyaCloudDriver := tuyacloud.NewDriver(tuyacloud.Config{}, core)
	tuyaLocalDriver := tuyalocal.NewDriver(core)
	zigbeeDriver := zigbee.NewDriver(zigbee.Config{}, core)

	core.AttachAllDrivers(localMqttDriver, cloudMqttDriver, tuyaCloudDriver, tuyaLocalDriver, zigbeeDriver)

	localBrokerURL := os.Getenv("LOCAL_MQTT_URL")
	localBrokerUser := os.Getenv("LOCAL_MQTT_USER")
	localBrokerPass := os.Getenv("LOCAL_MQTT_PASS")
	zigbeeBrokerURL := envOr("ZIGBEE_MQTT_URL", localBrokerURL)

	core.Bootstrap(context.Background(), usecase.EnvSeed{
		CoreName:           envOr("CORE_NAME", "Home Core"),
		MqttBrokerURL:      localBrokerURL,
		MqttUsername:       localBrokerUser,
		MqttPassword:       localBrokerPass,
		CloudMqttBrokerURL: os.Getenv("CLOUD_MQTT_URL"),
		CloudMqttUsername:  os.Getenv("CLOUD_MQTT_USER"),
		CloudMqttPassword:  os.Getenv("CLOUD_MQTT_PASS"),
		CloudMqttCoreKey:   os.Getenv("CLOUD_MQTT_CORE_KEY"),
		CloudCoalesceMs:    envIntOr("CLOUD_MQTT_COALESCE_MS", 120),
		TuyaRegion:         envOr("TUYA_REGION", "sg"),
		TuyaClientID:       os.Getenv("TUYA_CLIENT_ID"),
		TuyaSecret:         os.Getenv("TUYA_CLIENT_SECRET"),
		TuyaUID:            os.Getenv("TUYA_UID"),
		ZigbeeBroker:       zigbeeBrokerURL,
		ZigbeeUsername:     os.Getenv("ZIGBEE_MQTT_USER"),
		ZigbeePassword:     os.Getenv("ZIGBEE_MQTT_PASS"),
		ZigbeeTopic:        envOr("ZIGBEE_BASE_TOPIC", "zigbee2mqtt"),
	})
	core.Emit(domain.LogInfo, domain.ModSystem, "RuangKitCore headless daemon booted on :"+port+" (SQLite: "+store.DBPath()+")", "", domain.CreateTraceparent())

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           transport.NewServer(authToken, core).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("RuangKitCore headless daemon listening on http://0.0.0.0:%s (Dual MQTT + local REST, SQLite %s)", port, store.DBPath())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	cloudMqttDriver.Close()
	localMqttDriver.Close()
	tuyaCloudDriver.Close()
	tuyaLocalDriver.Close()
	zigbeeDriver.Close()
	_ = store.Close()
}
