//go:build !windows

package tui

import (
	"os"
	"os/signal"
	"syscall"
)

func watchResize() (<-chan os.Signal, func()) {
	ch := make(chan os.Signal, 4)
	signal.Notify(ch, syscall.SIGWINCH)
	return ch, func() {
		signal.Stop(ch)
		close(ch)
	}
}
