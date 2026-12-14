package tui

import (
	"fmt"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
)

const (
	ansiReset = "\x1b[0m"
	ansiBold  = "\x1b[1m"
)

type themePalette struct {
	bgCanvas     string
	bgCard       string
	bgTile       string
	bgActiveTab  string
	bgRowSelect  string
	border       string
	borderSubtle string
	borderLime   string
	fgPrimary    string
	fgSecondary  string
	fgMuted      string
	lime         string
	limeBgDark   string
	green        string
	amber        string
	red          string
	cyan         string
}

func activePalette() themePalette {
	termProg := strings.ToLower(os.Getenv("TERM_PROGRAM"))
	colorTerm := strings.ToLower(os.Getenv("COLORTERM"))
	useTrueColor := true
	if termProg == "apple_terminal" && !strings.Contains(colorTerm, "truecolor") && !strings.Contains(colorTerm, "24bit") {
		useTrueColor = false
	}

	if !useTrueColor {
		return themePalette{
			bgCanvas:     "\x1b[48;5;232m",
			bgCard:       "\x1b[48;5;233m",
			bgTile:       "\x1b[48;5;235m",
			bgActiveTab:  "\x1b[48;5;236m",
			bgRowSelect:  "\x1b[48;5;236m",
			border:       "\x1b[38;5;240m",
			borderSubtle: "\x1b[38;5;238m",
			borderLime:   "\x1b[38;5;154m",
			fgPrimary:    "\x1b[38;5;255m",
			fgSecondary:  "\x1b[38;5;247m",
			fgMuted:      "\x1b[38;5;242m",
			lime:         "\x1b[38;5;154m",
			limeBgDark:   "\x1b[48;5;22m",
			green:        "\x1b[38;5;84m",
			amber:        "\x1b[38;5;221m",
			red:          "\x1b[38;5;203m",
			cyan:         "\x1b[38;5;75m",
		}
	}

	return themePalette{
		bgCanvas:     "\x1b[48;2;10;12;14m",    // #0A0C0E deep obsidian canvas
		bgCard:       "\x1b[48;2;18;21;24m",    // #121518 elevated card surface
		bgTile:       "\x1b[48;2;28;33;38m",    // #1C2126 crisp bento sub-tile
		bgActiveTab:  "\x1b[48;2;28;34;38m",    // #1C2226 active tab pill
		bgRowSelect:  "\x1b[48;2;29;41;31m",    // #1D291F focused table row
		border:       "\x1b[38;2;56;63;71m",    // #383F47 clearly visible hairline
		borderSubtle: "\x1b[38;2;46;53;61m",    // #2E353D visible inner tile border
		borderLime:   "\x1b[38;2;163;230;53m",  // #A3E635 lime highlight border
		fgPrimary:    "\x1b[38;2;244;246;245m", // #F4F6F5 crisp white text
		fgSecondary:  "\x1b[38;2;148;158;168m", // #949EA8 readable slate
		fgMuted:      "\x1b[38;2;92;102;112m",  // #5C6670 subtle hints
		lime:         "\x1b[38;2;163;230;53m",  // #A3E635 signature lime
		limeBgDark:   "\x1b[48;2;28;46;18m",    // #1C2E12 lime dark pill
		green:        "\x1b[38;2;74;222;128m",  // #4ADE80 online green
		amber:        "\x1b[38;2;251;191;36m",  // #FBBF24 warn amber
		red:          "\x1b[38;2;248;113;113m", // #F87171 error coral
		cyan:         "\x1b[38;2;56;189;248m",  // #38BDF8 info cyan
	}
}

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

func visWidth(s string) int {
	w := 0
	for i := 0; i < len(s); {
		if s[i] == 0x1b && i+1 < len(s) && s[i+1] == '[' {
			j := i + 2
			for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
				j++
			}
			if j < len(s) {
				i = j + 1
				continue
			}
		}
		_, sz := utf8.DecodeRuneInString(s[i:])
		w++
		i += sz
	}
	return w
}

func truncateVisible(s string, maxW int) string {
	if maxW <= 0 {
		return ""
	}
	if visWidth(s) <= maxW {
		return s
	}
	limit := maxW - 1
	if maxW == 1 {
		limit = 1
	}
	var b strings.Builder
	w := 0
	for i := 0; i < len(s); {
		if s[i] == 0x1b && i+1 < len(s) && s[i+1] == '[' {
			j := i + 2
			for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
				j++
			}
			if j < len(s) {
				b.WriteString(s[i : j+1])
				i = j + 1
				continue
			}
		}
		r, sz := utf8.DecodeRuneInString(s[i:])
		if w >= limit {
			break
		}
		b.WriteRune(r)
		w++
		i += sz
	}
	if maxW > 1 {
		b.WriteString("…")
	}
	b.WriteString(ansiReset)
	return b.String()
}

func padVisible(s string, width int, bg string) string {
	t := truncateVisible(s, width)
	w := visWidth(t)
	if w >= width {
		return t
	}
	return t + bg + strings.Repeat(" ", width-w) + ansiReset
}

func centerVisible(s string, width int, bg string) string {
	t := truncateVisible(s, width)
	w := visWidth(t)
	if w >= width {
		return t
	}
	left := (width - w) / 2
	right := width - w - left
	return bg + strings.Repeat(" ", left) + t + bg + strings.Repeat(" ", right) + ansiReset
}

func outerFrameLine(content string, innerW int, p themePalette) string {
	padded := padVisible(p.bgCanvas+content, innerW, p.bgCanvas)
	return p.bgCanvas + p.border + "│" + ansiReset + padded + p.bgCanvas + p.border + "│" + ansiReset
}

func renderCard(lines []string, cardW int, bgCard, borderCol string) []string {
	if cardW < 6 {
		cardW = 6
	}
	innerW := cardW - 2
	out := make([]string, 0, len(lines)+2)
	out = append(out, bgCard+borderCol+"╭"+strings.Repeat("─", innerW)+"╮"+ansiReset)
	for _, ln := range lines {
		padded := padVisible(bgCard+ln, innerW, bgCard)
		out = append(out, bgCard+borderCol+"│"+ansiReset+padded+bgCard+borderCol+"│"+ansiReset)
	}
	out = append(out, bgCard+borderCol+"╰"+strings.Repeat("─", innerW)+"╯"+ansiReset)
	return out
}

