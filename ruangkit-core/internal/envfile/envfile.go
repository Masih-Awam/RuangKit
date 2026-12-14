package envfile

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"github.com/ruangkit/core/internal/domain"
)

type FieldSpec struct {
	Key         string
	Category    string
	Default     string
	Description string
	Secret      bool
	Generatable bool
}

var keyPattern = regexp.MustCompile(`^[A-Z0-9_]{1,64}$`)

var managedSchema = []FieldSpec{
	// Core Server
	{Key: "CORE_PORT", Category: "Core Server", Default: "8080", Description: "Host/API listen port (1-65535)"},
	{Key: "CORE_NAME", Category: "Core Server", Default: "Home Core", Description: "Human-readable node label"},
	{Key: "CORE_AUTH_TOKEN", Category: "Core Server", Default: "", Description: "Bearer auth token (RFC 6750)", Secret: true, Generatable: true},
	{Key: "CORE_DB_PATH", Category: "Core Server", Default: "./data/ruangkit-core.db", Description: "SQLite storage path"},

	// Broker 1: Cloud MQTT
	{Key: "CLOUD_MQTT_URL", Category: "Cloud MQTT (Broker 1)", Default: "mqtts://broker.devoutsys.com:8883", Description: "External Cloud MQTT broker URL"},
	{Key: "CLOUD_MQTT_USER", Category: "Cloud MQTT (Broker 1)", Default: "", Description: "Cloud MQTT username"},
	{Key: "CLOUD_MQTT_PASS", Category: "Cloud MQTT (Broker 1)", Default: "", Description: "Cloud MQTT password", Secret: true},
	{Key: "CLOUD_MQTT_CORE_KEY", Category: "Cloud MQTT (Broker 1)", Default: "", Description: "Isolated Core topic key (3-48 chars)", Generatable: true},
	{Key: "CLOUD_MQTT_COALESCE_MS", Category: "Cloud MQTT (Broker 1)", Default: "120", Description: "Telemetry batch coalesce window (ms)"},

	// Broker 2: Internal Local MQTT
	{Key: "LOCAL_MQTT_URL", Category: "Local MQTT (Broker 2)", Default: "mqtt://127.0.0.1:1883", Description: "Local MQTT broker URL (loopback 127.0.0.1)"},
	{Key: "LOCAL_MQTT_USER", Category: "Local MQTT (Broker 2)", Default: "", Description: "Internal MQTT username (optional)"},
	{Key: "LOCAL_MQTT_PASS", Category: "Local MQTT (Broker 2)", Default: "", Description: "Internal MQTT password (optional)", Secret: true},

	// Zigbee2MQTT
	{Key: "ZIGBEE_MQTT_URL", Category: "Zigbee2MQTT", Default: "mqtt://127.0.0.1:1883", Description: "Broker shared with Zigbee2MQTT"},
	{Key: "ZIGBEE_MQTT_USER", Category: "Zigbee2MQTT", Default: "", Description: "Zigbee MQTT username (optional)"},
	{Key: "ZIGBEE_MQTT_PASS", Category: "Zigbee2MQTT", Default: "", Description: "Zigbee MQTT password (optional)", Secret: true},
	{Key: "ZIGBEE_BASE_TOPIC", Category: "Zigbee2MQTT", Default: "zigbee2mqtt", Description: "Zigbee2MQTT base topic"},
	{Key: "ZIGBEE_SERIAL_PORT", Category: "Zigbee2MQTT", Default: "tcp://127.0.0.1:6638", Description: "Coordinator TCP or serial port"},
	{Key: "ZIGBEE_USB_DEVICE", Category: "Zigbee2MQTT", Default: "/dev/ttyACM0", Description: "Host USB dongle path"},

	// Tuya Cloud
	{Key: "TUYA_REGION", Category: "Tuya Cloud", Default: "sg", Description: "Tuya data center (sg|us|eu|in|cn)"},
	{Key: "TUYA_CLIENT_ID", Category: "Tuya Cloud", Default: "", Description: "Tuya IoT Access ID / Client ID"},
	{Key: "TUYA_CLIENT_SECRET", Category: "Tuya Cloud", Default: "", Description: "Tuya IoT Access Secret", Secret: true},
	{Key: "TUYA_UID", Category: "Tuya Cloud", Default: "", Description: "Tuya App Account UID (optional)"},

	// Tunnel & Expose
	{Key: "NGROK_AUTHTOKEN", Category: "Tunnel & Expose", Default: "", Description: "Free ngrok authtoken (dashboard.ngrok.com) for instant test URL", Secret: true},
}

