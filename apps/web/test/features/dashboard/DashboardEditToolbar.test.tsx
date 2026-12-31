// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DashboardEditToolbar } from '../../../src/features/dashboard/DashboardEditToolbar.tsx';
import { DASHBOARD_SAVE_ERROR } from '../../../src/features/dashboard/dashboardLayoutStorage.ts';

function renderToolbar(overrides: Partial<React.ComponentProps<typeof DashboardEditToolbar>> = {}) {
  const props: React.ComponentProps<typeof DashboardEditToolbar> = {
    editing: true,
    visibleCount: 12,
    hiddenCount: 2,
    isDirty: false,
    saveError: null,
    onStartEdit: vi.fn(),
    onOpenAddWidget: vi.fn(),
    onOpenCatalog: vi.fn(),
    onSave: vi.fn(),
    onCancel: vi.fn(),
    onResetLayout: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DashboardEditToolbar {...props} />) };
}

describe('DashboardEditToolbar', () => {
  it('shows compact view-mode actions without edit controls', () => {
    const { props } = renderToolbar({ editing: false });
    expect(screen.queryByText('Editing dashboard')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Widget' }));
    expect(props.onOpenAddWidget).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dashboard' }));
    expect(props.onStartEdit).toHaveBeenCalledTimes(1);
  });

  it('hides Edit Dashboard in view mode when there are no visible cards', () => {
    renderToolbar({ editing: false, visibleCount: 0 });
    expect(screen.getByRole('button', { name: 'Add Widget' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Dashboard' })).toBeNull();
  });

  it('handles edit actions, dirty state, secondary layout menu and save errors', () => {
    const { props, rerender } = renderToolbar({
      isDirty: true,
      saveError: DASHBOARD_SAVE_ERROR,
    });
    expect(screen.getByText('Editing dashboard')).toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(DASHBOARD_SAVE_ERROR);

    fireEvent.click(screen.getByRole('button', { name: /Add Card/i }));
    expect(props.onOpenCatalog).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Add Card/i })).toHaveTextContent('2');

    fireEvent.click(screen.getByRole('button', { name: 'Layout actions' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: /Reset Layout/i }));
    expect(props.onResetLayout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onSave).toHaveBeenCalledTimes(1);
    expect(props.onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <DashboardEditToolbar
        {...props}
        isDirty={false}
        saveError={null}
        legacyImportAvailable
      />
    );
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/Legacy card layout found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  });

  it('wires legacy import actions when banner is visible', () => {
    const onImportLegacy = vi.fn();
    const onDismissLegacy = vi.fn();
    renderToolbar({ legacyImportAvailable: true, onImportLegacy, onDismissLegacy });
    fireEvent.click(screen.getByRole('button', { name: 'Import legacy settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onImportLegacy).toHaveBeenCalledTimes(1);
    expect(onDismissLegacy).toHaveBeenCalledTimes(1);
  });
});
