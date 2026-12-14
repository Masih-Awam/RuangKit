package sysmgr

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

// OSC52Sequence builds a terminal clipboard escape sequence supported by most modern
// terminals (Windows Terminal, iTerm2, Alacritty, Kitty, WezTerm, VS Code, SSH sessions).
func OSC52Sequence(text string) string {
	encoded := base64.StdEncoding.EncodeToString([]byte(text))
	return "\x1b]52;c;" + encoded + "\x07"
}

// CopyToClipboard copies text using the host OS clipboard utility when available.
// In headless/SSH environments where no OS GUI clipboard tool exists, callers should
// also emit OSC52Sequence(text) to stdout so the user's local terminal receives it.
func CopyToClipboard(ctx context.Context, text string) (string, error) {
	if text == "" {
		return "", errors.New("nothing to copy")
	}

	var candidates [][]string
	switch runtime.GOOS {
	case "darwin":
		candidates = [][]string{{"pbcopy"}}
	case "windows":
		candidates = [][]string{
			{"clip.exe"},
			{"clip"},
		}
	default:
		candidates = [][]string{
			{"wl-copy"},
			{"xclip", "-selection", "clipboard"},
			{"xsel", "--clipboard", "--input"},
		}
	}

	for _, argv := range candidates {
		bin, err := exec.LookPath(argv[0])
		if err != nil {
			continue
		}
		cCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		cmd := exec.CommandContext(cCtx, bin, argv[1:]...)
		cmd.Stdin = strings.NewReader(text)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		err = cmd.Run()
		cancel()
		if err == nil {
			return argv[0], nil
		}
	}

	return "terminal-osc52", nil
}
