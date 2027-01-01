import { createTraceparent } from '@ruangkit/contracts';
import type { CloudMqttBrokerState } from '@ruangkit/contracts';
import { AppError, validationError } from '../domain/errors.ts';
import type {
  CloudCommandAckEnvelope,
  CloudCoreStateEnvelope,
  CloudMqttConnectConfig,
  CloudTelemetryBatchEnvelope,
  ICloudMqttBridge,
  ICloudMqttRepository,
  StoredCloudMqttConfig,
} from '../domain/ports.ts';
import { CloudMqttClient } from './CloudMqttClient.ts';

interface CloudMqttManagerOptions {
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

function unconfiguredStatus(): CloudMqttBrokerState {
  return {
    status: 'unconfigured',
    brokerUrl: '',
    usernameSet: false,
    clientGroup: 'ruangkit-cloud',
    useSharedSub: true,
    connectedCoreKeys: [],
    messageCount: 0,
  };
}

/**
 * Manages isolated CloudMqttClient instances per workspaceId so unrelated workspaces
 * maintain separate broker connections, credentials, status, and topic routing.
 */
export class CloudMqttManager implements ICloudMqttBridge {
  private readonly repo?: ICloudMqttRepository;
  private readonly envSeed?: CloudMqttManagerOptions['envSeed'];
  private readonly allowLoopbackForTest: boolean;
  private readonly resolvePublicHost?: (host: string) => Promise<void>;
  private readonly resolvePublicAddresses?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  private readonly clients = new Map<string, CloudMqttClient>();

  private readonly statusListeners = new Set<(status: CloudMqttBrokerState, workspaceId?: string) => void>();
  private readonly telemetryListeners = new Set<
    (coreKey: string, batch: CloudTelemetryBatchEnvelope, workspaceId?: string) => void
  >();
  private readonly stateListeners = new Set<
    (coreKey: string, state: CloudCoreStateEnvelope, workspaceId?: string) => void
  >();
  private readonly ackListeners = new Set<
    (coreKey: string, ack: CloudCommandAckEnvelope, workspaceId?: string) => void
  >();

  constructor(options: CloudMqttManagerOptions = {}) {
    this.repo = options.repo;
    this.envSeed = options.envSeed;
    this.allowLoopbackForTest = Boolean(options.allowLoopbackForTest);
    this.resolvePublicHost = options.resolvePublicHost;
    this.resolvePublicAddresses = options.resolvePublicAddresses;
  }

  private getOrCreateClient(workspaceId: string): CloudMqttClient {
    const existing = this.clients.get(workspaceId);
    if (existing) return existing;

    const scopedRepo: ICloudMqttRepository | undefined = this.repo
      ? {
          get: () => this.repo!.get(workspaceId),
          save: (cfg) => this.repo!.save({ ...cfg, ownerId: workspaceId }),
          clear: () => this.repo!.clear(workspaceId),
        }
      : undefined;

    const client = new CloudMqttClient({
      repo: scopedRepo,
      allowLoopbackForTest: this.allowLoopbackForTest,
      resolvePublicHost: this.resolvePublicHost,
      resolvePublicAddresses: this.resolvePublicAddresses,
    });

    client.onStatus((status) => {
      for (const listener of this.statusListeners) listener(status, workspaceId);
    });
    client.onTelemetry((coreKey, batch) => {
      for (const listener of this.telemetryListeners) listener(coreKey, batch, workspaceId);
    });
    client.onCoreState((coreKey, state) => {
      for (const listener of this.stateListeners) listener(coreKey, state, workspaceId);
    });
    client.onAck((coreKey, ack) => {
      for (const listener of this.ackListeners) listener(coreKey, ack, workspaceId);
    });

    this.clients.set(workspaceId, client);
    return client;
  }

  async init(): Promise<void> {
    const savedList = this.repo?.listAll ? await this.repo.listAll() : ([] as StoredCloudMqttConfig[]);
    const configs = savedList.length > 0
      ? savedList
      : await (async () => {
          const single = await this.repo?.get();
          return single ? [single] : [];
        })();

    for (const saved of configs) {
      const workspaceId = saved.ownerId?.trim();
      if (!saved.brokerUrl || !workspaceId) continue;
      const client = this.getOrCreateClient(workspaceId);
      await client.init();
    }
  }

  getStatus(workspaceId?: string): CloudMqttBrokerState {
    const clean = workspaceId?.trim();
    if (!clean) return unconfiguredStatus();
    return this.clients.get(clean)?.getStatus() ?? unconfiguredStatus();
  }

  getPersistedConfig(workspaceId?: string): StoredCloudMqttConfig | undefined {
    const clean = workspaceId?.trim();
    if (!clean) return undefined;
    return this.clients.get(clean)?.getPersistedConfig();
  }

  async configure(
    config: CloudMqttConnectConfig,
    traceparent = createTraceparent()
  ): Promise<CloudMqttBrokerState> {
    const workspaceId = config.ownerId?.trim();
    if (!workspaceId) {
      throw validationError('Workspace ID is required for Cloud MQTT configuration.', {
        ownerId: 'Workspace ID is required.',
      });
    }
    const client = this.getOrCreateClient(workspaceId);
    return client.configure({ ...config, ownerId: workspaceId }, traceparent);
  }

  async publishCoreCommand(
    coreKey: string,
    action: string,
    payload: Record<string, unknown>,
    traceparent: string,
    workspaceId?: string
  ): Promise<void> {
    const clean = workspaceId?.trim();
    if (!clean) {
      throw new AppError(
        400,
        'Cloud MQTT Unconfigured',
        'Explicit workspaceId is required for Cloud MQTT command dispatch.',
        'cloud-mqtt-unconfigured'
      );
    }
    const client = this.clients.get(clean);
    if (!client) {
      throw new AppError(
        400,
        'Cloud MQTT Unconfigured',
        'Workspace has no configured Cloud MQTT Broker.',
        'cloud-mqtt-unconfigured'
      );
    }
    await client.publishCoreCommand(coreKey, action, payload, traceparent);
  }

  onStatus(listener: (status: CloudMqttBrokerState, workspaceId?: string) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onTelemetry(
    listener: (coreKey: string, batch: CloudTelemetryBatchEnvelope, workspaceId?: string) => void
  ): () => void {
    this.telemetryListeners.add(listener);
    return () => this.telemetryListeners.delete(listener);
  }

  onCoreState(
    listener: (coreKey: string, state: CloudCoreStateEnvelope, workspaceId?: string) => void
  ): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onAck(listener: (coreKey: string, ack: CloudCommandAckEnvelope, workspaceId?: string) => void): () => void {
    this.ackListeners.add(listener);
    return () => this.ackListeners.delete(listener);
  }

  close(workspaceId?: string): void {
    if (workspaceId) {
      const client = this.clients.get(workspaceId);
      if (client) {
        client.close();
        this.clients.delete(workspaceId);
      }
      return;
    }
    for (const client of this.clients.values()) {
      client.close();
    }
    this.clients.clear();
  }
}
