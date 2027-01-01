import crypto from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { createTraceparent, nowIso } from '@ruangkit/contracts';
import type { CloudMqttBrokerState } from '@ruangkit/contracts';
import { badGatewayError, validationError } from '../domain/errors.ts';
import type {
  CloudCommandAckEnvelope,
  CloudCoreStateEnvelope,
  CloudMqttConnectConfig,
  CloudTelemetryBatchEnvelope,
  ICloudMqttBridge,
  ICloudMqttRepository,
  StoredCloudMqttConfig,
} from '../domain/ports.ts';
import { isValidCoreKey, resolvePublicAddresses, validateBrokerUrl, validateResolvedPublicHost } from './envConfig.ts';

interface CloudMqttBridgeOptions {
  repo?: ICloudMqttRepository;
  envSeed?: {
    brokerUrl?: string;
    username?: string;
    password?: string;
  };
  allowLoopbackForTest?: boolean;
  resolvePublicHost?: (host: string) => Promise<void>;
  resolvePublicAddresses?: (host: string) => Promise<Array<{ address: string; family: number }>>;
}

const GROUP_RE = /^[a-zA-Z0-9_-]{2,32}$/;
const MAX_ACTIVE_CORE_KEYS = 1024;
const MAX_CLOUD_TELEMETRY_PACKETS = 256;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function signCloudCommand(
  key: string,
  requestId: string,
  coreKey: string,
  action: string,
  payload: Record<string, unknown>,
  sentAtIso: string
): string {
  return crypto
    .createHmac('sha256', key)
    .update(`${requestId}\n${coreKey}\n${action}\n${canonicalJson(payload)}\n${sentAtIso}`)
    .digest('hex');
}

export function buildCloudMqttSubscriptions(clientGroup: string, useSharedSub: boolean): string[] {
  const baseTopics = [
    'ruangkit/v1/cores/+/telemetry',
    'ruangkit/v1/cores/+/state',
    'ruangkit/v1/cores/+/ack',
  ];
  if (!useSharedSub) return baseTopics;
  const safeGroup = GROUP_RE.test(clientGroup) ? clientGroup : 'ruangkit-cloud';
  return baseTopics.map((t) => `$share/${safeGroup}/${t}`);
}

export class CloudMqttClient implements ICloudMqttBridge {
  private readonly repo?: ICloudMqttRepository;
  private readonly allowLoopbackForTest: boolean;
  private readonly resolvePublicHost: (host: string) => Promise<void>;
  private readonly resolvePublicAddresses: (host: string) => Promise<Array<{ address: string; family: number }>>;
  private client: MqttClient | null = null;
  private persisted: StoredCloudMqttConfig | undefined;

  private status: CloudMqttBrokerState = {
    status: 'unconfigured',
    brokerUrl: '',
    usernameSet: false,
    clientGroup: 'ruangkit-cloud',
    useSharedSub: true,
    connectedCoreKeys: [],
    messageCount: 0,
  };

  private readonly activeCoreKeys = new Map<string, boolean>();
  private subscriptionsReady = false;
  private connectGeneration = 0;
  private readonly statusListeners = new Set<(status: CloudMqttBrokerState) => void>();
  private readonly telemetryListeners = new Set<
    (coreKey: string, batch: CloudTelemetryBatchEnvelope) => void
  >();
  private readonly stateListeners = new Set<
    (coreKey: string, state: CloudCoreStateEnvelope) => void
  >();
  private readonly ackListeners = new Set<
    (coreKey: string, ack: CloudCommandAckEnvelope) => void
  >();

  private readonly envSeed?: CloudMqttBridgeOptions['envSeed'];

  constructor(options: CloudMqttBridgeOptions = {}) {
    this.repo = options.repo;
    this.envSeed = options.envSeed;
    this.allowLoopbackForTest = Boolean(options.allowLoopbackForTest);
    this.resolvePublicHost = options.resolvePublicHost ?? validateResolvedPublicHost;
    this.resolvePublicAddresses = options.resolvePublicAddresses ?? resolvePublicAddresses;
  }

  async init(): Promise<void> {
    let saved = await this.repo?.get();
    if (!saved && this.envSeed?.brokerUrl) {
      saved = {
        brokerUrl: this.envSeed.brokerUrl,
        username: this.envSeed.username || '',
        password: this.envSeed.password || '',
        clientGroup: 'ruangkit-cloud',
        useSharedSub: true,
        updatedAt: nowIso(),
      };
      await this.repo?.save(saved);
    }

    if (saved?.brokerUrl) {
      this.persisted = saved;
      await this.configure(
        {
          brokerUrl: saved.brokerUrl,
          username: saved.username,
          password: saved.password,
          clientGroup: saved.clientGroup,
          useSharedSub: saved.useSharedSub,
        },
        createTraceparent()
      ).catch(() => {});
    }
  }

