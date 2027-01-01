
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

export function buildOpenApiPaths(wsActionsCatalog: Record<string, unknown>) {
  return {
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
  '/api/ready': {
    get: {
      tags: ['System'],
      summary: 'Gateway readiness probe (database, signing, shutdown state)',
      parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
      responses: {
        '200': { description: 'Gateway is ready to serve traffic' },
        '503': { description: 'Mandatory dependency unavailable or shutting down' },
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
  '/api/auth/status': {
    get: {
      tags: ['Auth'],
      summary: 'Return active Nexus SSO authentication mode and OIDC issuer metadata',
      parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
      responses: { '200': { description: 'Auth mode status' } },
    },
  },
  '/api/auth/device/start': {
    post: {
      tags: ['Auth'],
      summary: 'Start a Nexus SSO device authorization flow',
      parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
      responses: { '200': { description: 'Device authorization started' }, '403': { description: 'CSRF rejected' }, '429': { description: 'Rate limited' } },
    },
  },
  '/api/auth/device/status': {
    post: {
      tags: ['Auth'],
      summary: 'Poll a pending Nexus SSO device authorization flow',
      parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
      responses: { '200': { description: 'Authorization status or issued session' }, '403': { description: 'CSRF rejected' } },
    },
  },
  '/api/auth/device/cancel': {
    post: {
      tags: ['Auth'],
      summary: 'Cancel a pending Nexus SSO device authorization flow',
      parameters: [{ $ref: '#/components/parameters/TraceparentHeader' }],
      responses: { '200': { description: 'Authorization canceled' }, '403': { description: 'CSRF rejected' } },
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
  '/api/cores/{coreId}/tuya/ir/export': {
    post: {
      tags: ['Admin'],
      summary: 'Download a Core-exported portable Local IR library (administrator-only raw attachment, no-store)',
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
              required: ['deviceId'],
              properties: {
                deviceId: { type: 'string' },
                remotes: { type: 'array', items: { type: 'string' } },
                commands: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: 'ruangkit-ir-library JSON attachment' },
        '401': problemResponse('Unauthorized'),
        '403': problemResponse('Administrator role required'),
        '404': problemResponse('Core node or IR device not found'),
        '502': problemResponse('Upstream Core error (masked)'),
      },
    },
  },
  '/api/cores/{coreId}/tuya/ir/import': {
    post: {
      tags: ['Admin'],
      summary: 'Import a portable Local IR library through Core validation/transaction into an explicit canonical device',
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
              required: ['deviceId', 'libraryBase64'],
              properties: {
                deviceId: { type: 'string' },
                libraryBase64: { type: 'string' },
                dryRun: { type: 'boolean' },
                onConflict: { type: 'string', enum: ['reject', 'skip', 'overwrite'] },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: 'Metadata-only import summary' },
        '401': problemResponse('Unauthorized'),
        '403': problemResponse('Administrator role required'),
        '409': problemResponse('Conflict or device busy'),
        '422': problemResponse('Invalid or unsupported library'),
        '429': problemResponse('Rate limited'),
      },
    },
  },
  '/api/cores/{coreId}/tuya/ir/import/preview': {
    post: {
      tags: ['Admin'],
      summary: 'Dry-run metadata-only portable Local IR import preview (no writes, events or IR transmission)',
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
              required: ['deviceId', 'libraryBase64'],
              properties: {
                deviceId: { type: 'string' },
                libraryBase64: { type: 'string' },
                onConflict: { type: 'string', enum: ['reject', 'skip', 'overwrite'] },
              },
            },
          },
        },
      },
      responses: {
        '200': { description: 'Metadata-only preview summary' },
        '401': problemResponse('Unauthorized'),
        '403': problemResponse('Administrator role required'),
        '422': problemResponse('Invalid or unsupported library'),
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
  };
}
