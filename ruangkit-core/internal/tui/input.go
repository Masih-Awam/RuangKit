package tui

import (
	"context"
	"os"
	"unicode/utf8"
)

type KeyCode int

const (
	KeyNone KeyCode = iota
	KeyRune
	KeyUp
	KeyDown
	KeyLeft
	KeyRight
	KeyPgUp
	KeyPgDn
	KeyHome
	KeyEnd
	KeyEnter
	KeyBackspace
	KeyTab
	KeyShiftTab
	KeyEsc
	KeyCtrlC
	KeyCtrlS
	KeyCtrlK
)

type KeyEvent struct {
	Code KeyCode
	Rune rune
}

func parseKeyBytes(buf []byte) KeyEvent {
	if len(buf) == 0 {
		return KeyEvent{Code: KeyNone}
	}
	b := buf[0]
	switch b {
	case 3:
		return KeyEvent{Code: KeyCtrlC}
	case 11:
		return KeyEvent{Code: KeyCtrlK}
	case 19:
		return KeyEvent{Code: KeyCtrlS}
	case '\r', '\n':
		return KeyEvent{Code: KeyEnter}
	case '\t':
		return KeyEvent{Code: KeyTab}
	case 127, 8:
		return KeyEvent{Code: KeyBackspace}
	case 27:
		if len(buf) == 1 {
			return KeyEvent{Code: KeyEsc}
		}
		if len(buf) >= 3 && buf[1] == '[' {
			switch buf[2] {
			case 'A':
				return KeyEvent{Code: KeyUp}
			case 'B':
				return KeyEvent{Code: KeyDown}
			case 'C':
				return KeyEvent{Code: KeyRight}
			case 'D':
				return KeyEvent{Code: KeyLeft}
			case 'H':
				return KeyEvent{Code: KeyHome}
			case 'F':
				return KeyEvent{Code: KeyEnd}
			case 'Z':
				return KeyEvent{Code: KeyShiftTab}
			case '5':
				return KeyEvent{Code: KeyPgUp}
			case '6':
				return KeyEvent{Code: KeyPgDn}
			case '1':
				return KeyEvent{Code: KeyHome}
			case '4':
				return KeyEvent{Code: KeyEnd}
			}
		}
		if len(buf) >= 3 && buf[1] == 'O' {
			switch buf[2] {
			case 'H':
				return KeyEvent{Code: KeyHome}
			case 'F':
				return KeyEvent{Code: KeyEnd}
			}
		}
		return KeyEvent{Code: KeyEsc}
	}

	if b < 32 {
		return KeyEvent{Code: KeyNone}
	}
	r, _ := utf8.DecodeRune(buf)
	if r == utf8.RuneError {
		return KeyEvent{Code: KeyNone}
	}
	return KeyEvent{Code: KeyRune, Rune: r}
}

func readKeyLoop(ctx context.Context, out chan<- KeyEvent) {
	buf := make([]byte, 32)
	for {
		n, err := os.Stdin.Read(buf)
		if err != nil {
			return
		}
		if ctx.Err() != nil {
			return
		}
		ev := parseKeyBytes(buf[:n])
		if ev.Code == KeyNone {
			continue
		}
		select {
		case out <- ev:
		case <-ctx.Done():
			return
		}
	}
}
