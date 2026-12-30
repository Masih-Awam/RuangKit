import { CLOUD_MQTT_CORE_RPC_ACTIONS } from './constants.ts';

export const OPENAPI_WEBHOOKS = {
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
};
