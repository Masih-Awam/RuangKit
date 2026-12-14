package tui

import (
	"bytes"
	"fmt"
	"image"
	_ "image/png"
	"strconv"
	"strings"
)

type rgbColor struct {
	r, g, b uint8
}

func parseHexColor(hex string) rgbColor {
	h := strings.TrimPrefix(strings.TrimSpace(hex), "#")
	if len(h) == 3 {
		h = fmt.Sprintf("%c%c%c%c%c%c", h[0], h[0], h[1], h[1], h[2], h[2])
	}
	if len(h) != 6 {
		return rgbColor{18, 21, 24}
	}
	v, err := strconv.ParseUint(h, 16, 32)
	if err != nil {
		return rgbColor{18, 21, 24}
	}
	return rgbColor{
		r: uint8((v >> 16) & 0xff),
		g: uint8((v >> 8) & 0xff),
		b: uint8(v & 0xff),
	}
}

func rgbToAnsi256(c rgbColor) int {
	// Near-grayscale check
	if absDiff(c.r, c.g) < 10 && absDiff(c.g, c.b) < 10 {
		if c.r < 8 {
			return 16
		}
		if c.r > 248 {
			return 231
		}
		return int(((int(c.r) - 8) * 24 / 247) + 232)
	}
	r6 := int(c.r) * 5 / 255
	g6 := int(c.g) * 5 / 255
	b6 := int(c.b) * 5 / 255
	return 16 + 36*r6 + 6*g6 + b6
}

func absDiff(a, b uint8) uint8 {
	if a > b {
		return a - b
	}
	return b - a
}

// buildHexGrid converts ASCII art rows + a rune->hex palette into a 2D slice of hex strings.
func buildHexGrid(rows []string, pal map[rune]string, fallbackHex string) [][]string {
	grid := make([][]string, len(rows))
	maxW := 0
	for _, r := range rows {
		if len([]rune(r)) > maxW {
			maxW = len([]rune(r))
		}
	}
	for y, r := range rows {
		runes := []rune(r)
		line := make([]string, maxW)
		for x := 0; x < maxW; x++ {
			hex := fallbackHex
			if x < len(runes) {
				if h, ok := pal[runes[x]]; ok && h != "" {
					hex = h
				}
			}
			line[x] = hex
		}
		grid[y] = line
	}
	return grid
}

// scaleHexGrid performs nearest-neighbor scaling so hex pixel art stays crisp at any card dimension.
func scaleHexGrid(src [][]string, dstW, dstH int) [][]string {
	if len(src) == 0 || len(src[0]) == 0 || dstW <= 0 || dstH <= 0 {
		return nil
	}
	srcH := len(src)
	srcW := len(src[0])
	out := make([][]string, dstH)
	for y := 0; y < dstH; y++ {
		sy := y * srcH / dstH
		if sy >= srcH {
			sy = srcH - 1
		}
		row := make([]string, dstW)
		for x := 0; x < dstW; x++ {
			sx := x * srcW / dstW
			if sx >= srcW {
				sx = srcW - 1
			}
			row[x] = src[sy][sx]
		}
		out[y] = row
	}
	return out
}

// DecodePNGToHexGrid decodes PNG image bytes into a scaled hex-color pixel grid for terminal rendering.
func DecodePNGToHexGrid(pngBytes []byte, dstW, dstH int, bgHex string) ([][]string, error) {
	img, _, err := image.Decode(bytes.NewReader(pngBytes))
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	srcW := b.Dx()
	srcH := b.Dy()
	if srcW <= 0 || srcH <= 0 {
		return nil, fmt.Errorf("empty image bounds")
	}
	if dstW <= 0 {
		dstW = srcW
	}
	if dstH <= 0 {
		dstH = srcH
	}
	bg := parseHexColor(bgHex)
	grid := make([][]string, dstH)
	for y := 0; y < dstH; y++ {
		sy := b.Min.Y + y*srcH/dstH
		row := make([]string, dstW)
		for x := 0; x < dstW; x++ {
			sx := b.Min.X + x*srcW/dstW
			r32, g32, b32, a32 := img.At(sx, sy).RGBA()
			a := a32 >> 8
			r := uint8((r32>>8)*a/255 + uint32(bg.r)*(255-a)/255)
			g := uint8((g32>>8)*a/255 + uint32(bg.g)*(255-a)/255)
			bl := uint8((b32>>8)*a/255 + uint32(bg.b)*(255-a)/255)
			row[x] = fmt.Sprintf("#%02X%02X%02X", r, g, bl)
		}
		grid[y] = row
	}
	return grid, nil
}

