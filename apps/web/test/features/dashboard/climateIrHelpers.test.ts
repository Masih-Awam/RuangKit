import { describe, expect, it } from 'vitest';
import type { TuyaIrCode } from '@ruangkit/contracts';
import { resolveSparseClimateControls } from '../../../src/shared/utils/climateIrHelpers.ts';

function makeCode(
  id: string,
  commandName: string,
  climateState: TuyaIrCode['climateState']
): TuyaIrCode {
  return {
    id,
    remoteId: 'rem-ac-1',
    commandName,
    encodingFormat: 'wifi_system_dp_base64_v1',
    profile: 'wifi_system_dp201_202_v1',
    climateState,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  };
}

describe('climateIrHelpers sparse resolution (CL-12/CL-16)', () => {
  const fixture: TuyaIrCode[] = [
    makeCode('code-A', 'AC Cool 16C Auto', { power: 'on', mode: 'cool', tempC: 16, fan: 'auto' }),
    makeCode('code-B', 'AC Cool 20C Auto', { power: 'on', mode: 'cool', tempC: 20, fan: 'auto' }),
    makeCode('code-C', 'AC Cool 24C Auto', { power: 'on', mode: 'cool', tempC: 24, fan: 'auto' }),
    makeCode('code-D', 'AC Cool 24C High', { power: 'on', mode: 'cool', tempC: 24, fan: 'high' }),
    makeCode('code-E', 'AC Dry 24C Auto', { power: 'on', mode: 'dry', tempC: 24, fan: 'auto' }),
    makeCode('code-F', 'AC Off', { power: 'off' }),
  ];

  it('jumps sparsely across available temperatures and hides unmapped modes/temps', () => {
    const at16 = resolveSparseClimateControls(fixture, {
      power: 'on',
      mode: 'cool',
      tempC: 16,
      fan: 'auto',
    });
    expect(at16.availableTemps).toEqual([16, 20, 24]);
    expect(at16.prevTemp).toBeUndefined();
    expect(at16.nextTemp).toBe(20);
    expect(at16.pickForTemp(at16.nextTemp!)?.code.id).toBe('code-B');
    expect(at16.availableModes).toEqual(['cool', 'dry']);
    expect(at16.availableFans).toEqual(['auto', 'high']);

    const at20 = resolveSparseClimateControls(fixture, {
      power: 'on',
      mode: 'cool',
      tempC: 20,
      fan: 'auto',
    });
    expect(at20.prevTemp).toBe(16);
    expect(at20.nextTemp).toBe(24);
    expect(at20.pickForTemp(at20.prevTemp!)?.code.id).toBe('code-A');
    expect(at20.pickForTemp(at20.nextTemp!)?.code.id).toBe('code-C');

    const at24High = resolveSparseClimateControls(fixture, {
      power: 'on',
      mode: 'cool',
      tempC: 24,
      fan: 'high',
    });
    expect(at24High.availableTemps).toEqual([24]);
    expect(at24High.prevTemp).toBeUndefined();
    expect(at24High.nextTemp).toBeUndefined();

    expect(at16.pickForMode('dry')?.code.id).toBe('code-E');
    expect(at16.offEntry?.code.id).toBe('code-F');
  });
});
