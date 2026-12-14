package sqlite

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"

	"github.com/ruangkit/core/internal/domain"
	"github.com/ruangkit/core/internal/envfile"
)

const maxStoredLogs = 500

// Store implements domain.CoreStore backed by SQLite (modernc.org/sqlite, pure Go).
type Store struct {
	db     *sql.DB
	dbPath string
}

func hasDotDotSegment(raw string) bool {
	normalized := strings.ReplaceAll(raw, "\\", "/")
	for _, seg := range strings.Split(normalized, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// ResolveSafeDBPath validates SQLite DB paths (allowing persistent OS DataDir paths and :memory:)
// while rejecting path-traversal segments or non-SQLite filenames.
func ResolveSafeDBPath(rawPath string) string {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == ":memory:" {
		return ":memory:"
	}

	fallback := envfile.DefaultDBPath()
	if trimmed == "" || strings.ContainsRune(trimmed, '\x00') || hasDotDotSegment(trimmed) {
		return fallback
	}

	candidate := trimmed
	if !filepath.IsAbs(candidate) {
		cwd, err := os.Getwd()
		if err != nil {
			cwd = "."
		}
		cwdAbs, err := filepath.Abs(cwd)
		if err != nil {
			cwdAbs = cwd
		}
		candidate = filepath.Join(cwdAbs, candidate)
	}
	candidate = filepath.Clean(candidate)

	ext := strings.ToLower(filepath.Ext(candidate))
	switch ext {
	case ".db", ".sqlite", ".sqlite3":
		return candidate
	default:
		return fallback
	}
}

// NewStore opens SQLite at dbPath (creating parent directory if needed) and applies schema migrations.
func NewStore(dbPath string) (*Store, error) {
	safePath := ResolveSafeDBPath(dbPath)
	if safePath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(safePath), 0o750); err != nil {
			return nil, fmt.Errorf("create sqlite directory: %w", err)
		}
	}

	db, err := sql.Open("sqlite", safePath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)

	s := &Store{db: db, dbPath: safePath}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) DBPath() string {
	return s.dbPath
}

func (s *Store) Close() error {
	if s.db == nil {
		return nil
	}
	return s.db.Close()
}

