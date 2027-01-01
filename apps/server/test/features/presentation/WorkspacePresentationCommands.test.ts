import { describe, expect, it } from 'vitest';
import {
  addWorkspaceWidget,
  updateWorkspaceWidget,
} from '../../../src/features/presentation/WorkspacePresentationCommands.ts';
import type { AppState } from '@ruangkit/contracts';

const baseState = { widgets: [] } as unknown as AppState;

describe('WorkspacePresentationCommands.updateWorkspaceWidget', () => {
  it('updates allowed widget metadata while preserving its stable ID and binding', async () => {
    const added = addWorkspaceWidget(baseState, {
      title: 'Living Relay',
      type: 'slider',
      mcuId: 'mcu-1',
      virtualPin: 'V1',
      roomId: 'room-1',
      accent: 'blue',
      unit: '%',
      min: 0,
      max: 100,
    });
    const id = added.widgets[0].id;
    const updated = updateWorkspaceWidget(added, {
      widgetId: id,
      title: 'Dimmer Lamp',
      accent: 'amber',
      unit: null,
      min: 10,
      max: 90,
      roomId: 'all',
    });
    expect(updated.widgets[0]).toEqual({
      id,
      title: 'Dimmer Lamp',
      type: 'slider',
      mcuId: 'mcu-1',
      virtualPin: 'V1',
      roomId: 'all',
      accent: 'amber',
      unit: undefined,
      min: 10,
      max: 90,
    });
  });

  it('rejects unknown widget IDs, empty titles, and invalid min/max ranges', () => {
    const added = addWorkspaceWidget(baseState, {
      title: 'Temp',
      type: 'gauge',
      mcuId: 'mcu-1',
      virtualPin: 'V2',
      roomId: 'all',
      accent: 'emerald',
    });
    const id = added.widgets[0].id;
    expect(() => updateWorkspaceWidget(added, { widgetId: 'missing', title: 'X' })).toThrow(/not found/i);
    expect(() => updateWorkspaceWidget(added, { widgetId: id, title: '   ' })).toThrow(/title required/i);
    expect(() => updateWorkspaceWidget(added, { widgetId: id, min: 50, max: 10 })).toThrow(/greater than minimum/i);
  });
});
