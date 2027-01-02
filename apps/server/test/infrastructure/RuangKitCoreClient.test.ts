import { describe, it, expect, vi, afterEach } from 'vitest';
import { RuangKitCoreClient } from '../../src/infrastructure/RuangKitCoreClient.ts';
import type { ICloudMqttBridge } from '../../src/domain/ports.ts';

function makeMockBridge(connected = true): ICloudMqttBridge {
  return {
    getStatus: vi.fn(() => ({
      status: connected ? ('connected' as const) : ('disconnected' as const),
      brokerUrl: 'mqtts://b.test:8883',
      usernameSet: true,
      clientGroup: 'grp',
      useSharedSub: true,
      connectedCoreKeys: connected ? ['key-01'] : [],
      messageCount: 0,
    })),
    getPersistedConfig: vi.fn(),
    configure: vi.fn(),
    publishCoreCommand: vi.fn(async () => {}),
    onStatus: vi.fn(() => () => {}),
    onTelemetry: vi.fn(() => () => {}),
    onCoreState: vi.fn(() => () => {}),
    onAck: vi.fn(() => () => {}),
    close: vi.fn(),
  };
}

describe('server/infrastructure/RuangKitCoreClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers HTTP requests, Cloud MQTT dispatch/fallback, HTML 502 masking, and state management', async () => {
    const bridge = makeMockBridge(true);
    const client = new RuangKitCoreClient({
      id: 'c1',
      ownerId: 'u1',
      name: 'Node 1',
      coreKey: 'key-01',
      cloudMqtt: bridge,
      allowLoopbackForTest: true,
    });

    // Wait tick for async constructor auto-configure
    await new Promise((r) => setTimeout(r, 10));

    client.setName('Node Alpha');
    client.setName('  ');
    expect(client.getName()).toBe('Node Alpha');
    client.setCoreKey('key-02');
    client.setCoreKey('key-02');
    expect(client.getCoreKey()).toBe('key-02');

    // Subscribe & unsubscribe all listeners
    const unsubs = [
      client.onStatus(() => {}),
      client.onLog(() => {}),
      client.onMqttPacket(() => {}),
      client.onMqttStatus(() => {}),
      client.onTuyaLocalData(() => {}),
      client.onTuyaLocalConnection(() => {}),
      client.onZigbeeData(() => {}),
      client.onSnapshot(() => {}),
    ];
    for (const u of unsubs) u();

    // Validation errors in configure (!check.ok, invalid key, non-Error configure catch)
    await expect(client.configure({ coreKey: 'x' })).rejects.toThrow('Core Key must be');
    await expect(client.configure({ url: 'not-a-valid-url' })).rejects.toThrow('Invalid RuangKitCore URL');

    // Constructor with unreachable URL catches initial error silently
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    const autoFailClient = new RuangKitCoreClient({
      url: 'http://127.0.0.1:9999',
      token: 'tok',
      allowLoopbackForTest: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(autoFailClient.getStatus().status).toBe('error');

    const emptyClient = new RuangKitCoreClient({ allowLoopbackForTest: true });
    await expect(emptyClient.configure({ transportMode: 'cloud-mqtt' })).rejects.toThrow(
      'Core Key required for Cloud MQTT mode'
    );
    await expect(emptyClient.configure({ url: 'http://127.0.0.1:8080' })).rejects.toThrow(
      'Bearer token required'
    );
    await expect(emptyClient.inspectDatabase('users')).rejects.toThrow('linked via Cloud MQTT');
    expect(await emptyClient.fetchLogs({})).toEqual([]);
    expect(emptyClient.getNodeSummary(0).coreKey).toBeUndefined();
    emptyClient.ingestCloudMqttState({ coreKey: 'x', online: false, timestamp: '' });

    // Trigger dispatchCloudCommand guard defensively & canDispatchViaCloudMqtt without bridge
    expect(
      (
        emptyClient as unknown as {
          canDispatchViaCloudMqtt: () => boolean;
        }
      ).canDispatchViaCloudMqtt()
    ).toBe(false);
    await expect(
      (
        emptyClient as unknown as {
          dispatchCloudCommand: (a: string, p: Record<string, unknown>, t: string) => Promise<void>;
        }
      ).dispatchCloudCommand('act', {}, '00-00')
    ).rejects.toThrow('needs a Cloud MQTT Broker');

    // Configure cloud-mqtt mode with disconnected broker
    const disconnectedBridge = makeMockBridge(false);
    const mqttOffClient = new RuangKitCoreClient({
      coreKey: 'key-off',
      transportMode: 'cloud-mqtt',
      cloudMqtt: disconnectedBridge,
    });
    await mqttOffClient.configure({ transportMode: 'cloud-mqtt', coreKey: 'key-off' });
    expect(mqttOffClient.getStatus().status).toBe('disconnected');

    // Configure cloud-mqtt mode with connected broker (including publishCoreCommand error catch branch)
    vi.mocked(bridge.publishCoreCommand).mockRejectedValueOnce(new Error('pub err'));
    await client.configure({ transportMode: 'cloud-mqtt', coreKey: 'key-01' });
    expect(bridge.publishCoreCommand).toHaveBeenCalledWith(
      'key-01',
      'state:sync',
      {},
      expect.any(String),
      'u1'
    );

    const snapMqtt = await client.syncState();
    expect(snapMqtt.coreKey).toBe('key-01');
    await client.publishMqtt('t/1', { a: 1 });
    expect(
      await client.configureTuyaCloud({ region: 'sg', clientId: 'id', clientSecret: 'sec' })
    ).toEqual([]);
    expect(await client.syncTuyaCloud()).toEqual([]);
    await client.sendTuyaCloudCommands('d1', []);
    await expect(
      client.discoverTuyaLan('00-0123456789abcdef0123456789abcdef-0123456789abcdef-01', { timeoutMs: 100 })
    ).rejects.toMatchObject({ status: 504 });
    expect(await client.connectTuyaLocal({ deviceId: 'd1', localKey: 'k1', version: '3.3' })).toEqual({
      deviceId: 'd1',
      dps: {},
    });
    await client.disconnectTuyaLocal('d1');
    await client.setTuyaLocalDps('d1', 1, true);
    await client.permitZigbeeJoin(60);
    await client.sendZigbeeCommand('0x1', { state: 'ON' });

    // Validation checks on commands
    await expect(client.runConsoleCommand('  ')).rejects.toThrow('Command required');
    await expect(client.publishMqtt('  ', {})).rejects.toThrow('MQTT topic required');
    await expect(
      client.configureTuyaCloud({ region: 'sg', clientId: '', clientSecret: '' })
    ).rejects.toThrow();
    await expect(
      client.configureTuyaCloud({ region: 'sg', clientId: '', clientSecret: 'sec' })
    ).rejects.toThrow();
    await expect(
      client.configureTuyaCloud({ region: 'sg', clientId: 'id', clientSecret: '' })
    ).rejects.toThrow();
    await expect(
      client.connectTuyaLocal({ deviceId: '', localKey: 'k', version: '3.3' })
    ).rejects.toThrow();
    await expect(
      client.connectTuyaLocal({ deviceId: 'd1', localKey: 'k', ip: '127.0.0.1', version: '3.3' })
    ).rejects.toThrow('Loopback address');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: '1.3.0',
          coreKey: 'key-01',
          coreName: 'Core',
          uptimeSec: 99,
          cloudMqttStatus: {
            status: 'connected',
            brokerUrl: 'mqtts://b.test',
            coreKey: 'key-01',
            usernameSet: true,
            coalesceMs: 120,
            bridgedCount: 1,
            droppedCount: 0,
            commandsCount: 0,
          },
          mqttStatus: {
            status: 'connected',
            brokerUrl: 'mqtt://127.0.0.1:1883',
            protocolVersion: 5,
            messageCount: 1,
            topicsSeen: ['a/b'],
          },
          tuyaCloudStatus: {
            cloudStatus: 'connected',
            region: 'us',
            pulsarStatus: 'connected',
            clientIdSet: true,
          },
          tuyaLocalOnline: 2,
          discoveredLan: [{ id: 'lan1', ip: '192.168.1.9', version: '3.3' }],
          zigbeeOnline: true,
          zigbeePermitJoinSeconds: 15,
          tuyaDevices: [],
          zigbeeDevices: [],
          logs: [{ id: 'l1', timestamp: '2026', level: 'info', module: 'core', message: 'hi' }],
        }),
        { status: 200 }
      )
    );

    const onSnap = vi.fn();
    client.onSnapshot(onSnap);
    await client.configure({ url: 'http://127.0.0.1:8080', token: 'tok', coreKey: 'key-01' });
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    expect(onSnap).toHaveBeenCalledTimes(1);
    expect(client.getTransportMode()).toBe('hybrid');
    expect(client.getCachedLogs()).toHaveLength(1);

    // Non-object / empty snapshot optional fields
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          coreKey: 'key-01',
          version: '1.3.0',
          uptimeSec: 100,
          tuyaDevices: [],
          zigbeeOnline: false,
          zigbeeDevices: [],
          logs: undefined,
          discoveredLan: undefined,
        }),
        { status: 200 }
      )
    );
    await client.syncState();

    // fetchLogs (with params and without params), inspectDatabase (blank & named), runConsoleCommand
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          logs: [{ id: 'l2', timestamp: '2026', level: 'info', module: 'core', message: 'm' }],
        }),
        { status: 200 }
      )
    );
    expect(await client.fetchLogs({ module: 'core', level: 'info', limit: 5 })).toHaveLength(1);

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    expect(await client.fetchLogs({})).toEqual([]);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ tables: [], activeTable: 'devices', columns: [], rows: [] }), {
        status: 200,
      })
    );
    await client.inspectDatabase('devices', 10);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ tables: [], activeTable: 'devices', columns: [], rows: [] }), {
        status: 200,
      })
    );
    await client.inspectDatabase('  ');

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ output: 'ok', exitCode: 0, durationMs: 2 }), { status: 200 })
    );
    await client.runConsoleCommand('status');

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          cloudMqttStatus: {
            status: 'connected',
            brokerUrl: 'mqtts://b.test',
            coreKey: 'key-03',
            usernameSet: true,
            coalesceMs: 100,
            bridgedCount: 0,
            droppedCount: 0,
            commandsCount: 0,
          },
        }),
        { status: 200 }
      )
    );
    const cmStatus = await client.configureCloudMqtt({
      brokerUrl: 'mqtts://b.test',
      username: 'u',
      password: 'p',
    });
    expect(cmStatus.coreKey).toBe('key-03');

    // configureCloudMqtt with empty JSON & cloudMqttStatus with empty coreKey & missing httpBaseUrl
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          cloudMqttStatus: {
            status: 'connected',
            brokerUrl: 'mqtts://b.test',
            coreKey: '',
            usernameSet: false,
            coalesceMs: 120,
            bridgedCount: 0,
            droppedCount: 0,
            commandsCount: 0,
          },
        }),
        { status: 200 }
      )
    );
    await client.configureCloudMqtt({ brokerUrl: 'mqtts://b.test' });

    fetchSpy.mockResolvedValueOnce(new Response('', { status: 200 }));
    await client.configureCloudMqtt({ brokerUrl: 'mqtts://b.test' });

    // HTML 502 with <title> -> Cloud MQTT fallback
    fetchSpy.mockResolvedValueOnce(
      new Response('<html><head><title>502 Bad Gateway</title></head><body>err</body></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })
    );
    await client.syncTuyaCloud();

    // HTML 503 without <title> when Cloud MQTT bridge is disconnected
    vi.mocked(bridge.getStatus).mockReturnValue({
      status: 'disconnected',
      brokerUrl: '',
      usernameSet: false,
      clientGroup: 'g',
      useSharedSub: true,
      connectedCoreKeys: [],
      messageCount: 0,
    });
    fetchSpy.mockResolvedValueOnce(new Response('<!doctype html><title>internal-secret-host</title><body>down</body>', { status: 503 }));
    const htmlError = await client.syncState().catch((error: unknown) => error);
    expect(htmlError).toBeInstanceOf(Error);
    expect((htmlError as Error).message).toContain('HTML error page');
    expect((htmlError as Error).message).not.toContain('internal-secret-host');

    // Empty body 404, non-object JSON, '<unclosed' text, 400 fallback failure, & non-Error throws
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'panic' }), { status: 500 }));
    await expect(client.syncState()).rejects.toThrow('panic');

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ detail: '   ' }), { status: 400 }));
    await expect(client.publishMqtt('t/1', {})).rejects.toThrow('Core HTTP 400');

    fetchSpy.mockResolvedValueOnce(new Response('<unclosed-tag', { status: 400 }));
    await expect(client.syncState()).rejects.toThrow('Core HTTP 400');

    fetchSpy.mockResolvedValueOnce(new Response('null', { status: 400 }));
    await expect(client.syncState()).rejects.toThrow('Core HTTP 400');

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ title: 'Bad Input', detail: 'bad field', fieldErrors: { x: 'err' } }),
        { status: 400 }
      )
    );
    await expect(client.syncState()).rejects.toThrow('bad field');

    fetchSpy.mockResolvedValueOnce(new Response('not json', { status: 404 }));
    await expect(client.syncState()).rejects.toThrow('Core HTTP 404');

    fetchSpy.mockResolvedValueOnce(new Response('', { status: 400 }));
    await expect(client.syncState()).rejects.toThrow('Core HTTP 400');

    const headerlessErrRes = new Response('plain error', { status: 400 });
    headerlessErrRes.headers.delete('content-type');
    fetchSpy.mockResolvedValueOnce(headerlessErrRes);
    await expect(client.syncState()).rejects.toThrow('Core HTTP 400');

    fetchSpy.mockRejectedValueOnce('string-outage');
    await expect(client.syncState()).rejects.toThrow('unreachable');

    // Non-Error rejection inside configure() catch
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: 'Bad' }), { status: 400 })
    );
    await expect(client.configure({ url: 'http://127.0.0.1:8080', token: 'tok' })).rejects.toThrow();

    // Non-Error thrown cleanly on configure when syncState throws primitive
    const origSync = client.syncState.bind(client);
    vi.spyOn(client, 'syncState').mockRejectedValueOnce('raw-sync-fail');
    await expect(
      client.configure({ url: 'http://127.0.0.1:8080', token: 'tok' })
    ).rejects.toBe('raw-sync-fail');
    client.syncState = origSync;

    // Cloud MQTT state envelope ingestion & markCloudMqttPresence (with and without timestamp)
    client.setCoreKey('key-04');
    client.ingestCloudMqttState({ coreKey: 'key-04', online: false, timestamp: '' }, 'key-04');
    expect(client.getStatus().status).toBe('disconnected');
    client.ingestCloudMqttState({ coreKey: 'key-04', online: true, timestamp: '' }, 'key-04');
    expect(client.getStatus().status).toBe('connected');
    client.ingestCloudMqttState({
      coreKey: 'key-04',
      online: true,
      timestamp: '2026-01-01T00:00:02Z',
      snapshot: {
        version: '1.3.0',
        coreKey: 'key-04',
        coreName: 'N',
        uptimeSec: 1,
        mqttStatus: {
          status: 'connected',
          brokerUrl: 'mqtt://x',
          protocolVersion: 5,
          messageCount: 0,
          topicsSeen: undefined as unknown as string[],
        },
        tuyaLocalOnline: 0,
        discoveredLan: [],
        tuyaDevices: [],
        zigbeeOnline: false,
        zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [],
        logs: [],
      },
    }, 'key-04');
    const currentKey = client.getCoreKey();
    expect(client.ingestCloudMqttState({ coreKey: 'key-99', online: true, timestamp: '' }, 'key-04')).toBeUndefined();
    expect(client.getCoreKey()).toBe(currentKey);
    expect(client.ingestCloudMqttState({
      coreKey: 'key-04', online: true, timestamp: '', snapshot: {
        version: '1.3.0', coreKey: 'key-99', coreName: 'N', uptimeSec: 1, tuyaLocalOnline: 0,
        discoveredLan: [], tuyaDevices: [], zigbeeOnline: false, zigbeePermitJoinSeconds: 0,
        zigbeeDevices: [], logs: [],
      },
    }, 'key-04')).toBeUndefined();
    expect(client.getCoreKey()).toBe(currentKey);
    client.markCloudMqttPresence(true);
    client.markCloudMqttPresence(true);
    client.markCloudMqttPresence(false);
    expect(client.getNodeSummary(3).deviceCount).toBe(3);

    // HTTP-only client configure when connected bridge is absent (plus snapshot cloudMqttStatus branches & httpOnly configureCloudMqtt)
    const httpOnly = new RuangKitCoreClient({
      id: 'http-only',
      url: undefined,
      allowLoopbackForTest: true,
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: '1.3.0',
          uptimeSec: 10,
          cloudMqttStatus: {
            status: 'disconnected',
            brokerUrl: '',
            coreKey: '',
            usernameSet: false,
            coalesceMs: 120,
            bridgedCount: 0,
            droppedCount: 0,
            commandsCount: 0,
          },
          tuyaLocalOnline: 0,
          discoveredLan: [],
          tuyaDevices: [],
          zigbeeOnline: false,
          zigbeePermitJoinSeconds: 0,
          zigbeeDevices: [],
          logs: [],
        }),
        { status: 200 }
      )
    );
    await httpOnly.configure({
      url: 'http://127.0.0.1:8080',
      token: 'tok',
      transportMode: 'http',
    });
    expect(httpOnly.getTransportMode()).toBe('http');

    // httpOnly configureCloudMqtt returns fallback status when server returns {} and httpOnly has no coreKey
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    (httpOnly as unknown as { cloudMqttStatus?: unknown }).cloudMqttStatus = undefined;
    const cmFallback = await httpOnly.configureCloudMqtt({ brokerUrl: 'mqtts://b.test' });
    expect(cmFallback.coreKey).toBe('');

    // configureCloudMqtt with cloudMqttStatus when httpBaseUrl was cleared does not promote transportMode to hybrid
    const requestSpy = vi
      .spyOn(
        httpOnly as unknown as { request: (m: string, p: string, b?: unknown) => Promise<unknown> },
        'request'
      )
      .mockResolvedValueOnce({
        data: {
          cloudMqttStatus: {
            status: 'connected',
            brokerUrl: 'mqtts://b.test',
            coreKey: 'key-only',
            usernameSet: false,
            coalesceMs: 120,
            bridgedCount: 0,
            droppedCount: 0,
            commandsCount: 0,
          },
        },
        latencyMs: 1,
      });
    (httpOnly as unknown as { httpBaseUrl: string }).httpBaseUrl = '';
    await httpOnly.configureCloudMqtt({ brokerUrl: 'mqtts://b.test' });
    requestSpy.mockRestore();

    // HTTP 200 Tuya / Zigbee methods (with arrays and missing arrays)
    fetchSpy.mockImplementation(async () =>
      new Response(
        JSON.stringify({
          devices: [],
          dps: { '1': true },
          tuyaCloudStatus: {
            cloudStatus: 'connected',
            region: 'sg',
            pulsarStatus: 'connected',
            clientIdSet: true,
          },
        }),
        { status: 200 }
      )
    );
    await client.configureTuyaCloud({ region: 'sg', clientId: 'a', clientSecret: 'b' });
    await client.syncTuyaCloud();
    await client.sendTuyaCloudCommands('d1', [{ code: 'switch_1', value: true }]);
    await client.discoverTuyaLan();
    await client.connectTuyaLocal({
      deviceId: 'd1',
      localKey: 'lk',
      ip: '192.168.1.50',
      version: '3.3',
    });
    await client.disconnectTuyaLocal('d1');
    await client.setTuyaLocalDps('d1', 1, true);
    await client.permitZigbeeJoin(30);
    await client.sendZigbeeCommand('0x1', { state: 'ON' });

    // Re-test Tuya/Zigbee when HTTP response omits optional fields
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ dps: 'bad' }), { status: 200 }));
    expect(
      await client.configureTuyaCloud({ region: 'sg', clientId: 'a', clientSecret: 'b' })
    ).toEqual([]);
    expect(await client.syncTuyaCloud()).toEqual([]);
    expect((await client.discoverTuyaLan()).devices).toEqual([]);
    expect(await client.connectTuyaLocal({ deviceId: 'd1', localKey: 'lk', version: '3.3' })).toEqual({
      deviceId: 'd1',
      dps: {},
    });

    client.clearCachedLogs();
    client.disconnect();
    expect(client.getStatus().status).toBe('unconfigured');
  });
});