// RenderHexGridHalfBlocks packs two vertical hex pixels into each terminal cell using U+2580 ('▀'):
// background color = top pixel, foreground color = bottom pixel.
func RenderHexGridHalfBlocks(grid [][]string, bgHex string, trueColor bool) []string {
	if len(grid) == 0 {
		return nil
	}
	var out []string
	for y := 0; y < len(grid); y += 2 {
		topRow := grid[y]
		var botRow []string
		if y+1 < len(grid) {
			botRow = grid[y+1]
		}
		var b strings.Builder
		for x := 0; x < len(topRow); x++ {
			topHex := topRow[x]
			botHex := bgHex
			if x < len(botRow) {
				botHex = botRow[x]
			}
			cTop := parseHexColor(topHex)
			cBot := parseHexColor(botHex)
			if trueColor {
				fmt.Fprintf(&b, "\x1b[48;2;%d;%d;%dm\x1b[38;2;%d;%d;%dm▀",
					cTop.r, cTop.g, cTop.b,
					cBot.r, cBot.g, cBot.b,
				)
			} else {
				fmt.Fprintf(&b, "\x1b[48;5;%dm\x1b[38;5;%dm▀",
					rgbToAnsi256(cTop),
					rgbToAnsi256(cBot),
				)
			}
		}
		b.WriteString(ansiReset)
		out = append(out, b.String())
	}
	return out
}

func heroEmblemArt(compact bool, trueColor bool) []string {
	pal := map[rune]string{
		'.': "#0A0C0E",
		'H': "#ECFCCB",
		'L': "#A3E635",
		'G': "#65A30D",
		'D': "#365314",
		'C': "#38BDF8",
	}
	rows := []string{
		"....HHHH....",
		"..HHLLLLHH..",
		"HHLLLLLLLLHH",
		"GGDDCCLLDDGG",
		"GGGGDDDDGGGG",
		"..GGDDDDGG..",
	}
	if compact {
		rows = []string{
			"..HHLLLLHH..",
			"HHLLCCLLLLHH",
			"GGDDDDDDDDGG",
			"..GGGGGGGG..",
		}
	}
	grid := buildHexGrid(rows, pal, "#0A0C0E")
	return RenderHexGridHalfBlocks(grid, "#0A0C0E", trueColor)
}

func telemetryArt(online bool, artW, artH int, bgHex string, trueColor bool) []string {
	pal := map[rune]string{
		'.': bgHex,
		':': "#232A32",
		'H': "#7DD3FC",
		'L': "#38BDF8",
		'G': "#0EA5E9",
		'C': "#64748B",
		'B': "#334155",
		'A': "#FBBF24",
	}
	rows := []string{
		"................",
		"......A....C....",
		"..H...L....C..H.",
		"..L...L.C..B..L.",
		"..L.C.G.C..B..L.",
		"..G.C.G.B.HB..G.",
		"..G.B.G.B.LB..G.",
		".GG.B.G.B.GB.GG.",
		".::::::::::::::.",
		"................",
	}
	if online {
		pal['H'] = "#ECFCCB"
		pal['L'] = "#A3E635"
		pal['G'] = "#4ADE80"
		pal['C'] = "#38BDF8"
		pal['B'] = "#0284C7"
		pal['A'] = "#ECFCCB"
	}
	grid := scaleHexGrid(buildHexGrid(rows, pal, bgHex), artW, artH)
	return RenderHexGridHalfBlocks(grid, bgHex, trueColor)
}

func securityArt(dirty, hasToken bool, artW, artH int, bgHex string, trueColor bool) []string {
	pal := map[rune]string{
		'.': bgHex,
		's': "#7DD3FC",
		'S': "#38BDF8",
		'L': "#A3E635",
		'G': "#65A30D",
		'K': "#0A0C0E",
		'H': "#ECFCCB",
	}
	if dirty {
		pal['L'] = "#FBBF24"
		pal['G'] = "#D97706"
		pal['H'] = "#FEF3C7"
	} else if !hasToken {
		pal['L'] = "#64748B"
		pal['G'] = "#475569"
		pal['H'] = "#CBD5E1"
	}
	rows := []string{
		".....sSSSSs.....",
		"....SS....SS....",
		"....S......S....",
		"...LLLLLLLLLL...",
		"...LLLHKKHLLL...",
		"...LLLLKKLLLL...",
		"...GGGKKKKGGG...",
		"...GGGGKKGGGG...",
		"...GGGGGGGGGG...",
		"................",
	}
	grid := scaleHexGrid(buildHexGrid(rows, pal, bgHex), artW, artH)
	return RenderHexGridHalfBlocks(grid, bgHex, trueColor)
}

