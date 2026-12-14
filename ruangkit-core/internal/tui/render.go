package tui

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
)

const (
	ansiReset   = "\x1b[0m"
	ansiBold    = "\x1b[1m"
	ansiDim     = "\x1b[2m"
	ansiCyan    = "\x1b[36m"
	ansiGreen   = "\x1b[32m"
	ansiYellow  = "\x1b[33m"
	ansiRed     = "\x1b[31m"
	ansiBlue    = "\x1b[34m"
	ansiReverse = "\x1b[7m"
)

func truncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	if max == 1 {
		return string(r[:1])
	}
	return string(r[:max-1]) + "…"
}

func padRightRunes(s string, width int) string {
	t := truncateRunes(s, width)
	n := utf8.RuneCountInString(t)
	if n >= width {
		return t
	}
	return t + strings.Repeat(" ", width-n)
}

func boxLine(content string, styledContent string, innerW int) string {
	n := utf8.RuneCountInString(content)
	if n > innerW {
		return "│ " + truncateRunes(content, innerW) + " │"
	}
	pad := strings.Repeat(" ", innerW-n)
	return "│ " + styledContent + pad + " │"
}

func Render(s *State, width, height int) string {
	if width < 64 {
		width = 64
	}
	if height < 18 {
		height = 18
	}
	innerW := width - 4

	var lines []string
	// Top border
	lines = append(lines, "╭"+strings.Repeat("─", width-2)+"╮")

	// Header row
	connBadge := "[OFFLINE: .env mode]"
	connColor := ansiYellow
	if s.CoreOnline {
		connBadge = "[REST ONLINE]"
		connColor = ansiGreen
	}
	dirtyBadge := ""
	if s.EnvDirty {
		dirtyBadge = " *unsaved"
	}
	nodeName := s.Snapshot.CoreName
	if nodeName == "" && s.EnvDoc != nil {
		nodeName = s.EnvDoc.Effective("CORE_NAME")
	}
	headerPlain := fmt.Sprintf("RuangKitCore TUI | %s | %s | %s%s", nodeName, connBadge, s.CoreURL, dirtyBadge)
	headerStyled := ansiBold + ansiCyan + "RuangKitCore TUI" + ansiReset +
		" | " + truncateRunes(nodeName, 20) +
		" | " + connColor + connBadge + ansiReset +
		" | " + ansiDim + truncateRunes(s.CoreURL, 26) + ansiReset
	if dirtyBadge != "" {
		headerStyled += ansiYellow + dirtyBadge + ansiReset
	}
	if utf8.RuneCountInString(headerPlain) > innerW {
		headerStyled = truncateRunes(headerPlain, innerW)
	}
	lines = append(lines, boxLine(headerPlain, headerStyled, innerW))

	// Tab bar
	tabs := []struct {
		id    TabID
		label string
	}{
		{TabOverview, "1:Overview"},
		{TabEnv, "2:.env Config"},
		{TabLogs, "3:Live Logs"},
		{TabDevices, "4:Devices"},
		{TabConsole, "5:DB & Console"},
		{TabAddons, "6:Install & Addons"},
	}
	var tabPlainParts, tabStyledParts []string
	for _, t := range tabs {
		txt := " " + t.label + " "
		tabPlainParts = append(tabPlainParts, txt)
		if t.id == s.ActiveTab {
			tabStyledParts = append(tabStyledParts, ansiReverse+ansiBold+txt+ansiReset)
		} else {
			tabStyledParts = append(tabStyledParts, ansiDim+txt+ansiReset)
		}
	}
	tabPlain := strings.Join(tabPlainParts, " ")
	tabStyled := strings.Join(tabStyledParts, " ")
	if utf8.RuneCountInString(tabPlain) > innerW {
		tabStyled = truncateRunes(tabPlain, innerW)
	}
	lines = append(lines, boxLine(tabPlain, tabStyled, innerW))
	lines = append(lines, "├"+strings.Repeat("─", width-2)+"┤")

	// Body height: reserve 3 lines below body (divider + status + help)
	bodyRows := height - len(lines) - 4
	if bodyRows < 6 {
		bodyRows = 6
	}

	var body []string
	switch s.ActiveTab {
	case TabOverview:
		body = renderOverview(s, innerW, bodyRows)
	case TabEnv:
		body = renderEnv(s, innerW, bodyRows)
	case TabLogs:
		body = renderLogs(s, innerW, bodyRows)
	case TabDevices:
		body = renderDevices(s, innerW, bodyRows)
	case TabConsole:
		body = renderConsole(s, innerW, bodyRows)
	case TabAddons:
		body = renderAddons(s, innerW, bodyRows)
	}

	for i := 0; i < bodyRows; i++ {
		if i < len(body) {
			lines = append(lines, body[i])
		} else {
			lines = append(lines, boxLine("", "", innerW))
		}
	}

	// Footer status & key hints
	lines = append(lines, "├"+strings.Repeat("─", width-2)+"┤")
	statusPlain := "Ready"
	statusStyled := ansiDim + statusPlain + ansiReset
	if s.StatusMsg != "" && time.Now().Before(s.StatusUntil) {
		statusPlain = s.StatusMsg
		if s.StatusIsErr {
			statusStyled = ansiRed + truncateRunes(statusPlain, innerW) + ansiReset
		} else {
			statusStyled = ansiGreen + truncateRunes(statusPlain, innerW) + ansiReset
		}
	} else if !s.CoreOnline && s.LastError != "" {
		statusPlain = "Core offline (" + s.LastError + ") — .env editing still works"
		statusStyled = ansiYellow + truncateRunes(statusPlain, innerW) + ansiReset
	}
	lines = append(lines, boxLine(truncateRunes(statusPlain, innerW), statusStyled, innerW))

	helpLine := "[1-6/Tab] Switch Tab  [r] Refresh  [q] Quit"
	switch s.ActiveTab {
	case TabOverview:
		helpLine = "[e] .env Editor  [6] Install/Addons  [p] Push .env->Core  [c] Core URL  [r] Refresh  [q] Quit"
	case TabEnv:
		helpLine = "[↑/↓] Select  [Enter] Edit  [g] Generate Key/Token  [v] Reveal/Mask  [s] Save .env  [p] Push->Core"
	case TabLogs:
		helpLine = "[↑/↓] Scroll  [f] Module (" + s.LogModule + ")  [l] Level (" + s.LogLevel + ")  [r] Refresh  [q] Quit"
	case TabDevices:
		helpLine = "[↑/↓] Select  [Enter] Toggle On/Off  [d] Tuya LAN Scan  [y] Tuya Cloud Sync  [p] Z2M Permit 60s"
	case TabConsole:
		helpLine = "[Enter] Run Console Cmd  [t] Cycle SQLite Table  [s] Status  [h] Help  [q] Quit"
	case TabAddons:
		helpLine = "[↑/↓] Select  [i] Install  [s] Start  [x] Stop  [b] Restart  [u] Update Core/Z2M  [c] Check Update  [d] Remove"
	}
	lines = append(lines, boxLine(truncateRunes(helpLine, innerW), ansiDim+truncateRunes(helpLine, innerW)+ansiReset, innerW))
	lines = append(lines, "╰"+strings.Repeat("─", width-2)+"╯")

	// Overlay modal prompt if open
	out := "\x1b[H\x1b[2J" + strings.Join(lines, "\r\n")
	if s.Prompt.Kind != PromptNone {
		out += renderPromptOverlay(s.Prompt, width, height)
	}
	return out
}