var managedByKey = func() map[string]FieldSpec {
	m := make(map[string]FieldSpec, len(managedSchema))
	for _, spec := range managedSchema {
		m[spec.Key] = spec
	}
	return m
}()

func Schema() []FieldSpec {
	out := make([]FieldSpec, len(managedSchema))
	copy(out, managedSchema)
	return out
}

func SpecFor(key string) (FieldSpec, bool) {
	s, ok := managedByKey[key]
	return s, ok
}

type Document struct {
	Path       string
	Exists     bool
	Values     map[string]string
	Extra      map[string]string
	ExtraOrder []string
}

// DefaultDataDir returns the persistent OS-specific RuangKitCore data directory
// so config (.env) and SQLite survive terminal CWD changes and binary updates.
func DefaultDataDir() string {
	if override := strings.TrimSpace(os.Getenv("RUANGKIT_HOME")); override != "" {
		return filepath.Clean(override)
	}
	home, _ := os.UserHomeDir()
	isRoot := runtime.GOOS != "windows" && os.Geteuid() == 0

	switch runtime.GOOS {
	case "windows":
		localApp := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
		if localApp == "" && home != "" {
			localApp = filepath.Join(home, "AppData", "Local")
		}
		if localApp == "" {
			localApp = "."
		}
		return filepath.Join(localApp, "RuangKitCore")
	case "darwin":
		if isRoot {
			return "/Library/Application Support/RuangKitCore"
		}
		return filepath.Join(home, "Library", "Application Support", "RuangKitCore")
	default:
		if isRoot {
			return "/var/lib/ruangkit-core"
		}
		xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME"))
		if xdg == "" {
			xdg = filepath.Join(home, ".local", "share")
		}
		return filepath.Join(xdg, "ruangkit-core")
	}
}

// DefaultEnvPath returns the canonical persistent .env path inside DefaultDataDir().
func DefaultEnvPath() string {
	return filepath.Join(DefaultDataDir(), ".env")
}

// DefaultDBPath returns the canonical persistent SQLite path inside DefaultDataDir().
func DefaultDBPath() string {
	return filepath.Join(DefaultDataDir(), "data", "ruangkit-core.db")
}

func isRepoLocalEnv(dir string) bool {
	_, modErr := os.Stat(filepath.Join(dir, "go.mod"))
	_, envErr := os.Stat(filepath.Join(dir, ".env"))
	return modErr == nil && envErr == nil
}

// ResolveEnvPath returns an explicit path, a repo-local .env when running inside source,
// or the canonical OS DataDir .env so config is preserved across working directories and updates.
func ResolveEnvPath(explicit string) string {
	trimmed := strings.TrimSpace(explicit)
	if trimmed != "" {
		return filepath.Clean(trimmed)
	}
	if isRepoLocalEnv(".") {
		return ".env"
	}
	if isRepoLocalEnv("ruangkit-core") {
		return filepath.Join("ruangkit-core", ".env")
	}
	return DefaultEnvPath()
}

func Load(path string) (*Document, error) {
	cleanPath := ResolveEnvPath(path)
	doc := &Document{
		Path:   cleanPath,
		Values: make(map[string]string, len(managedSchema)),
		Extra:  make(map[string]string),
	}
	for _, spec := range managedSchema {
		doc.Values[spec.Key] = spec.Default
	}
	doc.Values["CORE_DB_PATH"] = DefaultDBPath()

	raw, err := os.ReadFile(cleanPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return doc, nil
		}
		return nil, fmt.Errorf("read env file: %w", err)
	}
	doc.Exists = true

	scanner := bufio.NewScanner(strings.NewReader(string(raw)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			continue
		}
		k := strings.TrimSpace(line[:eq])
		v := parseEnvValue(strings.TrimSpace(line[eq+1:]))
		if !keyPattern.MatchString(k) {
			continue
		}
		if _, isManaged := managedByKey[k]; isManaged {
			doc.Values[k] = v
		} else {
			if _, seen := doc.Extra[k]; !seen {
				doc.ExtraOrder = append(doc.ExtraOrder, k)
			}
			doc.Extra[k] = v
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("scan env file: %w", err)
	}
	return doc, nil
}