func renderTile(w int, rows []string, bgTile, borderCol string) []string {
	if w < 6 {
		w = 6
	}
	iw := w - 2
	out := make([]string, 0, len(rows)+2)
	out = append(out, bgTile+borderCol+"┌"+strings.Repeat("─", iw)+"┐"+ansiReset)
	for _, r := range rows {
		out = append(out, bgTile+borderCol+"│"+padVisible(bgTile+r, iw, bgTile)+bgTile+borderCol+"│"+ansiReset)
	}
	out = append(out, bgTile+borderCol+"└"+strings.Repeat("─", iw)+"┘"+ansiReset)
	return out
}

func joinHorizontal(blocks [][]string, gap int, bg string) []string {
	if len(blocks) == 0 {
		return nil
	}
	maxH := 0
	widths := make([]int, len(blocks))
	for i, blk := range blocks {
		if len(blk) > maxH {
			maxH = len(blk)
		}
		if len(blk) > 0 {
			widths[i] = visWidth(blk[0])
		}
	}
	spacer := bg + strings.Repeat(" ", gap) + ansiReset
	out := make([]string, maxH)
	for row := 0; row < maxH; row++ {
		var b strings.Builder
		for i, blk := range blocks {
			if i > 0 && gap > 0 {
				b.WriteString(spacer)
			}
			if row < len(blk) {
				b.WriteString(blk[row])
			} else {
				b.WriteString(bg + strings.Repeat(" ", widths[i]) + ansiReset)
			}
		}
		out[row] = b.String()
	}
	return out
}

func Render(s *State, width, height int) string {
	if width < 64 {
		width = 64
	}
	if height < 20 {
		height = 20
	}
	p := activePalette()
	innerW := width - 2

	var lines []string

	// Outer Top Frame + Chrome Bar + Tab Bar
	lines = append(lines, p.bgCanvas+p.border+"╭"+strings.Repeat("─", innerW)+"╮"+ansiReset)
	lines = append(lines, outerFrameLine(renderTopChrome(s, innerW, p), innerW, p))
	lines = append(lines, outerFrameLine(renderTabRibbon(s, innerW, p), innerW, p))
	lines = append(lines, p.bgCanvas+p.border+"├"+strings.Repeat("─", innerW)+"┤"+ansiReset)

	// Reserve 3 lines below body (divider + footer bar + bottom border)
	bodyRows := height - len(lines) - 3
	if bodyRows < 8 {
		bodyRows = 8
	}

	var body []string
	switch s.ActiveTab {
	case TabOverview:
		body = renderOverview(s, innerW, bodyRows, p)
	case TabEnv:
		body = renderEnv(s, innerW, bodyRows, p)
	case TabLogs:
		body = renderLogs(s, innerW, bodyRows, p)
	case TabDevices:
		body = renderDevices(s, innerW, bodyRows, p)
	case TabConsole:
		body = renderConsole(s, innerW, bodyRows, p)
	case TabAddons:
		body = renderAddons(s, innerW, bodyRows, p)
	}

	for i := 0; i < bodyRows; i++ {
		if i < len(body) {
			lines = append(lines, outerFrameLine(body[i], innerW, p))
		} else {
			lines = append(lines, outerFrameLine("", innerW, p))
		}
	}

	lines = append(lines, p.bgCanvas+p.border+"├"+strings.Repeat("─", innerW)+"┤"+ansiReset)
	lines = append(lines, outerFrameLine(renderBottomBar(s, innerW, p), innerW, p))
	lines = append(lines, p.bgCanvas+p.border+"╰"+strings.Repeat("─", innerW)+"╯"+ansiReset)

	out := "\x1b[H\x1b[2J" + strings.Join(lines, "\r\n")
	if s.Prompt.Kind != PromptNone {
		out += renderPromptOverlay(s.Prompt, width, height, p)
	} else if s.QuickOpen {
		out += renderQuickActionsOverlay(s, width, height, p)
	}
	return out
}

func renderTopChrome(s *State, innerW int, p themePalette) string {
	nodeName := s.Snapshot.CoreName
	if nodeName == "" && s.EnvDoc != nil {
		nodeName = s.EnvDoc.Effective("CORE_NAME")
	}
	if strings.TrimSpace(nodeName) == "" {
		nodeName = "Home Core"
	}

	// Left: Workspace pill
	left := p.bgCanvas + " " +
		p.limeBgDark + ansiBold + p.lime + " RK " + ansiReset + p.bgCanvas + " " +
		p.bgTile + ansiBold + p.fgPrimary + " RuangKitCore TUI " + ansiReset + p.bgCanvas + " " +
		p.bgCard + p.fgSecondary + " " + truncateRunes(nodeName, 14) + " " + ansiReset

	// Center: High-contrast Quick Actions pill
	center := p.bgTile + p.lime + " ▸ " + p.fgPrimary + "Quick Actions  " + p.lime + ansiBold + "[/] " + ansiReset

	// Right: Core status + ngrok badge + active view index
	connBadge := p.amber + "○ OFFLINE"
	if s.CoreOnline {
		connBadge = p.green + "● ONLINE"
	} else if s.ServeBusy {
		connBadge = p.amber + "▸ BOOTING"
	}
	portLabel := ":8080"
	if idx := strings.LastIndex(s.CoreURL, ":"); idx > 4 {
		portLabel = s.CoreURL[idx:]
	}
	dirty := ""
	if s.EnvDirty {
		dirty = " " + p.amber + "*"
	}

	ngrokChip := ""
	if s.NgrokRunning && s.NgrokURL != "" {
		ngrokChip = p.bgCanvas + " " + p.limeBgDark + p.lime + " ● ngrok LIVE " + ansiReset
	} else if s.NgrokBusy {
		ngrokChip = p.bgCanvas + " " + p.bgTile + p.amber + " ▸ ngrok... " + ansiReset
	}

	right := p.bgTile + " " + connBadge + p.fgSecondary + " " + truncateRunes(portLabel, 7) + dirty + " " + ansiReset +
		ngrokChip +
		p.bgCanvas + " " +
		p.bgTile + p.fgPrimary + " " + fmt.Sprintf("%d/6", int(s.ActiveTab)+1) + " " + ansiReset +
		p.bgCanvas + " "

	lw := visWidth(left)
	cw := visWidth(center)
	rw := visWidth(right)

	if innerW >= lw+cw+rw+4 {
		cStart := (innerW - cw) / 2
		if cStart < lw+1 {
			cStart = lw + 1
		}
		if cStart+cw+1 > innerW-rw {
			cStart = innerW - rw - cw - 1
		}
		g1 := max(1, cStart-lw)
		g2 := max(1, (innerW-rw)-(cStart+cw))
		return left + p.bgCanvas + strings.Repeat(" ", g1) + center + p.bgCanvas + strings.Repeat(" ", g2) + right
	}

	gap := max(1, innerW-lw-rw)
	return padVisible(left+p.bgCanvas+strings.Repeat(" ", gap)+right, innerW, p.bgCanvas)
}

