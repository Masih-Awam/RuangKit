import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import mqtt from 'mqtt';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { SqliteCloudMqttRepository } from '../../src/infrastructure/repositories.ts';
import {
  CloudMqttClient,
  buildCloudMqttSubscriptions,
  signCloudCommand,
} from '../../src/infrastructure/CloudMqttClient.ts';
import { createTraceparent } from '@ruangkit/contracts';

class FakeMqttClient extends EventEmitter {
  connected = true;
  subscribeImpl: (topics: string[], opts: unknown, cb?: (err?: Error | null) => void) => void = (
    _t,
    _o,
    cb
  ) => cb?.(null);
  publishImpl: (
    topic: string,
    payload: string,
    opts: unknown,
    cb?: (err?: Error | null) => void
  ) => void = (_t, _p, _o, cb) => cb?.(null);

  subscribe(topics: string[], opts: unknown, cb?: (err?: Error | null) => void) {
    this.subscribeImpl(topics, opts, cb);
    return this;
  }

  publish(
    topic: string,
    payload: string,
    opts: unknown,
    cb?: (err?: Error | null) => void
  ) {
    this.publishImpl(topic, payload, opts, cb);
    return this;
  }

  end() {
    this.connected = false;
    return this;
  }
}

describe('server/infrastructure/CloudMqttClient', () => {
  const originalCommandKey = process.env.CLOUD_MQTT_COMMAND_KEY;
  afterEach(() => {
    if (originalCommandKey === undefined) delete process.env.CLOUD_MQTT_COMMAND_KEY;
    else process.env.CLOUD_MQTT_COMMAND_KEY = originalCommandKey;
    vi.restoreAllMocks();
  });

  it('covers buildCloudMqttSubscriptions and CloudMqttClient lifecycle, validation, and handlers', async () => {
    expect(
      signCloudCommand(
        '0123456789abcdef0123456789abcdef',
        'req-1',
        'core_0123456789abcdef0123456789abcdef',
        'state:sync',
        { z: 'x', a: 1 },
        '2025-01-02T03:04:05Z'
      )
    ).toBe('d9b42b3eb83bb523fd6eeb58ae416256225becdb61c800d675bcb3e5399c9a5b');
    expect(buildCloudMqttSubscriptions('invalid group!', true)).toHaveLength(3);
    expect(buildCloudMqttSubscriptions('my-grp', true)[0]).toBe(
      '$share/my-grp/ruangkit/v1/cores/+/telemetry'
    );
    expect(buildCloudMqttSubscriptions('my-grp', false)[0]).toBe('ruangkit/v1/cores/+/telemetry');

    // Empty constructor with no repo / no seed
    const bareBridge = new CloudMqttClient({ resolvePublicHost: async () => {} });
    expect(bareBridge.getStatus().status).toBe('unconfigured');

    const fakeMqtt = new FakeMqttClient();
    const connectSpy = vi
      .spyOn(mqtt, 'connect')
      .mockReturnValue(fakeMqtt as unknown as mqtt.MqttClient);

    const db = openSqliteDatabase(':memory:');
    const repo = new SqliteCloudMqttRepository(db);

    const bridge = new CloudMqttClient({
      repo,
      allowLoopbackForTest: true,
      envSeed: {
        brokerUrl: 'mqtts://broker.example.com:8883',
        username: 'u1',
        password: 'p1',
      },
    });
    await bridge.init();

    await new Promise((r) => setTimeout(r, 10));
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(bridge.getPersistedConfig()?.brokerUrl).toBe('mqtts://broker.example.com:8883');

    const statuses: string[] = [];
    const telemetries: string[] = [];
    const telemetryPacketCounts: number[] = [];
    const coreStates: string[] = [];
    const acks: string[] = [];
    const u1 = bridge.onStatus((s) => statuses.push(s.status));
    const u2 = bridge.onTelemetry((k, batch) => {
      telemetries.push(k);
      telemetryPacketCounts.push(batch.packets.length);
    });
    const u3 = bridge.onCoreState((k) => coreStates.push(k));
    const u4 = bridge.onAck((k) => acks.push(k));

    // Strict SSRF validation
    const resolvePublicHost = vi.fn(async () => {});
    const strictBridge = new CloudMqttClient({ allowLoopbackForTest: false, resolvePublicHost });
    await expect(strictBridge.configure({ brokerUrl: 'mqtt://127.0.0.1:1883' })).rejects.toThrow();
    connectSpy.mockReturnValueOnce(new FakeMqttClient() as unknown as mqtt.MqttClient);
    await strictBridge.configure({ brokerUrl: 'mqtts://public.broker.example:8883' });
    expect(resolvePublicHost).toHaveBeenCalledWith('public.broker.example');
    strictBridge.close();
    const pinnedBridge = new CloudMqttClient({
      resolvePublicAddresses: async () => [{ address: '8.8.8.8', family: 4 }],
    });
    connectSpy.mockReturnValueOnce(new FakeMqttClient() as unknown as mqtt.MqttClient);
    await pinnedBridge.configure({ brokerUrl: 'mqtts://public.broker.example:8883' });
    expect(connectSpy.mock.calls.at(-1)?.[1]).toMatchObject({ hostname: '8.8.8.8', servername: 'public.broker.example' });
    pinnedBridge.close();

    // Seed invalid broker triggers catch in constructor
    const badSeedBridge = new CloudMqttClient({
      allowLoopbackForTest: false,
      envSeed: { brokerUrl: 'mqtt://127.0.0.1:1883' },
    });
    expect(badSeedBridge.getStatus().status).toBe('unconfigured');

    // Validation errors on allowLoopbackForTest bridge
    await expect(bridge.configure({ brokerUrl: '' })).rejects.toThrow('Cloud Broker URL required');
    await expect(bridge.configure({ brokerUrl: 'not-url' })).rejects.toThrow('Invalid MQTT broker');
    await expect(bridge.configure({ brokerUrl: 'https://bad.proto' })).rejects.toThrow(
      'Protocol must be'
    );
    await expect(
      bridge.configure({ brokerUrl: 'mqtt://localhost:1883', clientGroup: '!' })
    ).rejects.toThrow('Client group');

    // Test MQTT 3.1.1 $share subscribe fallback & connect/reconnect/offline/error
    let subCalls = 0;
    fakeMqtt.subscribeImpl = (_t, _o, cb) => {
      subCalls += 1;
      cb?.(subCalls === 1 ? new Error('shared sub not supported') : null);
    };

    await bridge.configure({
      brokerUrl: 'mqtts://broker.example.com:8883',
      clientGroup: 'ruangkit-cloud',
      useSharedSub: true,
    });

    fakeMqtt.emit('connect');
    expect(subCalls).toBe(2);
    expect(statuses).toContain('connected');

    // Reconfigure without $share & without username/password (preserves existing) and test ok subscribe
    fakeMqtt.subscribeImpl = (_t, _o, cb) => cb?.(null);
    await bridge.configure({
      brokerUrl: 'mqtts://broker.example.com:8883',
      useSharedSub: false,
    });
    fakeMqtt.emit('connect');

    await bridge.configure({
      brokerUrl: 'mqtts://another-broker.example.com:8883',
      useSharedSub: false,
    });
    expect(bridge.getPersistedConfig()?.username).toBe('');
    expect(bridge.getPersistedConfig()?.password).toBe('');
    const brokerChangeOptions = connectSpy.mock.calls.at(-1)?.[1];
    expect(brokerChangeOptions).not.toHaveProperty('username');
    expect(brokerChangeOptions).not.toHaveProperty('password');

    // Reconfigure with blank repo persistence and empty existing creds on separate client
    connectSpy.mockReturnValueOnce(new FakeMqttClient() as unknown as mqtt.MqttClient);
    await bareBridge.configure({ brokerUrl: 'mqtts://public2.broker.example:8883' });
    bareBridge.close();

    fakeMqtt.emit('reconnect');
    fakeMqtt.emit('offline');
    fakeMqtt.emit('error', new Error('socket reset'));
    fakeMqtt.emit('error', { message: '' });
    expect(statuses).toContain('error');

    // Incoming messages
    fakeMqtt.emit('message', 'unrelated/topic', Buffer.from('{}'));
    fakeMqtt.emit('message', 'ruangkit/v1/cores/core_1/telemetry', Buffer.from('not-json'));
    fakeMqtt.emit('message', 'ruangkit/v1/cores/core_1/telemetry', Buffer.from('null'));

    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_1/state',
      Buffer.from(JSON.stringify({ coreKey: 'core_1', online: true }))
    );
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_1/state',
      Buffer.from(JSON.stringify({ coreKey: 'core_1', online: true }))
    );
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_1/state',
      Buffer.from(JSON.stringify({ coreKey: 'core_1', online: false }))
    );
    expect(coreStates).toEqual(['core_1', 'core_1', 'core_1']);
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_1/state',
      Buffer.from(JSON.stringify({ coreKey: 'core_2', online: true }))
    );
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_1/state',
      Buffer.from(JSON.stringify({
        coreKey: 'core_1',
        online: true,
        snapshot: { coreKey: 'core_2' },
      }))
    );
    expect(coreStates).toEqual(['core_1', 'core_1', 'core_1']);

    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_2/telemetry',
      Buffer.from(JSON.stringify({ packets: [] }))
    );
    // Repeat telemetry while core_2 is already online (covers !wasOnline false branch)
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_2/telemetry',
      Buffer.from(JSON.stringify({ packets: [] }))
    );
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_2/telemetry',
      Buffer.from(JSON.stringify({ notPackets: true }))
    );
    expect(telemetries).toEqual(['core_2', 'core_2']);
    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_2/telemetry',
      Buffer.from(JSON.stringify({ packets: Array.from({ length: 300 }, () => ({ kind: 'mqtt' })) }))
    );
    expect(telemetryPacketCounts.at(-1)).toBe(256);
    expect(bridge.getStatus().connectedCoreKeys).toContain('core_2');

    for (let i = 0; i < 1030; i += 1) {
      const coreKey = `key_${i}`;
      fakeMqtt.emit(
        'message',
        `ruangkit/v1/cores/${coreKey}/state`,
        Buffer.from(JSON.stringify({ coreKey, online: true }))
      );
    }
    expect(bridge.getStatus().connectedCoreKeys).toHaveLength(1024);
    expect(bridge.getStatus().connectedCoreKeys).toContain('key_1029');

    fakeMqtt.emit(
      'message',
      'ruangkit/v1/cores/core_2/ack',
      Buffer.from(JSON.stringify({ requestId: 'r1', ok: true }))
    );
    expect(acks).toEqual(['core_2']);

    // publishCoreCommand paths
    fakeMqtt.connected = true;
    fakeMqtt.emit('connect');
    delete process.env.CLOUD_MQTT_COMMAND_KEY;
    await expect(
      bridge.publishCoreCommand('core_2', 'act', {}, createTraceparent())
    ).rejects.toThrow('signing is not configured');
    process.env.CLOUD_MQTT_COMMAND_KEY = 'test-command-key-for-cross-language-signing';
    await expect(bridge.publishCoreCommand('x', 'act', {}, createTraceparent())).rejects.toThrow(
      'Invalid coreKey'
    );
    fakeMqtt.connected = true;
    let published = '';
    fakeMqtt.publishImpl = (_topic, payload, _opts, cb) => {
      published = payload;
      cb?.(null);
    };
    await expect(
      bridge.publishCoreCommand('core_2', 'act', { z: 1, nested: { y: 2, x: 3 } }, createTraceparent())
    ).resolves.toBeUndefined();
    const signed = JSON.parse(published) as {
      requestId: string;
      sentAtIso: string;
      signature: string;
      coreKey: string;
    };
    expect(signed.coreKey).toBe('core_2');
    expect(signed.signature).toBe(
      crypto
        .createHmac('sha256', process.env.CLOUD_MQTT_COMMAND_KEY)
        .update(`${signed.requestId}\ncore_2\nact\n{"nested":{"x":3,"y":2},"z":1}\n${signed.sentAtIso}`)
        .digest('hex')
    );

    fakeMqtt.publishImpl = (_t, _p, _o, cb) => cb?.(new Error('pub fail'));
    await expect(
      bridge.publishCoreCommand('core_2', 'act', {}, createTraceparent())
    ).rejects.toThrow('publish failed');

    fakeMqtt.connected = false;
    await expect(
      bridge.publishCoreCommand('core_2', 'act', {}, createTraceparent())
    ).rejects.toThrow('not connected');

    // disconnectClientOnly error safety
    fakeMqtt.end = () => {
      throw new Error('end err');
    };
    u1();
    u2();
    u3();
    u4();
    bridge.close();
    // Regression: telemetry without a valid packets array must not mark core presence
    const fake2 = new FakeMqttClient();
    const connectSpy2 = vi.spyOn(mqtt, 'connect').mockReturnValue(fake2 as unknown as mqtt.MqttClient);
    const bridge2 = new CloudMqttClient({ allowLoopbackForTest: true });
    await new Promise((r) => setTimeout(r, 10));
    fake2.subscribeImpl = (_t, _o, cb) => cb?.(null);
    await bridge2.configure({ brokerUrl: 'mqtts://b.test:8883', useSharedSub: false });
    fake2.emit('connect');
    expect(bridge2.getStatus().connectedCoreKeys).not.toContain('ghost_core');
    fake2.emit('message', 'ruangkit/v1/cores/ghost_core/telemetry', Buffer.from(JSON.stringify({ notPackets: true })));
    expect(bridge2.getStatus().connectedCoreKeys).not.toContain('ghost_core');
    // valid empty packets marks presence
    fake2.emit('message', 'ruangkit/v1/cores/ghost_core/telemetry', Buffer.from(JSON.stringify({ packets: [] })));
    expect(bridge2.getStatus().connectedCoreKeys).toContain('ghost_core');
    // close invalidates readiness/presence/status and increments connectGeneration against late subscribe callbacks
    let delayedSubCb: ((err: Error | null) => void) | undefined;
    fake2.subscribeImpl = (_t, _o, cb) => {
      delayedSubCb = cb;
    };
    fake2.emit('connect');
    bridge2.close();
    delayedSubCb?.(null);
    expect(bridge2.getStatus().status).toBe('disconnected');
    expect(bridge2.getStatus().connectedCoreKeys).not.toContain('ghost_core');
    connectSpy2.mockRestore();
    bridge2.close();
    db.close();
  });
});
