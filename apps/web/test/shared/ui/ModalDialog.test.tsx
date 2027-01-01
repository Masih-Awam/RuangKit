// @vitest-environment jsdom
import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ModalDialog } from '../../../src/shared/ui/ModalDialog.tsx';

function NestedModalHarness() {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);

  return (
    <div>
      <button type="button" onClick={() => setOuterOpen(true)}>
        Open Outer
      </button>
      <ModalDialog open={outerOpen} onClose={() => setOuterOpen(false)} ariaLabel="Outer dialog">
        <div>
          <button type="button" onClick={() => setInnerOpen(true)}>
            Open Inner
          </button>
          <button type="button" onClick={() => setOuterOpen(false)}>
            Close Outer
          </button>
        </div>
      </ModalDialog>
      <ModalDialog open={innerOpen} onClose={() => setInnerOpen(false)} ariaLabel="Inner dialog">
        <div>
          <button type="button" onClick={() => setInnerOpen(false)}>
            Close Inner
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}

describe('ModalDialog', () => {
  it('locks body scroll, handles nested Escape on topmost dialog only, and restores focus', () => {
    const { unmount } = render(<NestedModalHarness />);
    const openOuter = screen.getByRole('button', { name: 'Open Outer' });
    openOuter.focus();
    fireEvent.click(openOuter);

    expect(document.body.style.overflow).toBe('hidden');
    expect(screen.getByRole('dialog', { name: 'Outer dialog' })).toBeInTheDocument();

    const openInner = screen.getByRole('button', { name: 'Open Inner' });
    openInner.focus();
    fireEvent.click(openInner);

    expect(screen.getByRole('dialog', { name: 'Inner dialog' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    // Escape closes only the topmost Inner dialog; Outer stays open and scroll remains locked.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner dialog' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Outer dialog' })).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.activeElement).toBe(openInner);

    // Escape now closes Outer dialog, unlocks scroll, and restores focus to trigger.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Outer dialog' })).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(document.activeElement).toBe(openOuter);

    unmount();
  });

  it('blocks Escape and backdrop close when closeDisabled is true', () => {
    const onClose = vi.fn();
    render(
      <ModalDialog open closeDisabled onClose={onClose} ariaLabel="Busy dialog">
        <button type="button">Working</button>
      </ModalDialog>
    );
    const dialog = screen.getByRole('dialog', { name: 'Busy dialog' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
  });
});
