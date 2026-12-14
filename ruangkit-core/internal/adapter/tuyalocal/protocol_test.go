package tuyalocal

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

func TestEncodeAndDecode55AA_v33(t *testing.T) {
	key := []byte("0123456789abcdef")
	raw, _ := json.Marshal(map[string]any{
		"gwId": "bf123456",
		"dps":  map[string]any{"1": true, "19": 240},
	})

	pkt, err := Encode55AA(1, cmdControl, raw, key, "3.3")
	if err != nil {
		t.Fatalf("encode failed: %v", err)
	}

	cmd, parsed, consumed, err := Decode55AA(pkt, key)
	if err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if consumed != len(pkt) {
		t.Fatalf("expected consumed=%d, got %d", len(pkt), consumed)
	}
	if cmd != cmdControl {
		t.Fatalf("expected cmd=%d, got %d", cmdControl, cmd)
	}
	dps, ok := parsed["dps"].(map[string]any)
	if !ok || dps["1"] != true {
		t.Fatalf("unexpected dps: %#v", parsed)
	}
}

func TestParseUDPBroadcast(t *testing.T) {
	plain := []byte(`{"ip":"192.168.1.50","gwId":"bf998877","version":"3.3","productKey":"key123"}`)
	enc, err := encryptAES128ECB(plain, tuyaUDPKey[:])
	if err != nil {
		t.Fatalf("encrypt failed: %v", err)
	}

	// Build 0x000055aa frame around UDP payload (20B header + enc + 8B suffix)
	pkt := make([]byte, 20+len(enc)+8)
	pkt[2] = 0x55
	pkt[3] = 0xaa
	copy(pkt[20:], enc)

	dev, ok := ParseUDPBroadcast(pkt)
	if !ok {
		t.Fatal("expected UDP broadcast parse to succeed")
	}
	if dev.ID != "bf998877" || dev.IP != "192.168.1.50" || dev.Version != "3.3" {
		t.Fatalf("unexpected parsed device: %+v", dev)
	}
}

func TestResolveDiscoverTimeout(t *testing.T) {
	if got := resolveDiscoverTimeout(0); got != 9*time.Second {
		t.Fatalf("expected default 9s, got %v", got)
	}
	if got := resolveDiscoverTimeout(1 * time.Second); got != 3*time.Second {
		t.Fatalf("expected min clamp 3s, got %v", got)
	}
	if got := resolveDiscoverTimeout(60 * time.Second); got != 20*time.Second {
		t.Fatalf("expected max clamp 20s, got %v", got)
	}
	if got := resolveDiscoverTimeout(12 * time.Second); got != 12*time.Second {
		t.Fatalf("expected 12s, got %v", got)
	}
}

func TestIsRetryableDialErrorAndRetry(t *testing.T) {
	if !isRetryableDialError(errors.New("dial tcp4 10.10.1.88:6668: connect: no route to host")) {
		t.Fatal("expected no route to host to be retryable")
	}
	if isRetryableDialError(context.Canceled) {
		t.Fatal("expected context.Canceled not to be retryable")
	}

	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()

	// Closed port fails fast on localhost (connection refused) and succeeds once listener comes back up
	go func() {
		time.Sleep(80 * time.Millisecond)
		ln2, err := net.Listen("tcp4", addr)
		if err != nil {
			return
		}
		defer func() { _ = ln2.Close() }()
		conn, err := ln2.Accept()
		if err == nil {
			_ = conn.Close()
		}
	}()

	conn, err := dialTCPWithRetry(context.Background(), addr, 4, 250*time.Millisecond, 120*time.Millisecond)
	if err != nil {
		t.Fatalf("expected dialTCPWithRetry to succeed once listener starts, got %v", err)
	}
	_ = conn.Close()
}

func TestReadConnMarksDPReadyAndEmitsDPS(t *testing.T) {
	key := []byte("0123456789abcdef")
	drv := NewDriver(nil)
	serverConn, clientConn := net.Pipe()
	defer func() { _ = serverConn.Close() }()
	defer func() { _ = clientConn.Close() }()

	loopCtx, cancel := context.WithCancel(context.Background())
	defer cancel()

	entry := &managedDevice{
		req: domain.TuyaLocalConnectRequest{
			DeviceID: "bf99887766",
			LocalKey: string(key),
			Version:  "3.3",
		},
		conn:    clientConn,
		online:  true,
		dps:     make(map[string]any),
		cancel:  cancel,
		dpReady: make(chan struct{}),
	}

	gotEvt := make(chan domain.TuyaLocalDataEvent, 1)
	drv.OnData(func(evt domain.TuyaLocalDataEvent) {
		gotEvt <- evt
	})

	go drv.readConn(loopCtx, entry.req.DeviceID, entry, clientConn)

	respPayload, _ := json.Marshal(map[string]any{"dps": map[string]any{"1": true}})
	respPkt, err := Encode55AA(1, cmdDPQuery, respPayload, key, "3.3")
	if err != nil {
		t.Fatalf("encode failed: %v", err)
	}
	if _, err := serverConn.Write(respPkt); err != nil {
		t.Fatalf("write failed: %v", err)
	}

	select {
	case <-entry.dpReady:
	case <-time.After(time.Second):
		t.Fatal("expected dpReady channel to close on cmdDPQuery response")
	}

	select {
	case evt := <-gotEvt:
		if evt.DPS["1"] != true {
			t.Fatalf("expected dp 1=true, got %#v", evt.DPS)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnData callback with parsed DPs")
	}
}