func parseEnvValue(raw string) string {
	if len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
		inner := raw[1 : len(raw)-1]
		inner = strings.ReplaceAll(inner, `\"`, `"`)
		inner = strings.ReplaceAll(inner, `\\`, `\`)
		return inner
	}
	if len(raw) >= 2 && raw[0] == '\'' && raw[len(raw)-1] == '\'' {
		return raw[1 : len(raw)-1]
	}
	// Strip inline unquoted comment (space + #)
	if idx := strings.Index(raw, " #"); idx >= 0 {
		raw = strings.TrimSpace(raw[:idx])
	}
	return raw
}

func formatEnvValue(val string) string {
	if val == "" {
		return ""
	}
	needsQuotes := strings.ContainsAny(val, " \t#\"'$\\")
	if !needsQuotes {
		return val
	}
	escaped := strings.ReplaceAll(val, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return `"` + escaped + `"`
}

func ValidateKeyValue(key, val string) error {
	if !keyPattern.MatchString(key) {
		return fmt.Errorf("invalid env key %q (use A-Z, 0-9, _)", key)
	}
	if strings.ContainsAny(val, "\r\n\x00") {
		return fmt.Errorf("value for %s must not contain newline or null bytes", key)
	}
	trimmed := strings.TrimSpace(val)
	switch key {
	case "CORE_PORT", "PORT":
		n, err := strconv.Atoi(trimmed)
		if err != nil || n < 1 || n > 65535 {
			return fmt.Errorf("CORE_PORT must be a TCP port between 1 and 65535")
		}
	case "CLOUD_MQTT_COALESCE_MS":
		if trimmed != "" {
			n, err := strconv.Atoi(trimmed)
			if err != nil || n < 0 || n > 60000 {
				return fmt.Errorf("CLOUD_MQTT_COALESCE_MS must be between 0 and 60000")
			}
		}
	case "CLOUD_MQTT_CORE_KEY":
		if trimmed != "" && !domain.IsValidCoreKey(trimmed) {
			return fmt.Errorf("CLOUD_MQTT_CORE_KEY must match [a-zA-Z0-9_-]{3,48}")
		}
	case "CLOUD_MQTT_URL", "LOCAL_MQTT_URL", "ZIGBEE_MQTT_URL":
		if trimmed != "" {
			u, err := url.Parse(trimmed)
			if err != nil || u.Host == "" {
				return fmt.Errorf("%s must include a valid scheme and host (e.g. mqtts://host:8883)", key)
			}
			switch strings.ToLower(u.Scheme) {
			case "mqtt", "mqtts", "ws", "wss", "tcp", "ssl":
			default:
				return fmt.Errorf("%s scheme %q unsupported (use mqtt, mqtts, ws, wss, tcp, ssl)", key, u.Scheme)
			}
		}
	case "TUYA_REGION":
		if trimmed != "" {
			switch strings.ToLower(trimmed) {
			case "sg", "us", "eu", "in", "cn":
			default:
				return fmt.Errorf("TUYA_REGION must be one of sg, us, eu, in, cn")
			}
		}
	case "RUANGKIT_UPDATE_URL":
		if trimmed != "" {
			u, err := url.Parse(trimmed)
			if err != nil || u.Host == "" {
				return fmt.Errorf("RUANGKIT_UPDATE_URL must be a valid http/https URL")
			}
			switch strings.ToLower(u.Scheme) {
			case "http", "https":
			default:
				return fmt.Errorf("RUANGKIT_UPDATE_URL must use http or https")
			}
		}
	}
	return nil
}

func (d *Document) Get(key string) string {
	if v, ok := d.Values[key]; ok {
		return v
	}
	return d.Extra[key]
}

func (d *Document) Set(key, val string) error {
	cleanVal := strings.TrimSpace(val)
	if key == "CORE_NAME" {
		cleanVal = strings.Trim(val, "\r\n\x00")
	}
	if err := ValidateKeyValue(key, cleanVal); err != nil {
		return err
	}
	if _, isManaged := managedByKey[key]; isManaged {
		d.Values[key] = cleanVal
	} else {
		if _, seen := d.Extra[key]; !seen {
			d.ExtraOrder = append(d.ExtraOrder, key)
		}
		d.Extra[key] = cleanVal
	}
	return nil
}

func (d *Document) Effective(key string) string {
	if v := strings.TrimSpace(d.Get(key)); v != "" {
		return v
	}
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	if spec, ok := managedByKey[key]; ok {
		return spec.Default
	}
	return ""
}

func (d *Document) Save() error {
	for k, v := range d.Values {
		if err := ValidateKeyValue(k, v); err != nil {
			return err
		}
	}
	for k, v := range d.Extra {
		if err := ValidateKeyValue(k, v); err != nil {
			return err
		}
	}

	var b strings.Builder
	b.WriteString("# RuangKitCore Environment Configuration (Dual-Broker Edge Gateway)\n")
	b.WriteString("# Generated/updated safely via `ruangkit-core tui` or `ruangkit-core env`\n")

	lastCategory := ""
	for _, spec := range managedSchema {
		if spec.Category != lastCategory {
			b.WriteString("\n# " + spec.Category + "\n")
			lastCategory = spec.Category
		}
		val := d.Values[spec.Key]
		b.WriteString(spec.Key + "=" + formatEnvValue(val) + "\n")
	}

	if len(d.ExtraOrder) > 0 {
		b.WriteString("\n# Custom Variables\n")
		for _, k := range d.ExtraOrder {
			b.WriteString(k + "=" + formatEnvValue(d.Extra[k]) + "\n")
		}
	}

	dir := filepath.Dir(d.Path)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return fmt.Errorf("create env dir: %w", err)
		}
	}

	tmp, err := os.CreateTemp(dir, ".ruangkit-env-*")
	if err != nil {
		return fmt.Errorf("create temp env file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod env file: %w", err)
	}
	if _, err := tmp.WriteString(b.String()); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write env file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close env file: %w", err)
	}
	if err := os.Rename(tmpPath, d.Path); err != nil {
		return fmt.Errorf("atomic rename env file: %w", err)
	}
	cleanup = false
	d.Exists = true
	return nil
}

func GenerateAuthToken() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return "rkc_" + hex.EncodeToString(b)
}

func GenerateCoreKey() string {
	return domain.GenerateCoreKey()
}

func MaskValue(val string, secret bool) string {
	if !secret || val == "" {
		return val
	}
	if len(val) <= 6 {
		return "••••••"
	}
	return val[:2] + "••••••" + val[len(val)-2:]
}

// RunCLI executes non-interactive `ruangkit-core env <subcommand>` operations.
func RunCLI(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		printEnvUsage(stdout)
		return 0
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	rest := args[1:]

	fs := flag.NewFlagSet("env "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	envPath := fs.String("env", "", "Path to .env file")
	reveal := fs.Bool("reveal", false, "Reveal secret values in list output")
	if err := fs.Parse(rest); err != nil {
		return 2
	}

	doc, err := Load(*envPath)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "error: %v\n", err)
		return 1
	}

	switch sub {
	case "path":
		_, _ = fmt.Fprintf(stdout, "%s (exists=%v)\n", doc.Path, doc.Exists)
		return 0
	case "init":
		generatedToken := false
		if strings.TrimSpace(doc.Get("CORE_AUTH_TOKEN")) == "" || doc.Get("CORE_AUTH_TOKEN") == "replace-with-strong-random-token" {
			_ = doc.Set("CORE_AUTH_TOKEN", GenerateAuthToken())
			generatedToken = true
		}
		if strings.TrimSpace(doc.Get("CLOUD_MQTT_CORE_KEY")) == "" {
			_ = doc.Set("CLOUD_MQTT_CORE_KEY", GenerateCoreKey())
		}
		if err := doc.Save(); err != nil {
			_, _ = fmt.Fprintf(stderr, "error saving %s: %v\n", doc.Path, err)
			return 1
		}
		_, _ = fmt.Fprintf(stdout, "Initialized %s (mode 0600)\n", doc.Path)
		_, _ = fmt.Fprintf(stdout, "CORE_PORT=%s\n", doc.Get("CORE_PORT"))
		_, _ = fmt.Fprintf(stdout, "CLOUD_MQTT_CORE_KEY=%s\n", doc.Get("CLOUD_MQTT_CORE_KEY"))
		_, _ = fmt.Fprintf(stdout, "CORE_AUTH_TOKEN=%s\n", MaskValue(doc.Get("CORE_AUTH_TOKEN"), !*reveal && !generatedToken))
		return 0
	case "gen-token":
		tok := GenerateAuthToken()
		_ = doc.Set("CORE_AUTH_TOKEN", tok)
		if err := doc.Save(); err != nil {
			_, _ = fmt.Fprintf(stderr, "error saving %s: %v\n", doc.Path, err)
			return 1
		}
		_, _ = fmt.Fprintf(stdout, "Updated CORE_AUTH_TOKEN in %s\n", doc.Path)
		_, _ = fmt.Fprintf(stdout, "CORE_AUTH_TOKEN=%s\n", tok)
		return 0
	case "set":
		rem := fs.Args()
		if len(rem) == 0 {
			_, _ = fmt.Fprintln(stderr, "Usage: ruangkit-core env set [--env .env] KEY=VALUE ...")
			return 2
		}
		for _, pair := range rem {
			eq := strings.IndexByte(pair, '=')
			if eq <= 0 {
				_, _ = fmt.Fprintf(stderr, "invalid pair %q (expected KEY=VALUE)\n", pair)
				return 2
			}
			k := strings.TrimSpace(pair[:eq])
			v := pair[eq+1:]
			if err := doc.Set(k, v); err != nil {
				_, _ = fmt.Fprintf(stderr, "error: %v\n", err)
				return 2
			}
		}
		if err := doc.Save(); err != nil {
			_, _ = fmt.Fprintf(stderr, "error saving %s: %v\n", doc.Path, err)
			return 1
		}
		_, _ = fmt.Fprintf(stdout, "Saved %d variable(s) to %s\n", len(rem), doc.Path)
		return 0
	case "get":
		rem := fs.Args()
		if len(rem) != 1 {
			_, _ = fmt.Fprintln(stderr, "Usage: ruangkit-core env get [--env .env] KEY")
			return 2
		}
		k := strings.TrimSpace(rem[0])
		spec, _ := SpecFor(k)
		val := doc.Get(k)
		if spec.Secret && !*reveal {
			val = MaskValue(val, true)
		}
		_, _ = fmt.Fprintf(stdout, "%s\n", val)
		return 0
	case "list", "show":
		_, _ = fmt.Fprintf(stdout, "# File: %s (exists=%v)\n", doc.Path, doc.Exists)
		cat := ""
		for _, spec := range managedSchema {
			if spec.Category != cat {
				cat = spec.Category
				_, _ = fmt.Fprintf(stdout, "\n[%s]\n", cat)
			}
			val := doc.Get(spec.Key)
			if spec.Secret && !*reveal {
				val = MaskValue(val, true)
			}
			_, _ = fmt.Fprintf(stdout, "  %-24s = %s\n", spec.Key, val)
		}
		if !*reveal {
			_, _ = fmt.Fprintln(stdout, "\n# Tip: run `ruangkit-core env list --reveal` or press [v]/[c] in TUI to read & copy full passwords/tokens.")
		}
		return 0
	case "help", "-h", "--help":
		printEnvUsage(stdout)
		return 0
	default:
		_, _ = fmt.Fprintf(stderr, "unknown env subcommand: %s\n", sub)
		printEnvUsage(stderr)
		return 2
	}
}

func printEnvUsage(w io.Writer) {
	_, _ = fmt.Fprintln(w, "RuangKitCore .env CLI Manager:")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env init [--env .env] [--reveal]      Create .env + generate CORE_AUTH_TOKEN & coreKey")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env list [--env .env] [--reveal]      Show managed env values (secrets masked)")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env set [--env .env] KEY=VAL [...]    Validate and save one or more variables")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env get [--env .env] [--reveal] KEY   Print single key value")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env gen-token [--env .env]            Rotate CORE_AUTH_TOKEN and save")
	_, _ = fmt.Fprintln(w, "  ruangkit-core env path [--env .env]                 Show resolved .env path")
}