func renderOverview(s *State, innerW, bodyRows int) []string {
	var out []string
	addKV := func(k, v, color string) {
		plain := fmt.Sprintf("%-22s %s", k+":", v)
		styled := ansiBold + padRightRunes(k+":", 22) + ansiReset + " " + color + truncateRunes(v, innerW-23) + ansiReset
		out = append(out, boxLine(plain, styled, innerW))
	}

	envStatus := "not created yet (press [e] -> [s] to create .env)"
	if s.EnvDoc != nil && s.EnvDoc.Exists {
		envStatus = s.EnvDoc.Path + " (loaded)"
	} else if s.EnvDoc != nil {
		envStatus = s.EnvDoc.Path + " (" + envStatus + ")"
	}
	addKV(".env Config File", envStatus, ansiCyan)

	if !s.CoreOnline {
		addKV("Core Daemon", "OFFLINE / Unreachable at "+s.CoreURL, ansiYellow)
		if s.LastError != "" {
			addKV("Last Probe Error", s.LastError, ansiRed)
		}
		out = append(out, boxLine("", "", innerW))
		out = append(out, boxLine("Pre-Boot Setup Workflow:", ansiBold+"Pre-Boot Setup Workflow:"+ansiReset, innerW))
		out = append(out, boxLine("  1. Press [2] or [e] to open .env Configurator.", "  1. Press [2] or [e] to open .env Configurator.", innerW))
		out = append(out, boxLine("  2. Highlight CORE_AUTH_TOKEN & press [g] to generate strong token.", "  2. Highlight CORE_AUTH_TOKEN & press [g] to generate strong token.", innerW))
		out = append(out, boxLine("  3. Set CLOUD_MQTT_URL / credentials / CLOUD_MQTT_CORE_KEY, then press [s] to save.", "  3. Set CLOUD_MQTT_URL / credentials / CLOUD_MQTT_CORE_KEY, then press [s] to save.", innerW))
		out = append(out, boxLine("  4. Press [6] (Install & Addons) to install native Service, Mosquitto & Zigbee2MQTT (no Docker).", "  4. Press [6] (Install & Addons) to install native Service, Mosquitto & Zigbee2MQTT (no Docker).", innerW))
		return out
	}

	snap := s.Snapshot
	addKV("Version / Uptime", fmt.Sprintf("v%s | uptime %ds | CoreKey: %s", snap.Version, snap.UptimeSec, fallbackStr(snap.CoreKey, "(unset)")), ansiGreen)
	cloudColor := ansiYellow
	if snap.CloudMqttStatus.Status == "connected" {
		cloudColor = ansiGreen
	}
	addKV("Broker 1 (Cloud MQTT)", fmt.Sprintf("%s | %s | bridged=%d dropped=%d cmds=%d",
		snap.CloudMqttStatus.Status,
		fallbackStr(snap.CloudMqttStatus.BrokerURL, "(unconfigured)"),
		snap.CloudMqttStatus.BridgedCount,
		snap.CloudMqttStatus.DroppedCount,
		snap.CloudMqttStatus.CommandsCount,
	), cloudColor)

	localColor := ansiYellow
	if snap.MqttStatus.Status == "connected" {
		localColor = ansiGreen
	}
	addKV("Broker 2 (Local MQTT)", fmt.Sprintf("%s | %s | msgs=%d topics=%d",
		snap.MqttStatus.Status,
		fallbackStr(snap.MqttStatus.BrokerURL, "(unconfigured)"),
		snap.MqttStatus.MessageCount,
		len(snap.MqttStatus.TopicsSeen),
	), localColor)

	addKV("Tuya Cloud OpenAPI", fmt.Sprintf("%s | region=%s | synced=%d",
		snap.TuyaCloudStatus.CloudStatus,
		fallbackStr(snap.TuyaCloudStatus.Region, "sg"),
		len(snap.TuyaCloudDevices),
	), ansiCyan)
	addKV("Tuya Local (LAN)", fmt.Sprintf("%d online / %d paired | discovered=%d",
		snap.TuyaLocalOnline, len(snap.TuyaDevices), len(snap.DiscoveredLan),
	), ansiCyan)
	addKV("Zigbee2MQTT Bridge", fmt.Sprintf("online=%v | devices=%d | permitJoin=%ds",
		snap.ZigbeeOnline, len(snap.ZigbeeDevices), snap.ZigbeePermitJoinSeconds,
	), ansiCyan)

	out = append(out, boxLine("", "", innerW))
	out = append(out, boxLine("Recent Core Events:", ansiBold+"Recent Core Events:"+ansiReset, innerW))
	limit := bodyRows - len(out)
	for i := 0; i < len(s.Logs) && i < limit; i++ {
		l := s.Logs[i]
		line := fmt.Sprintf("  %s [%s/%s] %s", shortTS(l.Timestamp), l.Level, l.Module, l.Message)
		out = append(out, boxLine(line, ansiDim+truncateRunes(line, innerW)+ansiReset, innerW))
	}
	return out
}