  private rememberActiveCore(coreKey: string, isOnline: boolean): boolean | undefined {
    const previous = this.activeCoreKeys.get(coreKey);
    this.activeCoreKeys.delete(coreKey);
    this.activeCoreKeys.set(coreKey, isOnline);
    while (this.activeCoreKeys.size > MAX_ACTIVE_CORE_KEYS) {
      const oldest = this.activeCoreKeys.keys().next().value;
      if (oldest === undefined) break;
      this.activeCoreKeys.delete(oldest);
    }
    return previous;
  }

  getStatus(): CloudMqttBrokerState {
    return {
      ...this.status,
      connectedCoreKeys: Array.from(this.activeCoreKeys.entries())
        .filter(([, online]) => online)
        .map(([k]) => k),
    };
  }

  getPersistedConfig(): StoredCloudMqttConfig | undefined {
    return this.persisted;
  }

  onStatus(listener: (status: CloudMqttBrokerState) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onTelemetry(listener: (coreKey: string, batch: CloudTelemetryBatchEnvelope) => void): () => void {
    this.telemetryListeners.add(listener);
    return () => this.telemetryListeners.delete(listener);
  }

  onCoreState(listener: (coreKey: string, state: CloudCoreStateEnvelope) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onAck(listener: (coreKey: string, ack: CloudCommandAckEnvelope) => void): () => void {
    this.ackListeners.add(listener);
    return () => this.ackListeners.delete(listener);
  }

  private emitStatus(patch: Partial<CloudMqttBrokerState>): void {
    this.status = {
      ...this.status,
      ...patch,
      connectedCoreKeys: Array.from(this.activeCoreKeys.entries())
        .filter(([, online]) => online)
        .map(([k]) => k),
    };
    const snapshot = this.getStatus();
    for (const l of this.statusListeners) l(snapshot);
  }

  async configure(
    config: CloudMqttConnectConfig,
    _traceparent = createTraceparent()
  ): Promise<CloudMqttBrokerState> {
    const rawUrl = config.brokerUrl.trim();
    if (!rawUrl) {
      throw validationError('Cloud Broker URL required.', { brokerUrl: 'Broker URL required.' });
    }

    let pinnedAddress: { address: string; family: number } | undefined;
    if (!this.allowLoopbackForTest) {
      const check = validateBrokerUrl(rawUrl);
      if (!check.ok) {
        throw validationError(check.reason, { brokerUrl: check.reason });
      }
      try {
        if (this.resolvePublicAddresses !== resolvePublicAddresses) {
          pinnedAddress = (await this.resolvePublicAddresses(check.url.hostname))[0];
        } else if (this.resolvePublicHost !== validateResolvedPublicHost) {
          await this.resolvePublicHost(check.url.hostname);
        } else {
          pinnedAddress = (await resolvePublicAddresses(check.url.hostname))[0];
        }
      } catch {
        const reason = 'Broker host must resolve only to public IP addresses.';
        throw validationError(reason, { brokerUrl: reason });
      }
    } else {
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw validationError('Invalid MQTT broker URL syntax.', {
          brokerUrl: 'Invalid MQTT broker URL syntax.',
        });
      }
      if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(parsed.protocol)) {
        throw validationError('Protocol must be mqtts:, mqtt:, wss:, or ws:.', {
          brokerUrl: 'Protocol must be mqtts:, mqtt:, wss:, or ws:.',
        });
      }
    }

    const clientGroup = config.clientGroup?.trim() || 'ruangkit-cloud';
    if (!GROUP_RE.test(clientGroup)) {
      throw validationError('Client group must be 2-32 chars [a-zA-Z0-9_-].', {
        clientGroup: 'Client group must be 2-32 chars [a-zA-Z0-9_-].',
      });
    }
    const useSharedSub = config.useSharedSub !== false;

    const existing = this.persisted;
    const brokerChanged = Boolean(existing?.brokerUrl && existing.brokerUrl !== rawUrl);
    const nextRecord: StoredCloudMqttConfig = {
      ownerId: config.ownerId || existing?.ownerId,
      brokerUrl: rawUrl,
      username: config.username !== undefined ? config.username.trim() : brokerChanged ? '' : existing?.username || '',
      password: config.password !== undefined && config.password !== '' ? config.password : brokerChanged ? '' : existing?.password || '',
      clientGroup,
      useSharedSub,
      updatedAt: nowIso(),
    };
    this.persisted = nextRecord;
    this.repo?.save(nextRecord);

    this.disconnectClientOnly();
    this.subscriptionsReady = false;

    this.emitStatus({
      status: 'connecting',
      brokerUrl: rawUrl,
      usernameSet: Boolean(nextRecord.username),
      clientGroup,
      useSharedSub,
      error: undefined,
    });

    const parsedUrl = new URL(rawUrl);
    const usesTls = parsedUrl.protocol === 'mqtts:' || parsedUrl.protocol === 'wss:';
    const client = mqtt.connect(rawUrl, {
      ...(pinnedAddress ? {
        hostname: pinnedAddress.address,
        servername: parsedUrl.hostname,
        wsOptions: { servername: parsedUrl.hostname } as never,
      } : {}),
      ...(usesTls && !this.allowLoopbackForTest ? { rejectUnauthorized: true } : {}),
      clientId: `rk-cloud-${crypto.randomBytes(4).toString('hex')}`,
      protocolVersion: useSharedSub ? 5 : 4,
      clean: true,
      keepalive: 30,
      reconnectPeriod: 4000,
      connectTimeout: 8000,
      ...(nextRecord.username ? { username: nextRecord.username } : {}),
      ...(nextRecord.password ? { password: nextRecord.password } : {}),
    });
    this.client = client;

    const subs = buildCloudMqttSubscriptions(clientGroup, useSharedSub);

    const subscriptionFailed = (err: Error | null | undefined, granted: unknown): boolean => {
      if (err) return true;
      if (!Array.isArray(granted)) return false;
      return granted.some((grant) => {
        const qos = typeof grant === 'number' ? grant : (grant as { qos?: unknown })?.qos;
        return qos === 128 || (typeof qos === 'number' && qos >= 128);
      });
    };

    let reconnectAttempts = 0;
    const nextReconnectDelayMs = (): number => {
      const base = Math.min(60_000, 1000 * 2 ** Math.min(reconnectAttempts, 6));
      reconnectAttempts += 1;
      const jitter = Math.floor(Math.random() * 1000);
      return Math.min(60_000, base + jitter);
    };

    client.on('connect', () => {
      if (this.client !== client) return;
      reconnectAttempts = 0;
      if (client.options) client.options.reconnectPeriod = 2000;
      const generation = ++this.connectGeneration;
      const attemptSubscribe = (topics: string[], allowFallback: boolean): void => {
        client.subscribe(topics, { qos: 1 }, (err, granted) => {
          if (this.client !== client || this.connectGeneration !== generation) return;
          if (subscriptionFailed(err, granted)) {
            if (allowFallback && useSharedSub) {
              const plainSubs = buildCloudMqttSubscriptions(clientGroup, false);
              attemptSubscribe(plainSubs, false);
              return;
            }
            this.emitStatus({
              status: 'error',
              error: err?.message || 'Cloud MQTT subscription failed.',
            });
            return;
          }
          this.subscriptionsReady = true;
          this.emitStatus({
            status: 'connected',
            error: undefined,
          });
        });
      };
      attemptSubscribe(subs, useSharedSub);
    });

    client.on('reconnect', () => {
      if (this.client !== client) return;
      if (client.options) client.options.reconnectPeriod = nextReconnectDelayMs();
      this.subscriptionsReady = false;
      this.emitStatus({ status: 'connecting' });
    });

    client.on('offline', () => {
      if (this.client !== client) return;
      this.subscriptionsReady = false;
      for (const key of this.activeCoreKeys.keys()) {
        this.activeCoreKeys.set(key, false);
      }
      this.emitStatus({ status: 'disconnected' });
    });

    client.on('error', (err) => {
      if (this.client !== client) return;
      this.subscriptionsReady = false;
      this.emitStatus({
        status: 'error',
        error: err?.message || 'Cloud MQTT Broker connection failed.',
      });
    });

    client.on('message', (topic, payloadBuf) => {
      if (this.client !== client) return;
      this.handleMessage(topic, payloadBuf);
    });

    client.on('close', () => {
      if (this.client !== client) return;
      this.connectGeneration += 1;
      this.subscriptionsReady = false;
      for (const key of this.activeCoreKeys.keys()) {
        this.activeCoreKeys.set(key, false);
      }
      this.emitStatus({ status: 'disconnected', error: 'Cloud MQTT Broker connection closed.' });
    });

    return this.getStatus();
  }

