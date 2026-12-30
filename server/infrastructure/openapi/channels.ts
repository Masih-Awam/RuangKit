import { CLOUD_MQTT_CORE_RPC_ACTIONS } from './constants.ts';

export function buildNonRestChannels(wsActionsCatalog: Record<string, unknown>) {
  return {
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
  };
}
