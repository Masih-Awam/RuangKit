import { WS_CLIENT_ACTIONS, type WsClientAction } from '../../src/domain/standards.ts';
import {
  ACCOUNT_ROLES,
  CORE_TRANSPORT_MODES,
  DEVICE_CATEGORIES,
  INTEGRATION_PROTOCOLS,
  SCENE_ICONS,
  SECURITY_MODES,
  TUYA_LOCAL_VERSIONS,
  TUYA_MODES,
  TUYA_REGIONS,
  WIDGET_ACCENTS,
  WIDGET_TYPES,
  WORKSPACE_MEMBER_ROLES,
} from '../../src/types/iot.ts';
import { CLOUD_TELEMETRY_KINDS } from '../domain/ports.ts';

export const CLOUD_REST_ENDPOINTS = [
  'GET /.well-known/jwks.json',
  'GET /api/auth/jwks.json',
  'GET /api/health',
  'GET /api/openapi.json',
  'POST /api/auth/register',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/refresh',
  'GET /api/auth/me',
  'GET /api/admin/traces/{traceId}',
  'GET /api/cores/{coreId}/db',
  'POST /api/cores/{coreId}/console',
  'GET /api/installer/core/manifest',
  'GET /api/installer/core/install.sh',
  'GET /api/installer/core/install.ps1',
  'GET /api/installer/core/bundle',
  'GET /api/installer/core/binary/{asset}',
  'GET /api/installer/core/package/{packageId}',
] as const;

export const CLOUD_MQTT_CORE_RPC_ACTIONS = [
  'mqtt:publish',
  'tuya:dps',
  'tuya:local:connect',
  'tuya:local:disconnect',
  'tuya:local:discover',
  'tuya:cloud:configure',
  'tuya:cloud:sync',
  'tuya:cloud:command',
  'zigbee:permit-join',
  'zigbee:command',
  'state:sync',
] as const;

const WS_ACTION_DESCRIPTIONS: Record<
  WsClientAction,
  { summary: string; dataSchema: Record<string, unknown> }