  private handleMessage(topic: string, payloadBuf: Buffer): void {
    if (payloadBuf.length > 512 * 1024) return;
    // Topic shape: ruangkit/v1/cores/<coreKey>/<channel>
    const match = /^ruangkit\/v1\/cores\/([a-zA-Z0-9_-]{3,48})\/(telemetry|state|ack)$/.exec(topic);
    if (!match) return;

    const [, coreKey, channel] = match;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadBuf.toString('utf8'));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    const ts = nowIso();
    this.status.messageCount += 1;
    this.status.lastMessageIso = ts;

    if (channel === 'state') {
      const env = parsed as CloudCoreStateEnvelope;
      if (
        env.coreKey !== coreKey ||
        !isValidCoreKey(env.coreKey) ||
        (env.snapshot?.coreKey && env.snapshot.coreKey !== coreKey)
      ) {
        return;
      }
      const isOnline = Boolean(env.online);
      const prevOnline = this.rememberActiveCore(coreKey, isOnline);
      if (prevOnline !== isOnline) {
        this.emitStatus({});
      }
      for (const l of this.stateListeners) l(coreKey, env);
      return;
    }

    if (channel === 'telemetry') {
      const batch = parsed as CloudTelemetryBatchEnvelope;
      if (batch.coreKey !== undefined && (typeof batch.coreKey !== 'string' || batch.coreKey !== coreKey)) {
        return;
      }
      if (!Array.isArray(batch.packets)) {
        return;
      }
      const wasOnline = this.rememberActiveCore(coreKey, true);
      if (wasOnline !== true) {
        this.emitStatus({});
      }
      const boundedBatch = batch.packets.length > MAX_CLOUD_TELEMETRY_PACKETS
          ? { ...batch, packets: batch.packets.slice(0, MAX_CLOUD_TELEMETRY_PACKETS) }
          : batch;
        for (const l of this.telemetryListeners) l(coreKey, boundedBatch);
      return;
    }

