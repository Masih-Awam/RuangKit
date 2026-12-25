// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SidebarRail } from '../../../../src/components/SidebarRail';

describe('src/components/SidebarRail', () => {
  it('handles desktop/mobile nav clicks, settings, profile, and active profile highlight', () => {
    const onSelectTab = vi.fn();
    const onOpenSettings = vi.fn();

    const { rerender } = render(
      <SidebarRail
        activeTab="dashboard"
        onSelectTab={onSelectTab}
        onOpenSettings={onOpenSettings}
        profileAvatar="raka"
      />
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Devices' })[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Devices' })[1]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Activity' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Settings and Connection Config' }));
    fireEvent.click(screen.getByRole('button', { name: 'User Profile and Access' }));

    expect(onSelectTab).toHaveBeenCalledWith('devices');
    expect(onSelectTab).toHaveBeenCalledWith('activity');
    expect(onSelectTab).toHaveBeenCalledWith('profile');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    rerender(
      <SidebarRail
        activeTab="profile"
        onSelectTab={onSelectTab}
        onOpenSettings={onOpenSettings}
        profileAvatar="nadia"
      />
    );
    expect(screen.getByRole('button', { name: 'User Profile and Access' }).className).toContain(
      'ring-2'
    );
  });
});