func renderTabRibbon(s *State, innerW int, p themePalette) string {
	tabs := []struct {
		id    TabID
		num   string
		label string
	}{
		{TabOverview, "1", "Overview"},
		{TabEnv, "2", ".env Config"},
		{TabLogs, "3", "Live Logs"},
		{TabDevices, "4", "Devices"},
		{TabConsole, "5", "DB & Console"},
		{TabAddons, "6", "Install & Addons"},
	}
	var b strings.Builder
	b.WriteString(p.bgCanvas + " ")
	for _, t := range tabs {
		if t.id == s.ActiveTab {
			b.WriteString(p.bgActiveTab + p.lime + " ● " + ansiBold + p.fgPrimary + t.num + ":" + t.label + " " + ansiReset + p.bgCanvas + " ")
		} else {
			b.WriteString(p.bgCanvas + p.fgSecondary + " " + t.num + ":" + t.label + " " + ansiReset + p.bgCanvas + " ")
		}
	}
	return padVisible(b.String(), innerW, p.bgCanvas)
}

func renderBottomBar(s *State, innerW int, p themePalette) string {
	statusText := p.fgSecondary + "● Ready"
	if s.StatusMsg != "" && time.Now().Before(s.StatusUntil) {
		if s.StatusIsErr {
			statusText = p.red + "× " + truncateRunes(s.StatusMsg, 46)
		} else {
			statusText = p.green + "✓ " + truncateRunes(s.StatusMsg, 46)
		}
	} else if s.NgrokRunning && s.NgrokURL != "" {
		statusText = p.lime + "● Tunnel: " + s.NgrokURL
	} else if !s.CoreOnline && s.LastError != "" {
		statusText = p.amber + "○ Offline (.env mode) — press [x] to serve Core"
	} else if s.CoreOnline {
		statusText = p.green + "● Core online at " + truncateRunes(s.CoreURL, 26)
	}

	hints := "[←/→] Card  [Enter] Open  [x] Serve  [n] ngrok  [/] Actions  [q] Quit"
	switch s.ActiveTab {
	case TabEnv:
		hints = "[↑/↓] Row  [Enter] Edit  [g] Gen  [v] Reveal  [s] Save  [p] Push"
	case TabLogs:
		hints = "[↑/↓] Scroll  [f] Mod:" + s.LogModule + "  [l] Lvl:" + s.LogLevel + "  [r] Sync"
	case TabDevices:
		hints = "[↑/↓] Row  [Enter] Toggle  [d] LAN Scan  [y] Cloud  [p] Z2M Join"
	case TabConsole:
		hints = "[Enter] Run Cmd  [t] Table  [s] Status  [h] Help"
	case TabAddons:
		hints = "[↑/↓] Select  [i] Install  [s] Start  [x] Stop  [u] Update  [c] Check"
	}

	left := p.bgCanvas + " " + statusText + ansiReset
	right := p.bgCanvas + p.fgSecondary + hints + " " + ansiReset
	lw := visWidth(left)
	rw := visWidth(right)
	if lw+rw+2 > innerW {
		right = p.bgCanvas + p.fgSecondary + truncateRunes(hints, max(12, innerW-lw-2)) + " " + ansiReset
		rw = visWidth(right)
	}
	gap := max(1, innerW-lw-rw)
	return padVisible(left+p.bgCanvas+strings.Repeat(" ", gap)+right, innerW, p.bgCanvas)
}

func renderOverview(s *State, innerW, bodyRows int, p themePalette) []string {
	var out []string

	// Compact centered emblem & title
	if bodyRows >= 23 {
		out = append(out, centerVisible(p.lime+ansiBold+"▄▄▄▄▄"+ansiReset, innerW, p.bgCanvas))
		out = append(out, centerVisible(p.lime+ansiBold+"█▀ ▀█"+ansiReset, innerW, p.bgCanvas))
	} else {
		out = append(out, centerVisible(p.lime+ansiBold+"▸ RUANGKIT"+ansiReset, innerW, p.bgCanvas))
	}

	out = append(out, centerVisible(ansiBold+p.fgPrimary+"Welcome to RuangKitCore Terminal"+ansiReset, innerW, p.bgCanvas))

	sub := "Configure .env, start Core locally, or expose a test URL with free ngrok"
	if s.CoreOnline {
		snap := s.Snapshot
		sub = fmt.Sprintf("v%s · uptime %ds · CoreKey %s · Cloud MQTT %s",
			fallbackStr(snap.Version, domain.CoreVersion),
			snap.UptimeSec,
			fallbackStr(snap.CoreKey, "auto"),
			fallbackStr(snap.CloudMqttStatus.Status, "idle"),
		)
	} else if s.EnvDoc != nil && s.EnvDoc.Exists {
		sub = fmt.Sprintf(".env ready (%s) · press [x] to serve Core or [n] for free ngrok URL", truncateRunes(s.EnvDoc.Path, 34))
	}
	out = append(out, centerVisible(p.fgSecondary+sub+ansiReset, innerW, p.bgCanvas))
	out = append(out, "")

	// 4 Distinct Bento Cards
	cards := buildOverviewCards(s, innerW, bodyRows, p)
	out = append(out, cards...)

	// Serve & Free ngrok Quick-Control Deck directly under the 4 cards
	rem := bodyRows - len(out)
	if rem >= 4 {
		if rem >= 5 {
			out = append(out, "")
			rem--
		}
		deckW := min(innerW-2, 118)
		deckInner := deckW - 2

		serveState := p.amber + "○ STOPPED"
		serveHint := p.fgSecondary + "press " + p.lime + "[x]" + p.fgSecondary + " to serve Core"
		if s.ServeBusy {
			serveState = p.amber + "▸ STARTING..."
			serveHint = p.fgSecondary + "booting local REST + Dual MQTT"
		} else if s.CoreOnline || s.ServeRunning {
			serveState = p.green + "● SERVING"
			serveHint = p.fgPrimary + s.CoreURL + p.fgMuted + "  ([x] stop)"
		}

		ngrokState := p.fgSecondary + "○ INACTIVE"
		ngrokHint := p.fgSecondary + "press " + p.lime + "[n]" + p.fgSecondary + " for free HTTPS test URL"
		if s.NgrokBusy {
			ngrokState = p.amber + "▸ TUNNELING..."
			ngrokHint = p.fgSecondary + "installing/opening free ngrok edge..."
		} else if s.NgrokRunning && s.NgrokURL != "" {
			ngrokState = p.lime + ansiBold + "● LIVE"
			ngrokHint = p.lime + s.NgrokURL + p.fgMuted + "  ([n] stop)"
		} else if s.NgrokError != "" {
			ngrokState = p.red + "× ERROR"
			ngrokHint = p.red + truncateRunes(s.NgrokError, max(20, deckInner-22))
		}

		deckLines := []string{
			fmt.Sprintf(" %sCore Serve:%s  %s  %s%s", ansiBold+p.fgPrimary, ansiReset, serveState, serveHint, ansiReset),
			fmt.Sprintf(" %sngrok Free:%s  %s  %s%s", ansiBold+p.fgPrimary, ansiReset, ngrokState, ngrokHint, ansiReset),
		}

		// Quick action buttons bar inside deck when space permits
		if rem >= 7 {
			serveBtn := p.bgTile + p.lime + " [x] Serve Core " + ansiReset
			if s.ServeRunning {
				serveBtn = p.bgTile + p.red + " [x] Stop Serve " + ansiReset
			}
			ngrokBtn := p.bgTile + p.lime + " [n] Start ngrok " + ansiReset
			if s.NgrokRunning {
				ngrokBtn = p.bgTile + p.red + " [n] Stop ngrok " + ansiReset
			}
			envBtn := p.bgTile + p.cyan + " [e] .env " + ansiReset
			addBtn := p.bgTile + p.fgPrimary + " [6] Addons " + ansiReset
			qaBtn := p.bgTile + p.fgSecondary + " [/] Actions " + ansiReset
			btnBar := " " + serveBtn + p.bgCard + " " + ngrokBtn + p.bgCard + " " + envBtn + p.bgCard + " " + addBtn + p.bgCard + " " + qaBtn
			deckLines = append(deckLines, p.borderSubtle+strings.Repeat("─", deckInner)+ansiReset)
			deckLines = append(deckLines, btnBar)
		}

		for _, ln := range renderCard(deckLines, deckW, p.bgCard, p.border) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	}

	// Recent Live Events below deck if taller terminal & Core online
	if s.CoreOnline && len(s.Logs) > 0 && len(out) < bodyRows-4 {
		evW := min(innerW-2, 118)
		var evLines []string
		evLines = append(evLines, " "+p.fgSecondary+ansiBold+"RECENT CORE EVENTS"+ansiReset+p.fgMuted+"  ([3] full log stream)"+ansiReset)
		maxEv := min(2, bodyRows-len(out)-3)
		for i := 0; i < len(s.Logs) && i < maxEv; i++ {
			l := s.Logs[i]
			lvlCol := p.green
			if l.Level == domain.LogWarn {
				lvlCol = p.amber
			} else if l.Level == domain.LogError {
				lvlCol = p.red
			}
			evLines = append(evLines, fmt.Sprintf(" %s%s  %s[%-5s]%s %s%-10s%s  %s",
				p.fgMuted, shortTS(l.Timestamp),
				lvlCol, l.Level, ansiReset,
				p.cyan, l.Module, ansiReset,
				p.fgPrimary+truncateRunes(l.Message, evW-35)+ansiReset,
			))
		}
		for _, ln := range renderCard(evLines, evW, p.bgCard, p.borderSubtle) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	}

	return out
}

