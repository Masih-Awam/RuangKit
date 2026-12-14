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
	KeyCtrlY
)

type KeyEvent struct {
	Code KeyCode
	Rune rune
}

// parseKeyBytes preserves single-event parsing for unit tests and discrete reads.
func parseKeyBytes(buf []byte) KeyEvent {
	inPaste := false
	evs, _ := parseKeyEvents(buf, &inPaste)
	if len(evs) == 0 {
		return KeyEvent{Code: KeyNone}
	}
	return evs[0]
}

// parseKeyEvents decodes every keystroke, ANSI escape sequence, and bracketed paste rune in buf.
// Returns decoded events plus the number of bytes consumed so incomplete trailing sequences stay buffered.
func parseKeyEvents(buf []byte, inPaste *bool) ([]KeyEvent, int) {
	var events []KeyEvent
	i := 0
	for i < len(buf) {
		b := buf[i]
		if b == 27 {
			rem := len(buf) - i
			if rem == 1 {
				if *inPaste {
					return events, i
				}
				events = append(events, KeyEvent{Code: KeyEsc})
				i++
				continue
			}
			if buf[i+1] == '[' {
				j := i + 2
				for j < len(buf) && (buf[j] < 0x40 || buf[j] > 0x7e) {
					j++
				}
				if j >= len(buf) {
					return events, i
				}
				seq := string(buf[i : j+1])
				switch seq {
				case "\x1b[200~":
					*inPaste = true
				case "\x1b[201~":
					*inPaste = false
				case "\x1b[A":
					events = append(events, KeyEvent{Code: KeyUp})
				case "\x1b[B":
					events = append(events, KeyEvent{Code: KeyDown})
				case "\x1b[C":
					events = append(events, KeyEvent{Code: KeyRight})
				case "\x1b[D":
					events = append(events, KeyEvent{Code: KeyLeft})
				case "\x1b[H", "\x1b[1~":
					events = append(events, KeyEvent{Code: KeyHome})
				case "\x1b[F", "\x1b[4~":
					events = append(events, KeyEvent{Code: KeyEnd})
				case "\x1b[Z":
					events = append(events, KeyEvent{Code: KeyShiftTab})
				case "\x1b[5~":
					events = append(events, KeyEvent{Code: KeyPgUp})
				case "\x1b[6~":
					events = append(events, KeyEvent{Code: KeyPgDn})
				}
				i = j + 1
				continue
			}
			if buf[i+1] == 'O' {
				if i+2 >= len(buf) {
					return events, i
				}
				switch buf[i+2] {
				case 'H':
					events = append(events, KeyEvent{Code: KeyHome})
				case 'F':
					events = append(events, KeyEvent{Code: KeyEnd})
				case 'A':
					events = append(events, KeyEvent{Code: KeyUp})
				case 'B':
					events = append(events, KeyEvent{Code: KeyDown})
				case 'C':
					events = append(events, KeyEvent{Code: KeyRight})
				case 'D':
					events = append(events, KeyEvent{Code: KeyLeft})
				}
				i += 3
				continue
			}
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyEsc})
			}
			i++
			continue
		}

		switch b {
		case 3:
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyCtrlC})
			}
			i++
			continue
		case 11:
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyCtrlK})
			}
			i++
			continue
		case 19:
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyCtrlS})
			}
			i++
			continue
		case 25:
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyCtrlY})
			}
			i++
			continue
		case '\r', '\n':
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyEnter})
			}
			i++
			continue
		case '\t':
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyTab})
			}
			i++
			continue
		case 127, 8:
			if !*inPaste {
				events = append(events, KeyEvent{Code: KeyBackspace})
			}
			i++
			continue
		}

		if b < 32 {
			i++
			continue
		}

		if !utf8.FullRune(buf[i:]) {
			return events, i
		}
		r, sz := utf8.DecodeRune(buf[i:])
		if sz <= 0 {
			i++
			continue
		}
		if r != utf8.RuneError {
			events = append(events, KeyEvent{Code: KeyRune, Rune: r})
		}
		i += sz
	}
	return events, i
}

func readKeyLoop(ctx context.Context, out chan<- KeyEvent) {
	buf := make([]byte, 4096)
	var pending []byte
	inPaste := false
	for {
		n, err := os.Stdin.Read(buf)
		if err != nil {
			return
		}
		if ctx.Err() != nil {
			return
		}
		pending = append(pending, buf[:n]...)
		events, consumed := parseKeyEvents(pending, &inPaste)
		if consumed > 0 {
			remaining := len(pending) - consumed
			copy(pending, pending[consumed:])
			pending = pending[:remaining]
		}
		for _, ev := range events {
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
}
