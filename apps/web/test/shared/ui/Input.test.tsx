import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Input, SearchInput } from '../../../src/shared/ui/Input';

describe('Input & SearchInput', () => {
  it('applies unified field, compact, and pill variant tokens', () => {
    const { rerender } = render(<Input aria-label="Name" variant="field" />);
    const fieldEl = screen.getByLabelText('Name');
    expect(fieldEl.className).toContain('rounded-2xl');
    expect(fieldEl.className).toContain('border-border-strong');

    rerender(<Input aria-label="Name" variant="compact" />);
    expect(screen.getByLabelText('Name').className).toContain('rounded-xl');

    rerender(<Input aria-label="Name" variant="pill" />);
    expect(screen.getByLabelText('Name').className).toContain('rounded-full');
    expect(screen.getByLabelText('Name').className).toContain('rk-pill-shadow');
  });

  it('renders SearchInput with pill styling and forwards value changes', () => {
    const onChange = vi.fn();
    render(
      <SearchInput
        aria-label="Search devices"
        placeholder="Search devices..."
        value=""
        onChange={onChange}
      />,
    );
    const input = screen.getByLabelText('Search devices');
    expect(input.getAttribute('type')).toBe('search');
    expect(input.className).toContain('rounded-full');
    expect(input.className).toContain('pl-10');
    fireEvent.change(input, { target: { value: 'lamp' } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
