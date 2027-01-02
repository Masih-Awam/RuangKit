import { describe, it, expect, vi, afterEach } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/SqliteDatabase.ts';
import { SqliteCoreRepository } from '../../src/infrastructure/repositories.ts';
import { RuangKitCoreRegistry } from '../../src/infrastructure/RuangKitCoreRegistry.ts';
import type { ICloudMqttBridge } from '../../src/domain/ports.ts';

function makeMockBridge(): ICloudMqttBridge {
  return {
    getStatus: vi.fn(() => ({
      status: 'connected' as const,
      brokerUrl: 'mqtts://b.test:8883',
      usernameSet: true,
      clientGroup: 'grp',
      useSharedSub: true,
      connectedCoreKeys: ['pre_key'],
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

describe('server/infrastructure/RuangKitCoreRegistry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('covers persistence, event forwarding, key/mode upsert sync, rollback, and removal', async () => {
    const db = openSqliteDatabase(':memory:');
    const coreRepo = new SqliteCoreRepository(db);
    await coreRepo.upsert({
      id: 'pre-saved',
      name: 'Pre',
      url: '',
      token: '',
      coreKey: 'pre_key',
      transportMode: 'cloud-mqtt',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });

    const bridge = makeMockBridge();
    const registry = new RuangKitCoreRegistry({
      coreRepo,
      cloudMqttBridge: bridge,
      allowLoopbackForTest: true,
    });

    const events: string[] = [];
    const uList = [
      registry.onStatus((id) => events.push(`status:${id}`)),
      registry.onLog((id) => events.push(`log:${id}`)),
      registry.onMqttPacket((id) => events.push(`pkt:${id}`)),
      registry.onMqttStatus((id) => events.push(`mqtt:${id}`)),
      registry.onTuyaLocalData((id) => events.push(`tdata:${id}`)),
      registry.onTuyaLocalConnection((id) => events.push(`tconn:${id}`)),
      registry.onZigbeeData((id) => events.push(`zb:${id}`)),
      registry.onSnapshot((id) => events.push(`snap:${id}`)),
    ];

    expect(registry.findClientByCoreKey('   ')).toBeUndefined();
    await registry.init();
    expect(registry.findClientByCoreKey('pre_key')?.id).toBe('pre-saved');
    expect(registry.findClientByCoreKey('nope')).toBeUndefined();
    expect(registry.getDefaultCoreId()).toBe('pre-saved');
    expect(registry.listNodes()).toHaveLength(1);
    expect(registry.getOwnerId('pre-saved')).toBeUndefined();
    expect(await registry.listNodesForOwner('some-admin')).toEqual([]);

    // Trigger status listener with changed coreKey so existing record is updated in repo
    registry.getClient('pre-saved')?.setCoreKey('pre_key_v2');
    await vi.waitFor(async () => {
      expect((await coreRepo.findById('pre-saved'))?.coreKey).toBe('pre_key_v2');
    });
    await expect(
      registry.addOrConfigureCore({ name: 'Duplicate Key', coreKey: 'pre_key_v2', transportMode: 'cloud-mqtt' })
    ).rejects.toMatchObject({ slug: 'core-key-conflict', status: 409 });

    // New invalid core without name uses default "Core N" and empty URL -> 'http' mode, then rolls back registration
    await expect(registry.addOrConfigureCore({ url: '  ', token: '' })).rejects.toThrow();
    expect(registry.listNodes()).toHaveLength(1);

    // Existing core invalid configure does NOT remove existing client
    await expect(
      registry.addOrConfigureCore({ id: 'pre-saved', url: 'http://127.0.0.1:9999', token: '' })
    ).rejects.toThrow();
    expect(registry.getClient('pre-saved')).toBeTruthy();

    // Remove core that only exists in repo (covers unregisterClient missing client/unsubs + removeCore repo existence check)
    await coreRepo.upsert({
      id: 'repo-only',
      name: 'Repo Only',
      url: '',
      token: '',
      coreKey: '',
      transportMode: 'http',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    expect(await registry.removeCore('repo-only')).toBe(true);

    // Reconfigure existing cloud-mqtt core without explicit coreKey (inherits from existingRecord)
    await registry.addOrConfigureCore({
      id: 'pre-saved',
      transportMode: 'cloud-mqtt',
    });

    // Add Cloud MQTT core succeeds (and cover client.getCoreKey() || resolvedCoreKey fallback)
    const addedMqtt = await registry.addOrConfigureCore({
      name: 'MQTT Core',
      coreKey: 'mqtt_01',
      transportMode: 'cloud-mqtt',
    });
    expect(addedMqtt.client.getTransportMode()).toBe('cloud-mqtt');
    vi.spyOn(addedMqtt.client, 'getCoreKey').mockReturnValueOnce('').mockReturnValueOnce('');
    await registry.addOrConfigureCore({
      id: addedMqtt.client.id,
      coreKey: 'mqtt_01',
      transportMode: 'cloud-mqtt',
    });

    // Add HTTP core succeeds
    const fetchOnce = vi.fn(async () =>
        new Response(
          JSON.stringify({
            version: '1.3.0',
            coreKey: 'http_01',
            coreName: 'HTTP Core',
            uptimeSec: 12,
            tuyaLocalOnline: 0,
            discoveredLan: [],
            tuyaDevices: [],
            zigbeeOnline: false,
            zigbeePermitJoinSeconds: 0,
            zigbeeDevices: [],
            logs: [{ id: 'cl1', timestamp: '2026', level: 'info', module: 'core', message: 'boot' }],
          }),
          { status: 200 }
        ));
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchOnce);
    const addedHttp = await registry.addOrConfigureCore({
      id: 'http-core',
      name: 'HTTP Core',
      url: 'http://127.0.0.1:8080',
      token: 'tok',
    });
    expect(addedHttp.snapshot?.coreKey).toBe('http_01');
    expect(fetchOnce).toHaveBeenCalledTimes(1);
    expect(await registry.getAllCachedLogs()).toHaveLength(1);

    // HTTP core reconfigure when snapshot.logs is undefined & getCoreKey returns empty
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: '1.3.0',
          coreKey: 'http_01',
          coreName: 'HTTP Core',
          uptimeSec: 13,
          tuyaLocalOnline: 0,
          zigbeeOnline: false,
          logs: undefined,
        }),
        { status: 200 }
      )
    );
    const getKeySpy = vi.spyOn(addedHttp.client, 'getCoreKey').mockReturnValue('');
    const reconf = await registry.addOrConfigureCore({
      id: 'http-core',
      url: 'http://127.0.0.1:8080',
      token: 'tok',
    });
    // Omitting coreKey when core already has an established identity fails closed
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: '1.3.0',
          coreName: 'HTTP Core',
          uptimeSec: 13,
          tuyaLocalOnline: 0,
          zigbeeOnline: false,
        }),
        { status: 200 }
      )
    );
    await expect(registry.addOrConfigureCore({
      id: 'http-core',
      url: 'http://127.0.0.1:8080',
      token: 'tok',
    })).rejects.toThrow(/Core Identity Mismatch|omitted its registered Core Key/);
    const oldUrlDisplay = reconf.client.getStatus().urlDisplay;
    await expect(registry.addOrConfigureCore({
      id: 'http-core',
      name: 'Bad Reconfigure',
      url: 'not-a-valid-url',
      token: 'replacement-token',
    })).rejects.toThrow();
    expect(reconf.client.getStatus().urlDisplay).toBe(oldUrlDisplay);
    expect(reconf.client.getName()).toBe('HTTP Core');
    const emptyRegistry = new RuangKitCoreRegistry({
      coreRepo: new SqliteCoreRepository(openSqliteDatabase(':memory:')),
    });
    expect(emptyRegistry.getDefaultCoreId()).toBe('');

    const syncSpy = vi.spyOn(addedHttp.client, 'syncState').mockResolvedValue({
      version: '1.3.0',
      coreName: 'HTTP Core',
      uptimeSec: 14,
      tuyaLocalOnline: 0,
      discoveredLan: [],
      tuyaDevices: [],
      zigbeeOnline: false,
      zigbeePermitJoinSeconds: 0,
      zigbeeDevices: [],
      logs: undefined as unknown as [],
    });
    await registry.addOrConfigureCore({
      id: 'http-core',
      url: 'http://127.0.0.1:8080',
      token: 'tok',
    });
    syncSpy.mockRestore();
    getKeySpy.mockRestore();
    expect(reconf.client.id).toBe('http-core');

    // Trigger client internal callbacks to cover registry listener forwarding
    const c = addedHttp.client as unknown as {
      logListeners: Set<(e: unknown) => void>;
      mqttPacketListeners: Set<(e: unknown) => void>;
      mqttStatusListeners: Set<(e: unknown) => void>;
      tuyaDataListeners: Set<(e: unknown) => void>;
      tuyaConnListeners: Set<(id: string, on: boolean) => void>;
      zigbeeDataListeners: Set<(e: unknown) => void>;
      snapshotListeners: Set<(e: unknown) => void>;
      coreKey: string;
    };
    c.logListeners.forEach((fn) =>
      fn({ id: 'l-fwd', timestamp: '2026', level: 'info', module: 'core', message: 'x' })
    );
    c.mqttPacketListeners.forEach((fn) => fn({ topic: 'a/b', payloadText: '{}' }));
    c.mqttStatusListeners.forEach((fn) =>
      fn({ status: 'connected', brokerUrl: 'x', protocolVersion: 5, messageCount: 0, topicsSeen: [] })
    );
    c.tuyaDataListeners.forEach((fn) =>
      fn({ coreId: 'http-core', deviceId: 'd1', dps: {}, online: true, receivedAtIso: '2026' })
    );
    c.tuyaConnListeners.forEach((fn) => fn('d1', true));
    c.zigbeeDataListeners.forEach((fn) =>
      fn({
        coreId: 'http-core',
        ieeeAddress: '0x1',
        friendlyName: 'z',
        online: true,
        metrics: {},
        receivedAtIso: '2026',
      })
    );
    c.coreKey = 'http_02';
    c.snapshotListeners.forEach((fn) =>
      fn({
        logs: [{ id: 'l-snap', timestamp: '2026', level: 'info', module: 'core', message: 's' }],
      })
    );
    c.snapshotListeners.forEach((fn) => fn({ logs: undefined }));

    expect(events).toContain('log:http-core');
    expect(events).toContain('pkt:http-core');
    expect(events).toContain('mqtt:http-core');
    expect(events).toContain('tdata:http-core');
    expect(events).toContain('tconn:http-core');
    expect(events).toContain('zb:http-core');
    expect(events).toContain('snap:http-core');

    await registry.clearAllCachedLogs('http-core');
    await registry.clearAllCachedLogs();
    // Log emitted when core row is absent in repo skips appendLog
    const findSpy = vi.spyOn(coreRepo, 'findById').mockResolvedValueOnce(undefined);
    c.logListeners.forEach((fn) =>
      fn({ id: 'l-orphan', timestamp: '2026', level: 'info', module: 'core', message: 'orphan' })
    );
    findSpy.mockRestore();
    expect(await registry.removeCore('missing')).toBe(false);
    expect(await registry.removeCore('http-core')).toBe(true);
    for (const u of uList) u();
    db.close();
  });

  it('requires a fresh bearer token when the configured Core origin changes', async () => {
    const db = openSqliteDatabase(':memory:');
    const coreRepo = new SqliteCoreRepository(db);
    await coreRepo.upsert({
      id: 'owned-core',
      name: 'Owned Core',
      url: 'https://trusted.example',
      token: 'old-token',
      coreKey: '',
      transportMode: 'http',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    const registry = new RuangKitCoreRegistry({ coreRepo, allowLoopbackForTest: true });
    await expect(
      registry.addOrConfigureCore({ id: 'owned-core', url: 'https://attacker.example', token: '' })
    ).rejects.toThrow('A new Core token is required when the Core URL changes.');
    db.close();
  });

  it('disconnects all registered Core clients on closeAll', async () => {
    const db = openSqliteDatabase(':memory:');
    const coreRepo = new SqliteCoreRepository(db);
    await coreRepo.upsert({
      id: 'close-core',
      name: 'Close Core',
      url: '',
      token: '',
      coreKey: 'close_key',
      transportMode: 'cloud-mqtt',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    });
    const registry = new RuangKitCoreRegistry({ coreRepo, cloudMqttBridge: makeMockBridge() });
    await registry.init();
    const client = registry.getClient('close-core');
    expect(client).toBeTruthy();
    const disconnect = vi.spyOn(client!, 'disconnect');

    registry.closeAll();

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(registry.getClient('close-core')).toBeUndefined();
    expect(registry.getDefaultCoreId()).toBe('');
    db.close();
  });
});
