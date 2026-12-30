import { WS_CLIENT_ACTIONS } from '../../../src/domain/standards.ts';
import { CLOUD_TELEMETRY_KINDS } from '../../domain/ports.ts';
import {
  ACCOUNT_ROLES,
} from '../../../src/types/iot.ts';

import { CLOUD_MQTT_CORE_RPC_ACTIONS } from './constants.ts';

export const OPENAPI_COMPONENTS = {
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
};