func deviceHouseArt(onlineDevs, totalDevs int, artW, artH int, bgHex string, trueColor bool) []string {
	pal := map[rune]string{
		'.': bgHex,
		'A': "#38BDF8",
		'R': "#A3E635",
		'r': "#65A30D",
		'W': "#2C3640",
		'w': "#1F272E",
		'Y': "#FBBF24",
		'G': "#334155",
		'D': "#14181C",
	}
	if totalDevs == 0 {
		pal['Y'] = "#475569"
	}
	if onlineDevs > 0 {
		pal['G'] = "#4ADE80"
		pal['Y'] = "#FBBF24"
	}
	rows := []string{
		"...........A.A..",
		".......RR...A...",
		".....RRRRRR.r...",
		"...RRRRRRRRRR...",
		"..rWWWWWWWWWWrr.",
		"...WWYYWWGGWWw..",
		"...WWYYWWGGWWw..",
		"...WWWWDDWWWWw..",
		"...wwwwDDwwww...",
		"................",
	}
	grid := scaleHexGrid(buildHexGrid(rows, pal, bgHex), artW, artH)
	return RenderHexGridHalfBlocks(grid, bgHex, trueColor)
}

func tunnelCloudArt(serveOn, ngrokLive bool, artW, artH int, bgHex string, trueColor bool) []string {
	pal := map[rune]string{
		'.': bgHex,
		'W': "#CBD5E1",
		'C': "#94A3B8",
		'D': "#64748B",
		'H': "#7DD3FC",
		'B': "#38BDF8",
		'N': "#475569",
	}
	if ngrokLive {
		pal['W'] = "#BAE6FD"
		pal['C'] = "#38BDF8"
		pal['D'] = "#0284C7"
		pal['H'] = "#ECFCCB"
		pal['B'] = "#A3E635"
	} else if serveOn {
		pal['H'] = "#ECFCCB"
		pal['B'] = "#A3E635"
	}
	if serveOn {
		pal['N'] = "#4ADE80"
	}
	rows := []string{
		".....WWWWWW.....",
		"...WWCCCCCCWW...",
		"..WCCCCCCCCCCW..",
		"..DDDDDDDDDDDD..",
		".......HH.......",
		"......BBBB......",
		".......BB.......",
		"....NN.BB.NN....",
		"...NNNNBBNNNN...",
		"................",
	}
	grid := scaleHexGrid(buildHexGrid(rows, pal, bgHex), artW, artH)
	return RenderHexGridHalfBlocks(grid, bgHex, trueColor)
}

// renderColoredAsciiArt renders Neofetch/Fastfetch-style shaded ASCII art with clean foreground TrueColor/256-color runes.
func renderColoredAsciiArt(rows []string, pal map[rune]string, bgSeq string, trueColor bool) []string {
	out := make([]string, 0, len(rows))
	for _, row := range rows {
		var b strings.Builder
		b.WriteString(bgSeq)
		for _, r := range row {
			if r == ' ' {
				b.WriteRune(' ')
				continue
			}
			hexCol, ok := pal[r]
			if !ok || hexCol == "" {
				b.WriteRune(r)
				continue
			}
			c := parseHexColor(hexCol)
			if trueColor {
				fmt.Fprintf(&b, "\x1b[38;2;%d;%d;%dm%c", c.r, c.g, c.b, r)
			} else {
				fmt.Fprintf(&b, "\x1b[38;5;%dm%c", rgbToAnsi256(c), r)
			}
		}
		b.WriteString(ansiReset)
		out = append(out, b.String())
	}
	return out
}

func heroAsciiArt(compact bool, bgSeq string, trueColor bool) []string {
	pal := map[rune]string{
		'-': "#ECFCCB",
		'`': "#D9F99D",
		'.': "#D9F99D",
		'+': "#A3E635",
		'o': "#84CC16",
		':': "#65A30D",
		'/': "#38BDF8",
		'\\': "#38BDF8",
	}
	rows := []string{
		"       -`       ",
		"      .o+`      ",
		"     `ooo/      ",
		"    .+oooo+.    ",
		"   :+oo/\\oo+:   ",
	}
	if compact {
		rows = []string{
			"     .o+`     ",
			"    :+oo+:    ",
		}
	}
	return renderColoredAsciiArt(rows, pal, bgSeq, trueColor)
}

func telemetryAsciiArt(online, compact bool, bgSeq string, trueColor bool) []string {
	pal := map[rune]string{
		'*': "#FBBF24",
		'.': "#7DD3FC",
		'+': "#38BDF8",
		'/': "#38BDF8",
		'\\': "#0EA5E9",
		'o': "#0284C7",
		's': "#38BDF8",
		':': "#475569",
		'-': "#475569",
		'`': "#475569",
		'\'': "#475569",
	}
	if online {
		pal['*'] = "#ECFCCB"
		pal['.'] = "#D9F99D"
		pal['+'] = "#A3E635"
		pal['/'] = "#4ADE80"
		pal['\\'] = "#4ADE80"
		pal['o'] = "#A3E635"
		pal['s'] = "#38BDF8"
		pal[':'] = "#65A30D"
	}
	rows := []string{
		"     .        *     ",
		"    /o\\  .   /o+    ",
		" .-+sss+/o\\-+ssso+. ",
		":oooooooooooooooooo:",
		"`------------------'",
	}
	if compact {
		rows = []string{
			"   /o\\  *  /o+    ",
			".-+sss+/o\\+ssso+. ",
			"`----------------'",
		}
	}
	return renderColoredAsciiArt(rows, pal, bgSeq, trueColor)
}

