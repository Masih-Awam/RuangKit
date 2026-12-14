package tui

import (
	"fmt"
	"strings"
	"time"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
	"github.com/ruangkit/core/internal/sysmgr"
)

type TabID int

const (
	TabOverview TabID = iota
	TabEnv
	TabLogs
	TabDevices
	TabConsole
	TabAddons
)

type PromptKind int

const (
	PromptNone PromptKind = iota
	PromptEnvEdit
	PromptConsoleCmd
	PromptConnectURL
	PromptConnectToken
)

type PromptState struct {
	Kind   PromptKind
	Key    string
	Title  string
	Hint   string
	Buffer []rune
	Secret bool
}

type UnifiedDeviceRow struct {
	Protocol   string // tuya-local | tuya-cloud | zigbee
	ID         string
	Name       string
	Online     bool
	Detail     string
	CanToggle  bool
	NextSwitch bool
	DpIndex    int
}

type AsyncOpKind int

const (
	OpNone AsyncOpKind = iota
	OpRefresh
	OpPushEnvToCore
	OpTuyaDiscover
	OpTuyaCloudSync
	OpZigbeePermitJoin
	OpToggleDevice
	OpRunConsole
	OpInspectDB
	OpReconnectClient
	OpRefreshAddons
	OpAddonInstall
	OpAddonStart
	OpAddonStop
	OpAddonRestart
	OpAddonUpdate
	OpAddonUninstall
	OpCoreCheckUpdate
	OpCoreSelfUpdate
)

type AsyncRequest struct {
	Kind    AsyncOpKind
	Arg     string
	Device  *UnifiedDeviceRow
	Table   string
	AddonID sysmgr.AddonID
}

type State struct {
	ActiveTab     TabID
	EnvDoc        *envfile.Document
	EnvFields     []envfile.FieldSpec
	EnvCursor     int
	EnvOffset     int
	EnvDirty      bool
	RevealSecrets bool

	CoreURL     string
	CoreToken   string
	CoreOnline  bool
	LastError   string
	StatusMsg   string
	StatusIsErr bool
	StatusUntil time.Time

	Snapshot domain.CoreSnapshot

	Logs       []domain.LogEntry
	LogModule  string
	LogLevel   string
	LogOffset  int
	logModIdx  int
	logLvlIdx  int

	Devices    []UnifiedDeviceRow
	DevCursor  int
	DevOffset  int

	DBTables    []string
	DBTableIdx  int
	DBInspect   domain.DbInspection
	ConsoleOut  string
	ConsoleCmd  string

	Layout       sysmgr.Layout
	Addons       []sysmgr.AddonInfo
	AddonCursor  int
	AddonBusy    bool
	AddonOutput  string
	SerialPorts  []string
	UpdateStatus string

	Prompt     PromptState
	ShouldQuit bool
}

var logModules = []string{"all", "cloud-mqtt", "mqtt", "tuya-local", "tuya-cloud", "zigbee", "http", "system"}
var logLevels = []string{"all", "info", "warn", "error", "debug"}
var dbTableNames = []string{
	"core_logs",
	"tuya_local_devices",
	"tuya_cloud_devices",
	"zigbee_devices",
	"cloud_mqtt_config",
	"mqtt_config",
	"tuya_cloud_config",
	"zigbee_config",
}

func NewState(doc *envfile.Document, coreURL, coreToken string) *State {
	envPath := ""
	if doc != nil {
		envPath = doc.Path
	}
	st := &State{
		ActiveTab:    TabOverview,
		EnvDoc:       doc,
		EnvFields:    envfile.Schema(),
		CoreURL:      coreURL,
		CoreToken:    coreToken,
		LogModule:    "all",
		LogLevel:     "all",
		DBTables:     dbTableNames,
		ConsoleOut:   "Press [Enter] to run a safe Core console command (e.g. status, help, db tables, cloud-mqtt status).",
		Layout:       sysmgr.ResolveLayout(envPath),
		AddonOutput:  "Select a component and press [i] Install, [s] Start, [x] Stop, [u] Update, or [c] Check Core Update.",
		UpdateStatus: "Core v" + domain.CoreVersion + " (press [c] to check RuangKit Cloud for updates)",
	}
	return st
}

func (s *State) SetStatus(msg string, isErr bool) {
	s.StatusMsg = msg
	s.StatusIsErr = isErr
	s.StatusUntil = time.Now().Add(6 * time.Second)
}

func (s *State) ApplySnapshot(snap domain.CoreSnapshot) {
	s.Snapshot = snap
	s.CoreOnline = true
	s.LastError = ""
	if len(snap.Logs) > 0 {
		s.Logs = append([]domain.LogEntry(nil), snap.Logs...)
	}
	s.rebuildDevices()
}

