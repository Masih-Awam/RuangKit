// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAppState, createMockCoreNode } from '../../fixtures/mockAppState.ts';

async function renderHub() {
  const { HardwareHubView } = await import('../../../src/features/hardware/HardwareHubView.tsx');
  const base = createMockAppState();
  const state = createMockAppState({
    activeCoreId: 'core-1',
    cores: [createMockCoreNode({ id: 'core-1', name: 'Core 1', status: 'connected' })],
    coreStatus: { ...base.coreStatus, status: 'connected', urlSet: true },
  });
  render(
    <HardwareHubView
      state={state}
      onUpdateVirtualPin={vi.fn()}
      onPublishMqtt={vi.fn()}
      onAddCore={vi.fn()}
      onConfigureCore={vi.fn()}
      onSyncCore={vi.fn()}
      onClearCoreLogs={vi.fn()}
      onInspectCoreDb={vi.fn(async () => null)}
      onRunCoreConsole={vi.fn(async () => null)}
      onStartPermitJoin={vi.fn()}
      onNotifyError={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Advanced' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Core Logs' }));
}

describe('HardwareHubView lazy pane chunk recovery', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('../../../src/features/hardware/HardwareCoreConsolePane.tsx');
    vi.doUnmock('../../../src/features/hardware/HardwareCoreDbPane.tsx');
  });

  it('shows inline reload and back recovery when the Console pane chunk fails', async () => {
    vi.doMock('../../../src/features/hardware/HardwareCoreConsolePane.tsx', () =>
      Promise.reject(new Error('Console pane chunk failed'))
    );

    await renderHub();
    fireEvent.click(screen.getByRole('tab', { name: 'Console' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Core console failed to load');
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();

    // Failure stays scoped to the pane instead of bubbling to the route boundary.
    expect(screen.queryByText('This section failed to load.')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Console' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Core logs' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Core Logs' })).toHaveClass('bg-selected');
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
  });

  it('shows inline reload and back recovery when the DB pane chunk fails', async () => {
    vi.doMock('../../../src/features/hardware/HardwareCoreDbPane.tsx', () =>
      Promise.reject(new Error('DB pane chunk failed'))
    );

    await renderHub();
    fireEvent.click(screen.getByRole('tab', { name: 'Database' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Database preview failed to load');
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Core logs' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Core Logs' })).toHaveClass('bg-selected');
  });
});