describe('RuangKitCoreClient Tuya IR proxy transport', () => {
  it('preserves Core 202 status and typed error code/stage/retryable from real HTTP responses', async () => {
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({
        version: '1.3.0', coreName: 'Core', uptimeSec: 1, tuyaLocalOnline: 0,
        zigbeeOnline: false, zigbeePermitJoinSeconds: 0, logs: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    );
    await client.configure({ url: 'http://127.0.0.1:4321', token: 'tok' });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'op-1', state: 'waiting' }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      })
    );
    expect(await client.tuyaIrRequest('POST', '/api/v1/tuya/local/ir/learn', {}, 'tp')).toEqual({
      status: 202,
      data: { id: 'op-1', state: 'waiting' },
      latencyMs: expect.any(Number),
    });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({
        type: 'https://ruangkit.io/problems/ir-operation-conflict',
        title: 'IR operation conflict',
        status: 409,
        detail: 'TUYA_IR_SESSION_BUSY',
        errorCode: 'TUYA_IR_SESSION_BUSY',
        stage: 'arbiter',
        retryable: true,
        traceId: 'abcd1234',
      }), { status: 409, headers: { 'content-type': 'application/problem+json' } })
    );
    let thrown: unknown;
    try {
      await client.tuyaIrRequest('POST', '/api/v1/tuya/local/ir/learn', {});
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toMatchObject({
      status: 409,
      title: 'IR operation conflict',
      detail: 'TUYA_IR_SESSION_BUSY',
      slug: 'core-tuya-ir-session-busy',
      errorCode: 'TUYA_IR_SESSION_BUSY',
      stage: 'arbiter',
      retryable: true,
    });
  });
});