func renderEnv(s *State, innerW, bodyRows int) []string {
	var out []string
	listRows := bodyRows - 3
	if listRows < 4 {
		listRows = 4
	}
	end := s.EnvOffset + listRows
	if end > len(s.EnvFields) {
		end = len(s.EnvFields)
	}

	keyW := 24
	catW := 22
	valW := innerW - keyW - catW - 6
	if valW < 14 {
		valW = 14
	}

	hdr := fmt.Sprintf("%s  %s  %s", padRightRunes("KEY", keyW), padRightRunes("CATEGORY", catW), padRightRunes("VALUE", valW))
	out = append(out, boxLine(hdr, ansiBold+ansiCyan+hdr+ansiReset, innerW))

	for i := s.EnvOffset; i < end; i++ {
		spec := s.EnvFields[i]
		rawVal := s.EnvDoc.Get(spec.Key)
		dispVal := rawVal
		if spec.Secret && !s.RevealSecrets {
			dispVal = envfile.MaskValue(rawVal, true)
		}
		if dispVal == "" {
			dispVal = "(empty)"
		}
		prefix := "  "
		if i == s.EnvCursor {
			prefix = "> "
		}
		plain := fmt.Sprintf("%s%s  %s  %s",
			prefix,
			padRightRunes(spec.Key, keyW-2),
			padRightRunes(spec.Category, catW),
			padRightRunes(dispVal, valW),
		)
		styled := plain
		if i == s.EnvCursor {
			styled = ansiReverse + ansiBold + truncateRunes(plain, innerW) + ansiReset
		} else if dispVal == "(empty)" {
			styled = fmt.Sprintf("%s%s  %s  %s",
				prefix,
				padRightRunes(spec.Key, keyW-2),
				ansiDim+padRightRunes(spec.Category, catW)+ansiReset,
				ansiDim+padRightRunes(dispVal, valW)+ansiReset,
			)
		}
		out = append(out, boxLine(plain, styled, innerW))
	}

	for len(out) < bodyRows-2 {
		out = append(out, boxLine("", "", innerW))
	}

	if s.EnvCursor >= 0 && s.EnvCursor < len(s.EnvFields) {
		spec := s.EnvFields[s.EnvCursor]
		genNote := ""
		if spec.Generatable {
			genNote = " | Press [g] to auto-generate"
		}
		info := fmt.Sprintf("Selected: %s — %s%s", spec.Key, spec.Description, genNote)
		out = append(out, boxLine("", "", innerW))
		out = append(out, boxLine(info, ansiCyan+truncateRunes(info, innerW)+ansiReset, innerW))
	}
	return out
}