func buildOverviewCards(s *State, innerW, bodyRows int, p themePalette) []string {
	cols := 4
	if innerW < 96 {
		cols = 2
	}
	compact := cols == 2 && bodyRows < 34
	gap := 1
	if innerW >= 112 {
		gap = 2
	}
	avail := min(innerW-2, 122)
	cardW := (avail - (cols-1)*gap) / cols
	if cardW < 22 {
		cardW = 22
	}
	inner := cardW - 2
	contentW := inner - 2 // 1 char padding on left/right inside card
	leftHalf := (contentW - 1) / 2
	rightHalf := contentW - 1 - leftHalf

	// Gather live metrics
	cloudSt, cloudCol := "idle", p.amber
	localSt, localCol := "idle", p.amber
	tuyaN, z2mN := "0 node", "0 dev"
	if s.CoreOnline {
		if s.Snapshot.CloudMqttStatus.Status == "connected" {
			cloudSt, cloudCol = "live", p.green
		} else if s.Snapshot.CloudMqttStatus.Status != "" {
			cloudSt = s.Snapshot.CloudMqttStatus.Status
		}
		if s.Snapshot.MqttStatus.Status == "connected" {
			localSt, localCol = "live", p.green
		} else if s.Snapshot.MqttStatus.Status != "" {
			localSt = s.Snapshot.MqttStatus.Status
		}
		tuyaN = fmt.Sprintf("%d/%d", s.Snapshot.TuyaLocalOnline, len(s.Snapshot.TuyaDevices)+len(s.Snapshot.TuyaCloudDevices))
		z2mN = fmt.Sprintf("%d dev", len(s.Snapshot.ZigbeeDevices))
	}

	envState, envCol := "new", p.amber
	if s.EnvDoc != nil && s.EnvDoc.Exists {
		envState, envCol = "loaded", p.green
	}
	if s.EnvDirty {
		envState, envCol = "unsaved", p.amber
	}
	tokSt := "auto"
	if s.EnvDoc != nil && strings.TrimSpace(s.EnvDoc.Get("CORE_AUTH_TOKEN")) != "" {
		tokSt = "ready"
	}
	portSt := "8080"
	if s.EnvDoc != nil && strings.TrimSpace(s.EnvDoc.Effective("CORE_PORT")) != "" {
		portSt = s.EnvDoc.Effective("CORE_PORT")
	}

	onlineDevs := 0
	for _, d := range s.Devices {
		if d.Online {
			onlineDevs++
		}
	}
	runningAddons := 0
	for _, a := range s.Addons {
		if a.Running {
			runningAddons++
		}
	}

	serveBadge, serveCol := "OFF", p.amber
	if s.CoreOnline || s.ServeRunning {
		serveBadge, serveCol = "ON", p.green
	}
	ngrokBadge, ngrokCol := "OFF", p.fgSecondary
	if s.NgrokRunning && s.NgrokURL != "" {
		ngrokBadge, ngrokCol = "LIVE", p.lime
	}

	tileCentered := func(w int, top, bot, col string) []string {
		iw := w - 2
		return renderTile(w, []string{
			centerVisible(col+truncateRunes(top, iw)+ansiReset, iw, p.bgTile),
			centerVisible(p.fgSecondary+truncateRunes(bot, iw)+ansiReset, iw, p.bgTile),
		}, p.bgTile, p.borderSubtle)
	}

	// Layout 0: 2x2 symmetric grid (Live Telemetry)
	var grid0 []string
	r0Top := joinHorizontal([][]string{
		tileCentered(leftHalf, "● Cloud", cloudSt, cloudCol),
		tileCentered(rightHalf, "● Local", localSt, localCol),
	}, 1, p.bgCard)
	for _, ln := range r0Top {
		grid0 = append(grid0, " "+ln)
	}
	if !compact {
		r0Bot := joinHorizontal([][]string{
			tileCentered(leftHalf, "▪ Tuya", tuyaN, p.cyan),
			tileCentered(rightHalf, "▪ Z2M", z2mN, p.lime),
		}, 1, p.bgCard)
		for _, ln := range r0Bot {
			grid0 = append(grid0, " "+ln)
		}
	}

	// Layout 1: Wide top banner + 2 bottom tiles (.env & Auth)
	var grid1 []string
	topBanner := renderTile(contentW, []string{
		centerVisible(envCol+"● .env "+envState+ansiReset, contentW-2, p.bgTile),
		centerVisible(p.fgSecondary+"auto-token · 0600"+ansiReset, contentW-2, p.bgTile),
	}, p.bgTile, p.borderSubtle)
	for _, ln := range topBanner {
		grid1 = append(grid1, " "+ln)
	}
	if !compact {
		r1Bot := joinHorizontal([][]string{
			tileCentered(leftHalf, "Token", tokSt, p.lime),
			tileCentered(rightHalf, "Port", ":"+portSt, p.cyan),
		}, 1, p.bgCard)
		for _, ln := range r1Bot {
			grid1 = append(grid1, " "+ln)
		}
	}

	// Layout 2: Tall left pane + 2 stacked right panes (Device Matrix)
	var grid2 []string
	if compact {
		r2 := joinHorizontal([][]string{
			tileCentered(leftHalf, fmt.Sprintf("%d Nodes", len(s.Devices)), fmt.Sprintf("%d online", onlineDevs), p.green),
			tileCentered(rightHalf, "Z2M", z2mN, p.lime),
		}, 1, p.bgCard)
		for _, ln := range r2 {
			grid2 = append(grid2, " "+ln)
		}
	} else {
		tallLeft := renderTile(leftHalf, []string{
			"",
			centerVisible(ansiBold+p.fgPrimary+fmt.Sprintf("%d", len(s.Devices))+ansiReset, leftHalf-2, p.bgTile),
			centerVisible(p.fgSecondary+"Total Nodes"+ansiReset, leftHalf-2, p.bgTile),
			centerVisible(p.green+fmt.Sprintf("%d online", onlineDevs)+ansiReset, leftHalf-2, p.bgTile),
			centerVisible(p.fgMuted+"LAN/Z2M"+ansiReset, leftHalf-2, p.bgTile),
			"",
		}, p.bgTile, p.borderSubtle)
		rightTop := tileCentered(rightHalf, "● LAN", fmt.Sprintf("%d scan", len(s.Snapshot.DiscoveredLan)), p.amber)
		rightBot := tileCentered(rightHalf, "● Z2M", z2mN, p.lime)
		rightCol := append(append([]string{}, rightTop...), rightBot...)
		joined2 := joinHorizontal([][]string{tallLeft, rightCol}, 1, p.bgCard)
		for _, ln := range joined2 {
			grid2 = append(grid2, " "+ln)
		}
	}

	// Layout 3: 2 top status tiles + 1 wide bottom bar (Serve & Tunnel)
	var grid3 []string
	r3Top := joinHorizontal([][]string{
		tileCentered(leftHalf, "Serve", serveBadge, serveCol),
		tileCentered(rightHalf, "ngrok", ngrokBadge, ngrokCol),
	}, 1, p.bgCard)
	for _, ln := range r3Top {
		grid3 = append(grid3, " "+ln)
	}
	if !compact {
		botBar := renderTile(contentW, []string{
			centerVisible(p.cyan+fmt.Sprintf("%d/%d Services", runningAddons, max(1, len(s.Addons)))+ansiReset, contentW-2, p.bgTile),
			centerVisible(p.fgSecondary+fallbackStr(s.Layout.OS, "os")+"/"+fallbackStr(s.Layout.Arch, "arch")+ansiReset, contentW-2, p.bgTile),
		}, p.bgTile, p.borderSubtle)
		for _, ln := range botBar {
			grid3 = append(grid3, " "+ln)
		}
	}

	buildCard := func(idx int, grid []string, title, desc, tag, tagCol string) []string {
		selected := s.OverviewCard == idx
		bCol := p.border
		ctaCol := p.fgSecondary
		if selected {
			bCol = p.borderLime
			ctaCol = p.lime + ansiBold
		}
		var body []string
		body = append(body, grid...)
		body = append(body, " "+ansiBold+p.fgPrimary+truncateRunes(title, contentW)+ansiReset)
		body = append(body, " "+p.fgSecondary+truncateRunes(desc, contentW)+ansiReset)

		badge := p.bgTile + tagCol + " " + tag + " " + ansiReset
		cta := ctaCol + "Open >" + ansiReset
		sp := max(1, contentW-visWidth(badge)-visWidth(cta))
		body = append(body, " "+badge+p.bgCard+strings.Repeat(" ", sp)+cta)
		return renderCard(body, cardW, p.bgCard, bCol)
	}

	c0 := buildCard(0, grid0, "Live Telemetry", "Brokers & core logs", "● Gateway", p.lime)
	c1 := buildCard(1, grid1, ".env & Auth", "Secrets, MQTT & Tuya", "● Config", p.cyan)
	c2 := buildCard(2, grid2, "Device Matrix", "Tuya & Zigbee nodes", "● Control", p.green)
	c3 := buildCard(3, grid3, "Serve & Tunnel", "Core, ngrok & addons", "▸ Runtime", p.amber)

	var out []string
	if cols == 4 {
		row := joinHorizontal([][]string{c0, c1, c2, c3}, gap, p.bgCanvas)
		for _, ln := range row {
			out = append(out, centerVisible(ln, innerW, p.bgCanvas))
		}
	} else {
		row1 := joinHorizontal([][]string{c0, c1}, gap, p.bgCanvas)
		for _, ln := range row1 {
			out = append(out, centerVisible(ln, innerW, p.bgCanvas))
		}
		row2 := joinHorizontal([][]string{c2, c3}, gap, p.bgCanvas)
		for _, ln := range row2 {
			out = append(out, centerVisible(ln, innerW, p.bgCanvas))
		}
	}
	return out
}

