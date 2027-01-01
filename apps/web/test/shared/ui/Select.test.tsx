import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Select } from '../../../src/shared/ui/Select';

const OPTIONS = [
  { value: 'sg', label: 'Singapore (sg)' },
  { value: 'us', label: 'Western America (us)' },
  { value: 'eu', label: 'Central Europe (eu)' },
  { value: 'cn', label: 'China (cn)', disabled: true },
] as const;

describe('Select', () => {
  it('renders selected label and selects a new option on click', () => {
    const onChange = vi.fn();
    render(
      <Select
        ariaLabel="Region"
        value="sg"
        onChange={onChange}
        options={OPTIONS}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Region' });
    expect(trigger).toHaveTextContent('Singapore (sg)');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const listbox = screen.getByRole('listbox', { name: 'Region' });
    expect(listbox).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'Central Europe (eu)' }));
    expect(onChange).toHaveBeenCalledWith('eu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('supports keyboard navigation, skips disabled options, and closes on Escape', () => {
    const onChange = vi.fn();
    render(
      <Select
        ariaLabel="Region"
        value="sg"
        onChange={onChange}
        options={OPTIONS}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Region' });
    trigger.focus();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('us');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'End' });
    // 'cn' is disabled, so End lands on 'eu'
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('eu');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('supports typeahead when closed and closes on outside pointerdown', () => {
    const onChange = vi.fn();
    render(
      <div>
        <button type="button">Outside</button>
        <Select
          ariaLabel="Region"
          value="sg"
          onChange={onChange}
          options={OPTIONS}
        />
      </div>,
    );

    const trigger = screen.getByRole('combobox', { name: 'Region' });
    fireEvent.keyDown(trigger, { key: 'w' });
    expect(onChange).toHaveBeenCalledWith('us');

    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: 'Region' })).toBeInTheDocument();

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('listbox', { name: 'Region' })).not.toBeInTheDocument();
  });

  it('does not open when disabled or fire onChange for disabled option', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Select
        ariaLabel="Region"
        value="sg"
        onChange={onChange}
        options={OPTIONS}
        disabled
      />,
    );
    const trigger = screen.getByRole('combobox', { name: 'Region' });
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    rerender(
      <Select
        ariaLabel="Region"
        value="sg"
        onChange={onChange}
        options={OPTIONS}
      />,
    );
    fireEvent.click(trigger);
    const disabledOpt = screen.getByRole('option', { name: 'China (cn)' });
    expect(disabledOpt).toBeDisabled();
    fireEvent.click(disabledOpt);
    expect(onChange).not.toHaveBeenCalled();
  });
});
