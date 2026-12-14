package client

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/ruangkit/core/internal/domain"
)

type CoreClient struct {
	baseURL string
	token   string
	http    *http.Client
}

func New(baseURL, token string) *CoreClient {
	clean := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if clean == "" {
		clean = "http://127.0.0.1:8080"
	}
	return &CoreClient{
		baseURL: clean,
		token:   strings.TrimSpace(token),
		http: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

func (c *CoreClient) BaseURL() string {
	return c.baseURL
}

func (c *CoreClient) SetCredentials(baseURL, token string) {
	if clean := strings.TrimRight(strings.TrimSpace(baseURL), "/"); clean != "" {
		c.baseURL = clean
	}
	c.token = strings.TrimSpace(token)
}

func (c *CoreClient) doJSON(ctx context.Context, method, path string, reqBody any, out any) error {
	var bodyReader io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("traceparent", domain.CreateTraceparent())
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return err
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var prob domain.ProblemDetail
		if err := json.Unmarshal(respBytes, &prob); err == nil && (prob.Detail != "" || prob.Title != "") {
			if prob.TraceID != "" {
				return fmt.Errorf("HTTP %d (%s): %s [trace %s]", resp.StatusCode, prob.Title, prob.Detail, prob.TraceID)
			}
			return fmt.Errorf("HTTP %d (%s): %s", resp.StatusCode, prob.Title, prob.Detail)
		}
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}

	if out != nil && len(respBytes) > 0 {
		return json.Unmarshal(respBytes, out)
	}
	return nil
}

func (c *CoreClient) Health(ctx context.Context) (map[string]any, error) {
	var out map[string]any
	err := c.doJSON(ctx, http.MethodGet, "/health", nil, &out)
	return out, err
}

func (c *CoreClient) State(ctx context.Context) (domain.CoreSnapshot, error) {
	var out domain.CoreSnapshot
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/state", nil, &out)
	return out, err
}

func (c *CoreClient) Logs(ctx context.Context, module, level string, limit int) ([]domain.LogEntry, error) {
	q := url.Values{}
	if module != "" {
		q.Set("module", module)
	}
	if level != "" {
		q.Set("level", level)
	}
	if limit > 0 {
		q.Set("limit", fmt.Sprintf("%d", limit))
	}
	var res struct {
		Logs []domain.LogEntry `json:"logs"`
	}
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/logs?"+q.Encode(), nil, &res)
	return res.Logs, err
}

func (c *CoreClient) InspectDB(ctx context.Context, table string, limit int) (domain.DbInspection, error) {
	q := url.Values{}
	if table != "" {
		q.Set("table", table)
	}
	if limit > 0 {
		q.Set("limit", fmt.Sprintf("%d", limit))
	}
	var res domain.DbInspection
	err := c.doJSON(ctx, http.MethodGet, "/api/v1/admin/db?"+q.Encode(), nil, &res)
	return res, err
}

func (c *CoreClient) RunConsole(ctx context.Context, command string) (domain.ConsoleResult, error) {
	var res domain.ConsoleResult
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/admin/console", map[string]string{
		"command": command,
	}, &res)
	return res, err
}

func (c *CoreClient) ConfigureLocalMQTT(ctx context.Context, brokerURL, username, password string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/mqtt/configure", map[string]string{
		"brokerUrl": brokerURL,
		"username":  username,
		"password":  password,
	}, nil)
}

func (c *CoreClient) ConfigureCloudMQTT(ctx context.Context, brokerURL, username, password, coreKey string, coalesceMs int) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/cloud-mqtt/configure", map[string]any{
		"brokerUrl":  brokerURL,
		"username":   username,
		"password":   password,
		"coreKey":    coreKey,
		"coalesceMs": coalesceMs,
	}, nil)
}

func (c *CoreClient) ConfigureTuyaCloud(ctx context.Context, region, clientID, clientSecret, uid string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/tuya/cloud/configure", map[string]string{
		"region":       region,
		"clientId":     clientID,
		"clientSecret": clientSecret,
		"uid":          uid,
	}, nil)
}

func (c *CoreClient) SyncTuyaCloud(ctx context.Context) ([]domain.TuyaCloudDeviceSnapshot, error) {
	var res struct {
		Devices []domain.TuyaCloudDeviceSnapshot `json:"devices"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/tuya/cloud/sync", map[string]any{}, &res)
	return res.Devices, err
}

func (c *CoreClient) DiscoverTuyaLAN(ctx context.Context) ([]domain.TuyaDiscoveredDevice, error) {
	var res struct {
		Devices []domain.TuyaDiscoveredDevice `json:"devices"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/api/v1/tuya/discover", map[string]any{}, &res)
	return res.Devices, err
}

func (c *CoreClient) SetTuyaLocalDps(ctx context.Context, deviceID string, dpIndex int, value any) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/tuya/dps", map[string]any{
		"deviceId": deviceID,
		"dpIndex":  dpIndex,
		"value":    value,
	}, nil)
}

func (c *CoreClient) SendTuyaCloudCommands(ctx context.Context, deviceID string, commands []domain.TuyaCloudStatusItem) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/tuya/cloud/command", map[string]any{
		"deviceId": deviceID,
		"commands": commands,
	}, nil)
}

func (c *CoreClient) ConfigureZigbee(ctx context.Context, brokerURL, username, password, baseTopic string) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/zigbee/configure", map[string]string{
		"brokerUrl": brokerURL,
		"username":  username,
		"password":  password,
		"baseTopic": baseTopic,
	}, nil)
}

func (c *CoreClient) PermitZigbeeJoin(ctx context.Context, seconds int) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/zigbee/permit-join", map[string]int{
		"seconds": seconds,
	}, nil)
}

func (c *CoreClient) SendZigbeeCommand(ctx context.Context, device string, payload map[string]any) error {
	return c.doJSON(ctx, http.MethodPost, "/api/v1/zigbee/command", map[string]any{
		"device":  device,
		"payload": payload,
	}, nil)
}