func renderEnv(s *State, innerW, bodyRows int, p themePalette) []string {
	cardW := min(innerW-2, 122)
	inner := cardW - 2
	var out []string

	secretLabel := p.fgMuted + "Masked ([v] reveal)"
	if s.RevealSecrets {
		secretLabel = p.amber + "Visible ([v] mask)"
	}
	savePill := p.green + "● Saved"
	if s.EnvDirty {
		savePill = p.amber + "● Unsaved ([s] save)"
	}
	envPath := "(memory)"
	if s.EnvDoc != nil {
		envPath = s.EnvDoc.Path
	}
	hdrMeta := fmt.Sprintf(" %s.env Configurator%s   %s%s   %s   %s",
		ansiBold+p.fgPrimary, ansiReset,
		p.fgSecondary, truncateRunes(envPath, max(16, inner-56)),
		savePill,
		secretLabel,
	)
	out = append(out, centerVisible(hdrMeta+ansiReset, innerW, p.bgCanvas))

	listRows := bodyRows - 7
	if listRows < 4 {
		listRows = 4
	}
	end := s.EnvOffset + listRows
	if end > len(s.EnvFields) {
		end = len(s.EnvFields)
	}

	keyW := 24
	catW := 20
	valW := inner - keyW - catW - 7
	if valW < 14 {
		valW = 14
	}

	var rows []string
	rows = append(rows, "  "+p.fgSecondary+ansiBold+padRightRunes("KEY", keyW)+"  "+padRightRunes("CATEGORY", catW)+"  "+padRightRunes("VALUE", valW)+ansiReset)
	rows = append(rows, p.borderSubtle+strings.Repeat("─", inner)+ansiReset)

	for i := s.EnvOffset; i < end; i++ {
		spec := s.EnvFields[i]
		rawVal := ""
		if s.EnvDoc != nil {
			rawVal = s.EnvDoc.Get(spec.Key)
		}
		dispVal := rawVal
		if spec.Secret && !s.RevealSecrets {
			dispVal = envfile.MaskValue(rawVal, true)
		}
		empty := false
		if dispVal == "" {
			dispVal = "(empty)"
			empty = true
		}
		if i == s.EnvCursor {
			line := p.bgRowSelect + p.lime + "▌ " + ansiBold + p.fgPrimary + padRightRunes(spec.Key, keyW) + "  " +
				p.lime + padRightRunes(spec.Category, catW) + "  " +
				p.fgPrimary + padRightRunes(dispVal, valW) + ansiReset
			rows = append(rows, padVisible(line, inner, p.bgRowSelect))
		} else {
			valCol := p.fgPrimary
			if empty {
				valCol = p.fgMuted
			} else if spec.Secret {
				valCol = p.cyan
			}
			line := "  " + p.fgPrimary + padRightRunes(spec.Key, keyW) + "  " +
				p.fgSecondary + padRightRunes(spec.Category, catW) + "  " +
				valCol + padRightRunes(dispVal, valW) + ansiReset
			rows = append(rows, line)
		}
	}

	for len(rows) < listRows+2 {
		rows = append(rows, "")
	}

	for _, ln := range renderCard(rows, cardW, p.bgCard, p.border) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}

	if s.EnvCursor >= 0 && s.EnvCursor < len(s.EnvFields) && len(out) < bodyRows-2 {
		spec := s.EnvFields[s.EnvCursor]
		genTag := ""
		if spec.Generatable {
			genTag = "  " + p.bgTile + p.lime + " [g] Auto-Generate " + ansiReset
		}
		insp := []string{
			" " + p.lime + "▸ " + ansiBold + p.fgPrimary + spec.Key + ansiReset + p.fgSecondary + " — " + truncateRunes(spec.Description, max(12, inner-len(spec.Key)-28)) + genTag,
		}
		for _, ln := range renderCard(insp, cardW, p.bgCard, p.borderSubtle) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	}
	return out
}