> = {
  'home:select': {
    summary: 'Switch active Home workspace',
    dataSchema: { type: 'object', required: ['homeId'], properties: { homeId: { type: 'string' } } },
  },
  'core:select': {
    summary: 'Switch active RuangKitCore edge node',
    dataSchema: { type: 'object', required: ['coreId'], properties: { coreId: { type: 'string' } } },
  },
  'core:add': {
    summary:
      'Register a RuangKitCore node (Direct Domain URL for device management/config + Core Key for Cloud MQTTS telemetry)',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 2 },
        transportMode: { type: 'string', enum: [...CORE_TRANSPORT_MODES] },
        coreKey: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,48}$' },
        url: { type: 'string', format: 'uri' },
        token: { type: 'string', writeOnly: true },
      },
    },
  },
  'core:remove': {
    summary: 'Unregister a RuangKitCore node and its scoped devices',
    dataSchema: { type: 'object', required: ['coreId'], properties: { coreId: { type: 'string' } } },
  },
  'core:configure': {
    summary:
      'Update RuangKitCore Direct Domain URL/Token (device management) and Cloud MQTTS Core Key (telemetry stream)',
    dataSchema: {
      type: 'object',
      properties: {
        coreId: { type: 'string' },
        name: { type: 'string' },
        transportMode: { type: 'string', enum: [...CORE_TRANSPORT_MODES] },
        coreKey: { type: 'string' },
        url: { type: 'string', format: 'uri' },
        token: { type: 'string', writeOnly: true },
      },
    },
  },
  'core:sync': {
    summary: 'Request immediate state snapshot sync from RuangKitCore',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' } } },
  },
  'core:logs:clear': {
    summary: 'Clear cached Core logs in RuangKit Cloud',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' } } },
  },
  'device:toggle': {
    summary: 'Toggle boolean power state on MQTT, Zigbee2MQTT, Tuya Local, or Tuya Cloud device',
    dataSchema: {
      type: 'object',
      required: ['deviceId'],
      properties: { deviceId: { type: 'string' }, source: { type: 'string' } },
    },
  },
  'device:level': {
    summary: 'Set dimmer brightness or percentage level (0-100)',
    dataSchema: {
      type: 'object',
      required: ['deviceId', 'level'],
      properties: { deviceId: { type: 'string' }, level: { type: 'number', minimum: 0, maximum: 100 } },
    },
  },
  'device:favorite': {
    summary: 'Toggle device favorite badge',
    dataSchema: { type: 'object', required: ['deviceId'], properties: { deviceId: { type: 'string' } } },
  },
  'device:delete': {
    summary: 'Delete device and disconnect Tuya Local session if active',
    dataSchema: { type: 'object', required: ['deviceId'], properties: { deviceId: { type: 'string' } } },
  },
  'device:provision': {
    summary: 'Provision a new managed MQTT or Edge device',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        coreId: { type: 'string' },
        name: { type: 'string', minLength: 2 },
        roomId: { type: 'string' },
        category: { type: 'string', enum: [...DEVICE_CATEGORIES] },
        protocol: { type: 'string', enum: [...INTEGRATION_PROTOCOLS] },
        mqttTopic: { type: 'string' },
        commandTopic: { type: 'string' },
        wattage: { type: 'number', minimum: 0 },
      },
    },
  },
  'group:toggle': {
    summary: 'Toggle all devices inside a group',
    dataSchema: { type: 'object', required: ['groupId'], properties: { groupId: { type: 'string' } } },
  },
  'group:add': {
    summary: 'Create a device group',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        roomId: { type: 'string' },
        deviceIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  'group:delete': {
    summary: 'Delete a device group',
    dataSchema: { type: 'object', required: ['groupId'], properties: { groupId: { type: 'string' } } },
  },
  'thermostat:set': {
    summary: 'Adjust workspace target temperature (16-30 C)',
    dataSchema: {
      type: 'object',
      required: ['deltaOrValue'],
      properties: { deltaOrValue: { type: 'number' }, isAbsolute: { type: 'boolean' } },
    },
  },
  'thermostat:toggle': {
    summary: 'Toggle thermostat power',
    dataSchema: { type: 'object', properties: {} },
  },
  'security:set': {
    summary: 'Set security alarm mode',
    dataSchema: {
      type: 'object',
      required: ['mode'],
      properties: { mode: { type: 'string', enum: [...SECURITY_MODES] } },
    },
  },
  'mcu:pin:set': {
    summary: 'Write value to a microcontroller Virtual Pin via Core MQTT',
    dataSchema: {
      type: 'object',
      required: ['mcuId', 'pinName', 'value'],
      properties: {
        mcuId: { type: 'string' },
        pinName: { type: 'string' },
        value: { type: ['number', 'boolean', 'string'] },
      },
    },
  },
  'widget:add': {
    summary: 'Add dashboard telemetry widget',
    dataSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        type: { type: 'string', enum: [...WIDGET_TYPES] },
        mcuId: { type: 'string' },
        virtualPin: { type: 'string' },
        roomId: { type: 'string' },
        accent: { type: 'string', enum: [...WIDGET_ACCENTS] },
        unit: { type: 'string' },
        min: { type: 'number' },
        max: { type: 'number' },
      },
    },
  },
  'widget:delete': {
    summary: 'Delete dashboard widget',
    dataSchema: { type: 'object', required: ['widgetId'], properties: { widgetId: { type: 'string' } } },
  },
  'scene:run': {
    summary: 'Execute a multi-device scene',
    dataSchema: { type: 'object', required: ['sceneId'], properties: { sceneId: { type: 'string' } } },
  },
  'scene:add': {
    summary: 'Create a reusable multi-device scene',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        accent: { type: 'string', enum: [...WIDGET_ACCENTS] },
        icon: { type: 'string', enum: [...SCENE_ICONS] },
        actions: { type: 'array' },
      },
    },
  },
  'scene:delete': {
    summary: 'Delete a saved scene',
    dataSchema: { type: 'object', required: ['sceneId'], properties: { sceneId: { type: 'string' } } },
  },
  'automation:toggle': {
    summary: 'Enable or disable an automation rule',
    dataSchema: { type: 'object', required: ['ruleId'], properties: { ruleId: { type: 'string' } } },
  },
  'automation:test': {
    summary: 'Run an automation rule immediately',
    dataSchema: { type: 'object', required: ['ruleId'], properties: { ruleId: { type: 'string' } } },
  },
  'automation:add': {
    summary: 'Create an automation rule',
    dataSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
  },
  'automation:delete': {
    summary: 'Delete an automation rule',
    dataSchema: { type: 'object', required: ['ruleId'], properties: { ruleId: { type: 'string' } } },
  },
  'room:add': {
    summary: 'Create a room in active Home',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' }, floor: { type: 'string' } },
    },
  },
  'room:delete': {
    summary: 'Delete a room and reassign devices',
    dataSchema: { type: 'object', required: ['roomId'], properties: { roomId: { type: 'string' } } },
  },
  'member:add': {
    summary: 'Add household member',
    dataSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        email: { type: 'string', format: 'email' },
        role: { type: 'string', enum: [...WORKSPACE_MEMBER_ROLES] },
      },
    },
  },
  'member:delete': {
    summary: 'Remove household member',
    dataSchema: { type: 'object', required: ['memberId'], properties: { memberId: { type: 'string' } } },
  },
  'profile:update': {
    summary: 'Update user profile preferences',
    dataSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 2 },
        email: { type: 'string', format: 'email' },
        mqttBrokerHost: { type: 'string' },
        twoFactorEnabled: { type: 'boolean' },
      },
    },
  },
  'notifications:read-all': {
    summary: 'Mark all notifications as read',
    dataSchema: { type: 'object', properties: {} },
  },
  'mqtt:publish': {
    summary: 'Publish JSON payload to Core internal Local MQTT broker',
    dataSchema: {
      type: 'object',
      required: ['topic', 'payload'],
      properties: {
        coreId: { type: 'string' },
        topic: { type: 'string' },
        payload: { type: 'object', additionalProperties: true },
      },
    },
  },
  'cloud-mqtt:configure': {
    summary: 'Configure RuangKit Cloud external MQTT broker (Broker 1) and sync connected Cores',
    dataSchema: {
      type: 'object',
      required: ['brokerUrl'],
      properties: {
        brokerUrl: { type: 'string', format: 'uri' },
        username: { type: 'string' },
        password: { type: 'string', writeOnly: true },
        clientGroup: { type: 'string', pattern: '^[a-zA-Z0-9_-]{2,32}$' },
        useSharedSub: { type: 'boolean', default: true },
        coalesceMs: { type: 'integer', minimum: 0, maximum: 5000, default: 120 },
      },
    },
  },
  'cloud-mqtt:sync': {
    summary: 'Publish state:sync command to one or all Core nodes over Cloud MQTT',
    dataSchema: { type: 'object', properties: { coreKey: { type: 'string' } } },
  },
  'zigbee:permit-join': {
    summary: 'Open Zigbee2MQTT permit_join pairing window for 60s',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' } } },
  },
  'tuya:cloud:configure': {
    summary: 'Configure Tuya Cloud OpenAPI credentials on RuangKitCore',
    dataSchema: {
      type: 'object',
      required: ['clientId', 'clientSecret'],
      properties: {
        coreId: { type: 'string' },
        region: { type: 'string', enum: [...TUYA_REGIONS] },
        clientId: { type: 'string' },
        clientSecret: { type: 'string', writeOnly: true },
        uid: { type: 'string' },
      },
    },
  },
  'tuya:cloud:sync': {
    summary: 'Sync Tuya Cloud device roster into RuangKitCore',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' } } },
  },
  'tuya:local:connect': {
    summary: 'Connect Tuya device directly over LAN TCP 6668',
    dataSchema: {
      type: 'object',
      required: ['deviceId'],
      properties: {
        coreId: { type: 'string' },
        deviceId: { type: 'string' },
        localKey: { type: 'string', writeOnly: true },
        ip: { type: 'string', format: 'ipv4' },
        version: { type: 'string', enum: [...TUYA_LOCAL_VERSIONS] },
        dpIndex: { type: 'integer', minimum: 1 },
        dpCode: { type: 'string' },
        name: { type: 'string' },
        roomId: { type: 'string' },
      },
    },
  },
  'tuya:local:discover': {
    summary: 'Scan LAN UDP 6666/6667 broadcasts for Tuya devices',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' } } },
  },
  'tuya:mode:switch': {
    summary: 'Switch Tuya device control path between local TCP 6668 and Tuya Cloud',
    dataSchema: {
      type: 'object',
      required: ['deviceId', 'mode'],
      properties: {
        deviceId: { type: 'string' },
        mode: { type: 'string', enum: [...TUYA_MODES] },
        localKey: { type: 'string', writeOnly: true },
      },
    },
  },
  'workspace:reset': {
    summary: 'Reset active user workspace state while retaining registered Core nodes',
    dataSchema: { type: 'object', properties: {} },
  },
};

