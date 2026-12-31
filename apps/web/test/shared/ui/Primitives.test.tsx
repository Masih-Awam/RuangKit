// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  ToggleSwitch,
  RuangKitLogo,
  AvatarIllustration,
} from '../../../src/shared/ui/Primitives.tsx';

describe('src/components/ui/Primitives', () => {
  it('renders ToggleSwitch across sizes, states, and disabled mode', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ToggleSwitch checked={false} onChange={onChange} ariaLabel="Lamp switch" size="sm" />
    );

    const sw = screen.getByRole('switch', { name: 'Lamp switch' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(sw.className).toContain('bg-bar-muted');
    expect(sw.querySelector('span')?.className).toContain('border-border-strong');
    expect(sw.querySelector('span')?.className).toContain('bg-surface');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledTimes(1);

    rerender(
      <ToggleSwitch checked={true} onChange={onChange} ariaLabel="Lamp switch" size="sm" />
    );
    expect(sw).toHaveAttribute('aria-checked', 'true');
    expect(sw.className).toContain('bg-accent');

    rerender(
      <ToggleSwitch checked={false} onChange={onChange} ariaLabel="Lamp switch" size="md" />
    );
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledTimes(2);

    rerender(
      <ToggleSwitch checked={true} onChange={onChange} ariaLabel="Lamp switch" size="md" disabled />
    );
    expect(sw).toBeDisabled();
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('renders RuangKitLogo and AvatarIllustration across variants and fallback', () => {
    const { container } = render(
      <div>
        <RuangKitLogo />
        <RuangKitLogo size={40} />
        <AvatarIllustration variant="raka" />
        <AvatarIllustration variant="nadia" size={32} className="extra" />
        <AvatarIllustration variant="clara" />
        <AvatarIllustration variant={'unknown' as 'raka'} />
      </div>
    );

    expect(container.querySelectorAll('svg').length).toBe(6);
  });
});
