//go:build windows

package tui

import "os"

func watchResize() (<-chan os.Signal, func()) {
	ch := make(chan os.Signal)
	return ch, func() {
		close(ch)
	}
}
