package transport

import "github.com/ruangkit/core/internal/domain"

func coreProblemResp(desc string) map[string]any {
	return map[string]any{
		"description": desc,
		"content": map[string]any{
			"application/problem+json": map[string]any{
				"schema": map[string]any{"$ref": "#/components/schemas/ProblemDetail"},
			},
		},
	}
}

func coreBearerAuth() []map[string]any {
	return []map[string]any{{"bearerAuth": []string{}}}
}

func coreTraceParam() []map[string]any {
	return []map[string]any{{"$ref": "#/components/parameters/TraceparentHeader"}}
}

// BuildOpenAPISpec returns the OpenAPI 3.1.0 contract covering all RuangKitCore REST endpoints
// and Non-REST protocols (Cloud MQTT, Internal Local MQTT, Zigbee2MQTT, Tuya LAN/Cloud, CLI/TUI).
func BuildOpenAPISpec() map[string]any {
	cloudRpcActions := []string{
		"mqtt:publish",
		"mqtt:configure",
		"tuya:dps",
		"tuya:local:connect",
		"tuya:local:disconnect",
		"tuya:local:discover",
		"tuya:cloud:configure",
		"tuya:cloud:sync",
		"tuya:cloud:command",
		"zigbee:permit-join",
		"zigbee:command",
		"state:sync",
	}

	return map[string]any{
		"openapi": "3.1.0",
		"info": map[string]any{
			"title":       "RuangKitCore Headless Edge Gateway API",
			"version":     domain.CoreVersion,
			"summary":     "Local REST Admin API and Dual-Broker / Device Protocol Contracts for RuangKitCore",
			"description": "Complete OpenAPI 3.1.0 documentation for RuangKitCore headless daemon (REST endpoints, Cloud MQTT Broker uplink/downlink, Internal Local MQTT Broker, Zigbee2MQTT bridge, Tuya Local TCP 6668 / UDP 6666-6667, Tuya Cloud OpenAPI v2.0, and CLI/TUI).",
		},
		"servers": []map[string]any{
			{"url": "/", "description": "RuangKitCore Local HTTP Server (CORE_PORT)"},
		},
		"tags": []map[string]any{
			{"name": "System", "description": "Headless service descriptor, health, and OpenAPI spec"},
			{"name": "State & Admin", "description": "Snapshot, SQLite logs, DB inspector, and safe diagnostic console"},
			{"name": "Cloud MQTT", "description": "Broker 1 uplink/downlink connecting RuangKitCore <-> RuangKit Cloud"},
			{"name": "Local MQTT", "description": "Broker 2 internal LAN/Docker MQTT broker (core_net only)"},
			{"name": "Tuya Cloud", "description": "Tuya OpenAPI v2.0 integration"},
			{"name": "Tuya Local", "description": "Direct LAN UDP 6666/6667 discovery & TCP 6668 control"},
			{"name": "Zigbee2MQTT", "description": "Internal Zigbee2MQTT coordinator bridge"},
			{"name": "CLI & TUI", "description": "Headless terminal UI and .env management commands"},
		},
		"components": map[string]any{
			"securitySchemes": map[string]any{
				"bearerAuth": map[string]any{
					"type":         "http",
					"scheme":       "bearer",
					"bearerFormat": "CORE_AUTH_TOKEN",
					"description":  "Constant-time verified Bearer token from CORE_AUTH_TOKEN (RFC 6750).",
				},
			},
			"parameters": map[string]any{
				"TraceparentHeader": map[string]any{
					"name":        "traceparent",
					"in":          "header",
					"required":    false,
					"description": "W3C Trace Context version 00 header. Auto-generated if omitted.",
					"schema":      map[string]any{"type": "string", "pattern": "^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$"},
				},
			},
			"schemas": map[string]any{
				"ProblemDetail": map[string]any{
					"type":     "object",
					"required": []string{"type", "title", "status", "detail"},
					"properties": map[string]any{
						"type":        map[string]any{"type": "string", "format": "uri"},
						"title":       map[string]any{"type": "string"},
						"status":      map[string]any{"type": "integer"},
						"detail":      map[string]any{"type": "string"},
						"instance":    map[string]any{"type": "string"},
						"traceId":     map[string]any{"type": "string"},
						"fieldErrors": map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}},
					},
				},
				"CoreSnapshot": map[string]any{
					"type":     "object",
					"required": []string{"version", "uptimeSec", "mqttStatus", "cloudMqttStatus", "tuyaCloudStatus", "tuyaLocalOnline", "zigbeeOnline"},
					"properties": map[string]any{
						"version":                 map[string]any{"type": "string"},
						"coreKey":                 map[string]any{"type": "string"},
						"coreName":                map[string]any{"type": "string"},
						"uptimeSec":               map[string]any{"type": "integer"},
						"mqttStatus":              map[string]any{"type": "object", "additionalProperties": true},
						"cloudMqttStatus":         map[string]any{"type": "object", "additionalProperties": true},
						"mqttPackets":             map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
						"tuyaCloudStatus":         map[string]any{"type": "object", "additionalProperties": true},
						"tuyaCloudDevices":        map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
						"tuyaLocalOnline":         map[string]any{"type": "integer"},
						"discoveredLan":           map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
						"tuyaDevices":             map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
						"zigbeeOnline":            map[string]any{"type": "boolean"},
						"zigbeePermitJoinSeconds": map[string]any{"type": "integer"},
						"zigbeeDevices":           map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
						"logs":                    map[string]any{"type": "array", "items": map[string]any{"$ref": "#/components/schemas/LogEntry"}},
					},
				},
				"LogEntry": map[string]any{
					"type":     "object",
					"required": []string{"id", "timestamp", "level", "module", "message"},
					"properties": map[string]any{
						"id":          map[string]any{"type": "string"},
						"timestamp":   map[string]any{"type": "string", "format": "date-time"},
						"level":       map[string]any{"type": "string", "enum": []string{"debug", "info", "warn", "error"}},
						"module":      map[string]any{"type": "string", "enum": []string{"tuya-local", "tuya-cloud", "zigbee", "mqtt", "cloud-mqtt", "http", "system"}},
						"message":     map[string]any{"type": "string"},
						"deviceId":    map[string]any{"type": "string"},
						"traceparent": map[string]any{"type": "string"},
					},
				},
				"DbInspection": map[string]any{
					"type":     "object",
					"required": []string{"dbPath", "sizeBytes", "tables", "activeTable", "rows"},
					"properties": map[string]any{
						"dbPath":      map[string]any{"type": "string"},
						"sizeBytes":   map[string]any{"type": "integer"},
						"tables":      map[string]any{"type": "array", "items": map[string]any{"type": "object", "properties": map[string]any{"name": map[string]any{"type": "string"}, "rowCount": map[string]any{"type": "integer"}}}},
						"activeTable": map[string]any{"type": "string"},
						"rows":        map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}},
					},
				},
				"ConsoleResult": map[string]any{
					"type":     "object",
					"required": []string{"command", "output", "exitCode", "timestamp", "traceId"},
					"properties": map[string]any{
						"command":   map[string]any{"type": "string"},
						"output":    map[string]any{"type": "string"},
						"exitCode":  map[string]any{"type": "integer"},
						"timestamp": map[string]any{"type": "string", "format": "date-time"},
						"traceId":   map[string]any{"type": "string"},
					},
				},
				"CloudCommandMessage": map[string]any{
					"type":     "object",
					"required": []string{"requestId", "action", "payload", "traceparent", "sentAtIso"},
					"properties": map[string]any{
						"requestId":   map[string]any{"type": "string"},
						"action":      map[string]any{"type": "string", "enum": cloudRpcActions},
						"payload":     map[string]any{"type": "object", "additionalProperties": true},
						"traceparent": map[string]any{"type": "string"},
						"sentAtIso":   map[string]any{"type": "string", "format": "date-time"},
					},
				},
				"CloudCommandAck": map[string]any{
					"type":     "object",
					"required": []string{"requestId", "coreKey", "action", "ok", "traceId", "timestamp"},
					"properties": map[string]any{
						"requestId": map[string]any{"type": "string"},
						"coreKey":   map[string]any{"type": "string"},
						"action":    map[string]any{"type": "string"},
						"ok":        map[string]any{"type": "boolean"},
						"error":     map[string]any{"type": "string"},
						"traceId":   map[string]any{"type": "string"},
						"timestamp": map[string]any{"type": "string", "format": "date-time"},
					},
				},
				"CloudTelemetryBatch": map[string]any{
					"type":     "object",
					"required": []string{"coreKey", "sentAtIso", "packets"},
					"properties": map[string]any{
						"coreKey":   map[string]any{"type": "string"},
						"sentAtIso": map[string]any{"type": "string", "format": "date-time"},
						"packets": map[string]any{
							"type": "array",
							"items": map[string]any{
								"type":     "object",
								"required": []string{"kind", "receivedAtIso"},
								"properties": map[string]any{
									"kind":          map[string]any{"type": "string", "enum": []string{"mqtt", "zigbee", "tuya_local", "tuya_conn", "log"}},
									"topic":         map[string]any{"type": "string"},
									"payloadText":   map[string]any{"type": "string"},
									"deviceId":      map[string]any{"type": "string"},
									"dps":           map[string]any{"type": "object", "additionalProperties": true},
									"ieeeAddress":   map[string]any{"type": "string"},
									"friendlyName":  map[string]any{"type": "string"},
									"model":         map[string]any{"type": "string"},
									"metrics":       map[string]any{"type": "object", "additionalProperties": true},
									"online":        map[string]any{"type": "boolean"},
									"log":           map[string]any{"$ref": "#/components/schemas/LogEntry"},
									"receivedAtIso": map[string]any{"type": "string", "format": "date-time"},
								},
							},
						},
					},
				},
			},
		},
		"paths": map[string]any{
			"/": map[string]any{
				"get": map[string]any{
					"tags":       []string{"System"},
					"summary":    "Headless JSON service descriptor and endpoint index",
					"parameters": coreTraceParam(),
					"responses": map[string]any{
						"200": map[string]any{
							"description": "Service metadata JSON",
							"content":     map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}},
						},
					},
				},
			},
			"/health": map[string]any{
				"get": map[string]any{
					"tags":       []string{"System"},
					"summary":    "Daemon health, Cloud/Local MQTT status, Tuya & Zigbee summary",
					"parameters": coreTraceParam(),
					"responses": map[string]any{
						"200": map[string]any{
							"description": "Health summary JSON",
							"content":     map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}},
						},
					},
				},
			},
			"/openapi.json": map[string]any{
				"get": map[string]any{
					"tags":       []string{"System"},
					"summary":    "OpenAPI 3.1.0 specification covering Core REST and Non-REST protocols",
					"parameters": coreTraceParam(),
					"responses": map[string]any{
						"200": map[string]any{
							"description": "OpenAPI 3.1.0 JSON document",
							"content":     map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}},
						},
					},
				},
			},
			"/api/v1/state": map[string]any{
				"get": map[string]any{
					"tags":       []string{"State & Admin"},
					"summary":    "Full Core snapshot (Cloud MQTT, Local MQTT, Tuya Cloud/Local, Zigbee, logs)",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"responses": map[string]any{
						"200": map[string]any{"description": "Full Core snapshot", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/CoreSnapshot"}}}},
						"401": coreProblemResp("Missing or invalid Bearer CORE_AUTH_TOKEN"),
					},
				},
			},
			"/api/v1/logs": map[string]any{
				"get": map[string]any{
					"tags":     []string{"State & Admin"},
					"summary":  "Query SQLite core_logs with optional module/level filters",
					"security": coreBearerAuth(),
					"parameters": []map[string]any{
						{"$ref": "#/components/parameters/TraceparentHeader"},
						{"name": "module", "in": "query", "required": false, "schema": map[string]any{"type": "string", "default": "all"}},
						{"name": "level", "in": "query", "required": false, "schema": map[string]any{"type": "string", "default": "all"}},
						{"name": "limit", "in": "query", "required": false, "schema": map[string]any{"type": "integer", "minimum": 1, "maximum": 500, "default": 100}},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Log entries array", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"logs": map[string]any{"type": "array", "items": map[string]any{"$ref": "#/components/schemas/LogEntry"}}}}}}},
						"401": coreProblemResp("Unauthorized"),
					},
				},
			},
			"/api/v1/admin/db": map[string]any{
				"get": map[string]any{
					"tags":     []string{"State & Admin"},
					"summary":  "Inspect sanitized SQLite tables (secrets masked)",
					"security": coreBearerAuth(),
					"parameters": []map[string]any{
						{"$ref": "#/components/parameters/TraceparentHeader"},
						{"name": "table", "in": "query", "required": false, "schema": map[string]any{"type": "string", "default": "core_logs"}},
						{"name": "limit", "in": "query", "required": false, "schema": map[string]any{"type": "integer", "minimum": 1, "maximum": 100, "default": 25}},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Sanitized SQLite table inspection", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/DbInspection"}}}},
						"401": coreProblemResp("Unauthorized"),
						"500": coreProblemResp("Database inspection error (masked)"),
					},
				},
			},
			"/api/v1/admin/console": map[string]any{
				"post": map[string]any{
					"tags":       []string{"State & Admin"},
					"summary":    "Execute allowlisted diagnostic console command (no OS shell)",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"command"},
									"properties": map[string]any{
										"command": map[string]any{"type": "string", "example": "status"},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Console execution result", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"$ref": "#/components/schemas/ConsoleResult"}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/cloud-mqtt/configure": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Cloud MQTT"},
					"summary":    "Configure Cloud MQTT uplink broker (Broker 1) and Core Key",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"brokerUrl"},
									"properties": map[string]any{
										"brokerUrl":  map[string]any{"type": "string", "format": "uri"},
										"username":   map[string]any{"type": "string"},
										"password":   map[string]any{"type": "string", "writeOnly": true},
										"coreKey":    map[string]any{"type": "string", "pattern": "^[a-zA-Z0-9_-]{3,48}$"},
										"coalesceMs": map[string]any{"type": "integer", "minimum": 0, "maximum": 5000, "default": 120},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Cloud MQTT status updated", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/mqtt/configure": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Local MQTT"},
					"summary":    "Configure internal Local MQTT broker (Broker 2)",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"brokerUrl"},
									"properties": map[string]any{
										"brokerUrl": map[string]any{"type": "string", "format": "uri", "example": "mqtt://mosquitto:1883"},
										"username":  map[string]any{"type": "string"},
										"password":  map[string]any{"type": "string", "writeOnly": true},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Local MQTT configured", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/mqtt/publish": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Local MQTT"},
					"summary":    "Publish JSON command to internal Local MQTT broker (QoS 1)",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"topic", "payload"},
									"properties": map[string]any{
										"topic":   map[string]any{"type": "string"},
										"payload": map[string]any{"type": "object", "additionalProperties": true},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Published", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
						"502": coreProblemResp("MQTT publish failed"),
					},
				},
			},
			"/api/v1/tuya/cloud/configure": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Cloud"},
					"summary":    "Configure Tuya Cloud OpenAPI v2.0 credentials and sync devices",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"clientId", "clientSecret"},
									"properties": map[string]any{
										"region":       map[string]any{"type": "string", "enum": []string{"sg", "us", "us-e", "eu", "eu-w", "in", "cn"}},
										"clientId":     map[string]any{"type": "string"},
										"clientSecret": map[string]any{"type": "string", "writeOnly": true},
										"uid":          map[string]any{"type": "string"},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Synced Tuya Cloud devices", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"devices": map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
						"502": coreProblemResp("Tuya Cloud auth/sync failed"),
					},
				},
			},
			"/api/v1/tuya/cloud/sync": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Cloud"},
					"summary":    "Refresh Tuya Cloud device list and cache local keys",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": false,
						"content":  map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{}}}},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Device snapshots", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "additionalProperties": true}}}},
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"502": coreProblemResp("Tuya Cloud sync failed"),
					},
				},
			},
			"/api/v1/tuya/cloud/command": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Cloud"},
					"summary":    "Dispatch Tuya Cloud DP command array to device",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"deviceId", "commands"},
									"properties": map[string]any{
										"deviceId": map[string]any{"type": "string"},
										"commands": map[string]any{
											"type": "array",
											"items": map[string]any{
												"type":     "object",
												"required": []string{"code", "value"},
												"properties": map[string]any{
													"code":  map[string]any{"type": "string"},
													"value": map[string]any{},
												},
											},
										},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Command accepted", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
						"502": coreProblemResp("Tuya Cloud command failed"),
					},
				},
			},
			"/api/v1/tuya/discover": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Local"},
					"summary":    "Listen 9s (3-20s) on LAN UDP 6666/6667 broadcasts to discover Tuya devices",
					"security":   coreBearerAuth(),
					"parameters": []map[string]any{
						{"$ref": "#/components/parameters/TraceparentHeader"},
						{"name": "timeoutSec", "in": "query", "required": false, "schema": map[string]any{"type": "integer", "minimum": 3, "maximum": 20, "default": 9}},
					},
					"requestBody": map[string]any{
						"required": false,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type": "object",
									"properties": map[string]any{
										"timeoutSec": map[string]any{"type": "integer", "minimum": 3, "maximum": 20, "default": 9},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Discovered LAN devices", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"devices": map[string]any{"type": "array", "items": map[string]any{"type": "object", "additionalProperties": true}}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"502": coreProblemResp("Discovery failed"),
					},
				},
			},
			"/api/v1/tuya/connect": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Local"},
					"summary":    "Pair and open persistent TCP 6668 session to Tuya Local device",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"deviceId"},
									"properties": map[string]any{
										"deviceId": map[string]any{"type": "string"},
										"localKey": map[string]any{"type": "string", "minLength": 16, "maxLength": 16, "writeOnly": true},
										"ip":       map[string]any{"type": "string", "format": "ipv4"},
										"version":  map[string]any{"type": "string", "enum": []string{"3.1", "3.3", "3.4", "3.5"}, "default": "3.3"},
										"name":     map[string]any{"type": "string"},
										"dpIndex":  map[string]any{"type": "integer", "minimum": 1},
										"dpCode":   map[string]any{"type": "string"},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Connected and queried initial DPS", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"dps": map[string]any{"type": "object", "additionalProperties": true}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"409": coreProblemResp("Tuya Local device unreachable or TCP 6668 connect failed"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/tuya/dps": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Tuya Local"},
					"summary":    "Write single DP value to connected Tuya Local device over TCP 6668",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"deviceId", "dpIndex", "value"},
									"properties": map[string]any{
										"deviceId": map[string]any{"type": "string"},
										"dpIndex":  map[string]any{"type": "integer", "minimum": 1},
										"value":    map[string]any{},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "DP command written", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"409": coreProblemResp("Tuya Local device offline or DPS write failed"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/tuya/devices/{id}": map[string]any{
				"delete": map[string]any{
					"tags":     []string{"Tuya Local"},
					"summary":  "Disconnect and remove Tuya Local device from SQLite",
					"security": coreBearerAuth(),
					"parameters": []map[string]any{
						{"$ref": "#/components/parameters/TraceparentHeader"},
						{"name": "id", "in": "path", "required": true, "schema": map[string]any{"type": "string"}},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Removed", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"401": coreProblemResp("Unauthorized"),
						"422": coreProblemResp("Device ID required"),
					},
				},
			},
			"/api/v1/zigbee/configure": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Zigbee2MQTT"},
					"summary":    "Configure internal Zigbee2MQTT MQTT broker URL and baseTopic",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"brokerUrl"},
									"properties": map[string]any{
										"brokerUrl": map[string]any{"type": "string", "format": "uri", "example": "mqtt://mosquitto:1883"},
										"username":  map[string]any{"type": "string"},
										"password":  map[string]any{"type": "string", "writeOnly": true},
										"baseTopic": map[string]any{"type": "string", "default": "zigbee2mqtt"},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Zigbee bridge configured", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
					},
				},
			},
			"/api/v1/zigbee/permit-join": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Zigbee2MQTT"},
					"summary":    "Open Zigbee2MQTT pairing window via {baseTopic}/bridge/request/permit_join",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": false,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":       "object",
									"properties": map[string]any{"seconds": map[string]any{"type": "integer", "minimum": 1, "maximum": 254, "default": 60}},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Permit join activated", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}, "seconds": map[string]any{"type": "integer"}}}}}},
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"502": coreProblemResp("Zigbee bridge disconnected"),
					},
				},
			},
			"/api/v1/zigbee/command": map[string]any{
				"post": map[string]any{
					"tags":       []string{"Zigbee2MQTT"},
					"summary":    "Publish command to Zigbee2MQTT device via {baseTopic}/{device}/set",
					"security":   coreBearerAuth(),
					"parameters": coreTraceParam(),
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"device", "payload"},
									"properties": map[string]any{
										"device":  map[string]any{"type": "string"},
										"payload": map[string]any{"type": "object", "additionalProperties": true},
									},
								},
							},
						},
					},
					"responses": map[string]any{
						"200": map[string]any{"description": "Command sent", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}}}},
						"400": coreProblemResp("Invalid JSON"),
						"401": coreProblemResp("Unauthorized"),
						"415": coreProblemResp("Unsupported Media Type"),
						"422": coreProblemResp("Validation failed"),
						"502": coreProblemResp("Zigbee command failed"),
					},
				},
			},
		},
		"webhooks": map[string]any{
			"cloudMqttState": map[string]any{
				"post": map[string]any{
					"tags":    []string{"Cloud MQTT"},
					"summary": "Cloud MQTT Publish + LWT: ruangkit/v1/cores/{coreKey}/state (QoS 1, Retained)",
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{
									"type":     "object",
									"required": []string{"online", "coreKey", "timestamp"},
									"properties": map[string]any{
										"online":    map[string]any{"type": "boolean"},
										"coreKey":   map[string]any{"type": "string"},
										"timestamp": map[string]any{"type": "string", "format": "date-time"},
										"snapshot":  map[string]any{"$ref": "#/components/schemas/CoreSnapshot"},
									},
								},
							},
						},
					},
					"responses": map[string]any{"200": map[string]any{"description": "Delivered to Cloud MQTT Broker"}},
				},
			},
			"cloudMqttTelemetry": map[string]any{
				"post": map[string]any{
					"tags":    []string{"Cloud MQTT"},
					"summary": "Cloud MQTT Publish: ruangkit/v1/cores/{coreKey}/telemetry (QoS 0, Coalesced Batch)",
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{"$ref": "#/components/schemas/CloudTelemetryBatch"},
							},
						},
					},
					"responses": map[string]any{"200": map[string]any{"description": "Coalesced telemetry batch uploaded"}},
				},
			},
			"cloudMqttCommand": map[string]any{
				"post": map[string]any{
					"tags":    []string{"Cloud MQTT"},
					"summary": "Cloud MQTT Subscribe: ruangkit/v1/cores/{coreKey}/cmd (QoS 1 Downlink RPC)",
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{"$ref": "#/components/schemas/CloudCommandMessage"},
							},
						},
					},
					"responses": map[string]any{"200": map[string]any{"description": "Executed by CoreService.handleCloudCommand"}},
				},
			},
			"cloudMqttAck": map[string]any{
				"post": map[string]any{
					"tags":    []string{"Cloud MQTT"},
					"summary": "Cloud MQTT Publish: ruangkit/v1/cores/{coreKey}/ack (QoS 1)",
					"requestBody": map[string]any{
						"required": true,
						"content": map[string]any{
							"application/json": map[string]any{
								"schema": map[string]any{"$ref": "#/components/schemas/CloudCommandAck"},
							},
						},
					},
					"responses": map[string]any{"200": map[string]any{"description": "Command ack delivered to RuangKit Cloud"}},
				},
			},
		},
		"x-non-rest-channels": map[string]any{
			"cloudMqtt": map[string]any{
				"brokerEnv":   "CLOUD_MQTT_URL",
				"coalesceEnv": "CLOUD_MQTT_COALESCE_MS",
				"topics": map[string]any{
					"state":     "ruangkit/v1/cores/{coreKey}/state",
					"telemetry": "ruangkit/v1/cores/{coreKey}/telemetry",
					"cmd":       "ruangkit/v1/cores/{coreKey}/cmd",
					"ack":       "ruangkit/v1/cores/{coreKey}/ack",
				},
				"downlinkRpcActions": cloudRpcActions,
			},
			"localMqtt": map[string]any{
				"brokerEnv":     "LOCAL_MQTT_URL",
				"subscribe":     "# (ignores $SYS/* and */set)",
				"publishFormat": "{gateway}/{device}/set",
			},
			"zigbee2mqtt": map[string]any{
				"brokerEnv":    "ZIGBEE_MQTT_URL",
				"baseTopicEnv": "ZIGBEE_BASE_TOPIC",
				"topics": []string{
					"{baseTopic}/bridge/devices",
					"{baseTopic}/bridge/logging",
					"{baseTopic}/bridge/request/permit_join",
					"{baseTopic}/{friendlyName}",
					"{baseTopic}/{friendlyName}/set",
				},
			},
			"tuyaLocal": map[string]any{
				"discoveryUdpPorts": []int{6666, 6667},
				"controlTcpPort":    6668,
				"protocolVersions":  []string{"3.1", "3.3", "3.4", "3.5"},
				"framing":           "55AA encrypted DPS packets",
			},
			"tuyaCloudUpstream": map[string]any{
				"auth":      "HMAC-SHA256 OpenAPI v2.0",
				"regions":   []string{"sg", "us", "us-e", "eu", "eu-w", "in", "cn"},
				"endpoints": []string{"GET /v1.0/token?grant_type=1", "GET /v1.0/iot-01/associated-users/devices?size=20", "GET /v1.0/users/{uid}/devices", "GET /v2.0/cloud/thing/device?page_size=20", "POST /v1.0/iot-03/devices/{deviceId}/commands"},
			},
			"cliAndTui": map[string]any{
				"commands": []string{
					"ruangkit-core serve",
					"ruangkit-core tui [--env .env] [--url http://127.0.0.1:8080] [--token ...]",
					"ruangkit-core setup [--service] [--mosquitto] [--zigbee2mqtt]",
					"ruangkit-core service install|start|stop|restart|status|uninstall",
					"ruangkit-core addon list|install|start|stop|restart|update|uninstall <mosquitto|zigbee2mqtt|cloudflared>",
					"ruangkit-core update [--check] [--url https://your-cloud]",
					"ruangkit-core env init|list|set|get|gen-token|path",
				},
				"consoleAllowlist": []string{
					"help",
					"status",
					"logs [mod] [lvl] [n]",
					"db tables",
					"db read <table> [n]",
					"mqtt status",
					"cloud-mqtt status",
					"tuya scan",
					"tuya list",
					"tuya cloud",
					"z2m list",
					"z2m permit [sec]",
				},
			},
		},
	}
}
