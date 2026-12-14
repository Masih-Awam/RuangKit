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
	trueColor    bool
	bgCanvas     string
	bgCard       string
	bgTile       string
	bgViewport   string
	viewportHex  string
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
			trueColor:    false,
			bgCanvas:     "\x1b[48;5;232m",
			bgCard:       "\x1b[48;5;233m",
			bgTile:       "\x1b[48;5;235m",
			bgViewport:   "\x1b[48;5;234m",
			viewportHex:  "#1E2328",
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
		trueColor:    true,
		bgCanvas:     "\x1b[48;2;10;12;14m",    // #0A0C0E deep obsidian canvas
		bgCard:       "\x1b[48;2;18;21;24m",    // #121518 elevated card surface
		bgTile:       "\x1b[48;2;28;33;38m",    // #1C2126 crisp bento sub-tile
		bgViewport:   "\x1b[48;2;23;28;32m",    // #171C20 visual art viewport
		viewportHex:  "#171C20",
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

	// Outer Top Frame + Single-Row Chrome Bar
	lines = append(lines, p.bgCanvas+p.border+"╭"+strings.Repeat("─", innerW)+"╮"+ansiReset)
	lines = append(lines, outerFrameLine(renderTopChrome(s, innerW, p), innerW, p))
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

	tabLabel := ""
	switch s.ActiveTab {
	case TabEnv:
		tabLabel = ".env Config"
	case TabLogs:
		tabLabel = "Live Logs"
	case TabDevices:
		tabLabel = "Devices"
	case TabConsole:
		tabLabel = "DB & Console"
	case TabAddons:
		tabLabel = "Install & Addons"
	}

	// Left: Workspace pill + contextual Back to Overview breadcrumb when inside a sub-view
	ctxChip := p.bgCard + p.fgSecondary + " " + truncateRunes(nodeName, 14) + " " + ansiReset
	if s.ActiveTab != TabOverview {
		ctxChip = p.bgTile + p.lime + " ← Overview " + p.fgMuted + "[Esc]" + ansiReset +
			p.bgCanvas + p.fgMuted + " › " + ansiBold + p.fgPrimary + tabLabel + ansiReset
	}
	left := p.bgCanvas + " " +
		p.limeBgDark + ansiBold + p.lime + " RK " + ansiReset + p.bgCanvas + " " +
		p.bgTile + ansiBold + p.fgPrimary + " RuangKitCore TUI " + ansiReset + p.bgCanvas + " " +
		ctxChip

	// Center: High-contrast Quick Actions pill
	center := p.bgTile + p.lime + " ▸ " + p.fgPrimary + "Quick Actions  " + p.lime + ansiBold + "[/] " + ansiReset

	// Right: Core status + ngrok badge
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
		hints = "[Esc] Overview  [↑/↓] Row  [v] Show/Hide  [c] Copy  [Enter] Edit  [g] Gen  [s] Save"
	case TabLogs:
		hints = "[Esc] Overview  [↑/↓] Scroll  [f] Mod:" + s.LogModule + "  [l] Lvl:" + s.LogLevel + "  [r] Sync"
	case TabDevices:
		hints = "[Esc] Overview  [↑/↓] Row  [Enter] Toggle  [d] Scan  [y] Cloud  [p] Z2M Join"
	case TabConsole:
		hints = "[Esc] Overview  [Enter] Run Cmd  [t] Table  [s] Status  [h] Help"
	case TabAddons:
		hints = "[Esc] Overview  [↑/↓] Select  [i] Install  [s] Start  [x] Stop  [u] Update"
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
	compactHero := bodyRows < 24

	// Neofetch-style multi-tone shaded ASCII RuangKit peak emblem
	for _, row := range heroAsciiArt(compactHero, p.bgCanvas, p.trueColor) {
		out = append(out, centerVisible(row, innerW, p.bgCanvas))
	}

	out = append(out, centerVisible(ansiBold+p.fgPrimary+"Welcome to RuangKitCore Terminal"+ansiReset, innerW, p.bgCanvas))

	if bodyRows >= 22 {
		sub := "v" + domain.CoreVersion + " · [x] Serve · [n] ngrok"
		if s.CoreOnline {
			sub = fmt.Sprintf("v%s · uptime %ds · %s",
				fallbackStr(s.Snapshot.Version, domain.CoreVersion),
				s.Snapshot.UptimeSec,
				fallbackStr(s.Snapshot.CoreKey, "auto"),
			)
		} else if s.EnvDoc != nil && s.EnvDoc.Exists {
			sub = "v" + domain.CoreVersion + " · .env ready"
		}
		out = append(out, centerVisible(p.fgSecondary+sub+ansiReset, innerW, p.bgCanvas))
	}
	if bodyRows >= 25 {
		out = append(out, "")
	}

	// 4 Visual-First Bento Cards (Neofetch-style ASCII art + minimal label)
	cards := buildOverviewCards(s, innerW, bodyRows, p)
	out = append(out, cards...)

	// Minimal Serve & Free ngrok Strip
	rem := bodyRows - len(out)
	if rem >= 4 {
		if rem >= 6 {
			out = append(out, "")
			rem--
		}
		deckW := min(innerW-2, 118)
		deckInner := deckW - 2

		serveTxt := p.amber + "○ STOPPED"
		if s.ServeBusy {
			serveTxt = p.amber + "▸ STARTING"
		} else if s.CoreOnline || s.ServeRunning {
			serveTxt = p.green + "● SERVING " + p.fgSecondary + truncateRunes(s.CoreURL, 24)
		}

		ngrokTxt := p.fgSecondary + "○ OFF"
		if s.NgrokBusy {
			ngrokTxt = p.amber + "▸ TUNNELING"
		} else if s.NgrokRunning && s.NgrokURL != "" {
			ngrokTxt = p.lime + ansiBold + "● " + s.NgrokURL
		} else if s.NgrokError != "" {
			ngrokTxt = p.red + "× " + truncateRunes(s.NgrokError, max(16, deckInner-38))
		}

		statusLine := fmt.Sprintf("%sServe%s %s   %s│%s   %sngrok%s %s%s",
			ansiBold+p.fgPrimary, ansiReset, serveTxt+ansiReset,
			p.borderSubtle, ansiReset,
			ansiBold+p.fgPrimary, ansiReset, ngrokTxt, ansiReset,
		)
		deckLines := []string{centerVisible(statusLine, deckInner, p.bgCard)}

		if rem >= 5 {
			serveBtn := p.bgTile + p.lime + " [x] Serve " + ansiReset
			if s.ServeRunning {
				serveBtn = p.bgTile + p.red + " [x] Stop " + ansiReset
			}
			ngrokBtn := p.bgTile + p.lime + " [n] ngrok " + ansiReset
			if s.NgrokRunning {
				ngrokBtn = p.bgTile + p.red + " [n] Stop ngrok " + ansiReset
			}
			envBtn := p.bgTile + p.cyan + " [e] .env " + ansiReset
			conBtn := p.bgTile + p.fgPrimary + " [5] Console " + ansiReset
			addBtn := p.bgTile + p.fgPrimary + " [6] Addons " + ansiReset
			qaBtn := p.bgTile + p.fgSecondary + " [/] Actions " + ansiReset
			btnBar := serveBtn + p.bgCard + " " + ngrokBtn + p.bgCard + " " + envBtn + p.bgCard + " " + conBtn + p.bgCard + " " + addBtn + p.bgCard + " " + qaBtn
			deckLines = append(deckLines, centerVisible(btnBar, deckInner, p.bgCard))
		}

		for _, ln := range renderCard(deckLines, deckW, p.bgCard, p.border) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	} else if rem >= 1 {
		serveMini := p.amber + "○ Serve"
		if s.CoreOnline || s.ServeRunning {
			serveMini = p.green + "● SERVING"
		}
		ngrokMini := p.fgMuted + "○ ngrok"
		if s.NgrokRunning && s.NgrokURL != "" {
			ngrokMini = p.lime + "● " + truncateRunes(s.NgrokURL, 34)
		}
		out = append(out, centerVisible(serveMini+p.fgMuted+"  │  "+ngrokMini+ansiReset, innerW, p.bgCanvas))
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
	contentW := inner - 2

	// Minimal per-card status
	teleStat := p.fgSecondary + "○ Standby · " + fallbackStr(portFromURL(s.CoreURL), ":8080")
	if s.CoreOnline {
		teleStat = p.green + fmt.Sprintf("● Online · %d/%d", s.Snapshot.TuyaLocalOnline+len(s.Snapshot.ZigbeeDevices), len(s.Devices))
	}

	hasToken := s.EnvDoc != nil && strings.TrimSpace(s.EnvDoc.Get("CORE_AUTH_TOKEN")) != ""
	envStat := p.amber + "○ Unsaved *"
	if !s.EnvDirty && s.EnvDoc != nil && s.EnvDoc.Exists {
		envStat = p.green + "● Loaded · " + portFromDoc(s)
	} else if !s.EnvDirty {
		envStat = p.cyan + "● Ready · " + portFromDoc(s)
	}

	onlineDevs := 0
	for _, d := range s.Devices {
		if d.Online {
			onlineDevs++
		}
	}
	devStat := p.fgSecondary + "○ 0 paired"
	if len(s.Devices) > 0 {
		devStat = p.green + fmt.Sprintf("● %d/%d online", onlineDevs, len(s.Devices))
	}

	serveOn := s.CoreOnline || s.ServeRunning
	ngrokLive := s.NgrokRunning && s.NgrokURL != ""
	tunnelStat := p.fgSecondary + "○ Ready [x]/[n]"
	if ngrokLive {
		tunnelStat = p.lime + "● LIVE Edge"
	} else if serveOn {
		tunnelStat = p.green + "● SERVING"
	}

	art0 := telemetryAsciiArt(s.CoreOnline, compact, p.bgCard, p.trueColor)
	art1 := vaultAsciiArt(s.EnvDirty, hasToken, compact, p.bgCard, p.trueColor)
	art2 := houseAsciiArt(onlineDevs, len(s.Devices), compact, p.bgCard, p.trueColor)
	art3 := tunnelAsciiArt(serveOn, ngrokLive, compact, p.bgCard, p.trueColor)

	buildCard := func(idx int, art []string, title, statLine, tag, tagCol string) []string {
		selected := s.OverviewCard == idx
		bCol := p.border
		ctaCol := p.fgSecondary
		if selected {
			bCol = p.borderLime
			ctaCol = p.lime + ansiBold
		}
		var body []string
		for _, row := range art {
			body = append(body, " "+centerVisible(row, contentW, p.bgCard))
		}
		if !compact {
			body = append(body, " "+p.borderSubtle+strings.Repeat("─", contentW)+ansiReset)
		}
		body = append(body, " "+ansiBold+p.fgPrimary+truncateRunes(title, contentW)+ansiReset)
		if !compact {
			body = append(body, " "+truncateVisible(statLine, contentW)+ansiReset)
		}
		badge := p.bgTile + tagCol + " " + tag + " " + ansiReset
		cta := ctaCol + "Open >" + ansiReset
		sp := max(1, contentW-visWidth(badge)-visWidth(cta))
		body = append(body, " "+badge+p.bgCard+strings.Repeat(" ", sp)+cta)
		return renderCard(body, cardW, p.bgCard, bCol)
	}

	c0 := buildCard(0, art0, "Live Telemetry", teleStat, "● Stream", p.lime)
	c1 := buildCard(1, art1, ".env & Auth", envStat, "● Vault", p.cyan)
	c2 := buildCard(2, art2, "Device Matrix", devStat, "● Nodes", p.green)
	c3 := buildCard(3, art3, "Serve & ngrok", tunnelStat, "▸ Tunnel", p.amber)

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

func portFromURL(raw string) string {
	if idx := strings.LastIndex(raw, ":"); idx > 4 {
		return raw[idx:]
	}
	return ":8080"
}

func portFromDoc(s *State) string {
	if s.EnvDoc != nil {
		if p := strings.TrimSpace(s.EnvDoc.Effective("CORE_PORT")); p != "" {
			return ":" + p
		}
	}
	return ":8080"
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
		p.fgSecondary, truncateRunes(envPath, max(14, inner-52)),
		savePill,
		secretLabel,
	)
	out = append(out, centerVisible(hdrMeta+ansiReset, innerW, p.bgCanvas))

	listRows := bodyRows - 10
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

	if s.EnvCursor >= 0 && s.EnvCursor < len(s.EnvFields) && len(out) < bodyRows-3 {
		spec := s.EnvFields[s.EnvCursor]
		rawVal := ""
		if s.EnvDoc != nil {
			rawVal = s.EnvDoc.Get(spec.Key)
		}

		badges := "  " + p.bgTile + p.cyan + " [c] Copy " + ansiReset
		if spec.Secret {
			if s.RevealSecrets {
				badges = "  " + p.bgTile + p.amber + " [v] Hide " + ansiReset + badges
			} else {
				badges = "  " + p.bgTile + p.lime + " [v] Show " + ansiReset + badges
			}
		}
		if spec.Generatable {
			badges += "  " + p.bgTile + p.lime + " [g] Gen " + ansiReset
		}
		descBudget := max(10, inner-len(spec.Key)-visWidth(badges)-7)
		insp := []string{
			" " + p.lime + "▸ " + ansiBold + p.fgPrimary + spec.Key + ansiReset + p.fgSecondary + " — " + truncateRunes(spec.Description, descBudget) + badges,
		}

		if rawVal == "" {
			insp = append(insp, " "+p.fgMuted+"Value: (empty — press [Enter] to set)"+ansiReset)
		} else if spec.Secret && !s.RevealSecrets {
			masked := envfile.MaskValue(rawVal, true)
			insp = append(insp, fmt.Sprintf(" %sValue:%s %s%s%s  %s(%d chars — press [v] to read full text or [c] to copy)%s",
				p.fgSecondary, ansiReset,
				p.cyan, masked, ansiReset,
				p.fgMuted, len([]rune(rawVal)), ansiReset,
			))
		} else {
			lineBudget := max(18, inner-9)
			chunks := wrapRunesChunks(rawVal, lineBudget, 2)
			for idx, chunk := range chunks {
				if idx == 0 {
					insp = append(insp, " "+p.fgSecondary+"Value:"+ansiReset+" "+ansiBold+p.lime+chunk+ansiReset)
				} else {
					insp = append(insp, "        "+ansiBold+p.lime+chunk+ansiReset)
				}
			}
		}

		for _, ln := range renderCard(insp, cardW, p.bgCard, p.borderSubtle) {
			if len(out) < bodyRows {
				out = append(out, centerVisible(ln, innerW, p.bgCanvas))
			}
		}
	}
	return out
}

