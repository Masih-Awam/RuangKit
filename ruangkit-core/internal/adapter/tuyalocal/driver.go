package tuyalocal

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

var safeDeviceIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{4,64}$`)

const (
	connectMaxDialAttempts   = 4
	reconnectMaxDialAttempts = 2
	connectPerAttemptTimeout = 3500 * time.Millisecond
	connectRetryDelay        = 1500 * time.Millisecond
	connectInitialDPWait     = 1200 * time.Millisecond
	heartbeatInterval        = 12 * time.Second
	readIdleDeadline         = 45 * time.Second
	reconnectMinBackoff      = 2 * time.Second
	reconnectMaxBackoff      = 30 * time.Second
)

type managedDevice struct {
	req     domain.TuyaLocalConnectRequest
	writeMu sync.Mutex
	conn    net.Conn
	online  bool
	dps     map[string]any
	cancel  context.CancelFunc
	dpOnce  sync.Once
	dpReady chan struct{}
}

func (m *managedDevice) markDPReady() {
	if m.dpReady == nil {
		return
	}
	m.dpOnce.Do(func() {
		close(m.dpReady)
	})
}

type Driver struct {
	mu      sync.RWMutex
	devices map[string]*managedDevice
	seq     atomic.Uint32

	dataCbs []func(domain.TuyaLocalDataEvent)
	connCbs []func(string, bool)
	logSink domain.LogSink
}

var _ domain.TuyaLocalDriver = (*Driver)(nil)

func NewDriver(logSink domain.LogSink) *Driver {
	return &Driver{
		devices: make(map[string]*managedDevice),
		logSink: logSink,
	}
}

func (d *Driver) OnData(cb func(domain.TuyaLocalDataEvent)) {
	d.mu.Lock()
	d.dataCbs = append(d.dataCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) OnConnection(cb func(string, bool)) {
	d.mu.Lock()
	d.connCbs = append(d.connCbs, cb)
	d.mu.Unlock()
}

func (d *Driver) OnlineCount() int {
	d.mu.RLock()
	defer d.mu.RUnlock()
	n := 0
	for _, dev := range d.devices {
		if dev.online {
			n++
		}
	}
	return n
}

func (d *Driver) GetSnapshots() []domain.TuyaLocalDeviceSnapshot {
	d.mu.RLock()
	defer d.mu.RUnlock()
	out := make([]domain.TuyaLocalDeviceSnapshot, 0, len(d.devices))
	for _, dev := range d.devices {
		dpsCopy := make(map[string]any, len(dev.dps))
		for k, v := range dev.dps {
			dpsCopy[k] = v
		}
		out = append(out, domain.TuyaLocalDeviceSnapshot{
			DeviceID: dev.req.DeviceID,
			Name:     dev.req.Name,
			IP:       dev.req.IP,
			Version:  dev.req.Version,
			DpIndex:  dev.req.DpIndex,
			DpCode:   dev.req.DpCode,
			Online:   dev.online,
			DPS:      dpsCopy,
		})
	}
	return out
}

const (
	defaultDiscoverTimeout = 9 * time.Second
	minDiscoverTimeout     = 3 * time.Second
	maxDiscoverTimeout     = 20 * time.Second
)

func resolveDiscoverTimeout(requested time.Duration) time.Duration {
	if requested <= 0 {
		return defaultDiscoverTimeout
	}
	if requested < minDiscoverTimeout {
		return minDiscoverTimeout
	}
	if requested > maxDiscoverTimeout {
		return maxDiscoverTimeout
	}
	return requested
}

func (d *Driver) DiscoverLAN(ctx context.Context) ([]domain.TuyaDiscoveredDevice, error) {
	return d.DiscoverLANWithTimeout(ctx, 0)
}

func (d *Driver) DiscoverLANWithTimeout(ctx context.Context, timeout time.Duration) ([]domain.TuyaDiscoveredDevice, error) {
	window := resolveDiscoverTimeout(timeout)
	scanCtx, cancel := context.WithTimeout(ctx, window)
	defer cancel()

	found := make(map[string]domain.TuyaDiscoveredDevice)
	var foundMu sync.Mutex

	var wg sync.WaitGroup
	listenPort := func(port int) {
		defer wg.Done()
		pc, err := net.ListenPacket("udp4", fmt.Sprintf(":%d", port))
		if err != nil {
			if d.logSink != nil {
				d.logSink.Emit(domain.LogWarn, domain.ModTuyaLocal, fmt.Sprintf("UDP %d bind failed: %v", port, err), "", "")
			}
			return
		}

		done := make(chan struct{})
		var watchWg sync.WaitGroup
		watchWg.Add(1)
		go func() {
			defer watchWg.Done()
			select {
			case <-scanCtx.Done():
				_ = pc.SetReadDeadline(time.Now())
			case <-done:
			}
		}()
		defer func() {
			close(done)
			watchWg.Wait()
			_ = pc.Close()
		}()

		_ = pc.SetReadDeadline(time.Now().Add(window))

		buf := make([]byte, 2048)
		for {
			if scanCtx.Err() != nil {
				return
			}
			n, _, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			if dev, ok := ParseUDPBroadcast(buf[:n]); ok {
				foundMu.Lock()
				found[dev.ID] = dev
				foundMu.Unlock()
			}
		}
	}

	wg.Add(2)
	go listenPort(6666)
	go listenPort(6667)
	wg.Wait()

	out := make([]domain.TuyaDiscoveredDevice, 0, len(found))
	for _, dev := range found {
		out = append(out, dev)
	}
	return out, nil
}

func validateLanIP(raw string) error {
	ip := net.ParseIP(raw)
	if ip == nil || ip.To4() == nil {
		return errors.New("valid LAN IPv4 address required")
	}
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
		return errors.New("loopback or link-local IP not permitted")
	}
	return nil
}

func isRetryableDialError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "no route to host") ||
		strings.Contains(msg, "host is unreachable") ||
		strings.Contains(msg, "network is unreachable") ||
		strings.Contains(msg, "i/o timeout") ||
		strings.Contains(msg, "timed out") ||
		strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "connection reset") ||
		strings.Contains(msg, "host is down") ||
		strings.Contains(msg, "temporary")
}

func dialTCPWithRetry(
	ctx context.Context,
	addr string,
	maxAttempts int,
	attemptTimeout time.Duration,
	retryDelay time.Duration,
) (net.Conn, error) {
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	var lastErr error
	dialer := net.Dialer{}

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		attemptCtx, cancel := context.WithTimeout(ctx, attemptTimeout)
		conn, err := dialer.DialContext(attemptCtx, "tcp4", addr)
		cancel()
		if err == nil {
			return conn, nil
		}
		lastErr = err
		if attempt == maxAttempts || ctx.Err() != nil || !isRetryableDialError(err) {
			break
		}

		timer := time.NewTimer(retryDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ctx.Err()
		case <-timer.C:
		}
	}

	return nil, lastErr
}

func (d *Driver) sendDPQuery(entry *managedDevice, conn net.Conn) error {
	if conn == nil {
		return errors.New("tuya local connection closed")
	}
	queryBody, _ := json.Marshal(map[string]any{
		"gwId":  entry.req.DeviceID,
		"devId": entry.req.DeviceID,
		"uid":   entry.req.DeviceID,
		"t":     strconv.FormatInt(time.Now().Unix(), 10),
	})
	pkt, err := Encode55AA(d.seq.Add(1), cmdDPQuery, queryBody, []byte(entry.req.LocalKey), entry.req.Version)
	if err != nil {
		return err
	}
	entry.writeMu.Lock()
	defer entry.writeMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
	_, err = conn.Write(pkt)
	return err
}

func (d *Driver) sendHeartbeat(entry *managedDevice, conn net.Conn) error {
	if conn == nil {
		return errors.New("tuya local connection closed")
	}
	pkt, err := Encode55AA(d.seq.Add(1), cmdHeartbeat, nil, []byte(entry.req.LocalKey), entry.req.Version)
	if err != nil {
		return err
	}
	entry.writeMu.Lock()
	defer entry.writeMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
	_, err = conn.Write(pkt)
	return err
}

func (d *Driver) copyEntryDPS(entry *managedDevice) map[string]any {
	d.mu.RLock()
	defer d.mu.RUnlock()
	cp := make(map[string]any, len(entry.dps))
	for k, v := range entry.dps {
		cp[k] = v
	}
	return cp
}

func (d *Driver) ConnectDevice(ctx context.Context, req domain.TuyaLocalConnectRequest, traceparent string) (map[string]any, error) {
	if !safeDeviceIDRe.MatchString(req.DeviceID) {
		return nil, errors.New("invalid Tuya device ID")
	}
	if len(req.LocalKey) != 16 {
		return nil, errors.New("tuya Local Key must be 16 chars")
	}
	if req.Version == "" {
		req.Version = "3.3"
	}

	targetIP := req.IP
	if targetIP == "" {
		found, err := d.DiscoverLAN(ctx)
		if err == nil {
			for _, item := range found {
				if item.ID == req.DeviceID {
					targetIP = item.IP
					if item.Version != "" {
						req.Version = item.Version
					}
					break
				}
			}
		}
	}
	if err := validateLanIP(targetIP); err != nil {
		return nil, err
	}
	req.IP = targetIP

	d.DisconnectDevice(req.DeviceID)

	addr := net.JoinHostPort(targetIP, "6668")
	conn, err := dialTCPWithRetry(ctx, addr, connectMaxDialAttempts, connectPerAttemptTimeout, connectRetryDelay)
	if err != nil {
		return nil, fmt.Errorf("TCP 6668 dial failed: %w", err)
	}

	loopCtx, cancel := context.WithCancel(context.Background())
	entry := &managedDevice{
		req:     req,
		conn:    conn,
		online:  true,
		dps:     make(map[string]any),
		cancel:  cancel,
		dpReady: make(chan struct{}),
	}

	d.mu.Lock()
	d.devices[req.DeviceID] = entry
	d.mu.Unlock()

	go d.deviceLoop(loopCtx, req.DeviceID, entry)

	// Query initial DPs on connect and briefly wait for the device's first response
	if err := d.sendDPQuery(entry, conn); err == nil {
		waitTimer := time.NewTimer(connectInitialDPWait)
		select {
		case <-entry.dpReady:
		case <-waitTimer.C:
		case <-ctx.Done():
		}
		waitTimer.Stop()
	}

	d.emitConnection(req.DeviceID, true)
	return d.copyEntryDPS(entry), nil
}

func (d *Driver) deviceLoop(ctx context.Context, deviceID string, entry *managedDevice) {
	d.mu.RLock()
	activeConn := entry.conn
	d.mu.RUnlock()

	backoff := reconnectMinBackoff

	for {
		if ctx.Err() != nil {
			if activeConn != nil {
				_ = activeConn.Close()
			}
			return
		}

		if activeConn != nil {
			connCtx, connCancel := context.WithCancel(ctx)
			var hbWg sync.WaitGroup
			hbWg.Add(1)
			go func(c net.Conn) {
				defer hbWg.Done()
				d.heartbeatLoop(connCtx, entry, c)
			}(activeConn)

			d.readConn(connCtx, deviceID, entry, activeConn)

			connCancel()
			_ = activeConn.Close()
			hbWg.Wait()
			activeConn = nil
		}

		if ctx.Err() != nil {
			return
		}

		d.mu.Lock()
		stillTracked := d.devices[deviceID] == entry
		wasOnline := entry.online
		entry.online = false
		entry.conn = nil
		d.mu.Unlock()
		if !stillTracked {
			return
		}
		if wasOnline {
			d.emitConnection(deviceID, false)
		}

		if d.logSink != nil {
			d.logSink.Emit(
				domain.LogWarn,
				domain.ModTuyaLocal,
				fmt.Sprintf("TCP 6668 disconnected; reconnecting in %s", backoff),
				deviceID,
				"",
			)
		}

		retryTimer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			retryTimer.Stop()
			return
		case <-retryTimer.C:
		}

		d.mu.RLock()
		stillTracked = d.devices[deviceID] == entry
		addr := net.JoinHostPort(entry.req.IP, "6668")
		d.mu.RUnlock()
		if !stillTracked {
			return
		}

		dialCtx, dialCancel := context.WithTimeout(ctx, 10*time.Second)
		nextConn, dialErr := dialTCPWithRetry(
			dialCtx,
			addr,
			reconnectMaxDialAttempts,
			connectPerAttemptTimeout,
			connectRetryDelay,
		)
		dialCancel()
		if dialErr != nil {
			backoff *= 2
			if backoff > reconnectMaxBackoff {
				backoff = reconnectMaxBackoff
			}
			continue
		}

		if ctx.Err() != nil {
			_ = nextConn.Close()
			return
		}

		d.mu.Lock()
		if d.devices[deviceID] != entry {
			d.mu.Unlock()
			_ = nextConn.Close()
			return
		}
		entry.conn = nextConn
		entry.online = true
		d.mu.Unlock()

		backoff = reconnectMinBackoff
		activeConn = nextConn
		d.emitConnection(deviceID, true)
		_ = d.sendDPQuery(entry, nextConn)
	}
}

func (d *Driver) heartbeatLoop(ctx context.Context, entry *managedDevice, conn net.Conn) {
	ticker := time.NewTicker(heartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := d.sendHeartbeat(entry, conn); err != nil {
				_ = conn.Close()
				return
			}
		}
	}
}

func (d *Driver) readConn(ctx context.Context, deviceID string, entry *managedDevice, conn net.Conn) {
	buf := make([]byte, 4096)
	var pending []byte
	for {
		if ctx.Err() != nil {
			return
		}
		_ = conn.SetReadDeadline(time.Now().Add(readIdleDeadline))
		n, err := conn.Read(buf)
		if err != nil {
			return
		}
		pending = append(pending, buf[:n]...)
		for len(pending) >= 24 {
			cmd, parsed, consumed, decErr := Decode55AA(pending, []byte(entry.req.LocalKey))
			if consumed == 0 {
				if decErr != nil {
					pending = pending[:0]
				}
				break
			}
			pending = pending[consumed:]
			if decErr != nil {
				continue
			}
			if cmd == cmdHeartbeat {
				continue
			}
			rawDps, ok := parsed["dps"].(map[string]any)
			if ok && len(rawDps) > 0 {
				d.mu.Lock()
				for k, v := range rawDps {
					entry.dps[k] = v
				}
				snapshotDps := make(map[string]any, len(entry.dps))
				for k, v := range entry.dps {
					snapshotDps[k] = v
				}
				d.mu.Unlock()
				entry.markDPReady()
				d.emitData(domain.TuyaLocalDataEvent{
					DeviceID:      deviceID,
					DPS:           snapshotDps,
					Online:        true,
					ReceivedAtIso: domain.NowISO(),
				})
			} else if cmd == cmdDPQuery {
				entry.markDPReady()
			}
		}
	}
}

func (d *Driver) RestoreDevices(records []domain.TuyaLocalDeviceRecord) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, rec := range records {
		dpsCopy := make(map[string]any, len(rec.DPS))
		for k, v := range rec.DPS {
			dpsCopy[k] = v
		}
		d.devices[rec.DeviceID] = &managedDevice{
			req: domain.TuyaLocalConnectRequest{
				DeviceID: rec.DeviceID,
				LocalKey: rec.LocalKey,
				IP:       rec.IP,
				Version:  rec.Version,
				Name:     rec.Name,
				DpIndex:  rec.DpIndex,
				DpCode:   rec.DpCode,
			},
			conn:   nil,
			online: false,
			dps:    dpsCopy,
		}
	}
}

func (d *Driver) DisconnectDevice(deviceID string) {
	d.mu.Lock()
	entry, ok := d.devices[deviceID]
	var conn net.Conn
	var cancel context.CancelFunc
	if ok {
		conn = entry.conn
		cancel = entry.cancel
		entry.conn = nil
		entry.online = false
		delete(d.devices, deviceID)
	}
	d.mu.Unlock()
	if ok {
		if cancel != nil {
			cancel()
		}
		if conn != nil {
			_ = conn.Close()
		}
		d.emitConnection(deviceID, false)
	}
}

func (d *Driver) SetDps(ctx context.Context, deviceID string, dpIndex int, value any, traceparent string) error {
	d.mu.RLock()
	entry, ok := d.devices[deviceID]
	var conn net.Conn
	var req domain.TuyaLocalConnectRequest
	if ok && entry != nil {
		conn = entry.conn
		req = entry.req
	}
	d.mu.RUnlock()
	if !ok || entry == nil {
		return errors.New("tuya local device not connected on RuangKitCore")
	}
	if conn == nil {
		if req.IP == "" || len(req.LocalKey) != 16 {
			return errors.New("tuya local device not connected on RuangKitCore")
		}
		if _, err := d.ConnectDevice(ctx, req, traceparent); err != nil {
			return fmt.Errorf("tuya local device offline (auto-reconnect failed): %w", err)
		}
		d.mu.RLock()
		entry, ok = d.devices[deviceID]
		if ok && entry != nil {
			conn = entry.conn
			req = entry.req
		}
		d.mu.RUnlock()
		if !ok || entry == nil || conn == nil {
			return errors.New("tuya local device not connected on RuangKitCore")
		}
	}
	key := req.LocalKey
	version := req.Version

	payload, _ := json.Marshal(map[string]any{
		"gwId":  deviceID,
		"devId": deviceID,
		"uid":   deviceID,
		"t":     strconv.FormatInt(time.Now().Unix(), 10),
		"dps": map[string]any{
			strconv.Itoa(dpIndex): value,
		},
	})
	cmdCode := cmdControl
	if version == "3.4" || version == "3.5" {
		cmdCode = cmdControlNew
	}
	pkt, err := Encode55AA(d.seq.Add(1), cmdCode, payload, []byte(key), version)
	if err != nil {
		return err
	}

	entry.writeMu.Lock()
	_ = conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
	_, err = conn.Write(pkt)
	entry.writeMu.Unlock()
	if err != nil {
		_ = conn.Close()
		return err
	}

	d.mu.Lock()
	if entry.dps == nil {
		entry.dps = make(map[string]any)
	}
	entry.dps[strconv.Itoa(dpIndex)] = value
	d.mu.Unlock()
	return nil
}

func (d *Driver) Close() {
	d.mu.Lock()
	ids := make([]string, 0, len(d.devices))
	for id := range d.devices {
		ids = append(ids, id)
	}
	d.mu.Unlock()
	for _, id := range ids {
		d.DisconnectDevice(id)
	}
}

func (d *Driver) emitData(evt domain.TuyaLocalDataEvent) {
	d.mu.RLock()
	cbs := make([]func(domain.TuyaLocalDataEvent), len(d.dataCbs))
	copy(cbs, d.dataCbs)
	d.mu.RUnlock()
	for _, cb := range cbs {
		cb(evt)
	}
}

func (d *Driver) emitConnection(deviceID string, online bool) {
	d.mu.RLock()
	cbs := make([]func(string, bool), len(d.connCbs))
	copy(cbs, d.connCbs)
	d.mu.RUnlock()
	for _, cb := range cbs {
		cb(deviceID, online)
	}
}