func renderLogs(s *State, innerW, bodyRows int) []string {
	logs := s.FilteredLogs()
	var out []string
	hdr := fmt.Sprintf("Logs (%d matching | module=%s | level=%s)", len(logs), s.LogModule, s.LogLevel)
	out = append(out, boxLine(hdr, ansiBold+ansiCyan+truncateRunes(hdr, innerW)+ansiReset, innerW))

	if len(logs) == 0 {
		out = append(out, boxLine("(no logs yet — ensure Core daemon is running or adjust filter)", ansiDim+"(no logs yet — ensure Core daemon is running or adjust filter)"+ansiReset, innerW))
		return out
	}

	maxRows := bodyRows - 1
	start := s.LogOffset
	if start < 0 {
		start = 0
	}
	if start >= len(logs) {
		start = len(logs) - 1
	}
	end := start + maxRows
	if end > len(logs) {
		end = len(logs)
	}
	for i := start; i < end; i++ {
		l := logs[i]
		dev := l.DeviceID
		if dev != "" {
			dev = " (" + dev + ")"
		}
		trace := domain.ExtractTraceID(l.Traceparent)
		plain := fmt.Sprintf("%s [%-5s/%-10s] %s%s [%s]", shortTS(l.Timestamp), l.Level, l.Module, l.Message, dev, trace)
		col := ansiReset
		switch l.Level {
		case domain.LogError:
			col = ansiRed
		case domain.LogWarn:
			col = ansiYellow
		case domain.LogInfo:
			col = ansiGreen
		}
		out = append(out, boxLine(plain, col+truncateRunes(plain, innerW)+ansiReset, innerW))
	}
	return out
}