func (s *State) PrependLog(entry domain.LogEntry) {
	if entry.ID != "" {
		for _, existing := range s.Logs {
			if existing.ID == entry.ID {
				return
			}
		}
	}
	s.Logs = append([]domain.LogEntry{entry}, s.Logs...)
	if len(s.Logs) > 300 {
		s.Logs = s.Logs[:300]
	}
}

func (s *State) FilteredLogs() []domain.LogEntry {
	out := make([]domain.LogEntry, 0, len(s.Logs))
	for _, l := range s.Logs {
		if s.LogModule != "all" && string(l.Module) != s.LogModule {
			continue
		}
		if s.LogLevel != "all" && string(l.Level) != s.LogLevel {
			continue
		}
		out = append(out, l)
	}
	return out
}

func (s *State) rebuildDevices() {
	rows := make([]UnifiedDeviceRow, 0, len(s.Snapshot.TuyaDevices)+len(s.Snapshot.TuyaCloudDevices)+len(s.Snapshot.ZigbeeDevices))

	for _, d := range s.Snapshot.TuyaDevices {
		dpIdx := d.DpIndex
		if dpIdx <= 0 {
			dpIdx = 1
		}
		curOn := false
		canToggle := false
		if v, ok := d.DPS[fmt.Sprintf("%d", dpIdx)]; ok {
			if b, isBool := v.(bool); isBool {
				curOn = b
				canToggle = d.Online
			}
		} else if d.Online {
			canToggle = true
		}
		name := d.Name
		if name == "" {
			name = d.DeviceID
		}
		rows = append(rows, UnifiedDeviceRow{
			Protocol:   "tuya-local",
			ID:         d.DeviceID,
			Name:       name,
			Online:     d.Online,
			Detail:     fmt.Sprintf("%s v%s | %d DPS", fallbackStr(d.IP, "lan"), fallbackStr(d.Version, "3.3"), len(d.DPS)),
			CanToggle:  canToggle,
			NextSwitch: !curOn,
			DpIndex:    dpIdx,
		})
	}

	for _, d := range s.Snapshot.TuyaCloudDevices {
		keyBadge := "no-key"
		if d.HasLocalKey {
			keyBadge = "localKey"
		}
		rows = append(rows, UnifiedDeviceRow{
			Protocol: "tuya-cloud",
			ID:       d.ID,
			Name:     fallbackStr(d.Name, d.ID),
			Online:   d.Online,
			Detail:   fmt.Sprintf("cat=%s | %s", fallbackStr(d.Category, "-"), keyBadge),
		})
	}

	for _, d := range s.Snapshot.ZigbeeDevices {
		rows = append(rows, UnifiedDeviceRow{
			Protocol:  "zigbee",
			ID:        d.IEEEAddress,
			Name:      fallbackStr(d.FriendlyName, d.IEEEAddress),
			Online:    d.Online,
			Detail:    fmt.Sprintf("%s | %d metrics", fallbackStr(d.Model, "z2m"), len(d.Metrics)),
			CanToggle: d.Online,
		})
	}

	s.Devices = rows
	if s.DevCursor >= len(s.Devices) && len(s.Devices) > 0 {
		s.DevCursor = len(s.Devices) - 1
	}
	if len(s.Devices) == 0 {
		s.DevCursor = 0
	}
}

func fallbackStr(v, fb string) string {
	if strings.TrimSpace(v) == "" {
		return fb
	}
	return v
}

