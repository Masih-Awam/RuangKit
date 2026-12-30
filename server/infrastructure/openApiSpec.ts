import { buildOpenApiPaths } from './openapi/paths.ts';
import { buildWsActionsCatalog } from './openapi/wsCatalog.ts';
import { OPENAPI_COMPONENTS } from './openapi/components.ts';
import { OPENAPI_WEBHOOKS } from './openapi/webhooks.ts';
import { buildNonRestChannels } from './openapi/channels.ts';

export {
  CLOUD_MQTT_CORE_RPC_ACTIONS,
  CLOUD_REST_ENDPOINTS,
} from './openapi/constants.ts';

export function buildCloudOpenApiSpec() {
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
    components: OPENAPI_COMPONENTS,
    paths: buildOpenApiPaths(buildWsActionsCatalog()),
    webhooks: OPENAPI_WEBHOOKS,
    'x-non-rest-channels': buildNonRestChannels(buildWsActionsCatalog()),
  };
}
