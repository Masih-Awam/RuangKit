import { WS_CLIENT_ACTIONS, type WsClientAction } from '@ruangkit/contracts';
import {
  CORE_TRANSPORT_MODES,
  DEVICE_CATEGORIES,
  INTEGRATION_PROTOCOLS,
  SECURITY_MODES,
  WIDGET_TYPES,
  WIDGET_ACCENTS,
  SCENE_ICONS,
  WORKSPACE_MEMBER_ROLES,
  TUYA_REGIONS,
  TUYA_LOCAL_VERSIONS,
  TUYA_MODES,
} from '@ruangkit/contracts';

const WS_ACTION_DESCRIPTIONS: Record<
  WsClientAction,
  { summary: string; dataSchema: Record<string, unknown> }
> = {
  'workspace:select': {
    summary: 'Switch active workspace (personal or invited)',
    dataSchema: { type: 'object', required: ['workspaceId'], properties: { workspaceId: { type: 'string' } } },
  },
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
  'device:update': {
    summary: 'Rename device or reassign room without changing identity/bindings',
    dataSchema: { type: 'object', required: ['deviceId'], properties: { deviceId: { type: 'string' }, name: { type: 'string', minLength: 2 }, roomId: { type: 'string' } } },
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
        forceReimport: { type: 'boolean' },
        commandMapping: { type: 'object', properties: { power: { type: 'string' }, level: { type: 'string' }, levelScale: { type: 'number' } } },
      },
    },
  },
  'device:reimport': {
    summary: 'Explicitly restore a tombstoned device binding from cached Core inventory or exact MQTT binding',
    dataSchema: {
      type: 'object',
      required: ['key', 'forceReimport'],
      properties: {
        key: { type: 'string' },
        forceReimport: { type: 'boolean', enum: [true] },
        name: { type: 'string', minLength: 2 },
        roomId: { type: 'string' },
        commandTopic: { type: 'string' },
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
  'widget:update': {
    summary: 'Update dashboard telemetry widget metadata and bounds',
    dataSchema: {
      type: 'object',
      required: ['widgetId'],
      properties: {
        widgetId: { type: 'string' },
        title: { type: 'string' },
        roomId: { type: 'string' },
        accent: { type: 'string', enum: [...WIDGET_ACCENTS] },
        unit: { type: ['string', 'null'] },
        min: { type: ['number', 'null'] },
        max: { type: ['number', 'null'] },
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
  'scene:update': {
    summary: 'Edit a saved scene while preserving its ID',
    dataSchema: {
      type: 'object',
      required: ['sceneId'],
      properties: {
        sceneId: { type: 'string' },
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
  'automation:update': {
    summary: 'Edit an automation rule while preserving its ID',
    dataSchema: { type: 'object', required: ['ruleId'], properties: { ruleId: { type: 'string' } } },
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
    summary: 'Explicit manual Tuya Cloud inventory synchronization (vendor API request; never automatic)',
    dataSchema: { type: 'object', properties: { coreId: { type: 'string' }, force: { type: 'boolean' } } },
  },
  'tuya:cloud:refresh': {
    summary: 'Explicit manual Tuya Cloud device status refresh (single vendor request; no automatic polling)',
    dataSchema: {
      type: 'object',
      required: ['deviceId'],
      properties: { deviceId: { type: 'string' }, force: { type: 'boolean' } },
    },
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
        importCloudKey: { type: 'boolean' },
        irProfile: { type: 'string' },
        name: { type: 'string' },
        roomId: { type: 'string' },
      },
    },
  },
  'tuya:local:discover': {
    summary: 'Scan LAN UDP 6666/6667/7000 broadcasts for Tuya devices',
    dataSchema: {
      type: 'object',
      properties: {
        coreId: { type: 'string' },
        subnet: { type: 'string' },
        interface: { type: 'string' },
        timeoutMs: { type: 'number' },
        fast: { type: 'boolean' },
        forceScan: { type: 'boolean' },
        scanSubnet: { type: 'string' },
        maxHosts: { type: 'number' },
        concurrency: { type: 'number' },
      },
    },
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


export function buildWsActionsCatalog(): Record<string, unknown> {
  const catalog: Record<string, unknown> = {};
  for (const action of WS_CLIENT_ACTIONS) {
    catalog[action] = WS_ACTION_DESCRIPTIONS[action];
  }
  return catalog;
}