// HandleKey updates State on a keypress and returns an optional AsyncRequest for side-effects.
func (s *State) HandleKey(ev KeyEvent, viewRows int) *AsyncRequest {
	if viewRows < 6 {
		viewRows = 6
	}

	// Modal prompt active
	if s.Prompt.Kind != PromptNone {
		return s.handlePromptKey(ev)
	}

	// Global shortcuts
	switch ev.Code {
	case KeyCtrlC:
		s.ShouldQuit = true
		return nil
	case KeyCtrlS:
		return s.saveEnvFile()
	case KeyTab:
		s.ActiveTab = (s.ActiveTab + 1) % 6
		return s.onTabEnter()
	case KeyShiftTab:
		s.ActiveTab = (s.ActiveTab + 5) % 6
		return s.onTabEnter()
	case KeyRune:
		switch ev.Rune {
		case 'q', 'Q':
			s.ShouldQuit = true
			return nil
		case '1':
			s.ActiveTab = TabOverview
			return nil
		case '2':
			s.ActiveTab = TabEnv
			return nil
		case '3':
			s.ActiveTab = TabLogs
			return s.onTabEnter()
		case '4':
			s.ActiveTab = TabDevices
			return nil
		case '5':
			s.ActiveTab = TabConsole
			return s.onTabEnter()
		case '6':
			s.ActiveTab = TabAddons
			return s.onTabEnter()
		case 'r', 'R':
			if s.ActiveTab == TabAddons {
				return &AsyncRequest{Kind: OpRefreshAddons}
			}
			return &AsyncRequest{Kind: OpRefresh}
		}
	}

	// Tab-specific controls
	switch s.ActiveTab {
	case TabOverview:
		if ev.Code == KeyRune {
			switch ev.Rune {
			case 'e', 'E':
				s.ActiveTab = TabEnv
			case 'p', 'P':
				return &AsyncRequest{Kind: OpPushEnvToCore}
			case 'c', 'C':
				s.Prompt = PromptState{
					Kind:   PromptConnectURL,
					Title:  "Core HTTP URL",
					Hint:   "Enter URL (e.g. http://127.0.0.1:8080)",
					Buffer: []rune(s.CoreURL),
				}
			case 'k', 'K':
				s.Prompt = PromptState{
					Kind:   PromptConnectToken,
					Title:  "Core Bearer Token",
					Hint:   "Enter CORE_AUTH_TOKEN to authenticate live API",
					Buffer: []rune(s.CoreToken),
					Secret: true,
				}
			}
		}

	case TabEnv:
		maxVis := viewRows
		switch ev.Code {
		case KeyUp:
			s.moveEnvCursor(-1, maxVis)
		case KeyDown:
			s.moveEnvCursor(1, maxVis)
		case KeyPgUp:
			s.moveEnvCursor(-maxVis, maxVis)
		case KeyPgDn:
			s.moveEnvCursor(maxVis, maxVis)
		case KeyEnter:
			if s.EnvCursor >= 0 && s.EnvCursor < len(s.EnvFields) {
				spec := s.EnvFields[s.EnvCursor]
				s.Prompt = PromptState{
					Kind:   PromptEnvEdit,
					Key:    spec.Key,
					Title:  "Edit " + spec.Key,
					Hint:   spec.Description,
					Buffer: []rune(s.EnvDoc.Get(spec.Key)),
					Secret: spec.Secret && !s.RevealSecrets,
				}
			}
		case KeyRune:
			switch ev.Rune {
			case 'k':
				s.moveEnvCursor(-1, maxVis)
			case 'j':
				s.moveEnvCursor(1, maxVis)
			case 'v', 'V':
				s.RevealSecrets = !s.RevealSecrets
				if s.RevealSecrets {
					s.SetStatus("Secret values revealed in .env editor", false)
				} else {
					s.SetStatus("Secret values masked", false)
				}
			case 'g', 'G':
				if s.EnvCursor >= 0 && s.EnvCursor < len(s.EnvFields) {
					spec := s.EnvFields[s.EnvCursor]
					switch spec.Key {
					case "CORE_AUTH_TOKEN":
						_ = s.EnvDoc.Set("CORE_AUTH_TOKEN", envfile.GenerateAuthToken())
						s.EnvDirty = true
						s.SetStatus("Generated new CORE_AUTH_TOKEN (press [s] to save)", false)
					case "CLOUD_MQTT_CORE_KEY":
						_ = s.EnvDoc.Set("CLOUD_MQTT_CORE_KEY", envfile.GenerateCoreKey())
						s.EnvDirty = true
						s.SetStatus("Generated new CLOUD_MQTT_CORE_KEY (press [s] to save)", false)
					default:
						s.SetStatus("Generator only applies to CORE_AUTH_TOKEN or CLOUD_MQTT_CORE_KEY", true)
					}
				}
			case 's', 'S':
				return s.saveEnvFile()
			case 'p', 'P':
				return &AsyncRequest{Kind: OpPushEnvToCore}
			}
		}

	case TabLogs:
		logs := s.FilteredLogs()
		switch ev.Code {
		case KeyUp:
			if s.LogOffset > 0 {
				s.LogOffset--
			}
		case KeyDown:
			if s.LogOffset < len(logs)-1 {
				s.LogOffset++
			}
		case KeyPgUp:
			s.LogOffset -= viewRows
			if s.LogOffset < 0 {
				s.LogOffset = 0
			}
		case KeyPgDn:
			s.LogOffset += viewRows
			if s.LogOffset >= len(logs) && len(logs) > 0 {
				s.LogOffset = len(logs) - 1
			}
		case KeyRune:
			switch ev.Rune {
			case 'k':
				if s.LogOffset > 0 {
					s.LogOffset--
				}
			case 'j':
				if s.LogOffset < len(logs)-1 {
					s.LogOffset++
				}
			case 'f', 'F':
				s.logModIdx = (s.logModIdx + 1) % len(logModules)
				s.LogModule = logModules[s.logModIdx]
				s.LogOffset = 0
				s.SetStatus("Log module filter: "+s.LogModule, false)
			case 'l', 'L':
				s.logLvlIdx = (s.logLvlIdx + 1) % len(logLevels)
				s.LogLevel = logLevels[s.logLvlIdx]
				s.LogOffset = 0
				s.SetStatus("Log level filter: "+s.LogLevel, false)
			}
		}

	case TabDevices:
		switch ev.Code {
		case KeyUp:
			s.moveDevCursor(-1, viewRows)
		case KeyDown:
			s.moveDevCursor(1, viewRows)
		case KeyEnter:
			if s.DevCursor >= 0 && s.DevCursor < len(s.Devices) {
				d := s.Devices[s.DevCursor]
				if !d.CanToggle {
					s.SetStatus("Device "+d.Name+" cannot be toggled directly here (offline or read-only)", true)
					return nil
				}
				return &AsyncRequest{Kind: OpToggleDevice, Device: &d}
			}
		case KeyRune:
			switch ev.Rune {
			case 'k':
				s.moveDevCursor(-1, viewRows)
			case 'j':
				s.moveDevCursor(1, viewRows)
			case 'd', 'D':
				return &AsyncRequest{Kind: OpTuyaDiscover}
			case 'y', 'Y':
				return &AsyncRequest{Kind: OpTuyaCloudSync}
			case 'p', 'P':
				return &AsyncRequest{Kind: OpZigbeePermitJoin}
			}
		}

	case TabConsole:
		switch ev.Code {
		case KeyEnter:
			s.Prompt = PromptState{
				Kind:   PromptConsoleCmd,
				Title:  "Run Safe Core Console Command",
				Hint:   "Allowed: status | help | db tables | db read <table> | mqtt status | cloud-mqtt status | tuya scan | z2m list | z2m permit 60",
				Buffer: []rune(s.ConsoleCmd),
			}
		case KeyRune:
			switch ev.Rune {
			case 't', 'T':
				s.DBTableIdx = (s.DBTableIdx + 1) % len(s.DBTables)
				return &AsyncRequest{Kind: OpInspectDB, Table: s.DBTables[s.DBTableIdx]}
			case 's', 'S':
				return &AsyncRequest{Kind: OpRunConsole, Arg: "status"}
			case 'h', 'H':
				return &AsyncRequest{Kind: OpRunConsole, Arg: "help"}
			}
		}

	case TabAddons:
		switch ev.Code {
		case KeyUp:
			if s.AddonCursor > 0 {
				s.AddonCursor--
			}
		case KeyDown:
			if s.AddonCursor < len(s.Addons)-1 {
				s.AddonCursor++
			}
		case KeyRune:
			if s.AddonBusy && ev.Rune != 'k' && ev.Rune != 'j' {
				s.SetStatus("An installer/service task is currently running...", true)
				return nil
			}
			var selectedID sysmgr.AddonID
			if s.AddonCursor >= 0 && s.AddonCursor < len(s.Addons) {
				selectedID = s.Addons[s.AddonCursor].ID
			}
			switch ev.Rune {
			case 'k':
				if s.AddonCursor > 0 {
					s.AddonCursor--
				}
			case 'j':
				if s.AddonCursor < len(s.Addons)-1 {
					s.AddonCursor++
				}
			case 'i', 'I':
				if selectedID != "" {
					return &AsyncRequest{Kind: OpAddonInstall, AddonID: selectedID}
				}
			case 's', 'S':
				if selectedID != "" {
					return &AsyncRequest{Kind: OpAddonStart, AddonID: selectedID}
				}
			case 'x', 'X':
				if selectedID != "" {
					return &AsyncRequest{Kind: OpAddonStop, AddonID: selectedID}
				}
			case 'b', 'B':
				if selectedID != "" {
					return &AsyncRequest{Kind: OpAddonRestart, AddonID: selectedID}
				}
			case 'd', 'D':
				if selectedID != "" {
					return &AsyncRequest{Kind: OpAddonUninstall, AddonID: selectedID}
				}
			case 'c', 'C':
				return &AsyncRequest{Kind: OpCoreCheckUpdate}
			case 'u', 'U':
				if selectedID == sysmgr.AddonZigbee2MQTT {
					return &AsyncRequest{Kind: OpAddonUpdate, AddonID: selectedID}
				}
				return &AsyncRequest{Kind: OpCoreSelfUpdate}
			}
		}
	}

	return nil
}