func renderLogs(s *State, innerW, bodyRows int, p themePalette) []string {
	cardW := min(innerW-2, 122)
	inner := cardW - 2
	logs := s.FilteredLogs()
	var out []string

	bar := fmt.Sprintf(" %sLive Core Logs%s   %s Module: %s %s  %s Level: %s %s  %s%d events%s",
		ansiBold+p.fgPrimary, ansiReset,
		p.bgTile+p.fgSecondary, p.lime+s.LogModule, ansiReset,
		p.bgTile+p.fgSecondary, p.cyan+s.LogLevel, ansiReset,
		p.fgMuted, len(logs), ansiReset,
	)
	out = append(out, centerVisible(bar, innerW, p.bgCanvas))

	maxRows := bodyRows - 3
	if maxRows < 4 {
		maxRows = 4
	}
	var rows []string
	if len(logs) == 0 {
		rows = append(rows, "")
		rows = append(rows, centerVisible(p.fgSecondary+"No matching Core logs yet — press [r] to refresh or [x] on Overview to start Core"+ansiReset, inner, p.bgCard))
	} else {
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
			dev := ""
			if l.DeviceID != "" {
				dev = " (" + l.DeviceID + ")"
			}
			trace := domain.ExtractTraceID(l.Traceparent)
			lvlCol := p.green
			switch l.Level {
			case domain.LogError:
				lvlCol = p.red
			case domain.LogWarn:
				lvlCol = p.amber
			}
			msgBudget := max(16, inner-38)
			line := fmt.Sprintf(" %s%s%s  %s%-5s%s  %s%-11s%s  %s%s%s  %s%s",
				p.fgMuted, shortTS(l.Timestamp), ansiReset,
				lvlCol+ansiBold, string(l.Level), ansiReset,
				p.cyan, truncateRunes(string(l.Module), 11), ansiReset,
				p.fgPrimary, truncateRunes(l.Message+dev, msgBudget), ansiReset,
				p.fgMuted, trace,
			)
			rows = append(rows, line)
		}
	}
	for len(rows) < maxRows {
		rows = append(rows, "")
	}
	for _, ln := range renderCard(rows, cardW, p.bgCard, p.border) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}
	return out
}

