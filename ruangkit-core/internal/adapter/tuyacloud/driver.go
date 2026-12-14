package tuyacloud

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

var regionEndpoints = map[string]string{
	"sg":   "https://openapi-sg.iotbing.com",
	"us":   "https://openapi.tuyaus.com",
	"us-e": "https://openapi-ueaz.tuyaus.com",
	"eu":   "https://openapi.tuyaeu.com",
	"eu-w": "https://openapi-weaz.tuyaeu.com",
	"in":   "https://openapi.tuyain.com",
	"cn":   "https://openapi.tuyacn.com",
}

type Config struct {
	Region       string
	ClientID     string
	ClientSecret string
	UID          string
}

type Driver struct {
	mu          sync.RWMutex
	cfg         Config
	status      domain.TuyaCloudStatus
	devices     []domain.TuyaCloudDeviceSnapshot
	localKeys   map[string]string
	accessToken string
	tokenExpiry time.Time
	httpClient  *http.Client
	logSink     domain.LogSink
}

func NewDriver(cfg Config, logSink domain.LogSink) *Driver {
	if cfg.Region == "" {
		cfg.Region = "sg"
	}
	d := &Driver{
		cfg:       cfg,
		localKeys: make(map[string]string),
		httpClient: &http.Client{
			Timeout: 10 * time.Second,
		},
		logSink: logSink,
		status: domain.TuyaCloudStatus{
			CloudStatus: "needs_credentials",
			Region:      cfg.Region,
			PulsarState: "disconnected",
			ClientIDSet: cfg.ClientID != "",
		},
	}
	if cfg.ClientID != "" && cfg.ClientSecret != "" {
		_ = d.Configure(cfg.Region, cfg.ClientID, cfg.ClientSecret, cfg.UID, domain.CreateTraceparent())
	}
	return d
}

// SignRequest computes Tuya OpenAPI v2.0 HMAC-SHA256 signature.
func SignRequest(clientID, secret, accessToken, method, pathAndQuery, timestampMs, nonce string, body []byte) string {
	bodySum := sha256.Sum256(body)
	contentSHA := hex.EncodeToString(bodySum[:])
	strToSign := strings.ToUpper(method) + "\n" + contentSHA + "\n\n" + pathAndQuery
	payload := clientID + accessToken + timestampMs + nonce + strToSign

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payload))
	return strings.ToUpper(hex.EncodeToString(mac.Sum(nil)))
}

func randomNonce() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (d *Driver) endpoint() string {
	if ep, ok := regionEndpoints[strings.ToLower(d.cfg.Region)]; ok {
		return ep
	}
	return regionEndpoints["sg"]
}

func (d *Driver) Configure(region, clientID, clientSecret, uid, traceparent string) error {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(clientSecret) == "" {
		return errors.New("tuya Access ID and Secret required")
	}
	if region == "" {
		region = "sg"
	}

	d.mu.Lock()
	d.cfg = Config{
		Region:       strings.ToLower(region),
		ClientID:     strings.TrimSpace(clientID),
		ClientSecret: strings.TrimSpace(clientSecret),
		UID:          strings.TrimSpace(uid),
	}
	d.accessToken = ""
	d.tokenExpiry = time.Time{}
	d.status.Region = d.cfg.Region
	d.status.ClientIDSet = true
	d.status.CloudStatus = "connecting"
	d.status.Error = ""
	d.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := d.ensureToken(ctx); err != nil {
		d.mu.Lock()
		d.status.CloudStatus = "error"
		d.status.Error = err.Error()
		d.mu.Unlock()
		return err
	}

	d.mu.Lock()
	d.status.CloudStatus = "connected"
	d.status.Error = ""
	d.mu.Unlock()
	if d.logSink != nil {
		d.logSink.Emit(domain.LogInfo, domain.ModTuyaCloud, "Connected OpenAPI region="+d.cfg.Region, "", traceparent)
	}
	return nil
}