func (s *State) onTabEnter() *AsyncRequest {
	switch s.ActiveTab {
	case TabConsole:
		if s.CoreOnline && len(s.DBTables) > 0 {
			return &AsyncRequest{Kind: OpInspectDB, Table: s.DBTables[s.DBTableIdx]}
		}
	case TabLogs:
		if s.CoreOnline {
			return &AsyncRequest{Kind: OpRefresh}
		}
	case TabAddons:
		return &AsyncRequest{Kind: OpRefreshAddons}
	}
	return nil
}

func (s *State) handlePromptKey(ev KeyEvent) *AsyncRequest {
	switch ev.Code {
	case KeyCtrlC:
		s.ShouldQuit = true
		return nil
	case KeyEsc:
		s.Prompt = PromptState{}
		s.SetStatus("Cancelled", false)
		return nil
	case KeyBackspace:
		if len(s.Prompt.Buffer) > 0 {
			s.Prompt.Buffer = s.Prompt.Buffer[:len(s.Prompt.Buffer)-1]
		}
		return nil
	case KeyEnter:
		val := string(s.Prompt.Buffer)
		kind := s.Prompt.Kind
		key := s.Prompt.Key
		s.Prompt = PromptState{}
		switch kind {
		case PromptEnvEdit:
			if err := s.EnvDoc.Set(key, val); err != nil {
				s.SetStatus(err.Error(), true)
				return nil
			}
			s.EnvDirty = true
			s.SetStatus("Updated "+key+" in buffer (press [s] to save .env)", false)
			return nil
		case PromptConsoleCmd:
			cmd := strings.TrimSpace(val)
			if cmd == "" {
				return nil
			}
			s.ConsoleCmd = cmd
			return &AsyncRequest{Kind: OpRunConsole, Arg: cmd}
		case PromptConnectURL:
			s.CoreURL = strings.TrimSpace(val)
			s.SetStatus("Reconnecting to "+s.CoreURL+"...", false)
			return &AsyncRequest{Kind: OpReconnectClient}
		case PromptConnectToken:
			s.CoreToken = strings.TrimSpace(val)
			s.SetStatus("Updated session token; refreshing...", false)
			return &AsyncRequest{Kind: OpReconnectClient}
		}
	case KeyRune:
		s.Prompt.Buffer = append(s.Prompt.Buffer, ev.Rune)
	}
	return nil
}