function problemResponse(description: string) {
  return {
    description,
    content: {
      'application/problem+json': {
        schema: { $ref: '#/components/schemas/ProblemDetail' },
      },
    },
  };
}

export function buildCloudOpenApiSpec() {
  const wsActionsCatalog: Record<string, unknown> = {};
  for (const action of WS_CLIENT_ACTIONS) {
    wsActionsCatalog[action] = WS_ACTION_DESCRIPTIONS[action];
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'RuangKit Cloud Gateway API',
      version: '1.2.0',
      summary: 'REST, RFC 6455 WebSocket, and Dual-Broker Cloud MQTT contracts for RuangKit Cloud',
      description:
        'Complete integration contract for RuangKit Cloud: REST endpoints (/api/*), authenticated browser WebSocket gateway (/ws), and Cloud MQTT Broker topics connecting RuangKit Cloud to RuangKitCore edge nodes.',
    },
    servers: [
      {
        url: '/',
        description: 'RuangKit Cloud Gateway',
      },
    ],
    tags: [
      { name: 'System', description: 'Health and OpenAPI discovery' },
      { name: 'Auth', description: 'Bearer session lifecycle (RFC 6750)' },
      { name: 'Admin', description: 'W3C Trace Error lookup and Remote Core DB/Console proxies' },
      { name: 'Installer', description: 'Zero-Docker cross-platform RuangKitCore installer, bundles, and self-update manifest' },
      { name: 'WebSocket', description: 'RFC 6455 Realtime Gateway (/ws)' },
      { name: 'Cloud MQTT', description: 'Broker 1 Dual-Broker MQTT 5.0 $share uplink & downlink' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'ES256 access JWT (15 minute lifetime) returned by login/register/refresh and verifiable via GET /.well-known/jwks.json. Login and registration also set an opaque rotating HttpOnly refresh cookie.',
        },
      },
      parameters: {
        TraceparentHeader: {
          name: 'traceparent',
          in: 'header',
          required: false,
          description: 'W3C Trace Context header (version 00). Auto-generated if omitted.',
          schema: {
            type: 'string',
            pattern: '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$',
          },
        },
      },
      schemas: {
        ProblemDetail: {
          type: 'object',
          required: ['type', 'title', 'status', 'detail'],
          properties: {
            type: { type: 'string', format: 'uri' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            instance: { type: 'string' },
            traceId: { type: 'string' },
            fieldErrors: {
              type: 'object',
              additionalProperties: { type: 'string' },
            },
          },
        },
        AuthUser: {
          type: 'object',
          required: ['id', 'name', 'email', 'role'],
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            email: { type: 'string', format: 'email' },
            role: { type: 'string', enum: [...ACCOUNT_ROLES] },
          },
        },
        AuthResponse: {
          type: 'object',
          required: ['token', 'tokenType', 'expiresIn', 'jwksUri', 'user', 'state'],
          properties: {
            token: { type: 'string', description: 'ES256 signed JWT (RFC 7519)' },
            tokenType: { type: 'string', enum: ['Bearer'] },
            expiresIn: { type: 'integer' },
            jwksUri: { type: 'string', example: '/.well-known/jwks.json' },
            user: { $ref: '#/components/schemas/AuthUser' },
            state: { type: 'object', additionalProperties: true },
          },
        },
        JwksPublicKey: {
          type: 'object',
          required: ['kty', 'crv', 'x', 'y', 'kid', 'use', 'alg'],
          properties: {
            kty: { type: 'string', enum: ['EC'] },
            crv: { type: 'string', enum: ['P-256'] },
            x: { type: 'string' },
            y: { type: 'string' },
            kid: { type: 'string' },
            use: { type: 'string', enum: ['sig'] },
            alg: { type: 'string', enum: ['ES256'] },
          },
        },
        JwksDocument: {
          type: 'object',
          required: ['keys'],
          properties: {
            keys: { type: 'array', items: { $ref: '#/components/schemas/JwksPublicKey' } },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['status', 'service', 'timestamp', 'openapi', 'jwksUri', 'cloudMqtt', 'coreCount', 'cores'],
          properties: {
            status: { type: 'string', enum: ['ok'] },
            service: { type: 'string', enum: ['ruangkit-gateway'] },
            timestamp: { type: 'string', format: 'date-time' },
            openapi: { type: 'string' },
            jwksUri: { type: 'string' },
            cloudMqtt: {
              type: 'object',
              properties: {
                status: { type: 'string' },
                clientGroup: { type: 'string' },
                useSharedSub: { type: 'boolean' },
                connectedCores: { type: 'integer' },
              },
            },
            coreCount: { type: 'integer' },
            cores: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        CoreDbInspection: {
          type: 'object',
          required: ['dbPath', 'sizeBytes', 'tables', 'activeTable', 'rows'],
          properties: {
            dbPath: { type: 'string' },
            sizeBytes: { type: 'integer' },
            tables: {
              type: 'array',
              items: {
                type: 'object',
                required: ['name', 'rowCount'],
                properties: {
                  name: { type: 'string' },
                  rowCount: { type: 'integer' },
                },
              },
            },
            activeTable: { type: 'string' },
            rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        CoreConsoleResult: {
          type: 'object',
          required: ['command', 'output', 'exitCode', 'timestamp', 'traceId'],
          properties: {
            command: { type: 'string' },
            output: { type: 'string' },
            exitCode: { type: 'integer' },
            timestamp: { type: 'string', format: 'date-time' },
            traceId: { type: 'string' },
          },
        },
        WsClientFrame: {
          type: 'object',
          required: ['id', 'type', 'traceparent'],
          properties: {
            id: { type: 'string' },
            type: { type: 'string', enum: ['auth', 'ping', 'state:sync', 'command'] },
            traceparent: { type: 'string' },
            payload: {
              type: 'object',
              properties: {
                token: { type: 'string', writeOnly: true },
                action: { type: 'string', enum: [...WS_CLIENT_ACTIONS] },
                data: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
        WsServerFrame: {
          type: 'object',
          required: ['type', 'timestamp', 'traceparent', 'payload'],
          properties: {
            type: {
              type: 'string',
              enum: ['auth:ok', 'pong', 'state:snapshot', 'telemetry:delta', 'command:ok', 'problem'],
            },
            timestamp: { type: 'string', format: 'date-time' },
            traceparent: { type: 'string' },
            replyTo: { type: 'string' },
            payload: { type: 'object', additionalProperties: true },
          },
        },
        CloudCoreStateEnvelope: {
          type: 'object',
          required: ['online', 'coreKey', 'timestamp'],
          properties: {
            online: { type: 'boolean' },
            coreKey: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,48}$' },
            timestamp: { type: 'string', format: 'date-time' },
            snapshot: { type: 'object', additionalProperties: true },
          },
        },
        CloudTelemetryBatchEnvelope: {
          type: 'object',
          required: ['coreKey', 'sentAtIso', 'packets'],
          properties: {
            coreKey: { type: 'string' },
            sentAtIso: { type: 'string', format: 'date-time' },
            packets: {
              type: 'array',
              items: {
                type: 'object',
                required: ['kind', 'receivedAtIso'],
                properties: {
                  kind: { type: 'string', enum: [...CLOUD_TELEMETRY_KINDS] },
                  topic: { type: 'string' },
                  payloadText: { type: 'string' },
                  deviceId: { type: 'string' },
                  dps: { type: 'object', additionalProperties: true },
                  ieeeAddress: { type: 'string' },
                  friendlyName: { type: 'string' },
                  model: { type: 'string' },
                  metrics: { type: 'object', additionalProperties: true },
                  online: { type: 'boolean' },
                  log: { type: 'object', additionalProperties: true },
                  receivedAtIso: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        CloudCommandEnvelope: {
          type: 'object',
          required: ['requestId', 'action', 'payload', 'traceparent', 'sentAtIso'],
          properties: {
            requestId: { type: 'string' },
            action: { type: 'string', enum: [...CLOUD_MQTT_CORE_RPC_ACTIONS] },
            payload: { type: 'object', additionalProperties: true },
            traceparent: { type: 'string' },
            sentAtIso: { type: 'string', format: 'date-time' },
          },
        },
        CloudCommandAckEnvelope: {
          type: 'object',
          required: ['requestId', 'coreKey', 'action', 'ok', 'traceId', 'timestamp'],
          properties: {
            requestId: { type: 'string' },
            coreKey: { type: 'string' },
            action: { type: 'string' },
            ok: { type: 'boolean' },
            error: { type: 'string' },
            traceId: { type: 'string' },
            timestamp: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    paths: {
      '/.well-known/jwks.json': {
        get: {
          tags: ['Auth'],
          summary: 'RFC 7517 JSON Web Key Set (public ES256 keys for JWT verification)',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'JWKS public keys document',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/JwksDocument' } },
              },
            },
          },
        },
      },
      '/api/auth/jwks.json': {
        get: {
          tags: ['Auth'],
          summary: 'API alias for RFC 7517 JSON Web Key Set',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'JWKS public keys document',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/JwksDocument' } },
              },
            },
          },
        },
      },
      '/api/health': {
        get: {
          tags: ['System'],
          summary: 'Gateway health, Cloud MQTT bridge status, and connected Cores summary',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'Healthy gateway response',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/HealthResponse' } },
              },
            },
          },
        },
      },
      '/api/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'OpenAPI 3.1.0 specification covering REST, WebSocket, and Cloud MQTT contracts',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'OpenAPI 3.1.0 JSON document',
              content: {
                'application/json': { schema: { type: 'object', additionalProperties: true } },
              },
            },
          },
        },
      },
      '/api/auth/register': {
        post: {
          tags: ['Auth'],
          summary: 'Register a new user account and initialize SQLite workspace',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'email', 'password'],
                  properties: {
                    name: { type: 'string', minLength: 2 },
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string', minLength: 6, writeOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '201': {
              description: 'Account created with Bearer session token',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } },
              },
            },
            '400': problemResponse('Malformed JSON (RFC 8259)'),
            '409': problemResponse('Email already registered'),
            '415': problemResponse('Unsupported Media Type (requires application/json)'),
            '422': problemResponse('Validation failed with fieldErrors'),
            '500': problemResponse('Masked internal server error'),
          },
        },
      },
      '/api/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Authenticate user credentials and issue Bearer session token',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'password'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string', writeOnly: true },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Authenticated with Bearer session token',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } },
              },
            },
            '400': problemResponse('Malformed JSON'),
            '401': problemResponse('Invalid email or password'),
            '415': problemResponse('Unsupported Media Type'),
            '422': problemResponse('Validation failed'),
          },
        },
      },
      '/api/auth/logout': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke active Bearer session token',
          security: [{ bearerAuth: [] }],
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'Session revoked',
              content: {
                'application/json': {
                  schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
                },
              },
            },
          },
        },
      },
      '/api/auth/refresh': {
        post: {
          tags: ['Auth'],
          summary: 'Rotate the HttpOnly refresh cookie and issue a short-lived access JWT',
          description: 'Same-origin POST. The refresh cookie is never returned in JSON; reused tokens revoke the refresh family and active access sessions.',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': { description: 'Rotated refresh cookie and new Bearer access token', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } } } },
            '401': problemResponse('Missing, expired, revoked, or reused refresh cookie'),
            '403': problemResponse('Cross-origin request rejected'),
          },
        },
      },
      '/api/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'Return current authenticated user profile',
          security: [{ bearerAuth: [] }],
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'Authenticated user',
              content: {
                'application/json': {
                  schema: { type: 'object', required: ['user'], properties: { user: { $ref: '#/components/schemas/AuthUser' } } },
                },
              },
            },
            '401': problemResponse('Unauthorized Bearer token'),
          },
        },
      },
      '/api/admin/traces/{traceId}': {
        get: {
          tags: ['Admin'],
          summary: 'Look up original 5xx internal error detail by W3C Trace ID (Administrator only)',
          security: [{ bearerAuth: [] }],
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'traceId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Trace record found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['trace'],
                    properties: { trace: { type: 'object', additionalProperties: true } },
                  },
                },
              },
            },
            '401': problemResponse('Unauthorized'),
            '403': problemResponse('Administrator role required'),
            '404': problemResponse('Trace ID not found'),
          },
        },
      },
      '/api/cores/{coreId}/db': {
        get: {
          tags: ['Admin'],
          summary: 'Inspect sanitized SQLite tables on a RuangKitCore node (requires Direct HTTP URL)',
          security: [{ bearerAuth: [] }],
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'coreId', in: 'path', required: true, schema: { type: 'string' } },
            {
              name: 'table',
              in: 'query',
              required: false,
              schema: {
                type: 'string',
                default: 'core_logs',
                enum: [
                  'core_logs',
                  'mqtt_config',
                  'cloud_mqtt_config',
                  'tuya_cloud_config',
                  'tuya_cloud_devices',
                  'tuya_local_devices',
                  'zigbee_config',
                  'zigbee_devices',
                ],
              },
            },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
          ],
          responses: {
            '200': {
              description: 'Sanitized Core SQLite rows',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/CoreDbInspection' } },
              },
            },
            '400': problemResponse('Core lacks Direct HTTP URL'),
            '401': problemResponse('Unauthorized'),
            '404': problemResponse('Core node not found'),
            '502': problemResponse('Upstream Core error (masked)'),
          },
        },
      },
      '/api/cores/{coreId}/console': {
        post: {
          tags: ['Admin'],
          summary: 'Run allowlisted diagnostic console command on a RuangKitCore node',
          security: [{ bearerAuth: [] }],
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'coreId', in: 'path', required: true, schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['command'],
                  properties: {
                    command: { type: 'string', example: 'status' },
                  },
                },
              },
            },
          },
          responses: {
            '200': {
              description: 'Safe Core diagnostic output',
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/CoreConsoleResult' } },
              },
            },
            '400': problemResponse('Malformed JSON or Core HTTP unavailable'),
            '401': problemResponse('Unauthorized'),
            '404': problemResponse('Core node not found'),
            '415': problemResponse('Unsupported Media Type'),
            '422': problemResponse('Validation error'),
            '502': problemResponse('Upstream Core error (masked)'),
          },
        },
      },
      '/api/installer/core/manifest': {
        get: {
          tags: ['Installer'],
          summary: 'Return latest RuangKitCore version, install commands, bundle links, and prebuilt binary SHA-256 manifest',
          parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
          responses: {
            '200': {
              description: 'Installer manifest JSON',
              content: {
                'application/json': { schema: { type: 'object', additionalProperties: true } },
              },
            },
          },
        },
      },
      '/api/installer/core/install.sh': {
        get: {
          tags: ['Installer'],
          summary: 'Download zero-Docker POSIX shell installer for Linux and macOS (amd64/arm64)',
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'download', in: 'query', required: false, schema: { type: 'string', enum: ['1'] } },
          ],
          responses: {
            '200': {
              description: 'Executable POSIX installer script',
              content: {
                'text/x-shellscript': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      '/api/installer/core/install.ps1': {
        get: {
          tags: ['Installer'],
          summary: 'Download zero-Docker PowerShell installer for Windows (amd64/arm64)',
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'download', in: 'query', required: false, schema: { type: 'string', enum: ['1'] } },
          ],
          responses: {
            '200': {
              description: 'PowerShell installer script',
              content: {
                'text/plain': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      '/api/installer/core/bundle': {
        get: {
          tags: ['Installer'],
          summary: 'Download sanitized RuangKitCore source bundle (.tar.gz or .zip) without secrets or DB files',
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            { name: 'format', in: 'query', required: false, schema: { type: 'string', enum: ['tar.gz', 'zip'], default: 'tar.gz' } },
          ],
          responses: {
            '200': {
              description: 'Compressed archive stream',
              content: {
                'application/gzip': { schema: { type: 'string', format: 'binary' } },
                'application/zip': { schema: { type: 'string', format: 'binary' } },
              },
            },
          },
        },
      },
      '/api/installer/core/binary/{asset}': {
        get: {
          tags: ['Installer'],
          summary: 'Download prebuilt zero-CGO RuangKitCore binary for a supported OS/Arch target',
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            {
              name: 'asset',
              in: 'path',
              required: true,
              schema: {
                type: 'string',
                enum: [
                  'ruangkit-core-linux-amd64',
                  'ruangkit-core-linux-arm64',
                  'ruangkit-core-darwin-arm64',
                  'ruangkit-core-darwin-amd64',
                  'ruangkit-core-windows-amd64.exe',
                  'ruangkit-core-windows-arm64.exe',
                ],
              },
            },
          ],
          responses: {
            '200': {
              description: 'Static binary stream',
              content: {
                'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
              },
            },
            '404': problemResponse('Prebuilt binary not hosted for this platform'),
          },
        },
      },
      '/api/installer/core/package/{packageId}': {
        get: {
          tags: ['Installer'],
          summary: 'Download native clickable installer (.exe Setup for Windows, .app bundle for macOS, .deb or Setup binary for Linux)',
          parameters: [
            { $ref: '#/components/parameters/TraceparentHeader' },
            {
              name: 'packageId',
              in: 'path',
              required: true,
              schema: {
                type: 'string',
                enum: [
                  'windows-amd64-exe',
                  'windows-arm64-exe',
                  'macos-arm64-app',
                  'macos-amd64-app',
                  'linux-amd64-deb',
                  'linux-arm64-deb',
                  'linux-amd64-setup',
                  'linux-arm64-setup',
                ],
              },
            },
          ],
          responses: {
            '200': {
              description: 'Clickable native installer file',
              content: {
                'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
              },
            },
            '404': problemResponse('Installer package not found'),
          },
        },
      },
      '/ws': {
        get: {
          tags: ['WebSocket'],
          summary: 'RFC 6455 WebSocket upgrade endpoint (Bearer auth via first client frame within 5s)',
          description:
            'Upgrades HTTP/1.1 connection to bidirectional JSON WebSocket. Send {type:"auth", payload:{token}} within 5 seconds, keep alive with ping/pong every 25s, and dispatch any action from x-ws-actions.',
          responses: {
            '101': {
              description: 'Switching Protocols to WebSocket',
            },
            '401': problemResponse('Auth timeout or invalid Bearer token inside WebSocket close/problem frame'),
          },
          'x-protocol': 'websocket-rfc6455',
          'x-client-frame-schema': { $ref: '#/components/schemas/WsClientFrame' },
          'x-server-frame-schema': { $ref: '#/components/schemas/WsServerFrame' },
          'x-ws-actions': wsActionsCatalog,
        },
      },
    },
    webhooks: {
      cloudMqttCoreState: {
        post: {
          tags: ['Cloud MQTT'],
          summary: 'Cloud MQTT Subscribe: $share/{clientGroup}/ruangkit/v1/cores/+/state (QoS 1, Retained)',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CloudCoreStateEnvelope' } },
            },
          },
          responses: { '200': { description: 'Hydrates Core online state and snapshot across workspaces' } },
        },
      },
      cloudMqttTelemetryBatch: {
        post: {
          tags: ['Cloud MQTT'],
          summary: 'Cloud MQTT Subscribe: $share/{clientGroup}/ruangkit/v1/cores/+/telemetry (QoS 0, Coalesced Batch)',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CloudTelemetryBatchEnvelope' } },
            },
          },
          responses: { '200': { description: 'Applies batched MQTT, Zigbee, Tuya Local, and critical Core logs' } },
        },
      },
      cloudMqttCommandAck: {
        post: {
          tags: ['Cloud MQTT'],
          summary: 'Cloud MQTT Subscribe: $share/{clientGroup}/ruangkit/v1/cores/+/ack (QoS 1)',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CloudCommandAckEnvelope' } },
            },
          },
          responses: { '200': { description: 'Command acknowledgment from RuangKitCore' } },
        },
      },
      cloudMqttDownlinkCommand: {
        post: {
          tags: ['Cloud MQTT'],
          summary: 'Cloud MQTT Publish: ruangkit/v1/cores/{coreKey}/cmd (QoS 1)',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/CloudCommandEnvelope' } },
            },
          },
          responses: { '200': { description: 'Downlink RPC command delivered to target RuangKitCore node' } },
        },
      },
    },
    'x-non-rest-channels': {
      websocket: {
        endpoint: '/ws',
        protocol: 'RFC 6455 WebSocket',
        auth: 'First frame type="auth" with payload.token within 5s',
        keepaliveSec: 25,
        clientFrameSchema: { $ref: '#/components/schemas/WsClientFrame' },
        serverFrameSchema: { $ref: '#/components/schemas/WsServerFrame' },
        actions: wsActionsCatalog,
      },
      cloudMqttBroker: {
        protocol: 'MQTT 5.0 ($share/{clientGroup}/...) with MQTT 3.1.1 fallback',
        subscriptions: [
          {
            topic: '$share/{clientGroup}/ruangkit/v1/cores/+/state',
            qos: 1,
            retained: true,
            payloadSchema: { $ref: '#/components/schemas/CloudCoreStateEnvelope' },
          },
          {
            topic: '$share/{clientGroup}/ruangkit/v1/cores/+/telemetry',
            qos: 0,
            retained: false,
            payloadSchema: { $ref: '#/components/schemas/CloudTelemetryBatchEnvelope' },
          },
          {
            topic: '$share/{clientGroup}/ruangkit/v1/cores/+/ack',
            qos: 1,
            retained: false,
            payloadSchema: { $ref: '#/components/schemas/CloudCommandAckEnvelope' },
          },
        ],
        publications: [
          {
            topic: 'ruangkit/v1/cores/{coreKey}/cmd',
            qos: 1,
            retained: false,
            payloadSchema: { $ref: '#/components/schemas/CloudCommandEnvelope' },
            rpcActions: [...CLOUD_MQTT_CORE_RPC_ACTIONS],
          },
        ],
      },
    },
  };
}
