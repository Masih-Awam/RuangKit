package tui

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/ruangkit/core/internal/client"
	"github.com/ruangkit/core/internal/envfile"
	"github.com/ruangkit/core/internal/sysmgr"
	"golang.org/x/term"
)

type Options struct {
	EnvPath string
	BaseURL string
	Token   string
}

func RunCLI(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("tui", flag.ContinueOnError)
	fs.SetOutput(stderr)
	envPath := fs.String("env", "", "Path to .env file")
	baseURL := fs.String("url", "", "RuangKitCore HTTP URL (default http://127.0.0.1:<CORE_PORT>)")
	token := fs.String("token", "", "RuangKitCore CORE_AUTH_TOKEN")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if err := Run(Options{
		EnvPath: *envPath,
		BaseURL: *baseURL,
		Token:   *token,
	}, stdout, stderr); err != nil {
		_, _ = fmt.Fprintf(stderr, "tui error: %v\n", err)
		return 1
	}
	return 0
}

func Run(opts Options, stdout, stderr io.Writer) error {
	fd := int(os.Stdin.Fd())
	if !term.IsTerminal(fd) {
		return fmt.Errorf("interactive TTY required; use `ruangkit-core env list|set|init` in non-interactive shells")
	}

	doc, err := envfile.Load(opts.EnvPath)
	if err != nil {
		return err
	}

	if !doc.Exists {
		// Inside Docker container without .env mounted, seed in-memory view from active container env
		if p := strings.TrimSpace(os.Getenv("PORT")); p != "" {
			_ = doc.Set("CORE_PORT", p)
		}
		for _, spec := range envfile.Schema() {
			if ev := strings.TrimSpace(os.Getenv(spec.Key)); ev != "" {
				_ = doc.Set(spec.Key, ev)
			}
		}
	}

	resolvedPort := ""
	if doc.Exists {
		resolvedPort = strings.TrimSpace(doc.Get("CORE_PORT"))
	}
	if resolvedPort == "" {
		resolvedPort = strings.TrimSpace(os.Getenv("CORE_PORT"))
	}
	if resolvedPort == "" {
		resolvedPort = strings.TrimSpace(os.Getenv("PORT"))
	}
	if resolvedPort == "" {
		resolvedPort = strings.TrimSpace(doc.Effective("CORE_PORT"))
	}
	if resolvedPort == "" {
		resolvedPort = "8080"
	}

	resolvedURL := strings.TrimSpace(opts.BaseURL)
	if resolvedURL == "" {
		resolvedURL = "http://127.0.0.1:" + resolvedPort
	}

	layout := sysmgr.ResolveLayout(opts.EnvPath)
	sysmgr.MigrateLegacyDBIfNeeded(layout)
	if strings.TrimSpace(doc.Get("CORE_AUTH_TOKEN")) == "" || doc.Get("CORE_AUTH_TOKEN") == "replace-with-strong-random-token" {
		_ = doc.Set("CORE_AUTH_TOKEN", envfile.GenerateAuthToken())
		if strings.TrimSpace(doc.Get("CLOUD_MQTT_CORE_KEY")) == "" {
			_ = doc.Set("CLOUD_MQTT_CORE_KEY", envfile.GenerateCoreKey())
		}
		if strings.TrimSpace(doc.Get("CORE_DB_PATH")) == "" || doc.Get("CORE_DB_PATH") == "./data/ruangkit-core.db" {
			_ = doc.Set("CORE_DB_PATH", layout.DBPath)
		}
		_ = doc.Save()
	} else if strings.TrimSpace(doc.Get("CORE_DB_PATH")) == "" || doc.Get("CORE_DB_PATH") == "./data/ruangkit-core.db" {
		_ = doc.Set("CORE_DB_PATH", layout.DBPath)
		_ = doc.Save()
	}

	resolvedToken := strings.TrimSpace(opts.Token)
	if resolvedToken == "" {
		resolvedToken = strings.TrimSpace(os.Getenv("CORE_AUTH_TOKEN"))
	}
	if resolvedToken == "" {
		resolvedToken = strings.TrimSpace(doc.Get("CORE_AUTH_TOKEN"))
	}

	oldState, err := term.MakeRaw(fd)
	if err != nil {
		return fmt.Errorf("enter raw terminal mode: %w", err)
	}
	defer func() {
		_, _ = fmt.Fprint(stdout, "\x1b[?2004l\x1b[?25h\x1b[?1049l")
		_ = term.Restore(fd, oldState)
	}()

	// Switch to alternate screen, hide cursor, and enable bracketed paste mode
	_, _ = fmt.Fprint(stdout, "\x1b[?1049h\x1b[?25l\x1b[?2004h")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	state := NewState(doc, resolvedURL, resolvedToken)
	api := client.New(resolvedURL, resolvedToken)

	keyCh := make(chan KeyEvent, 1024)
	go readKeyLoop(ctx, keyCh)

	resizeCh, stopResize := watchResize()
	defer stopResize()

	type asyncDone struct {
		fn func()
	}
	asyncCh := make(chan asyncDone, 16)

	var serveSess *sysmgr.ServeSession
	var ngrokSess *sysmgr.NgrokSession
	defer func() {
		if ngrokSess != nil {
			ngrokSess.Stop()
		}
		if serveSess != nil {
			serveSess.Stop()
		}
	}()

	runRefresh := func() {
		go func() {
			cCtx, cCancel := context.WithTimeout(ctx, 5*time.Second)
			defer cCancel()
			snap, err := api.State(cCtx)
			asyncCh <- asyncDone{fn: func() {
				state.ServeRunning = serveSess != nil && serveSess.Running()
				if ngrokSess != nil && !ngrokSess.Running() {
					state.NgrokRunning = false
					state.NgrokURL = ""
				}
				if err != nil {
					state.CoreOnline = false
					state.LastError = err.Error()
					return
				}
				state.ApplySnapshot(snap)
			}}
		}()
	}

	handleAsync := func(req *AsyncRequest) {
		if req == nil {
			return
		}
		switch req.Kind {
		case OpRefresh:
			runRefresh()
		case OpReconnectClient:
			api.SetCredentials(state.CoreURL, state.CoreToken)
			runRefresh()
		case OpPushEnvToCore:
			go func() {
				pCtx, pCancel := context.WithTimeout(ctx, 10*time.Second)
				defer pCancel()
				var pushed []string
				var errs []string

				if u := strings.TrimSpace(doc.Get("CLOUD_MQTT_URL")); u != "" {
					ms, _ := strconv.Atoi(doc.Get("CLOUD_MQTT_COALESCE_MS"))
					if err := api.ConfigureCloudMQTT(pCtx, u, doc.Get("CLOUD_MQTT_USER"), doc.Get("CLOUD_MQTT_PASS"), doc.Get("CLOUD_MQTT_CORE_KEY"), ms); err != nil {
						errs = append(errs, "cloud-mqtt: "+err.Error())
					} else {
						pushed = append(pushed, "cloud-mqtt")
					}
				}
				if u := strings.TrimSpace(doc.Get("LOCAL_MQTT_URL")); u != "" {
					if err := api.ConfigureLocalMQTT(pCtx, u, doc.Get("LOCAL_MQTT_USER"), doc.Get("LOCAL_MQTT_PASS")); err != nil {
						errs = append(errs, "local-mqtt: "+err.Error())
					} else {
						pushed = append(pushed, "local-mqtt")
					}
				}
				if u := strings.TrimSpace(doc.Get("ZIGBEE_MQTT_URL")); u != "" {
					if err := api.ConfigureZigbee(pCtx, u, doc.Get("ZIGBEE_MQTT_USER"), doc.Get("ZIGBEE_MQTT_PASS"), doc.Get("ZIGBEE_BASE_TOPIC")); err != nil {
						errs = append(errs, "zigbee: "+err.Error())
					} else {
						pushed = append(pushed, "zigbee")
					}
				}
				if cid, csec := strings.TrimSpace(doc.Get("TUYA_CLIENT_ID")), strings.TrimSpace(doc.Get("TUYA_CLIENT_SECRET")); cid != "" && csec != "" {
					if err := api.ConfigureTuyaCloud(pCtx, doc.Get("TUYA_REGION"), cid, csec, doc.Get("TUYA_UID")); err != nil {
						errs = append(errs, "tuya-cloud: "+err.Error())
					} else {
						pushed = append(pushed, "tuya-cloud")
					}
				}

				asyncCh <- asyncDone{fn: func() {
					if len(errs) > 0 {
						state.SetStatus("Push partial/failed: "+strings.Join(errs, "; "), true)
					} else if len(pushed) == 0 {
						state.SetStatus("No runtime broker/Tuya settings to push (CORE_PORT/TOKEN apply on restart)", false)
					} else {
						state.SetStatus("Applied live to Core: "+strings.Join(pushed, ", "), false)
					}
					runRefresh()
				}}
			}()
		case OpTuyaDiscover:
			state.SetStatus("Scanning LAN UDP 6666/6667 (9s)...", false)
			go func() {
				dCtx, dCancel := context.WithTimeout(ctx, 15*time.Second)
				defer dCancel()
				devs, err := api.DiscoverTuyaLAN(dCtx)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("LAN scan failed: "+err.Error(), true)
						return
					}
					state.SetStatus(fmt.Sprintf("LAN scan found %d device(s)", len(devs)), false)
					runRefresh()
				}}
			}()
		case OpTuyaCloudSync:
			state.SetStatus("Syncing Tuya Cloud OpenAPI...", false)
			go func() {
				yCtx, yCancel := context.WithTimeout(ctx, 15*time.Second)
				defer yCancel()
				devs, err := api.SyncTuyaCloud(yCtx)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("Tuya Cloud sync failed: "+err.Error(), true)
						return
					}
					state.SetStatus(fmt.Sprintf("Synced %d Tuya Cloud device(s)", len(devs)), false)
					runRefresh()
				}}
			}()
		case OpZigbeePermitJoin:
			go func() {
				jCtx, jCancel := context.WithTimeout(ctx, 6*time.Second)
				defer jCancel()
				err := api.PermitZigbeeJoin(jCtx, 60)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("Permit join failed: "+err.Error(), true)
						return
					}
					state.SetStatus("Zigbee permit_join opened for 60s", false)
					runRefresh()
				}}
			}()
		case OpToggleDevice:
			if req.Device == nil {
				return
			}
			dev := *req.Device
			go func() {
				tCtx, tCancel := context.WithTimeout(ctx, 6*time.Second)
				defer tCancel()
				var err error
				switch dev.Protocol {
				case "tuya-local":
					err = api.SetTuyaLocalDps(tCtx, dev.ID, dev.DpIndex, dev.NextSwitch)
				case "zigbee":
					err = api.SendZigbeeCommand(tCtx, dev.Name, map[string]any{"state": "TOGGLE"})
				}
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("Toggle failed: "+err.Error(), true)
						return
					}
					state.SetStatus("Sent toggle command to "+dev.Name, false)
					runRefresh()
				}}
			}()
		case OpInspectDB:
			tbl := req.Table
			go func() {
				bCtx, bCancel := context.WithTimeout(ctx, 5*time.Second)
				defer bCancel()
				insp, err := api.InspectDB(bCtx, tbl, 15)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("DB inspect failed: "+err.Error(), true)
						return
					}
					state.DBInspect = insp
				}}
			}()
		case OpRunConsole:
			cmd := req.Arg
			go func() {
				cCtx, cCancel := context.WithTimeout(ctx, 15*time.Second)
				defer cCancel()
				res, err := api.RunConsole(cCtx, cmd)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.ConsoleOut = "Error: " + err.Error()
						state.SetStatus("Console command failed", true)
						return
					}
					state.ConsoleOut = fmt.Sprintf("$ %s\n%s\n[trace %s]", res.Command, res.Output, res.TraceID)
					state.SetStatus("Executed: "+res.Command, res.ExitCode != 0)
				}}
			}()
		case OpRefreshAddons:
			layout := state.Layout
			go func() {
				aCtx, aCancel := context.WithTimeout(ctx, 10*time.Second)
				defer aCancel()
				items := sysmgr.ListAddons(aCtx, layout)
				ports := sysmgr.DetectSerialPorts()
				asyncCh <- asyncDone{fn: func() {
					state.Addons = items
					state.SerialPorts = ports
					if state.AddonCursor >= len(items) && len(items) > 0 {
						state.AddonCursor = len(items) - 1
					}
				}}
			}()
		case OpAddonInstall, OpAddonStart, OpAddonStop, OpAddonRestart, OpAddonUpdate, OpAddonUninstall:
			addonID := req.AddonID
			opKind := req.Kind
			layout := state.Layout
			state.AddonBusy = true
			state.AddonOutput = fmt.Sprintf("Running native operation on %s...", addonID)
			state.SetStatus("Working on "+string(addonID)+"...", false)
			go func() {
				var (
					msg string
					err error
				)
				switch opKind {
				case OpAddonInstall:
					msg, err = sysmgr.InstallAddon(ctx, layout, addonID)
				case OpAddonStart:
					msg, err = sysmgr.ControlAddon(ctx, layout, addonID, "start")
				case OpAddonStop:
					msg, err = sysmgr.ControlAddon(ctx, layout, addonID, "stop")
				case OpAddonRestart:
					msg, err = sysmgr.ControlAddon(ctx, layout, addonID, "restart")
				case OpAddonUpdate:
					msg, err = sysmgr.UpdateAddon(ctx, layout, addonID)
				case OpAddonUninstall:
					msg, err = sysmgr.UninstallAddon(ctx, layout, addonID)
				}
				items := sysmgr.ListAddons(ctx, layout)
				ports := sysmgr.DetectSerialPorts()
				asyncCh <- asyncDone{fn: func() {
					state.AddonBusy = false
					state.Addons = items
					state.SerialPorts = ports
					if err != nil {
						state.AddonOutput = "Error: " + err.Error()
						state.SetStatus(string(addonID)+" failed: "+err.Error(), true)
						return
					}
					state.AddonOutput = msg
					state.SetStatus(msg, false)
					runRefresh()
				}}
			}()
		case OpCoreCheckUpdate:
			updateURL := strings.TrimSpace(doc.Effective("RUANGKIT_UPDATE_URL"))
			state.AddonBusy = true
			state.SetStatus("Checking RuangKitCore updates...", false)
			go func() {
				uCtx, uCancel := context.WithTimeout(ctx, 15*time.Second)
				defer uCancel()
				res, err := sysmgr.CheckForUpdate(uCtx, updateURL)
				asyncCh <- asyncDone{fn: func() {
					state.AddonBusy = false
					if err != nil {
						state.AddonOutput = "Update check error: " + err.Error()
						state.SetStatus("Update check failed: "+err.Error(), true)
						return
					}
					if res.UpdateAvailable {
						state.UpdateStatus = fmt.Sprintf("Update available: v%s -> v%s (press [u] to update)", res.CurrentVersion, res.LatestVersion)
					} else {
						state.UpdateStatus = fmt.Sprintf("Up to date (v%s)", res.CurrentVersion)
					}
					state.AddonOutput = fmt.Sprintf("Current: v%s\nLatest:  v%s\nSource:  %s\nPrebuilt binary: %v", res.CurrentVersion, res.LatestVersion, res.SourceURL, res.BinaryAvailable)
					state.SetStatus(state.UpdateStatus, false)
				}}
			}()
		case OpCoreSelfUpdate:
			rawUpdateURL := strings.TrimSpace(doc.Effective("RUANGKIT_UPDATE_URL"))
			resolvedURL, rErr := sysmgr.ResolveUpdateBaseURL(rawUpdateURL)
			displayURL := resolvedURL
			if rErr != nil || displayURL == "" {
				displayURL = rawUpdateURL
			}
			layout := state.Layout
			state.AddonBusy = true
			state.AddonOutput = "Downloading & applying RuangKitCore update from auto (" + displayURL + ")..."
			state.SetStatus("Updating RuangKitCore...", false)
			go func() {
				msg, err := sysmgr.SelfUpdate(ctx, layout, rawUpdateURL)
				items := sysmgr.ListAddons(ctx, layout)
				asyncCh <- asyncDone{fn: func() {
					state.AddonBusy = false
					state.Addons = items
					if err != nil {
						state.AddonOutput = "Self-update error: " + err.Error()
						state.SetStatus("Self-update failed: "+err.Error(), true)
						return
					}
					state.AddonOutput = msg
					state.SetStatus(msg, false)
					runRefresh()
				}}
			}()
		case OpToggleServe:
			if state.ServeBusy {
				return
			}
			if serveSess != nil && serveSess.Running() {
				state.ServeBusy = true
				state.SetStatus("Stopping Core serve...", false)
				sess := serveSess
				serveSess = nil
				go func() {
					sess.Stop()
					asyncCh <- asyncDone{fn: func() {
						state.ServeBusy = false
						state.ServeRunning = false
						state.CoreOnline = false
						state.SetStatus("Stopped in-TUI Core server", false)
					}}
				}()
				return
			}
			state.ServeBusy = true
			state.SetStatus("Starting RuangKitCore daemon in background...", false)
			envOverrides := map[string]string{}
			for _, spec := range envfile.Schema() {
				if v := strings.TrimSpace(doc.Get(spec.Key)); v != "" {
					envOverrides[spec.Key] = v
				}
			}
			if envOverrides["CORE_AUTH_TOKEN"] == "" && state.CoreToken != "" {
				envOverrides["CORE_AUTH_TOKEN"] = state.CoreToken
			}
			if envOverrides["CORE_DB_PATH"] == "" || envOverrides["CORE_DB_PATH"] == "./data/ruangkit-core.db" {
				envOverrides["CORE_DB_PATH"] = state.Layout.DBPath
			}
			go func() {
				sess, err := sysmgr.StartServeProcess(state.Layout, envOverrides)
				if err == nil {
					time.Sleep(650 * time.Millisecond)
				}
				asyncCh <- asyncDone{fn: func() {
					state.ServeBusy = false
					if err != nil {
						state.ServeRunning = false
						state.SetStatus("Serve start failed: "+err.Error(), true)
						return
					}
					serveSess = sess
					state.ServeRunning = true
					state.SetStatus("Core serving on "+state.CoreURL, false)
					runRefresh()
				}}
			}()
		case OpToggleNgrok:
			if state.NgrokBusy {
				return
			}
			if ngrokSess != nil && ngrokSess.Running() {
				state.NgrokBusy = true
				state.SetStatus("Stopping ngrok tunnel...", false)
				sess := ngrokSess
				ngrokSess = nil
				go func() {
					sess.Stop()
					items := sysmgr.ListAddons(ctx, state.Layout)
					asyncCh <- asyncDone{fn: func() {
						state.NgrokBusy = false
						state.NgrokRunning = false
						state.NgrokURL = ""
						state.Addons = items
						state.SetStatus("Stopped ngrok tunnel", false)
					}}
				}()
				return
			}
			port := strings.TrimSpace(doc.Effective("CORE_PORT"))
			if port == "" {
				port = "8080"
			}
			authtoken := strings.TrimSpace(doc.Get("NGROK_AUTHTOKEN"))
			state.NgrokBusy = true
			state.NgrokError = ""
			state.SetStatus("Starting free ngrok tunnel (auto-installing if needed)...", false)
			go func() {
				nCtx, nCancel := context.WithTimeout(ctx, 2*time.Minute)
				defer nCancel()
				sess, err := sysmgr.StartNgrok(nCtx, state.Layout, port, authtoken)
				items := sysmgr.ListAddons(ctx, state.Layout)
				asyncCh <- asyncDone{fn: func() {
					state.NgrokBusy = false
					state.Addons = items
					if err != nil {
						state.NgrokRunning = false
						state.NgrokURL = ""
						if errors.Is(err, sysmgr.ErrNgrokAuthRequired) {
							state.NgrokError = "NGROK_AUTHTOKEN required"
							state.Prompt = PromptState{
								Kind:            PromptNgrokToken,
								Title:           "Free ngrok Authtoken Required",
								Hint:            "Paste free token from dashboard.ngrok.com/get-started/your-authtoken",
								Buffer:          []rune(doc.Get("NGROK_AUTHTOKEN")),
								Secret:          true,
								CanToggleSecret: true,
							}
							state.SetStatus("Enter free NGROK_AUTHTOKEN to get instant URL", true)
							return
						}
						state.NgrokError = err.Error()
						state.SetStatus("ngrok failed: "+err.Error(), true)
						return
					}
					ngrokSess = sess
					state.NgrokRunning = true
					state.NgrokURL = sess.PublicURL
					state.NgrokError = ""
					state.SetStatus("ngrok LIVE: "+sess.PublicURL, false)
				}}
			}()
		case OpCopyClipboard:
			val := req.Arg
			label := fallbackStr(req.Label, "value")
			if val == "" {
				state.SetStatus(label+" is empty — nothing to copy", true)
				return
			}
			_, _ = fmt.Fprint(stdout, sysmgr.OSC52Sequence(val))
			go func() {
				method, err := sysmgr.CopyToClipboard(ctx, val)
				asyncCh <- asyncDone{fn: func() {
					if err != nil {
						state.SetStatus("Copy failed: "+err.Error(), true)
						return
					}
					state.SetStatus(fmt.Sprintf("Copied %s (%d chars via %s)", label, len([]rune(val)), method), false)
				}}
			}()
		}
	}

	runRefresh()
	handleAsync(&AsyncRequest{Kind: OpRefreshAddons})

	draw := func() {
		w, h, err := term.GetSize(fd)
		if err != nil || w <= 0 || h <= 0 {
			w, h = 100, 30
		}
		_, _ = fmt.Fprint(stdout, Render(state, w, h))
	}

	draw()
	pollTicker := time.NewTicker(2 * time.Second)
	defer pollTicker.Stop()

	for !state.ShouldQuit {
		select {
		case ev := <-keyCh:
			_, h, err := term.GetSize(fd)
			if err != nil || h <= 0 {
				h = 30
			}
			for {
				req := state.HandleKey(ev, h-10)
				handleAsync(req)
				if state.ShouldQuit {
					break
				}
				select {
				case ev = <-keyCh:
				default:
					goto doneDrain
				}
			}
		doneDrain:
			draw()
		case <-resizeCh:
			draw()
		case done := <-asyncCh:
			done.fn()
			draw()
		case <-pollTicker.C:
			runRefresh()
		}
	}
	return nil
}