func (s *State) saveEnvFile() *AsyncRequest {
	if s.EnvDoc == nil {
		return nil
	}
	if err := s.EnvDoc.Save(); err != nil {
		s.SetStatus("Save failed: "+err.Error(), true)
		return nil
	}
	s.EnvDirty = false
	if tok := strings.TrimSpace(s.EnvDoc.Get("CORE_AUTH_TOKEN")); tok != "" {
		s.CoreToken = tok
	}
	if port := strings.TrimSpace(s.EnvDoc.Get("CORE_PORT")); port != "" {
		s.CoreURL = "http://127.0.0.1:" + port
	}
	s.SetStatus("Saved "+s.EnvDoc.Path+" (mode 0600)", false)
	return &AsyncRequest{Kind: OpReconnectClient}
}

func (s *State) moveEnvCursor(delta, maxVis int) {
	if len(s.EnvFields) == 0 {
		return
	}
	s.EnvCursor += delta
	if s.EnvCursor < 0 {
		s.EnvCursor = 0
	}
	if s.EnvCursor >= len(s.EnvFields) {
		s.EnvCursor = len(s.EnvFields) - 1
	}
	if s.EnvCursor < s.EnvOffset {
		s.EnvOffset = s.EnvCursor
	}
	if s.EnvCursor >= s.EnvOffset+maxVis {
		s.EnvOffset = s.EnvCursor - maxVis + 1
	}
}

func (s *State) moveDevCursor(delta, maxVis int) {
	if len(s.Devices) == 0 {
		return
	}
	s.DevCursor += delta
	if s.DevCursor < 0 {
		s.DevCursor = 0
	}
	if s.DevCursor >= len(s.Devices) {
		s.DevCursor = len(s.Devices) - 1
	}
	if s.DevCursor < s.DevOffset {
		s.DevOffset = s.DevCursor
	}
	if s.DevCursor >= s.DevOffset+maxVis {
		s.DevOffset = s.DevCursor - maxVis + 1
	}
}