func wrapRunesChunks(s string, width, maxLines int) []string {
	r := []rune(s)
	if width <= 0 || len(r) == 0 {
		return []string{""}
	}
	var chunks []string
	for len(r) > 0 {
		if len(chunks) == maxLines-1 && len(r) > width {
			chunks = append(chunks, truncateRunes(string(r), width))
			break
		}
		n := min(width, len(r))
		chunks = append(chunks, string(r[:n]))
		r = r[n:]
	}
	return chunks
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
	bar := fmt.Sprintf(" %sDevice Matrix%s   %s %d total %s  %s %d online %s  %s[d] Scan  [y] Cloud  [p] Z2M%s",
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
	hdr := fmt.Sprintf(" %sSystem & Addons%s   %s%s/%s%s  %sUSB: %s%s  %s%s",
		ansiBold+p.fgPrimary, ansiReset,
		p.bgTile+p.cyan+" ", s.Layout.OS, s.Layout.Arch, " "+ansiReset,
		p.fgSecondary, truncateRunes(usbText, 16), ansiReset,
		p.fgMuted, truncateRunes(s.UpdateStatus, max(12, inner-58)),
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
	charCount := len(pState.Buffer)
	valStr := string(pState.Buffer)
	if pState.Secret && charCount > 0 {
		valStr = strings.Repeat("•", charCount)
	}
	maxDisplay := max(10, inner-9)
	inputStr := valStr
	if runes := []rune(valStr); len(runes) > maxDisplay {
		inputStr = "…" + string(runes[len(runes)-(maxDisplay-1):])
	}

	countBadge := ""
	titleBudget := inner - 4
	if pState.Secret || pState.CanToggleSecret {
		countBadge = fmt.Sprintf("  %s(%d chars)%s", p.cyan, charCount, ansiReset)
		titleBudget = max(12, inner-18)
	}

	footerHints := "[Enter] Confirm   [Esc] Cancel   [Backspace] Delete"
	if pState.CanToggleSecret {
		toggleLbl := "[Tab] Show"
		if !pState.Secret {
			toggleLbl = "[Tab] Hide"
		}
		footerHints = "[Enter] Confirm  " + toggleLbl + "  [Ctrl+Y] Copy  [Esc] Cancel"
	}

	lines := []string{
		" " + p.lime + "▸ " + ansiBold + p.fgPrimary + truncateRunes(pState.Title, titleBudget) + ansiReset + countBadge,
		" " + p.fgSecondary + truncateRunes(pState.Hint, inner-2) + ansiReset,
		"",
		" " + p.bgTile + p.lime + " > " + p.fgPrimary + padRightRunes(inputStr+"_", inner-6) + " " + ansiReset,
		"",
		" " + p.fgMuted + footerHints + ansiReset,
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