    const ack = parsed as CloudCommandAckEnvelope;
    if (ack.coreKey !== undefined && (typeof ack.coreKey !== 'string' || ack.coreKey !== coreKey)) {
      return;
    }
    for (const l of this.ackListeners) l(coreKey, ack);
  }

  async publishCoreCommand(
    coreKey: string,
    action: string,
    payload: Record<string, unknown>,
    traceparent: string
  ): Promise<void> {
    if (!isValidCoreKey(coreKey)) {
      throw validationError('Invalid coreKey.', { coreKey: 'Invalid coreKey.' });
    }
    if (!action || action.length > 64 || /[\r\n\0]/.test(action)) {
      throw validationError('Invalid command action.', { action: 'Invalid command action.' });
    }
    if (!this.client || !this.client.connected || !this.subscriptionsReady || this.status.status !== 'connected') {
      throw badGatewayError('Cloud MQTT Broker not connected.');
    }
    const signingKey = process.env.CLOUD_MQTT_COMMAND_KEY;
    if (!signingKey) {
      throw badGatewayError('Cloud MQTT command signing is not configured.');
    }

    const topic = `ruangkit/v1/cores/${coreKey}/cmd`;
    const requestId = `cmd-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const sentAtIso = nowIso();
    const signature = signCloudCommand(signingKey, requestId, coreKey, action, payload, sentAtIso);
    const envelope = {
      requestId,
      coreKey,
      action,
      payload,
      traceparent,
      sentAtIso,
      signature,
    };
    const serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized, 'utf8') > 64 * 1024) {
      throw validationError('Command payload exceeds 64 KiB limit.');
    }

    await new Promise<void>((resolve, reject) => {
      this.client!.publish(topic, serialized, { qos: 1 }, (err) => {
        if (err) {
          reject(badGatewayError(`Cloud MQTT command publish failed: ${err.message}`));
          return;
        }
        resolve();
      });
    });
  }

  private disconnectClientOnly(): void {
    this.subscriptionsReady = false;
    if (this.client) {
      try {
        this.client.removeAllListeners();
        this.client.on('error', () => {});
        this.client.end(true);
      } catch {
        // ignore
      }
      this.client = null;
    }
  }

  close(): void {
    this.disconnectClientOnly();
    this.activeCoreKeys.clear();
    this.emitStatus({ status: 'disconnected', error: undefined });
  }
}