func (d *Driver) ensureToken(ctx context.Context) error {
	d.mu.RLock()
	valid := d.accessToken != "" && time.Now().Before(d.tokenExpiry.Add(-30*time.Second))
	cid, sec, ep := d.cfg.ClientID, d.cfg.ClientSecret, d.endpoint()
	d.mu.RUnlock()
	if valid {
		return nil
	}

	path := "/v1.0/token?grant_type=1"
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	nonce := randomNonce()
	sig := SignRequest(cid, sec, "", http.MethodGet, path, ts, nonce, nil)

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ep+path, nil)
	req.Header.Set("client_id", cid)
	req.Header.Set("sign", sig)
	req.Header.Set("t", ts)
	req.Header.Set("nonce", nonce)
	req.Header.Set("sign_method", "HMAC-SHA256")

	resp, err := d.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	var parsed struct {
		Success bool   `json:"success"`
		Msg     string `json:"msg"`
		Result  struct {
			AccessToken string `json:"access_token"`
			ExpireTime  int64  `json:"expire_time"`
			UID         string `json:"uid"`
		} `json:"result"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return err
	}
	if !parsed.Success || parsed.Result.AccessToken == "" {
		if parsed.Msg == "" {
			parsed.Msg = "Tuya OpenAPI authentication failed"
		}
		return errors.New(parsed.Msg)
	}

	// Never overwrite d.cfg.UID with parsed.Result.UID: /v1.0/token returns
	// the Project/Developer Admin UID rather than an App User UID.
	d.mu.Lock()
	d.accessToken = parsed.Result.AccessToken
	d.tokenExpiry = time.Now().Add(time.Duration(parsed.Result.ExpireTime) * time.Second)
	d.mu.Unlock()
	return nil
}

func (d *Driver) apiRequest(ctx context.Context, method, path string, bodyObj any) (json.RawMessage, error) {
	if err := d.ensureToken(ctx); err != nil {
		return nil, err
	}
	var bodyBytes []byte
	if bodyObj != nil {
		bodyBytes, _ = json.Marshal(bodyObj)
	}

	d.mu.RLock()
	cid, sec, tok, ep := d.cfg.ClientID, d.cfg.ClientSecret, d.accessToken, d.endpoint()
	d.mu.RUnlock()

	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	nonce := randomNonce()
	sig := SignRequest(cid, sec, tok, method, path, ts, nonce, bodyBytes)

	var reader io.Reader
	if bodyBytes != nil {
		reader = bytes.NewReader(bodyBytes)
	}
	req, _ := http.NewRequestWithContext(ctx, method, ep+path, reader)
	req.Header.Set("client_id", cid)
	req.Header.Set("access_token", tok)
	req.Header.Set("sign", sig)
	req.Header.Set("t", ts)
	req.Header.Set("nonce", nonce)
	req.Header.Set("sign_method", "HMAC-SHA256")
	if bodyBytes != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := d.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()

	var env struct {
		Success bool            `json:"success"`
		Msg     string          `json:"msg"`
		Result  json.RawMessage `json:"result"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
		return nil, err
	}
	if !env.Success {
		if env.Msg == "" {
			env.Msg = "Tuya OpenAPI request failed"
		}
		return nil, errors.New(env.Msg)
	}
	return env.Result, nil
}

type tuyaCloudDeviceRow struct {
	ID               string                       `json:"id"`
	Name             string                       `json:"name"`
	Category         string                       `json:"category"`
	ProductName      string                       `json:"productName"`
	ProductNameSnake string                       `json:"product_name"`
	Online           bool                         `json:"online"`
	IP               string                       `json:"ip"`
	LocalKey         string                       `json:"local_key"`
	LocalKeyCamel    string                       `json:"localKey"`
	Status           []domain.TuyaCloudStatusItem `json:"status"`
}

func parseSyncDeviceResult(raw json.RawMessage) ([]tuyaCloudDeviceRow, bool, string, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, false, "", nil
	}

	// Shape 1: Direct JSON array [...]
	if trimmed[0] == '[' {
		var rows []tuyaCloudDeviceRow
		if err := json.Unmarshal(trimmed, &rows); err != nil {
			return nil, false, "", err
		}
		return rows, false, "", nil
	}

	// Shape 2 & 3: Object wrapper {"devices": [...], "has_more": bool, "last_row_key": "..."} or {"list": [...]}
	var wrapped struct {
		List       []tuyaCloudDeviceRow `json:"list"`
		Devices    []tuyaCloudDeviceRow `json:"devices"`
		HasMore    bool                 `json:"has_more"`
		LastRowKey string               `json:"last_row_key"`
	}
	if err := json.Unmarshal(trimmed, &wrapped); err != nil {
		return nil, false, "", err
	}
	if wrapped.Devices != nil {
		return wrapped.Devices, wrapped.HasMore, wrapped.LastRowKey, nil
	}
	if wrapped.List != nil {
		return wrapped.List, wrapped.HasMore, wrapped.LastRowKey, nil
	}
	return nil, false, "", nil
}

func (d *Driver) fetchAssociatedDevices(ctx context.Context) ([]tuyaCloudDeviceRow, error) {
	var all []tuyaCloudDeviceRow
	lastRowKey := ""
	seenCursors := make(map[string]struct{})

	for page := 0; page < 50; page++ {
		path := "/v1.0/iot-01/associated-users/devices?size=20"
		if lastRowKey != "" {
			path = fmt.Sprintf("/v1.0/iot-01/associated-users/devices?last_row_key=%s&size=20", url.QueryEscape(lastRowKey))
		}
		raw, err := d.apiRequest(ctx, http.MethodGet, path, nil)
		if err != nil {
			return nil, err
		}
		rows, hasMore, nextCursor, parseErr := parseSyncDeviceResult(raw)
		if parseErr != nil {
			return nil, parseErr
		}
		all = append(all, rows...)
		if !hasMore || nextCursor == "" {
			break
		}
		if _, dup := seenCursors[nextCursor]; dup {
			break
		}
		seenCursors[nextCursor] = struct{}{}
		lastRowKey = nextCursor
	}
	return all, nil
}

func (d *Driver) fetchDeviceStatus(ctx context.Context, deviceID string) []domain.TuyaCloudStatusItem {
	raw, err := d.apiRequest(ctx, http.MethodGet, fmt.Sprintf("/v1.0/iot-03/devices/%s/status", url.PathEscape(deviceID)), nil)
	if err != nil {
		return nil
	}
	var items []domain.TuyaCloudStatusItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil
	}
	return items
}

