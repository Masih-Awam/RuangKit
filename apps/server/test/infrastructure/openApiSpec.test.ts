import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  buildCloudOpenApiSpec,
  CLOUD_MQTT_CORE_RPC_ACTIONS,
  CLOUD_REST_ENDPOINTS,
} from '../../src/infrastructure/openApiSpec.ts';
import { CLOUD_TELEMETRY_KINDS } from '../../src/domain/ports.ts';
import { WS_CLIENT_ACTIONS } from '@ruangkit/contracts';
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
} from '@ruangkit/contracts';

describe('server/infrastructure/openApiSpec', () => {
  it('matches documented REST routes and Cloud MQTT actions to runtime declarations', async () => {
    const routeSources = [
      '../../src/server.ts',
      '../../src/features/auth/authRoutes.ts',
      '../../src/app/systemRoutes.ts',
      '../../src/features/installer/installerRoutes.ts',
      '../../src/features/core/coreRoutes.ts',
    ].map((relative) => fs.readFileSync(new URL(relative, import.meta.url), 'utf8'));
    const runtimeRoutes = [...routeSources.join('\n').matchAll(/app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g)]
      .map(([, method, route]) => `${method.toUpperCase()} ${route.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}')}`)
      .filter((entry) => !entry.endsWith(' *') && !entry.endsWith(' /{*splat}'))
      .sort();
    expect(runtimeRoutes).toEqual([...CLOUD_REST_ENDPOINTS].sort());

    const coreSource = fs.readFileSync(new URL('../../src/infrastructure/RuangKitCoreClient.ts', import.meta.url), 'utf8');
    const runtimeRpcActions = [...coreSource.matchAll(/dispatchCloudCommand\('([^']+)'/g)]
      .map(([, action]) => action)
      .filter((action, index, all) => all.indexOf(action) === index)
      .sort();
    expect(runtimeRpcActions).toEqual([...CLOUD_MQTT_CORE_RPC_ACTIONS].sort());
  });

  it('keeps stable runtime enum unions aligned with OpenAPI schemas', async () => {
    const spec = buildCloudOpenApiSpec();
    const schemas = spec.components.schemas as unknown as Record<string, { properties: Record<string, { enum?: string[]; items?: { properties: Record<string, { enum?: string[] }> } }> }>;
    const actions = (spec.paths as Record<string, Record<string, Record<string, unknown>>>)['/ws']?.get?.['x-ws-actions'] as Record<string, { dataSchema: { properties?: Record<string, { enum?: string[] }> } }>;
    const actionEnum = (name: string, property: string) => actions[name]?.dataSchema.properties?.[property]?.enum;
    expect(schemas.CloudTelemetryBatchEnvelope.properties.packets.items?.properties.kind.enum).toEqual([...CLOUD_TELEMETRY_KINDS]);
    expect(actionEnum('device:provision', 'category')).toEqual([...DEVICE_CATEGORIES]);
    expect(actionEnum('device:provision', 'protocol')).toEqual([...INTEGRATION_PROTOCOLS]);
    expect(actionEnum('security:set', 'mode')).toEqual([...SECURITY_MODES]);
    expect(actionEnum('widget:add', 'type')).toEqual([...WIDGET_TYPES]);
    expect(actionEnum('widget:add', 'accent')).toEqual([...WIDGET_ACCENTS]);
    expect(actionEnum('scene:add', 'icon')).toEqual([...SCENE_ICONS]);
    expect(actionEnum('member:add', 'role')).toEqual([...WORKSPACE_MEMBER_ROLES]);
    expect(actionEnum('tuya:cloud:configure', 'region')).toEqual([...TUYA_REGIONS]);
    expect(actionEnum('tuya:local:connect', 'version')).toEqual([...TUYA_LOCAL_VERSIONS]);
    expect(actionEnum('core:add', 'transportMode')).toEqual([...CORE_TRANSPORT_MODES]);
    expect(actionEnum('core:configure', 'transportMode')).toEqual([...CORE_TRANSPORT_MODES]);
    expect(actionEnum('tuya:mode:switch', 'mode')).toEqual([...TUYA_MODES]);
    expect(schemas.AuthUser.properties.role.enum).toEqual([...ACCOUNT_ROLES]);
  });

  it('documents every REST endpoint, WS action, JWKS, Cloud MQTT channel, and contains no secrets', () => {
    const spec = buildCloudOpenApiSpec();
    expect(spec.openapi).toBe('3.1.0');

    const paths = spec.paths as Record<string, Record<string, unknown>>;
    for (const entry of CLOUD_REST_ENDPOINTS) {
      const [method, rawPath] = entry.split(' ');
      expect(paths[rawPath]).toBeTruthy();
      expect(paths[rawPath][method.toLowerCase()]).toBeTruthy();
    }

    const wsGet = paths['/ws']?.get as Record<string, unknown>;
    expect(wsGet).toBeTruthy();
    const wsActions = wsGet['x-ws-actions'] as Record<string, unknown>;
    expect(Object.keys(wsActions)).toHaveLength(WS_CLIENT_ACTIONS.length);
    for (const action of WS_CLIENT_ACTIONS) {
      expect(wsActions[action]).toBeTruthy();
    }

    const webhooks = spec.webhooks as Record<string, unknown>;
    expect(webhooks.cloudMqttCoreState).toBeTruthy();
    expect(webhooks.cloudMqttTelemetryBatch).toBeTruthy();
    expect(webhooks.cloudMqttCommandAck).toBeTruthy();
    expect(webhooks.cloudMqttDownlinkCommand).toBeTruthy();

    const nonRest = spec['x-non-rest-channels'] as {
      cloudMqttBroker: { subscriptions: Array<{ topic: string }>; publications: Array<{ rpcActions: string[] }> };
    };
    expect(nonRest.cloudMqttBroker.subscriptions).toHaveLength(3);
    expect(nonRest.cloudMqttBroker.publications[0].rpcActions).toEqual([...CLOUD_MQTT_CORE_RPC_ACTIONS]);

    expect(paths['/.well-known/jwks.json']?.get).toBeTruthy();
    expect(paths['/api/auth/jwks.json']?.get).toBeTruthy();
    expect(spec.components.schemas.JwksDocument).toBeTruthy();
    expect(spec.components.schemas.ProblemDetail).toBeTruthy();
    expect(JSON.stringify(spec).includes('CORE_AUTH_TOKEN=')).toBe(false);
  });
});
