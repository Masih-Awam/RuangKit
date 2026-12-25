import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  buildCloudOpenApiSpec,
  CLOUD_MQTT_CORE_RPC_ACTIONS,
  CLOUD_REST_ENDPOINTS,
} from '../../../../server/infrastructure/openApiSpec.ts';
import { WS_CLIENT_ACTIONS } from '../../../../src/domain/standards.ts';

describe('server/infrastructure/openApiSpec', () => {
  it('matches documented REST routes and Cloud MQTT actions to runtime declarations', () => {
    const serverSource = fs.readFileSync(new URL('../../../../server.ts', import.meta.url), 'utf8');
    const runtimeRoutes = [...serverSource.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g)]
      .map(([, method, route]) => `${method.toUpperCase()} ${route.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}')}`)
      .filter((entry) => !entry.endsWith(' *'))
      .sort();
    expect(runtimeRoutes).toEqual([...CLOUD_REST_ENDPOINTS].sort());

    const coreSource = fs.readFileSync(new URL('../../../../server/infrastructure/RuangKitCoreClient.ts', import.meta.url), 'utf8');
    const runtimeRpcActions = [...coreSource.matchAll(/dispatchCloudCommand\('([^']+)'/g)]
      .map(([, action]) => action)
      .filter((action, index, all) => all.indexOf(action) === index)
      .sort();
    expect(runtimeRpcActions).toEqual([...CLOUD_MQTT_CORE_RPC_ACTIONS].sort());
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