func (d *Driver) SyncDevices(ctx context.Context, traceparent string) ([]domain.TuyaCloudDeviceSnapshot, error) {
	d.mu.RLock()
	uid := strings.TrimSpace(d.cfg.UID)
	d.mu.RUnlock()

	var rows []tuyaCloudDeviceRow
	if uid != "" {
		raw, err := d.apiRequest(ctx, http.MethodGet, fmt.Sprintf("/v1.0/users/%s/devices", url.PathEscape(uid)), nil)
		if err != nil {
			return nil, err
		}
		parsedRows, _, _, parseErr := parseSyncDeviceResult(raw)
		if parseErr != nil {
			return nil, parseErr
		}
		rows = parsedRows
	} else {
		assocRows, assocErr := d.fetchAssociatedDevices(ctx)
		if assocErr == nil {
			rows = assocRows
		} else {
			// Fallback to v2.0 Thing API with Tuya max page_size=20
			raw, fallbackErr := d.apiRequest(ctx, http.MethodGet, "/v2.0/cloud/thing/device?page_size=20", nil)
			if fallbackErr != nil {
				return nil, assocErr
			}
			parsedRows, _, _, parseErr := parseSyncDeviceResult(raw)
			if parseErr != nil {
				return nil, parseErr
			}
			rows = parsedRows
		}
	}

	out := make([]domain.TuyaCloudDeviceSnapshot, 0, len(rows))
	seenIDs := make(map[string]struct{}, len(rows))

	for i := range rows {
		r := &rows[i]
		if r.ID == "" {
			continue
		}
		if _, exists := seenIDs[r.ID]; exists {
			continue
		}
		seenIDs[r.ID] = struct{}{}

		if len(r.Status) == 0 {
			if st := d.fetchDeviceStatus(ctx, r.ID); len(st) > 0 {
				r.Status = st
			}
		}
	}

	d.mu.Lock()
	for _, r := range rows {
		if r.ID == "" {
			continue
		}
		if _, ok := seenIDs[r.ID]; !ok {
			continue
		}
		delete(seenIDs, r.ID)

		localKey := r.LocalKey
		if localKey == "" {
			localKey = r.LocalKeyCamel
		}
		if localKey != "" {
			d.localKeys[r.ID] = localKey
		}

		prodName := r.ProductNameSnake
		if prodName == "" {
			prodName = r.ProductName
		}

		statusSlice := r.Status
		if statusSlice == nil {
			statusSlice = []domain.TuyaCloudStatusItem{}
		}

		out = append(out, domain.TuyaCloudDeviceSnapshot{
			ID:          r.ID,
			Name:        r.Name,
			Category:    r.Category,
			ProductName: prodName,
			Online:      r.Online,
			IP:          r.IP,
			HasLocalKey: localKey != "" || d.localKeys[r.ID] != "",
			Status:      statusSlice,
		})
	}
	d.devices = out
	d.status.CloudStatus = "connected"
	d.status.LastSyncIso = domain.NowISO()
	d.mu.Unlock()

	if d.logSink != nil {
		d.logSink.Emit(domain.LogInfo, domain.ModTuyaCloud, fmt.Sprintf("Synced %d Tuya Cloud devices", len(out)), "", traceparent)
	}
	return out, nil
}

func (d *Driver) SendCommands(ctx context.Context, deviceID string, commands []domain.TuyaCloudStatusItem, traceparent string) error {
	_, err := d.apiRequest(ctx, http.MethodPost, fmt.Sprintf("/v1.0/iot-03/devices/%s/commands", url.PathEscape(deviceID)), map[string]any{
		"commands": commands,
	})
	if err == nil && d.logSink != nil {
		d.logSink.Emit(domain.LogInfo, domain.ModTuyaCloud, fmt.Sprintf("Sent %d cloud command(s)", len(commands)), deviceID, traceparent)
	}
	return err
}

func (d *Driver) RestoreDevices(devices []domain.TuyaCloudDeviceSnapshot, localKeys map[string]string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	cp := make([]domain.TuyaCloudDeviceSnapshot, len(devices))
	copy(cp, devices)
	d.devices = cp
	for k, v := range localKeys {
		if v != "" {
			d.localKeys[k] = v
		}
	}
}

func (d *Driver) GetLocalKey(deviceID string) string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.localKeys[deviceID]
}

func (d *Driver) GetLocalKeysSnapshot() map[string]string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	cp := make(map[string]string, len(d.localKeys))
	for k, v := range d.localKeys {
		cp[k] = v
	}
	return cp
}

func (d *Driver) GetDevices() []domain.TuyaCloudDeviceSnapshot {
	d.mu.RLock()
	defer d.mu.RUnlock()
	cp := make([]domain.TuyaCloudDeviceSnapshot, len(d.devices))
	copy(cp, d.devices)
	return cp
}

func (d *Driver) GetStatus() domain.TuyaCloudStatus {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.status
}

func (d *Driver) Close() {}