describe('RuangKitCoreClient canonical device commands', () => {
  afterEach(() => vi.restoreAllMocks());

  it('posts capability/value commands with a generated request id to the canonical endpoint', async () => {
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      version: '1.3.0', coreName: 'Core', uptimeSec: 1, tuyaLocalOnline: 0,
      zigbeeOnline: false, zigbeePermitJoinSeconds: 0, logs: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await client.configure({ url: 'http://127.0.0.1:4321', token: 'tok' });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'cmd_0123456789abcdef0123456789abcdef',
      status: 'accepted',
    }), { status: 202, headers: { 'content-type': 'application/json' } }));
    const submitted = await client.sendDeviceCommand('d_0123456789abcdef01234567', 'power', true, 'tp');
    expect(submitted).toMatchObject({ id: 'cmd_0123456789abcdef0123456789abcdef', status: 'accepted' });
    expect(submitted.requestId).toMatch(/^devcmd_[0-9a-f]{32}$/);
    const [url, init] = fetchSpy.mock.calls.at(-1)!;
    expect(String(url)).toContain('/api/v1/devices/d_0123456789abcdef01234567/command');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.capability).toBe('power');
    expect(body.value).toBe(true);
    expect(body.requestId).toMatch(/^devcmd_[0-9a-f]{32}$/);
    const unconfigured = new RuangKitCoreClient();
    await expect(unconfigured.sendDeviceCommand('d_0123456789abcdef01234567', 'power', true)).rejects.toMatchObject({
      slug: 'core-unconfigured',
    });
    await expect(unconfigured.getCommandStatus('cmd_0123456789abcdef0123456789abcdef')).rejects.toMatchObject({
      slug: 'core-unconfigured',
    });
  });

  it('reads known command journal status through the local Core command endpoint without vendor transport', async () => {
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      version: '1.3.0', coreName: 'Core', uptimeSec: 1, tuyaLocalOnline: 0,
      zigbeeOnline: false, zigbeePermitJoinSeconds: 0, logs: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await client.configure({ url: 'http://127.0.0.1:4321', token: 'tok' });
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'cmd_0123456789abcdef0123456789abcdef',
      status: 'unknown',
      errorCode: 'TUYA_UNKNOWN_OUTCOME',
      errorKind: 'unknown_outcome',
      updatedAt: '2026-01-01T00:00:10.000Z',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const journal = await client.getCommandStatus('cmd_0123456789abcdef0123456789abcdef', 'tp');
    expect(journal).toMatchObject({
      id: 'cmd_0123456789abcdef0123456789abcdef',
      status: 'unknown',
      errorCode: 'TUYA_UNKNOWN_OUTCOME',
    });
    const [url, init] = fetchSpy.mock.calls.at(-1)!;
    expect(String(url)).toContain('/api/v1/commands/cmd_0123456789abcdef0123456789abcdef');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    await expect(client.getCommandStatus('../status', 'tp')).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('RuangKitCoreClient manual Cloud endpoints and configuration fields', () => {
  afterEach(() => vi.restoreAllMocks());

  it('calls explicit refresh/verify/usage endpoints and forwards quota policy fields without hidden calls', async () => {
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const json = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    fetchSpy.mockResolvedValueOnce(json({
      version: '1.3.0', coreName: 'Core', uptimeSec: 1, tuyaLocalOnline: 0,
      zigbeeOnline: false, zigbeePermitJoinSeconds: 0, logs: [],
    }));
    await client.configure({ url: 'http://127.0.0.1:4321', token: 'tok' });
    fetchSpy.mockResolvedValueOnce(json({ ok: true, devices: [], tuyaCloudStatus: { cloudStatus: 'configured' } }));
    await client.configureTuyaCloud({
      region: 'sg', clientId: 'id', clientSecret: 'secret', uid: 'u',
      enabled: true, localDailyBudget: 25, refreshCooldownSeconds: 8,
    });
    const configCall = fetchSpy.mock.calls.at(-1)!;
    expect(JSON.parse(String(configCall[1]?.body))).toMatchObject({
      region: 'sg', clientId: 'id', clientSecret: 'secret', uid: 'u',
      enabled: true, localDailyBudget: 25, refreshCooldownSeconds: 8,
    });
    const before = fetchSpy.mock.calls.length;
    fetchSpy.mockResolvedValueOnce(json({ ok: true, observedAt: '2026-12-31T00:00:00.000Z' }));
    expect(await client.refreshTuyaCloudDevice('d_0123456789abcdef01234567', { force: true }, 'tp-refresh')).toEqual({
      ok: true, observedAt: '2026-12-31T00:00:00.000Z',
    });
    const refreshCall = fetchSpy.mock.calls.at(-1)!;
    expect(String(refreshCall[0])).toContain('/api/v1/tuya/cloud/devices/d_0123456789abcdef01234567/refresh');
    expect(JSON.parse(String(refreshCall[1]?.body))).toEqual({ force: true });
    fetchSpy.mockResolvedValueOnce(json({ ok: true, verifiedAt: '2026-12-31T00:00:01.000Z' }));
    await client.verifyTuyaCloud({ force: false }, 'tp-verify');
    const verifyCall = fetchSpy.mock.calls.at(-1)!;
    expect(String(verifyCall[0])).toContain('/api/v1/tuya/cloud/verify');
    expect(JSON.parse(String(verifyCall[1]?.body))).toEqual({ force: false });
    fetchSpy.mockResolvedValueOnce(json({ manualOnly: true, today: { attempts: 2 } }));
    const usage = await client.tuyaCloudRequest<{ manualOnly: boolean }>(
      'GET', '/api/v1/tuya/cloud/usage', undefined, 'tp-usage'
    );
    expect(usage).toEqual({ status: 200, data: { manualOnly: true, today: { attempts: 2 } } });
    expect(fetchSpy.mock.calls.length - before).toBe(3);
    const unconfigured = new RuangKitCoreClient();
    await expect(unconfigured.refreshTuyaCloudDevice('d_0123456789abcdef01234567', {})).rejects.toMatchObject({
      slug: 'core-unconfigured',
    });
    await expect(unconfigured.verifyTuyaCloud({})).rejects.toMatchObject({ slug: 'core-unconfigured' });
    await expect(unconfigured.tuyaCloudRequest('GET', '/api/v1/tuya/cloud/usage', undefined)).rejects.toMatchObject({
      slug: 'core-unconfigured',
    });
  });
  it('preserves previous HTTP config when a reconfigure fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const okBody = {
      version: '1.0',
      coreName: 'C',
      uptimeSec: 1,
      tuyaLocalOnline: 0,
      discoveredLan: [],
      tuyaDevices: [],
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [],
      logs: [],
    };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    fetchSpy.mockResolvedValueOnce(json(okBody));
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    await client.configure({ url: 'http://127.0.0.1:8080', token: 'tok', transportMode: 'http' });

    fetchSpy.mockRejectedValueOnce(new Error('network down'));
    await expect(
      client.configure({ url: 'http://127.0.0.1:9999', token: 'newtok', transportMode: 'http' })
    ).rejects.toThrow();

    fetchSpy.mockResolvedValueOnce(json({ ...okBody, uptimeSec: 2 }));
    await client.syncState();
    expect(String(fetchSpy.mock.calls.at(-1)?.[0])).toContain('127.0.0.1:8080');
  });

  it('keeps persisted startup config after a transient configure failure', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const okBody = {
      version: '1.0',
      coreName: 'C',
      uptimeSec: 1,
      tuyaLocalOnline: 0,
      discoveredLan: [],
      tuyaDevices: [],
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [],
      logs: [],
    };
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    fetchSpy.mockRejectedValueOnce(new Error('boom'));
    const client = new RuangKitCoreClient({ allowLoopbackForTest: true });
    await expect(
      client.configure({ url: 'http://127.0.0.1:8080', token: 'tok', transportMode: 'http' })
    ).rejects.toThrow();

    fetchSpy.mockResolvedValueOnce(json(okBody));
    await client.syncState();
    expect(String(fetchSpy.mock.calls.at(-1)?.[0])).toContain('127.0.0.1:8080');
  });

});