func vaultAsciiArt(dirty, hasToken, compact bool, bgSeq string, trueColor bool) []string {
	pal := map[rune]string{
		'=': "#38BDF8",
		'.': "#7DD3FC",
		'-': "#7DD3FC",
		'|': "#64748B",
		'`': "#64748B",
		'\'': "#64748B",
		'+': "#A3E635",
		'o': "#84CC16",
		's': "#65A30D",
		'/': "#ECFCCB",
		'\\': "#ECFCCB",
	}
	if dirty {
		pal['+'] = "#FBBF24"
		pal['o'] = "#F59E0B"
		pal['s'] = "#D97706"
		pal['/'] = "#FEF3C7"
		pal['\\'] = "#FEF3C7"
	} else if !hasToken {
		pal['+'] = "#94A3B8"
		pal['o'] = "#64748B"
		pal['s'] = "#475569"
	}
	rows := []string{
		"      .======.      ",
		"     /  .--.  \\     ",
		"    |  +oooo+  |    ",
		"    |  so/\\os  |    ",
		"     `+ssssss+'     ",
	}
	if compact {
		rows = []string{
			"     .======.     ",
			"    | so/\\os |    ",
			"     `+ssss+'     ",
		}
	}
	return renderColoredAsciiArt(rows, pal, bgSeq, trueColor)
}

func houseAsciiArt(onlineDevs, totalDevs int, compact bool, bgSeq string, trueColor bool) []string {
	pal := map[rune]string{
		'*': "#FBBF24",
		'.': "#38BDF8",
		'^': "#ECFCCB",
		'/': "#A3E635",
		'\\': "#A3E635",
		's': "#65A30D",
		'+': "#FBBF24",
		'o': "#475569",
		'|': "#94A3B8",
		'-': "#64748B",
		'_': "#38BDF8",
		'`': "#64748B",
		'\'': "#64748B",
	}
	if totalDevs > 0 {
		pal['o'] = "#FBBF24"
	}
	if onlineDevs > 0 {
		pal['o'] = "#4ADE80"
		pal['+'] = "#A3E635"
	}
	rows := []string{
		"        /^\\    *    ",
		"      ./ooo\\. .o    ",
		"     /+sssss+\\      ",
		"     | +o +o |      ",
		"     `--+_+--'      ",
	}
	if compact {
		rows = []string{
			"      ./o\\. .o*   ",
			"     /+sss+\\      ",
			"     `-+_+-'      ",
		}
	}
	return renderColoredAsciiArt(rows, pal, bgSeq, trueColor)
}

func tunnelAsciiArt(serveOn, ngrokLive, compact bool, bgSeq string, trueColor bool) []string {
	pal := map[rune]string{
		'.': "#CBD5E1",
		'-': "#94A3B8",
		'(': "#CBD5E1",
		')': "#CBD5E1",
		'`': "#64748B",
		'\'': "#64748B",
		's': "#94A3B8",
		'^': "#38BDF8",
		'/': "#38BDF8",
		'\\': "#38BDF8",
		'o': "#7DD3FC",
		'+': "#475569",
		':': "#475569",
	}
	if ngrokLive {
		pal['.'] = "#BAE6FD"
		pal['-'] = "#38BDF8"
		pal['('] = "#BAE6FD"
		pal[')'] = "#BAE6FD"
		pal['s'] = "#38BDF8"
		pal['^'] = "#ECFCCB"
		pal['/'] = "#A3E635"
		pal['\\'] = "#A3E635"
		pal['o'] = "#A3E635"
		pal['+'] = "#65A30D"
		pal[':'] = "#65A30D"
	} else if serveOn {
		pal['^'] = "#ECFCCB"
		pal['/'] = "#4ADE80"
		pal['\\'] = "#4ADE80"
		pal['o'] = "#A3E635"
		pal['+'] = "#65A30D"
		pal[':'] = "#65A30D"
	}
	rows := []string{
		"     .-+sss+-.      ",
		"   .(sssssssss).    ",
		"   `-----------'    ",
		"      /  ^  \\       ",
		"     :+o/ \\o+:      ",
	}
	if compact {
		rows = []string{
			"   .(sssssss).    ",
			"   `---------'    ",
			"     / ^o^ \\      ",
		}
	}
	return renderColoredAsciiArt(rows, pal, bgSeq, trueColor)
}