func (s *Store) migrate() error {
	pragmas := `
		PRAGMA journal_mode = WAL;
		PRAGMA foreign_keys = ON;
		PRAGMA busy_timeout = 5000;
	`
	if _, err := s.db.Exec(pragmas); err != nil {
		return fmt.Errorf("sqlite pragmas: %w", err)
	}

	schema := `
		CREATE TABLE IF NOT EXISTS mqtt_config (
			id TEXT PRIMARY KEY,
			broker_url TEXT NOT NULL,
			username TEXT NOT NULL DEFAULT '',
			password TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS cloud_mqtt_config (
			id TEXT PRIMARY KEY,
			broker_url TEXT NOT NULL,
			username TEXT NOT NULL DEFAULT '',
			password TEXT NOT NULL DEFAULT '',
			core_key TEXT NOT NULL,
			coalesce_ms INTEGER NOT NULL DEFAULT 120,
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS tuya_cloud_config (
			id TEXT PRIMARY KEY,
			region TEXT NOT NULL,
			client_id TEXT NOT NULL,
			client_secret TEXT NOT NULL,
			uid TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS tuya_cloud_devices (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			category TEXT NOT NULL DEFAULT '',
			product_name TEXT NOT NULL DEFAULT '',
			online INTEGER NOT NULL DEFAULT 0,
			ip TEXT NOT NULL DEFAULT '',
			local_key TEXT NOT NULL DEFAULT '',
			status_json TEXT NOT NULL DEFAULT '[]',
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS tuya_local_devices (
			device_id TEXT PRIMARY KEY,
			local_key TEXT NOT NULL,
			ip TEXT NOT NULL,
			version TEXT NOT NULL,
			name TEXT NOT NULL DEFAULT '',
			dp_index INTEGER NOT NULL DEFAULT 1,
			dp_code TEXT NOT NULL DEFAULT '',
			dps_json TEXT NOT NULL DEFAULT '{}',
			online INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS zigbee_config (
			id TEXT PRIMARY KEY,
			broker_url TEXT NOT NULL,
			username TEXT NOT NULL DEFAULT '',
			password TEXT NOT NULL DEFAULT '',
			base_topic TEXT NOT NULL DEFAULT 'zigbee2mqtt',
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS zigbee_devices (
			ieee_address TEXT PRIMARY KEY,
			friendly_name TEXT NOT NULL,
			online INTEGER NOT NULL DEFAULT 0,
			metrics_json TEXT NOT NULL DEFAULT '{}',
			model TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS core_logs (
			seq INTEGER PRIMARY KEY AUTOINCREMENT,
			id TEXT NOT NULL UNIQUE,
			timestamp TEXT NOT NULL,
			level TEXT NOT NULL,
			module TEXT NOT NULL,
			device_id TEXT NOT NULL DEFAULT '',
			message TEXT NOT NULL,
			traceparent TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS idx_core_logs_seq ON core_logs(seq DESC);
		CREATE INDEX IF NOT EXISTS idx_core_logs_mod_lvl ON core_logs(module, level, seq DESC);
	`
	if _, err := s.db.Exec(schema); err != nil {
		return fmt.Errorf("sqlite schema: %w", err)
	}
	return nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func (s *Store) SaveMqttConfig(cfg domain.MqttConfigRecord) error {
	now := cfg.UpdatedAt
	if now == "" {
		now = domain.NowISO()
	}
	_, err := s.db.Exec(`
		INSERT INTO mqtt_config (id, broker_url, username, password, updated_at)
		VALUES ('default', ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker_url = excluded.broker_url,
			username = CASE WHEN excluded.username != '' THEN excluded.username ELSE mqtt_config.username END,
			password = CASE WHEN excluded.password != '' THEN excluded.password ELSE mqtt_config.password END,
			updated_at = excluded.updated_at
	`, strings.TrimSpace(cfg.BrokerURL), cfg.Username, cfg.Password, now)
	return err
}

func (s *Store) GetMqttConfig() (*domain.MqttConfigRecord, error) {
	row := s.db.QueryRow(`SELECT broker_url, username, password, updated_at FROM mqtt_config WHERE id = 'default'`)
	var out domain.MqttConfigRecord
	if err := row.Scan(&out.BrokerURL, &out.Username, &out.Password, &out.UpdatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &out, nil
}

func (s *Store) SaveCloudMqttConfig(cfg domain.CloudMqttConfigRecord) error {
	now := cfg.UpdatedAt
	if now == "" {
		now = domain.NowISO()
	}
	coalesceMs := cfg.CoalesceMs
	if coalesceMs <= 0 {
		coalesceMs = 120
	}
	_, err := s.db.Exec(`
		INSERT INTO cloud_mqtt_config (id, broker_url, username, password, core_key, coalesce_ms, updated_at)
		VALUES ('default', ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker_url = excluded.broker_url,
			username = CASE WHEN excluded.username != '' THEN excluded.username ELSE cloud_mqtt_config.username END,
			password = CASE WHEN excluded.password != '' THEN excluded.password ELSE cloud_mqtt_config.password END,
			core_key = excluded.core_key,
			coalesce_ms = excluded.coalesce_ms,
			updated_at = excluded.updated_at
	`, strings.TrimSpace(cfg.BrokerURL), cfg.Username, cfg.Password, strings.TrimSpace(cfg.CoreKey), coalesceMs, now)
	return err
}

func (s *Store) GetCloudMqttConfig() (*domain.CloudMqttConfigRecord, error) {
	row := s.db.QueryRow(`SELECT broker_url, username, password, core_key, coalesce_ms, updated_at FROM cloud_mqtt_config WHERE id = 'default'`)
	var out domain.CloudMqttConfigRecord
	if err := row.Scan(&out.BrokerURL, &out.Username, &out.Password, &out.CoreKey, &out.CoalesceMs, &out.UpdatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &out, nil
}

func (s *Store) SaveTuyaCloudConfig(cfg domain.TuyaCloudConfigRecord) error {
	now := cfg.UpdatedAt
	if now == "" {
		now = domain.NowISO()
	}
	region := strings.ToLower(strings.TrimSpace(cfg.Region))
	if region == "" {
		region = "sg"
	}
	_, err := s.db.Exec(`
		INSERT INTO tuya_cloud_config (id, region, client_id, client_secret, uid, updated_at)
		VALUES ('default', ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			region = excluded.region,
			client_id = excluded.client_id,
			client_secret = excluded.client_secret,
			uid = excluded.uid,
			updated_at = excluded.updated_at
	`, region, strings.TrimSpace(cfg.ClientID), strings.TrimSpace(cfg.ClientSecret), strings.TrimSpace(cfg.UID), now)
	return err
}

func (s *Store) GetTuyaCloudConfig() (*domain.TuyaCloudConfigRecord, error) {
	row := s.db.QueryRow(`SELECT region, client_id, client_secret, uid, updated_at FROM tuya_cloud_config WHERE id = 'default'`)
	var out domain.TuyaCloudConfigRecord
	if err := row.Scan(&out.Region, &out.ClientID, &out.ClientSecret, &out.UID, &out.UpdatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &out, nil
}

func (s *Store) SaveTuyaCloudDevices(devices []domain.TuyaCloudDeviceSnapshot, localKeys map[string]string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM tuya_cloud_devices`); err != nil {
		return err
	}

	now := domain.NowISO()
	stmt, err := tx.Prepare(`
		INSERT INTO tuya_cloud_devices (id, name, category, product_name, online, ip, local_key, status_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()

	for _, dev := range devices {
		statusBytes, _ := json.Marshal(dev.Status)
		if len(statusBytes) == 0 {
			statusBytes = []byte("[]")
		}
		lk := ""
		if localKeys != nil {
			lk = localKeys[dev.ID]
		}
		if _, err := stmt.Exec(
			dev.ID,
			dev.Name,
			dev.Category,
			dev.ProductName,
			boolToInt(dev.Online),
			dev.IP,
			lk,
			string(statusBytes),
			now,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) LoadTuyaCloudDevices() ([]domain.TuyaCloudDeviceSnapshot, map[string]string, error) {
	rows, err := s.db.Query(`SELECT id, name, category, product_name, online, ip, local_key, status_json FROM tuya_cloud_devices ORDER BY name ASC`)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()

	devices := make([]domain.TuyaCloudDeviceSnapshot, 0)
	localKeys := make(map[string]string)
	for rows.Next() {
		var dev domain.TuyaCloudDeviceSnapshot
		var onlineInt int
		var lk, statusRaw string
		if err := rows.Scan(&dev.ID, &dev.Name, &dev.Category, &dev.ProductName, &onlineInt, &dev.IP, &lk, &statusRaw); err != nil {
			return nil, nil, err
		}
		dev.Online = onlineInt == 1
		dev.HasLocalKey = lk != ""
		if lk != "" {
			localKeys[dev.ID] = lk
		}
		if err := json.Unmarshal([]byte(statusRaw), &dev.Status); err != nil || dev.Status == nil {
			dev.Status = []domain.TuyaCloudStatusItem{}
		}
		devices = append(devices, dev)
	}
	return devices, localKeys, rows.Err()
}

func (s *Store) UpsertTuyaLocalDevice(rec domain.TuyaLocalDeviceRecord) error {
	dpsBytes, _ := json.Marshal(rec.DPS)
	if len(dpsBytes) == 0 || string(dpsBytes) == "null" {
		dpsBytes = []byte("{}")
	}
	now := rec.UpdatedAt
	if now == "" {
		now = domain.NowISO()
	}
	dpIndex := rec.DpIndex
	if dpIndex <= 0 {
		dpIndex = 1
	}
	version := rec.Version
	if version == "" {
		version = "3.3"
	}
	_, err := s.db.Exec(`
		INSERT INTO tuya_local_devices (device_id, local_key, ip, version, name, dp_index, dp_code, dps_json, online, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(device_id) DO UPDATE SET
			local_key = CASE WHEN excluded.local_key != '' THEN excluded.local_key ELSE tuya_local_devices.local_key END,
			ip = excluded.ip,
			version = excluded.version,
			name = CASE WHEN excluded.name != '' THEN excluded.name ELSE tuya_local_devices.name END,
			dp_index = excluded.dp_index,
			dp_code = CASE WHEN excluded.dp_code != '' THEN excluded.dp_code ELSE tuya_local_devices.dp_code END,
			dps_json = excluded.dps_json,
			online = excluded.online,
			updated_at = excluded.updated_at
	`, rec.DeviceID, rec.LocalKey, rec.IP, version, rec.Name, dpIndex, rec.DpCode, string(dpsBytes), boolToInt(rec.Online), now)
	return err
}

func (s *Store) UpdateTuyaLocalState(deviceID string, dps map[string]any, online bool) error {
	now := domain.NowISO()
	if dps != nil {
		dpsBytes, _ := json.Marshal(dps)
		if len(dpsBytes) == 0 || string(dpsBytes) == "null" {
			dpsBytes = []byte("{}")
		}
		_, err := s.db.Exec(`
			UPDATE tuya_local_devices SET dps_json = ?, online = ?, updated_at = ? WHERE device_id = ?
		`, string(dpsBytes), boolToInt(online), now, deviceID)
		return err
	}
	_, err := s.db.Exec(`
		UPDATE tuya_local_devices SET online = ?, updated_at = ? WHERE device_id = ?
	`, boolToInt(online), now, deviceID)
	return err
}

func (s *Store) DeleteTuyaLocalDevice(deviceID string) error {
	_, err := s.db.Exec(`DELETE FROM tuya_local_devices WHERE device_id = ?`, deviceID)
	return err
}

func (s *Store) ListTuyaLocalDevices() ([]domain.TuyaLocalDeviceRecord, error) {
	rows, err := s.db.Query(`
		SELECT device_id, local_key, ip, version, name, dp_index, dp_code, dps_json, online, updated_at
		FROM tuya_local_devices ORDER BY updated_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]domain.TuyaLocalDeviceRecord, 0)
	for rows.Next() {
		var rec domain.TuyaLocalDeviceRecord
		var dpsRaw string
		var onlineInt int
		if err := rows.Scan(&rec.DeviceID, &rec.LocalKey, &rec.IP, &rec.Version, &rec.Name, &rec.DpIndex, &rec.DpCode, &dpsRaw, &onlineInt, &rec.UpdatedAt); err != nil {
			return nil, err
		}
		rec.Online = onlineInt == 1
		if err := json.Unmarshal([]byte(dpsRaw), &rec.DPS); err != nil || rec.DPS == nil {
			rec.DPS = make(map[string]any)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *Store) SaveZigbeeConfig(cfg domain.ZigbeeConfigRecord) error {
	now := cfg.UpdatedAt
	if now == "" {
		now = domain.NowISO()
	}
	baseTopic := strings.TrimSpace(cfg.BaseTopic)
	if baseTopic == "" {
		baseTopic = "zigbee2mqtt"
	}
	_, err := s.db.Exec(`
		INSERT INTO zigbee_config (id, broker_url, username, password, base_topic, updated_at)
		VALUES ('default', ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			broker_url = excluded.broker_url,
			username = CASE WHEN excluded.username != '' THEN excluded.username ELSE zigbee_config.username END,
			password = CASE WHEN excluded.password != '' THEN excluded.password ELSE zigbee_config.password END,
			base_topic = excluded.base_topic,
			updated_at = excluded.updated_at
	`, strings.TrimSpace(cfg.BrokerURL), cfg.Username, cfg.Password, baseTopic, now)
	return err
}

func (s *Store) GetZigbeeConfig() (*domain.ZigbeeConfigRecord, error) {
	row := s.db.QueryRow(`SELECT broker_url, username, password, base_topic, updated_at FROM zigbee_config WHERE id = 'default'`)
	var out domain.ZigbeeConfigRecord
	if err := row.Scan(&out.BrokerURL, &out.Username, &out.Password, &out.BaseTopic, &out.UpdatedAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return &out, nil
}

func (s *Store) UpsertZigbeeDevice(evt domain.ZigbeeDeviceEvent) error {
	metricsBytes, _ := json.Marshal(evt.Metrics)
	if len(metricsBytes) == 0 || string(metricsBytes) == "null" {
		metricsBytes = []byte("{}")
	}
	ts := evt.ReceivedAtIso
	if ts == "" {
		ts = domain.NowISO()
	}
	_, err := s.db.Exec(`
		INSERT INTO zigbee_devices (ieee_address, friendly_name, online, metrics_json, model, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(ieee_address) DO UPDATE SET
			friendly_name = excluded.friendly_name,
			online = excluded.online,
			metrics_json = excluded.metrics_json,
			model = CASE WHEN excluded.model != '' THEN excluded.model ELSE zigbee_devices.model END,
			updated_at = excluded.updated_at
	`, evt.IEEEAddress, evt.FriendlyName, boolToInt(evt.Online), string(metricsBytes), evt.Model, ts)
	return err
}

func (s *Store) ListZigbeeDevices() ([]domain.ZigbeeDeviceEvent, error) {
	rows, err := s.db.Query(`
		SELECT ieee_address, friendly_name, online, metrics_json, model, updated_at
		FROM zigbee_devices ORDER BY friendly_name ASC
	`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]domain.ZigbeeDeviceEvent, 0)
	for rows.Next() {
		var evt domain.ZigbeeDeviceEvent
		var onlineInt int
		var metricsRaw string
		if err := rows.Scan(&evt.IEEEAddress, &evt.FriendlyName, &onlineInt, &metricsRaw, &evt.Model, &evt.ReceivedAtIso); err != nil {
			return nil, err
		}
		evt.Online = onlineInt == 1
		if err := json.Unmarshal([]byte(metricsRaw), &evt.Metrics); err != nil || evt.Metrics == nil {
			evt.Metrics = make(map[string]any)
		}
		out = append(out, evt)
	}
	return out, rows.Err()
}

func (s *Store) AppendLog(entry domain.LogEntry) error {
	if _, err := s.db.Exec(`
		INSERT OR IGNORE INTO core_logs (id, timestamp, level, module, device_id, message, traceparent)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, entry.ID, entry.Timestamp, string(entry.Level), string(entry.Module), entry.DeviceID, entry.Message, entry.Traceparent); err != nil {
		return err
	}
	_, _ = s.db.Exec(`
		DELETE FROM core_logs WHERE seq <= (SELECT seq FROM core_logs ORDER BY seq DESC LIMIT 1 OFFSET ?)
	`, maxStoredLogs)
	return nil
}

func (s *Store) QueryLogs(module, level string, limit int) ([]domain.LogEntry, error) {
	if limit <= 0 || limit > maxStoredLogs {
		limit = 100
	}

	var conds []string
	var args []any
	if module != "" && module != "all" {
		conds = append(conds, "module = ?")
		args = append(args, module)
	}
	if level != "" && level != "all" {
		conds = append(conds, "level = ?")
		args = append(args, level)
	}

	query := `SELECT id, timestamp, level, module, device_id, message, traceparent FROM core_logs`
	if len(conds) > 0 {
		query += ` WHERE ` + strings.Join(conds, " AND ")
	}
	query += ` ORDER BY seq DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	out := make([]domain.LogEntry, 0, limit)
	for rows.Next() {
		var entry domain.LogEntry
		var lvl, mod string
		if err := rows.Scan(&entry.ID, &entry.Timestamp, &lvl, &mod, &entry.DeviceID, &entry.Message, &entry.Traceparent); err != nil {
			return nil, err
		}
		entry.Level = domain.LogLevel(lvl)
		entry.Module = domain.LogModule(mod)
		out = append(out, entry)
	}
	return out, rows.Err()
}

var allowedTables = []string{
	"mqtt_config",
	"cloud_mqtt_config",
	"tuya_cloud_config",
	"tuya_cloud_devices",
	"tuya_local_devices",
	"zigbee_config",
	"zigbee_devices",
	"core_logs",
}

var tableRowQueries = map[string]string{
	"mqtt_config":        `SELECT id, broker_url, username, password, updated_at FROM mqtt_config LIMIT ?`,
	"cloud_mqtt_config":  `SELECT id, broker_url, username, password, core_key, coalesce_ms, updated_at FROM cloud_mqtt_config LIMIT ?`,
	"tuya_cloud_config":  `SELECT id, region, client_id, client_secret, uid, updated_at FROM tuya_cloud_config LIMIT ?`,
	"tuya_cloud_devices": `SELECT id, name, category, product_name, online, ip, local_key, status_json, updated_at FROM tuya_cloud_devices ORDER BY name ASC LIMIT ?`,
	"tuya_local_devices": `SELECT device_id, local_key, ip, version, name, dp_index, dp_code, dps_json, online, updated_at FROM tuya_local_devices ORDER BY updated_at DESC LIMIT ?`,
	"zigbee_config":      `SELECT id, broker_url, username, password, base_topic, updated_at FROM zigbee_config LIMIT ?`,
	"zigbee_devices":     `SELECT ieee_address, friendly_name, online, metrics_json, model, updated_at FROM zigbee_devices ORDER BY friendly_name ASC LIMIT ?`,
	"core_logs":          `SELECT seq, id, timestamp, level, module, device_id, message, traceparent FROM core_logs ORDER BY seq DESC LIMIT ?`,
}

var tableCountQueries = map[string]string{
	"mqtt_config":        `SELECT COUNT(*) FROM mqtt_config`,
	"cloud_mqtt_config":  `SELECT COUNT(*) FROM cloud_mqtt_config`,
	"tuya_cloud_config":  `SELECT COUNT(*) FROM tuya_cloud_config`,
	"tuya_cloud_devices": `SELECT COUNT(*) FROM tuya_cloud_devices`,
	"tuya_local_devices": `SELECT COUNT(*) FROM tuya_local_devices`,
	"zigbee_config":      `SELECT COUNT(*) FROM zigbee_config`,
	"zigbee_devices":     `SELECT COUNT(*) FROM zigbee_devices`,
	"core_logs":          `SELECT COUNT(*) FROM core_logs`,
}

var redactedColumns = map[string]bool{
	"password":      true,
	"client_secret": true,
	"local_key":     true,
}

func (s *Store) InspectDatabase(table string, limit int) (domain.DbInspection, error) {
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	activeTable := strings.TrimSpace(strings.ToLower(table))
	if _, ok := tableRowQueries[activeTable]; !ok {
		activeTable = "core_logs"
	}

	var sizeBytes int64
	if s.dbPath != ":memory:" {
		if info, err := os.Stat(s.dbPath); err == nil {
			sizeBytes = info.Size()
		}
	}

	summaries := make([]domain.DbTableSummary, 0, len(allowedTables))
	for _, tbl := range allowedTables {
		var count int
		_ = s.db.QueryRow(tableCountQueries[tbl]).Scan(&count)
		summaries = append(summaries, domain.DbTableSummary{
			Name:     tbl,
			RowCount: count,
		})
	}

	rows, err := s.db.Query(tableRowQueries[activeTable], limit)
	if err != nil {
		return domain.DbInspection{}, err
	}
	defer func() { _ = rows.Close() }()

	cols, err := rows.Columns()
	if err != nil {
		return domain.DbInspection{}, err
	}

	resultRows := make([]map[string]any, 0)
	for rows.Next() {
		rawVals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range rawVals {
			ptrs[i] = &rawVals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return domain.DbInspection{}, err
		}
		record := make(map[string]any, len(cols))
		for i, col := range cols {
			val := rawVals[i]
			if b, ok := val.([]byte); ok {
				val = string(b)
			}
			if redactedColumns[col] {
				if str, ok := val.(string); ok && str != "" {
					val = "[REDACTED]"
				} else {
					val = ""
				}
			}
			record[col] = val
		}
		resultRows = append(resultRows, record)
	}

	return domain.DbInspection{
		DBPath:      s.dbPath,
		SizeBytes:   sizeBytes,
		Tables:      summaries,
		ActiveTable: activeTable,
		Rows:        resultRows,
	}, rows.Err()
}
