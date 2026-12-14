import { describe, it, expect } from 'vitest';
import {
  createInitialAppState,
  DEFAULT_CLOUD_MQTT_STATUS,
  DEFAULT_CORE_STATUS,
  DEFAULT_MQTT_STATUS,
  DEFAULT_TUYA_STATUS,
} from '../../../../server/domain/workspaceFactory.ts';
import type { CoreNode } from '../../../../src/types/iot.ts';

describe('server/domain/workspaceFactory', () => {
  it('creates clean empty workspace when owner name is blank and no cores exist', () => {
    const emptyState = createInitialAppState({ name: '   ', email: 'a@b.c' }, []);
    expect(emptyState.homes[0].name).toBe("My's Home");
    expect(emptyState.activeCoreId).toBe('');
    expect(emptyState.coreStatus).toEqual(DEFAULT_CORE_STATUS);
    expect(emptyState.mqttStatus).toEqual(DEFAULT_MQTT_STATUS);
    expect(emptyState.tuyaStatus).toEqual(DEFAULT_TUYA_STATUS);
    expect(emptyState.cloudMqtt).toEqual(DEFAULT_CLOUD_MQTT_STATUS);
    expect(emptyState.rooms).toEqual([]);
    expect(emptyState.devices).toEqual([]);
  });

  it('hydrates activeCoreId match and falls back to cores[0] when missing', () => {
    const core1: CoreNode = {
      id: 'c1',
      name: 'Edge One',
      coreKey: 'key-1',
      transportMode: 'hybrid',
      status: 'connected',
      urlSet: true,
      urlDisplay: 'https://edge.example.com',
      tokenSet: true,
      version: '1.3.0',
      uptimeSec: 55,
      latencyMs: 12,
      lastHeartbeatIso: '2026-01-01T00:00:00Z',
      mqttStatus: { ...DEFAULT_MQTT_STATUS, status: 'connected', brokerUrl: 'mqtts://b.test' },
      tuyaStatus: { ...DEFAULT_TUYA_STATUS, localDevicesOnline: 2 },
      zigbeeOnline: true,
      zigbeePermitJoinSeconds: 45,
      deviceCount: 3,
    };
    const core2: CoreNode = {
      ...core1,
      id: 'c2',
      name: '',
      urlDisplay: '',
    };

    const sMatched = createInitialAppState({ name: 'Budi', email: 'b@b.c' }, [core1, core2], 'c2');
    expect(sMatched.activeCoreId).toBe('c2');
    expect(sMatched.homes[0].name).toBe("Budi's Home");
    expect(sMatched.homes[0].address).toBe('');
    expect(sMatched.zigbee.coordinator).toBe('');

    const sFallback = createInitialAppState({ name: 'Budi', email: 'b@b.c' }, [core1], 'missing');
    expect(sFallback.activeCoreId).toBe('c1');
    expect(sFallback.homes[0].address).toBe('https://edge.example.com');
    expect(sFallback.coreStatus.status).toBe('connected');
    expect(sFallback.zigbee.permitJoinSeconds).toBe(45);
  });
});
