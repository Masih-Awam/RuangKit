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

  it('excludes hidden and collapsed details controls from Tab focus trapping', () => {
    render(
      <ModalDialog open onClose={vi.fn()} ariaLabel="Details trap dialog">
        <div>
          <button type="button">First</button>
          <details>
            <summary>Advanced</summary>
            <input aria-label="Hidden advanced input" />
          </details>
          <button type="button" hidden>
            Hidden button
          </button>
          <button type="button">Last</button>
        </div>
      </ModalDialog>
    );

    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    const hiddenInput = screen.getByLabelText('Hidden advanced input');
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    expect(document.activeElement).not.toBe(hiddenInput);

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    expect(document.activeElement).not.toBe(hiddenInput);
  });

  it('excludes CSS display:none and inert ancestors from focus trap and falls back to dialog container when empty', () => {
    render(
      <ModalDialog open onClose={vi.fn()} ariaLabel="Ancestor guard dialog">
        <div>
          <button type="button">Visible</button>
          <div style={{ display: 'none' }}>
            <button type="button">Hidden by CSS</button>
          </div>
          <div inert>
            <button type="button">Inert button</button>
          </div>
        </div>
      </ModalDialog>
    );

    const visible = screen.getByRole('button', { name: 'Visible' });
    expect(document.activeElement).toBe(visible);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(visible);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(visible);

    render(
      <ModalDialog open onClose={vi.fn()} ariaLabel="Empty focus dialog">
        <p>Read only content</p>
      </ModalDialog>
    );
    const emptyDialog = screen.getByRole('dialog', { name: 'Empty focus dialog' });
    expect(document.activeElement).toBe(emptyDialog);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(emptyDialog);
  });
});
