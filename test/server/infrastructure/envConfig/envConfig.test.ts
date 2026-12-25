import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  resolveSafeDbPath,
  loadServerEnv,
  isValidCoreKey,
  validateBrokerUrl,
  validateCoreUrl,
  validateTuyaLocalIp,
  isPrivateOrLoopbackIp,
  validateResolvedPublicHost,
  createPinnedPublicDispatcher,
} from '../../../../server/infrastructure/envConfig.ts';

describe('server/infrastructure/envConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('resolves safe database paths and loads environment configuration', () => {
    expect(resolveSafeDbPath(':memory:')).toBe(':memory:');
    expect(resolveSafeDbPath('data/custom.db')).toBe(path.resolve(process.cwd(), 'data/custom.db'));
    expect(resolveSafeDbPath('../../etc/passwd')).toBe(
      path.resolve(process.cwd(), 'data', 'ruangkit.db')
    );
    expect(resolveSafeDbPath('settings.json')).toBe(path.resolve(process.cwd(), 'data', 'ruangkit.db'));
    expect(resolveSafeDbPath('data/nested/elsewhere.db')).toBe(path.resolve(process.cwd(), 'data', 'ruangkit.db'));
    expect(resolveSafeDbPath()).toBe(path.resolve(process.cwd(), 'data', 'ruangkit.db'));

    vi.stubEnv('PORT', '4567');
    vi.stubEnv('RUANGKIT_DB_PATH', ':memory:');
    vi.stubEnv('CLOUD_MQTT_URL', ' mqtt://broker.hivemq.com:1883 ');
    vi.stubEnv('CLOUD_MQTT_USER', ' user1 ');
    vi.stubEnv('CLOUD_MQTT_PASS', 'pass1');
    vi.stubEnv('BOOTSTRAP_ADMIN_NAME', 'First Admin');
    vi.stubEnv('BOOTSTRAP_ADMIN_EMAIL', 'admin@example.com');
    vi.stubEnv('BOOTSTRAP_ADMIN_PASSWORD', 'bootstrap-secret');
    expect(loadServerEnv()).toEqual({
      port: 4567,
      dbPath: ':memory:',
      cloudMqttUrl: 'mqtt://broker.hivemq.com:1883',
      cloudMqttUsername: 'user1',
      cloudMqttPassword: 'pass1',
      bootstrapAdminName: 'First Admin',
      bootstrapAdminEmail: 'admin@example.com',
      bootstrapAdminPassword: 'bootstrap-secret',
      publicBaseUrl: '',
      allowedOrigins: [],
    });

    vi.stubEnv('PORT', 'invalid');
    vi.stubEnv('CLOUD_MQTT_URL', '');
    vi.stubEnv('CLOUD_MQTT_USER', '');
    vi.stubEnv('CLOUD_MQTT_PASS', '');
    expect(loadServerEnv().port).toBe(3000);
    expect(loadServerEnv().cloudMqttUrl).toBe('');
  });

  it('blocks IPv4-mapped, expanded IPv6, CGNAT, multicast, and private DNS results', async () => {
    for (const host of ['::ffff:127.0.0.1', '::ffff:169.254.169.254', '0:0:0:0:0:0:0:1', 'fe90::1', '100.64.1.2', '224.0.0.1']) {
      expect(isPrivateOrLoopbackIp(host), host).toBe(true);
    }
    await expect(validateResolvedPublicHost('rebind.example', async () => [
      { address: '8.8.8.8' }, { address: '::ffff:192.168.1.4' },
    ])).rejects.toThrow();
    await expect(validateResolvedPublicHost('public.example', async () => [{ address: '8.8.8.8' }])).resolves.toBeUndefined();
    const dispatcher = await createPinnedPublicDispatcher('pinned.example', async () => [{ address: '8.8.8.8', family: 4 }]);
    await expect(dispatcher.close()).resolves.toBeNull();
    await expect(createPinnedPublicDispatcher('rebind.example', async () => [{ address: '127.0.0.1', family: 4 }])).rejects.toThrow();
  });

  it('validates core keys, MQTT broker URLs, Core HTTP URLs, and Tuya LAN IPs with SSRF protection', () => {
    expect(isValidCoreKey('core_01')).toBe(true);
    expect(isValidCoreKey('ab')).toBe(false);

    expect(validateBrokerUrl('not-a-url').ok).toBe(false);
    expect(validateBrokerUrl('https://broker.example.com').ok).toBe(false);
    expect(validateBrokerUrl('mqtt://broker.example.com:1883').ok).toBe(false);
    expect(validateBrokerUrl('ws://broker.example.com/mqtt').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://localhost:8883').ok).toBe(false);
    expect(validateBrokerUrl('wss://core.local/mqtt').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://127.0.0.1:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://10.0.0.5:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://0.0.0.0:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://169.254.169.254:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://169.253.1.1:8883').ok).toBe(true);
    expect(validateBrokerUrl('mqtts://172.16.5.1:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://172.15.5.1:8883').ok).toBe(true);
    expect(validateBrokerUrl('mqtts://172.32.5.1:8883').ok).toBe(true);
    expect(validateBrokerUrl('mqtts://192.168.1.5:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://192.167.1.5:8883').ok).toBe(true);
    expect(validateBrokerUrl('mqtts://[::1]:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://[fc00::1]:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://[fd12::1]:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://[fe80::1]:8883').ok).toBe(false);
    expect(validateBrokerUrl('mqtts://[2001:4860:4860::8888]:8883').ok).toBe(true);
    expect(validateBrokerUrl('mqtts://broker.hivemq.com:8883').ok).toBe(true);

    expect(validateCoreUrl('not-url').ok).toBe(false);
    expect(validateCoreUrl('ftp://core.example.com').ok).toBe(false);
    expect(validateCoreUrl('https://user:pass@core.example.com').ok).toBe(false);
    expect(validateCoreUrl('https://:pass@core.example.com').ok).toBe(false);
    expect(validateCoreUrl('http://').ok).toBe(false);
    expect(validateCoreUrl('http://127.0.0.1:8080').ok).toBe(false);
    expect(validateCoreUrl('http://127.0.0.1:8080', { allowLoopbackForTest: true })).toEqual({
      ok: true,
      httpUrl: 'http://127.0.0.1:8080',
      originDisplay: 'http://127.0.0.1:8080',
    });
    expect(validateCoreUrl('https://core.example.com/sub/')).toEqual({
      ok: true,
      httpUrl: 'https://core.example.com/sub',
      originDisplay: 'https://core.example.com',
    });

    // Empty hostname guard when URL parser produces blank hostname
    const RealUrl = globalThis.URL;
    vi.stubGlobal(
      'URL',
      class FakeEmptyHostUrl {
        protocol = 'https:';
        username = '';
        password = '';
        hostname = '';
        host = '';
        pathname = '/';
        constructor(_raw: string) {}
      } as unknown as typeof URL
    );
    expect(validateCoreUrl('https:///path').ok).toBe(false);
    vi.stubGlobal('URL', RealUrl);

    expect(validateTuyaLocalIp('not-ip').ok).toBe(false);
    expect(validateTuyaLocalIp('127.0.0.1').ok).toBe(false);
    expect(validateTuyaLocalIp('0.0.0.1').ok).toBe(false);
    expect(validateTuyaLocalIp('169.254.1.10').ok).toBe(false);
    expect(validateTuyaLocalIp('169.253.1.10')).toEqual({ ok: true, ip: '169.253.1.10' });
    expect(validateTuyaLocalIp('192.168.1.55')).toEqual({ ok: true, ip: '192.168.1.55' });
  });
});