func renderDevices(s *State, innerW, bodyRows int) []string {
	var out []string
	hdr := fmt.Sprintf("%s  %s  %s  %s  %s",
		padRightRunes("PROTO", 12),
		padRightRunes("STATE", 8),
		padRightRunes("NAME", 20),
		padRightRunes("ID", 18),
		padRightRunes("DETAIL", 20),
	)
	out = append(out, boxLine(hdr, ansiBold+ansiCyan+truncateRunes(hdr, innerW)+ansiReset, innerW))

	if len(s.Devices) == 0 {
		msg := "(no devices loaded — press [d] Tuya LAN scan, [y] Tuya Cloud sync, or [p] Z2M permit join)"
		out = append(out, boxLine(msg, ansiDim+truncateRunes(msg, innerW)+ansiReset, innerW))
		return out
	}

	maxRows := bodyRows - 1
	end := s.DevOffset + maxRows
	if end > len(s.Devices) {
		end = len(s.Devices)
	}
	for i := s.DevOffset; i < end; i++ {
		d := s.Devices[i]
		st := "offline"
		stCol := ansiRed
		if d.Online {
			st = "online"
			stCol = ansiGreen
		}
		prefix := "  "
		if i == s.DevCursor {
			prefix = "> "
		}
		plain := fmt.Sprintf("%s%s  %s  %s  %s  %s",
			prefix,
			padRightRunes(d.Protocol, 10),
			padRightRunes(st, 8),
			padRightRunes(d.Name, 20),
			padRightRunes(d.ID, 18),
			d.Detail,
		)
		styled := plain
		if i == s.DevCursor {
			styled = ansiReverse + ansiBold + truncateRunes(plain, innerW) + ansiReset
		} else {
			styled = fmt.Sprintf("%s%s  %s%s%s  %s  %s  %s",
				prefix,
				padRightRunes(d.Protocol, 10),
				stCol, padRightRunes(st, 8), ansiReset,
				padRightRunes(d.Name, 20),
				ansiDim+padRightRunes(d.ID, 18)+ansiReset,
				truncateRunes(d.Detail, max(10, innerW-66)),
			)
		}
		out = append(out, boxLine(plain, styled, innerW))
	}
	return out
}

func renderConsole(s *State, innerW, bodyRows int) []string {
	var out []string
	activeTbl := "core_logs"
	if len(s.DBTables) > 0 {
		activeTbl = s.DBTables[s.DBTableIdx]
	}
	summary := fmt.Sprintf("SQLite Table: %s (%d bytes) | Tables: ", activeTbl, s.DBInspect.SizeBytes)
	var tblParts []string
	for _, t := range s.DBInspect.Tables {
		tblParts = append(tblParts, fmt.Sprintf("%s(%d)", t.Name, t.RowCount))
	}
	summary += strings.Join(tblParts, ", ")
	out = append(out, boxLine(summary, ansiCyan+truncateRunes(summary, innerW)+ansiReset, innerW))

	rowBudget := bodyRows / 2
	if rowBudget < 4 {
		rowBudget = 4
	}
	if len(s.DBInspect.Rows) == 0 {
		out = append(out, boxLine("  (table empty or Core offline)", ansiDim+"  (table empty or Core offline)"+ansiReset, innerW))
	} else {
		for i := 0; i < len(s.DBInspect.Rows) && i < rowBudget-1; i++ {
			row := s.DBInspect.Rows[i]
			var kv []string
			for k, v := range row {
				kv = append(kv, fmt.Sprintf("%s=%v", k, v))
			}
			line := "  " + strings.Join(kv, " | ")
			out = append(out, boxLine(line, truncateRunes(line, innerW), innerW))
		}
	}

	out = append(out, boxLine(strings.Repeat("─", innerW), ansiDim+strings.Repeat("─", innerW)+ansiReset, innerW))
	out = append(out, boxLine("Console Output ([Enter] to run command):", ansiBold+"Console Output ([Enter] to run command):"+ansiReset, innerW))

	consoleLines := strings.Split(s.ConsoleOut, "\n")
	for _, cl := range consoleLines {
		if len(out) >= bodyRows {
			break
		}
		out = append(out, boxLine("  "+cl, ansiGreen+truncateRunes("  "+cl, innerW)+ansiReset, innerW))
	}
	return out
}

