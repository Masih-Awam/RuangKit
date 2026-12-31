// @vitest-environment jsdom
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockAppState } from '../../fixtures/mockAppState.ts';

async function renderDashboard() {
  const [
    { DashboardView },
    { useDashboardLayout },
    model,
    { dashboardPreferencesStorageKey },
  ] = await Promise.all([
    import('../../../src/features/dashboard/DashboardView.tsx'),
    import('../../../src/features/dashboard/useDashboardLayout.ts'),
    import('../../../src/features/dashboard/dashboardLayoutModel.ts'),
    import('../../../src/features/dashboard/dashboardLayoutStorage.ts'),
  ]);

  const state = createMockAppState();
  const preferences = model.createDefaultPreferences();
  preferences.visibleCards = ['hero'];
  preferences.layouts = model.settleLayoutsForVisibility(preferences.layouts, ['hero']);
  window.localStorage.setItem(
    dashboardPreferencesStorageKey({ accountId: 'user-1', homeId: state.activeHomeId }),
    JSON.stringify(preferences)
  );

  function Harness() {
    const entities = useMemo(
      () => ({ widgets: state.widgets, scenes: state.scenes, devices: state.devices }),
      []
    );
    const layout = useDashboardLayout({
      accountId: 'user-1',
      homeId: state.activeHomeId,
      entities,
    });
    const [customizeMode] = useState(true);
    const beginEdit = layout.beginEdit;
    useEffect(() => {
      beginEdit();
    }, [beginEdit]);
    return (
      <DashboardView
        state={state}
        selectedRoomId="all"
        customizeMode={customizeMode}
        layout={layout}
        onUpdateWidget={vi.fn()}
        onRemoveWidget={vi.fn()}
        onToggleDevice={vi.fn()}
        onAdjustThermostat={vi.fn()}
        onToggleThermostat={vi.fn()}
        onUpdateVirtualPin={vi.fn()}
        onRunScene={vi.fn()}
        onNavigate={vi.fn()}
      />
    );
  }

  render(<Harness />);
}

describe('DashboardView nested card settings lazy recovery', () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('../../../src/features/dashboard/DashboardCardSettingsModal.tsx');
  });

  it('dismisses a pending card settings skeleton on Escape and ignores late resolution', async () => {
    let resolveChunk!: (module: { DashboardCardSettingsModal: () => ReactElement }) => void;
    const pendingChunk = new Promise<{
      DashboardCardSettingsModal: () => ReactElement;
    }>((resolve) => {
      resolveChunk = resolve;
    });
    vi.doMock('../../../src/features/dashboard/DashboardCardSettingsModal.tsx', () => pendingChunk);

    await renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'Home Climate Hero settings' }));

    const loadingDialog = await screen.findByRole('dialog', { name: 'Loading card settings' });
    expect(loadingDialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('button', { name: 'Close dialog' })).toHaveFocus();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Loading card settings' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Home Climate Hero settings' })).toBeInTheDocument();

    await act(async () => {
      resolveChunk({
        DashboardCardSettingsModal: () => (
          <div data-testid="late-card-settings">Settings</div>
        ),
      });
      await pendingChunk;
    });
    expect(screen.queryByTestId('late-card-settings')).toBeNull();
  });

  it('contains rejected card settings chunks without failing the dashboard section', async () => {
    vi.doMock('../../../src/features/dashboard/DashboardCardSettingsModal.tsx', () =>
      Promise.reject(new Error('Failed to fetch dynamically imported module'))
    );

    await renderDashboard();
    const settingsTrigger = screen.getByRole('button', { name: 'Home Climate Hero settings' });
    settingsTrigger.focus();
    fireEvent.click(settingsTrigger);

    expect(
      await screen.findByRole('alertdialog', { name: 'Card settings failed to load' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Home Climate Hero settings' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(settingsTrigger).toHaveFocus();
  });
});