func renderDevices(s *State, innerW, bodyRows int, p themePalette) []string {
	cardW := min(innerW-2, 122)
	inner := cardW - 2
	var out []string

	onlineN := 0
	for _, d := range s.Devices {
		if d.Online {
			onlineN++
		}
	}
	bar := fmt.Sprintf(" %sDevice Matrix%s   %s %d total %s  %s %d online %s  %s[d] Tuya LAN  [y] Tuya Cloud  [p] Z2M Join%s",
		ansiBold+p.fgPrimary, ansiReset,
		p.bgTile+p.fgSecondary, len(s.Devices), ansiReset,
		p.bgTile+p.green, onlineN, ansiReset,
		p.fgMuted, ansiReset,
	)
	out = append(out, centerVisible(bar, innerW, p.bgCanvas))

	var rows []string
	rows = append(rows, "  "+p.fgSecondary+ansiBold+
		padRightRunes("PROTO", 11)+"  "+
		padRightRunes("STATE", 9)+"  "+
		padRightRunes("NAME", 20)+"  "+
		padRightRunes("ID", 18)+"  "+
		padRightRunes("DETAIL", max(12, inner-70))+ansiReset)
	rows = append(rows, p.borderSubtle+strings.Repeat("─", inner)+ansiReset)

	maxRows := bodyRows - 5
	if maxRows < 4 {
		maxRows = 4
	}
	if len(s.Devices) == 0 {
		rows = append(rows, "")
		rows = append(rows, centerVisible(p.fgSecondary+"No devices loaded — press [d] Tuya LAN scan, [y] Tuya Cloud sync, or [p] Z2M permit join"+ansiReset, inner, p.bgCard))
	} else {
		end := s.DevOffset + maxRows
		if end > len(s.Devices) {
			end = len(s.Devices)
		}
		for i := s.DevOffset; i < end; i++ {
			d := s.Devices[i]
			stLabel := "○ offline"
			stCol := p.red
			if d.Online {
				stLabel = "● online"
				stCol = p.green
			}
			detW := max(12, inner-70)
			if i == s.DevCursor {
				line := p.bgRowSelect + p.lime + "▌ " + ansiBold +
					p.cyan + padRightRunes(d.Protocol, 11) + "  " +
					stCol + padRightRunes(stLabel, 9) + "  " +
					p.fgPrimary + padRightRunes(d.Name, 20) + "  " +
					p.fgSecondary + padRightRunes(d.ID, 18) + "  " +
					p.fgPrimary + truncateRunes(d.Detail, detW) + ansiReset
				rows = append(rows, padVisible(line, inner, p.bgRowSelect))
			} else {
				line := "  " +
					p.cyan + padRightRunes(d.Protocol, 11) + "  " +
					stCol + padRightRunes(stLabel, 9) + "  " +
					p.fgPrimary + padRightRunes(d.Name, 20) + "  " +
					p.fgMuted + padRightRunes(d.ID, 18) + "  " +
					p.fgSecondary + truncateRunes(d.Detail, detW) + ansiReset
				rows = append(rows, line)
			}
		}
	}
	for len(rows) < maxRows+2 {
		rows = append(rows, "")
	}
	for _, ln := range renderCard(rows, cardW, p.bgCard, p.border) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}
	return out
}

func renderConsole(s *State, innerW, bodyRows int, p themePalette) []string {
	cardW := min(innerW-2, 122)
	inner := cardW - 2
	var out []string

	activeTbl := "core_logs"
	if len(s.DBTables) > 0 {
		activeTbl = s.DBTables[s.DBTableIdx]
	}

	var tblChips strings.Builder
	tblChips.WriteString(" " + ansiBold + p.fgPrimary + "SQLite DB" + ansiReset + "  ")
	for idx, name := range s.DBTables {
		countStr := ""
		for _, meta := range s.DBInspect.Tables {
			if meta.Name == name {
				countStr = fmt.Sprintf("(%d)", meta.RowCount)
				break
			}
		}
		if idx == s.DBTableIdx {
			tblChips.WriteString(p.bgTile + p.lime + " ● " + name + countStr + " " + ansiReset + " ")
		} else if idx < 4 {
			tblChips.WriteString(p.fgMuted + name + countStr + "  " + ansiReset)
		}
	}
	out = append(out, centerVisible(tblChips.String(), innerW, p.bgCanvas))

	dbRowsBudget := max(3, (bodyRows-6)/2)
	var dbLines []string
	dbLines = append(dbLines, fmt.Sprintf(" %sTable: %s%s%s   %s(%d bytes)%s   %s[t] next table",
		p.fgSecondary, ansiBold+p.cyan, activeTbl, ansiReset,
		p.fgMuted, s.DBInspect.SizeBytes, ansiReset,
		p.fgMuted,
	))
	if len(s.DBInspect.Rows) == 0 {
		dbLines = append(dbLines, " "+p.fgMuted+"(table empty or Core offline)"+ansiReset)
	} else {
		for i := 0; i < len(s.DBInspect.Rows) && i < dbRowsBudget-1; i++ {
			row := s.DBInspect.Rows[i]
			var kv []string
			for k, v := range row {
				kv = append(kv, fmt.Sprintf("%s=%v", k, v))
			}
			dbLines = append(dbLines, " "+p.fgPrimary+truncateRunes(strings.Join(kv, " · "), inner-2)+ansiReset)
		}
	}
	for len(dbLines) < dbRowsBudget {
		dbLines = append(dbLines, "")
	}
	for _, ln := range renderCard(dbLines, cardW, p.bgCard, p.border) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}

	conBudget := max(3, bodyRows-len(out)-2)
	var conLines []string
	conLines = append(conLines, " "+p.lime+ansiBold+"▸ CORE CONSOLE"+ansiReset+p.fgSecondary+"   [Enter] Run Command   [s] status   [h] help"+ansiReset)
	for _, cl := range strings.Split(s.ConsoleOut, "\n") {
		if len(conLines) >= conBudget {
			break
		}
		col := p.fgPrimary
		if strings.HasPrefix(cl, "$ ") {
			col = p.lime + ansiBold
		} else if strings.HasPrefix(cl, "Error:") {
			col = p.red
		}
		conLines = append(conLines, " "+col+truncateRunes(cl, inner-2)+ansiReset)
	}
	for len(conLines) < conBudget {
		conLines = append(conLines, "")
	}
	for _, ln := range renderCard(conLines, cardW, p.bgCard, p.borderSubtle) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}
	return out
}

