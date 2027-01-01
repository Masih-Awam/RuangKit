import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, afterEach } from 'vitest';
import mqtt from 'mqtt';
import { CloudMqttClient } from '../../src/infrastructure/CloudMqttClient.ts';
import { createTraceparent } from '@ruangkit/contracts';

class FakeClient extends EventEmitter {
  connected = true;
  subscribeCallbacks: Array<(err?: Error | null) => void> = [];
  subscribe() {
    return this;
  }
  subscribeWithCallback(_topics: string[], _opts: unknown, cb: (err?: Error | null) => void) {
    this.subscribeCallbacks.push(cb);
    return this;
  }
  publish(_topic: string, _payload: string, _opts: unknown, cb?: (err?: Error | null) => void) {
    cb?.(null);
    return this;
  }
  end() {
    this.connected = false;
    return this;
  }
}

describe('server/infrastructure/CloudMqttClient - unexpected emitted close fencing', () => {
  const originalKey = process.env.CLOUD_MQTT_COMMAND_KEY;
  afterEach(() => {
    if (originalKey === undefined) delete process.env.CLOUD_MQTT_COMMAND_KEY;
    else process.env.CLOUD_MQTT_COMMAND_KEY = originalKey;
    vi.restoreAllMocks();
  });

  it('keeps status disconnected and publish rejected when an unexpected close precedes a stale delayed subscribe callback', async () => {
    process.env.CLOUD_MQTT_COMMAND_KEY = '0123456789abcdef0123456789abcdef';
    const first = new FakeClient();
    first.subscribe = first.subscribeWithCallback.bind(first) as unknown as FakeClient['subscribe'];
    vi.spyOn(mqtt, 'connect').mockReturnValueOnce(first as unknown as mqtt.MqttClient);
    const bridge = new CloudMqttClient({ allowLoopbackForTest: true });
    await bridge.configure({ brokerUrl: 'mqtts://b.test:8883', useSharedSub: false });
    first.emit('connect');
    expect(first.subscribeCallbacks).toHaveLength(1);
    // Establish presence before the unexpected close.
    first.emit('message', 'ruangkit/v1/cores/core_one/telemetry', Buffer.from(JSON.stringify({ packets: [] })));
    expect(bridge.getStatus().connectedCoreKeys).toContain('core_one');

    // Broker/mqtt.js emits close on its own (bridge.close() is NOT called).
    first.emit('close');
    expect(bridge.getStatus().status).toBe('disconnected');
    expect(bridge.getStatus().connectedCoreKeys).not.toContain('core_one');

    // Delayed subscribe callback from the old generation must not restore connected/readiness.
    first.subscribeCallbacks[0]!(null);
    expect(bridge.getStatus().status).toBe('disconnected');
    await expect(bridge.publishCoreCommand('core_one', 'act', {}, createTraceparent()))
      .rejects.toThrow('Cloud MQTT Broker not connected.');

    // A fresh connect + successful subscription re-enables publishing.
    const second = new FakeClient();
    second.subscribe = second.subscribeWithCallback.bind(second) as unknown as FakeClient['subscribe'];
    vi.spyOn(mqtt, 'connect').mockReturnValueOnce(second as unknown as mqtt.MqttClient);
    await bridge.configure({ brokerUrl: 'mqtts://b.test:8883', useSharedSub: false });
    second.emit('connect');
    expect(second.subscribeCallbacks).toHaveLength(1);
    second.subscribeCallbacks[0]!(null);
    expect(bridge.getStatus().status).toBe('connected');
    await expect(bridge.publishCoreCommand('core_one', 'act', {}, createTraceparent())).resolves.toBeUndefined();
    bridge.close();
  });
});
