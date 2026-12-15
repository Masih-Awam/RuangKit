// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  NotificationsDrawer,
  QuickSearchModal,
} from '../../../../../src/components/modals/QuickOverlays';
import { createMockAppState } from '../../../../fixtures/mockAppState';

describe('src/components/modals/QuickOverlays', () => {
  it('renders NotificationsDrawer with empty/populated lists, mark read, Escape, and close', () => {
    const onClose = vi.fn();
    const onMarkAllRead = vi.fn();
    const state = createMockAppState();

    const { rerender } = render(
      <NotificationsDrawer open={false} state={state} onClose={onClose} onMarkAllRead={onMarkAllRead} />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <NotificationsDrawer open={true} state={state} onClose={onClose} onMarkAllRead={onMarkAllRead} />
    );
    expect(screen.getByText('Zigbee Online')).toBeInTheDocument();
    expect(screen.getByText('Firmware Update')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Read/i }));
    expect(onMarkAllRead).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <NotificationsDrawer
        open={true}
        state={createMockAppState({ notifications: [] })}
        onClose={onClose}
        onMarkAllRead={onMarkAllRead}
      />
    );
    expect(screen.getByText('No alerts.')).toBeInTheDocument();
  });

  it('renders QuickSearchModal filtering devices by name/protocol/topic, nodes, and scenes', () => {
    const onClose = vi.fn();
    const onToggleDevice = vi.fn();
    const onRunScene = vi.fn();
    const onNavigate = vi.fn();
    const state = createMockAppState();

    const { rerender } = render(
      <QuickSearchModal
        open={false}
        state={state}
        onClose={onClose}
        onToggleDevice={onToggleDevice}
        onRunScene={onRunScene}
        onNavigate={onNavigate}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <QuickSearchModal
        open={true}
        state={state}
        onClose={onClose}
        onToggleDevice={onToggleDevice}
        onRunScene={onRunScene}
        onNavigate={onNavigate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Living Lamp/i }));
    expect(onToggleDevice).toHaveBeenCalledWith('dev-1');

    fireEvent.click(screen.getByRole('button', { name: /ESP32 Living/i }));
    expect(onNavigate).toHaveBeenCalledWith('hardware');
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Morning/i }));
    expect(onRunScene).toHaveBeenCalledWith('scn-1');
    expect(onClose).toHaveBeenCalledTimes(2);

    // Search by protocol & mqttTopic & non-matching query
    const input = screen.getByLabelText('Search RuangKit');
    fireEvent.change(input, { target: { value: 'tuya_cloud' } });
    expect(screen.getByText('Tuya AC Plug')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'home/living/lamp' } });
    expect(screen.getByText('Living Lamp')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'zzzz-nothing' } });
    expect(screen.getByText('No matching devices, nodes, or scenes.')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