func renderAddons(s *State, innerW, bodyRows int, p themePalette) []string {
	cardW := min(innerW-2, 122)
	inner := cardW - 2
	var out []string

	usbText := "none detected"
	if len(s.SerialPorts) > 0 {
		usbText = strings.Join(s.SerialPorts, ", ")
	}
	hdr := fmt.Sprintf(" %sSystem & Native Addons%s   %s%s/%s%s  %sUSB: %s%s  %s%s",
		ansiBold+p.fgPrimary, ansiReset,
		p.bgTile+p.cyan+" ", s.Layout.OS, s.Layout.Arch, " "+ansiReset,
		p.fgSecondary, truncateRunes(usbText, 18), ansiReset,
		p.fgMuted, truncateRunes(s.UpdateStatus, max(16, inner-64)),
	)
	out = append(out, centerVisible(hdr+ansiReset, innerW, p.bgCanvas))

	var rows []string
	rows = append(rows, "  "+p.fgSecondary+ansiBold+
		padRightRunes("COMPONENT", 21)+"  "+
		padRightRunes("STATE", 15)+"  "+
		padRightRunes("STATUS", 24)+"  "+
		padRightRunes("DESCRIPTION", max(12, inner-70))+ansiReset)
	rows = append(rows, p.borderSubtle+strings.Repeat("─", inner)+ansiReset)

	if len(s.Addons) == 0 {
		rows = append(rows, " "+p.fgMuted+"(loading native services & addons...)"+ansiReset)
	} else {
		for i, a := range s.Addons {
			stLabel := "▪ not-installed"
			stCol := p.amber
			if a.Running {
				stLabel = "● running"
				stCol = p.green
			} else if a.Installed {
				stLabel = "○ stopped"
				stCol = p.cyan
			}
			descW := max(12, inner-70)
			if i == s.AddonCursor {
				line := p.bgRowSelect + p.lime + "▌ " + ansiBold +
					p.fgPrimary + padRightRunes(a.Name, 21) + "  " +
					stCol + padRightRunes(stLabel, 15) + "  " +
					p.fgPrimary + padRightRunes(a.StatusText, 24) + "  " +
					p.fgSecondary + truncateRunes(a.Description, descW) + ansiReset
				rows = append(rows, padVisible(line, inner, p.bgRowSelect))
			} else {
				line := "  " +
					p.fgPrimary + padRightRunes(a.Name, 21) + "  " +
					stCol + padRightRunes(stLabel, 15) + "  " +
					p.fgSecondary + padRightRunes(a.StatusText, 24) + "  " +
					p.fgMuted + truncateRunes(a.Description, descW) + ansiReset
				rows = append(rows, line)
			}
		}
	}
	for _, ln := range renderCard(rows, cardW, p.bgCard, p.border) {
		out = append(out, centerVisible(ln, innerW, p.bgCanvas))
	}

	rem := bodyRows - len(out) - 2
	if rem >= 2 {
		title := " " + p.lime + "▸ SERVICE & INSTALLER OUTPUT" + ansiReset
		if s.AddonBusy {
			title = " " + p.amber + "▸ RUNNING TASK..." + ansiReset
		}
		outLines := []string{title}
		for _, ln := range strings.Split(s.AddonOutput, "\n") {
			if len(outLines) >= rem {
				break
			}
			col := p.fgPrimary
			if strings.HasPrefix(ln, "Error:") {
				col = p.red
			}
			outLines = append(outLines, " "+col+truncateRunes(ln, inner-2)+ansiReset)
		}
		for len(outLines) < rem {
			outLines = append(outLines, "")
		}
		for _, ln := range renderCard(outLines, cardW, p.bgCard, p.borderSubtle) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	}
	return out
}

func renderPromptOverlay(pState PromptState, width, height int, p themePalette) string {
	boxW := min(76, width-8)
	if boxW < 42 {
		boxW = 42
	}
	inner := boxW - 2
	valStr := string(pState.Buffer)
	if pState.Secret && len(valStr) > 0 {
		valStr = strings.Repeat("•", utf8.RuneCountInString(valStr))
	}
	inputStr := truncateRunes(valStr, inner-8)

	lines := []string{
		" " + p.lime + "▸ " + ansiBold + p.fgPrimary + truncateRunes(pState.Title, inner-4) + ansiReset,
		" " + p.fgSecondary + truncateRunes(pState.Hint, inner-2) + ansiReset,
		"",
		" " + p.bgTile + p.lime + " > " + p.fgPrimary + padRightRunes(inputStr+"_", inner-6) + " " + ansiReset,
		"",
		" " + p.fgMuted + "[Enter] Confirm   [Esc] Cancel   [Backspace] Delete" + ansiReset,
	}
	card := renderCard(lines, boxW, p.bgCard, p.borderLime)

	rowStart := max(2, (height-len(card))/2)
	colStart := max(2, (width-boxW)/2)

	var b strings.Builder
	for idx, ln := range card {
		fmt.Fprintf(&b, "\x1b[%d;%dH%s", rowStart+idx, colStart, ln)
	}
	return b.String()
}

func renderQuickActionsOverlay(s *State, width, height int, p themePalette) string {
	items := QuickActionItems()
	boxW := min(76, width-8)
	if boxW < 46 {
		boxW = 46
	}
	inner := boxW - 2
	maxShow := min(len(items), max(6, height-10))
	start := 0
	if s.QuickCursor >= maxShow {
		start = s.QuickCursor - maxShow + 1
	}

	var lines []string
	lines = append(lines, " "+p.lime+"▸ "+ansiBold+p.fgPrimary+"Quick Actions"+ansiReset+p.fgMuted+"   Select with arrows & press [Enter]"+ansiReset)
	lines = append(lines, p.borderSubtle+strings.Repeat("─", inner)+ansiReset)

	for i := start; i < start+maxShow && i < len(items); i++ {
		it := items[i]
		if i == s.QuickCursor {
			lbl := padRightRunes(it.Label, 28)
			hint := truncateRunes(it.Hint, max(8, inner-40))
			sc := padRightRunes("["+it.Shortcut+"]", 7)
			row := p.bgRowSelect + p.lime + "▌ " + ansiBold + p.fgPrimary + lbl + " " + p.fgSecondary + hint
			sp := max(1, inner-visWidth(row)-visWidth(sc)-1)
			lines = append(lines, padVisible(row+strings.Repeat(" ", sp)+p.lime+sc+ansiReset, inner, p.bgRowSelect))
		} else {
			lbl := padRightRunes(it.Label, 28)
			hint := truncateRunes(it.Hint, max(8, inner-40))
			sc := padRightRunes("["+it.Shortcut+"]", 7)
			row := "  " + p.fgPrimary + lbl + " " + p.fgMuted + hint
			sp := max(1, inner-visWidth(row)-visWidth(sc)-1)
			lines = append(lines, row+strings.Repeat(" ", sp)+p.fgSecondary+sc+ansiReset)
		}
	}
	lines = append(lines, p.borderSubtle+strings.Repeat("─", inner)+ansiReset)
	lines = append(lines, " "+p.fgMuted+"[↑/↓] Move   [Enter] Run   [Esc / /] Close"+ansiReset)

	card := renderCard(lines, boxW, p.bgCard, p.borderLime)
	rowStart := max(2, (height-len(card))/2)
	colStart := max(2, (width-boxW)/2)

	var b strings.Builder
	for idx, ln := range card {
		fmt.Fprintf(&b, "\x1b[%d;%dH%s", rowStart+idx, colStart, ln)
	}
	return b.String()
}

func shortTS(iso string) string {
	if len(iso) >= 19 && iso[10] == 'T' {
		return iso[11:19]
	}
	return iso
}