func renderAddons(s *State, innerW, bodyRows int) []string {
	var out []string
	meta := fmt.Sprintf("Native Runtime: %s/%s | DataDir: %s | %s", s.Layout.OS, s.Layout.Arch, s.Layout.DataDir, s.UpdateStatus)
	out = append(out, boxLine(meta, ansiCyan+truncateRunes(meta, innerW)+ansiReset, innerW))

	usbLine := "USB/Serial Dongles: none detected (plug in Zigbee USB stick & press [r])"
	if len(s.SerialPorts) > 0 {
		usbLine = "USB/Serial Dongles: " + strings.Join(s.SerialPorts, ", ")
	}
	out = append(out, boxLine(usbLine, ansiDim+truncateRunes(usbLine, innerW)+ansiReset, innerW))
	out = append(out, boxLine(strings.Repeat("─", innerW), ansiDim+strings.Repeat("─", innerW)+ansiReset, innerW))

	hdr := fmt.Sprintf("%s  %s  %s  %s",
		padRightRunes("COMPONENT", 22),
		padRightRunes("STATE", 12),
		padRightRunes("STATUS", 24),
		padRightRunes("DESCRIPTION", 20),
	)
	out = append(out, boxLine(hdr, ansiBold+ansiCyan+truncateRunes(hdr, innerW)+ansiReset, innerW))

	if len(s.Addons) == 0 {
		msg := "(loading native services & addons...)"
		out = append(out, boxLine(msg, ansiDim+msg+ansiReset, innerW))
	} else {
		for i, a := range s.Addons {
			stLabel := "not-installed"
			stCol := ansiYellow
			if a.Running {
				stLabel = "running"
				stCol = ansiGreen
			} else if a.Installed {
				stLabel = "stopped"
				stCol = ansiCyan
			}
			prefix := "  "
			if i == s.AddonCursor {
				prefix = "> "
			}
			plain := fmt.Sprintf("%s%s  %s  %s  %s",
				prefix,
				padRightRunes(a.Name, 20),
				padRightRunes(stLabel, 12),
				padRightRunes(a.StatusText, 24),
				a.Description,
			)
			styled := plain
			if i == s.AddonCursor {
				styled = ansiReverse + ansiBold + truncateRunes(plain, innerW) + ansiReset
			} else {
				styled = fmt.Sprintf("%s%s  %s%s%s  %s  %s",
					prefix,
					padRightRunes(a.Name, 20),
					stCol, padRightRunes(stLabel, 12), ansiReset,
					padRightRunes(a.StatusText, 24),
					ansiDim+truncateRunes(a.Description, max(10, innerW-62))+ansiReset,
				)
			}
			out = append(out, boxLine(plain, styled, innerW))
		}
	}

	out = append(out, boxLine("", "", innerW))
	out = append(out, boxLine(strings.Repeat("─", innerW), ansiDim+strings.Repeat("─", innerW)+ansiReset, innerW))
	title := "Installer & Service Output:"
	if s.AddonBusy {
		title = "Installer & Service Output (running task...):"
	}
	out = append(out, boxLine(title, ansiBold+title+ansiReset, innerW))
	for _, ln := range strings.Split(s.AddonOutput, "\n") {
		if len(out) >= bodyRows {
			break
		}
		out = append(out, boxLine("  "+ln, ansiGreen+truncateRunes("  "+ln, innerW)+ansiReset, innerW))
	}
	return out
}

func renderPromptOverlay(p PromptState, width, height int) string {
	boxW := width - 10
	if boxW > 76 {
		boxW = 76
	}
	if boxW < 40 {
		boxW = 40
	}
	inner := boxW - 4
	valStr := string(p.Buffer)
	if p.Secret && len(valStr) > 0 {
		valStr = strings.Repeat("•", utf8.RuneCountInString(valStr))
	}
	inputLine := "> " + valStr + "_"

	rowStart := (height - 7) / 2
	if rowStart < 2 {
		rowStart = 2
	}
	colStart := (width - boxW) / 2
	if colStart < 2 {
		colStart = 2
	}

	lines := []string{
		"╔" + strings.Repeat("═", boxW-2) + "╗",
		"║ " + ansiBold + ansiCyan + padRightRunes(p.Title, inner) + ansiReset + " ║",
		"║ " + ansiDim + padRightRunes(p.Hint, inner) + ansiReset + " ║",
		"║ " + padRightRunes("", inner) + " ║",
		"║ " + ansiReverse + padRightRunes(truncateRunes(inputLine, inner), inner) + ansiReset + " ║",
		"║ " + ansiDim + padRightRunes("[Enter] Confirm   [Esc] Cancel   [Backspace] Delete", inner) + ansiReset + " ║",
		"╚" + strings.Repeat("═", boxW-2) + "╝",
	}

	var b strings.Builder
	for idx, ln := range lines {
		b.WriteString(fmt.Sprintf("\x1b[%d;%dH%s", rowStart+idx, colStart, ln))
	}
	return b.String()
}

func shortTS(iso string) string {
	if len(iso) >= 19 && iso[10] == 'T' {
		return iso[11:19]
	}
	return iso
}
