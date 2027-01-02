import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

let activeScrollLocks = 0;
let previousBodyOverflow = '';
const openDialogStack: HTMLDivElement[] = [];

function acquireBodyScrollLock() {
  if (typeof document === 'undefined') return () => {};
  if (activeScrollLocks === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  activeScrollLocks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeScrollLocks = Math.max(0, activeScrollLocks - 1);
    if (activeScrollLocks === 0) {
      document.body.style.overflow = previousBodyOverflow;
    }
  };
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function isVisibleFocusable(el: HTMLElement, dialogNode: HTMLElement | null): boolean {
  if (el.tabIndex < 0) return false;
  if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  const closedDetails = el.closest('details:not([open])');
  if (closedDetails) {
    const summary = closedDetails.querySelector(':scope > summary');
    if (!summary || !summary.contains(el)) return false;
  }
  let current: HTMLElement | null = el;
  while (current && current !== dialogNode) {
    const style = window.getComputedStyle(current);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    current = current.parentElement;
  }
  return true;
}

export interface ModalDialogProps {
  open?: boolean;
  onClose: () => void;
  ariaLabel: string;
  role?: 'dialog' | 'alertdialog';
  ariaBusy?: boolean;
  closeDisabled?: boolean;
  closeOnBackdrop?: boolean;
  zIndexClass?: string;
  className?: string;
  children: React.ReactNode;
}

/**
 * Shared full-viewport portal dialog backdrop with consistent light/dark overlay,
 * scroll lock, Escape handling, focus trap, and focus restoration.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open = true,
  onClose,
  ariaLabel,
  role = 'dialog',
  ariaBusy,
  closeDisabled = false,
  closeOnBackdrop = true,
  zIndexClass = 'z-50',
  className = '',
  children,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    closeDisabledRef.current = closeDisabled;
  }, [closeDisabled]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const releaseScrollLock = acquireBodyScrollLock();
    const dialogNode = dialogRef.current;
    if (dialogNode) openDialogStack.push(dialogNode);
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusable = dialogNode
      ? Array.from(dialogNode.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) =>
          isVisibleFocusable(el, dialogNode)
        )
      : [];
    const initialFocus =
      dialogNode?.querySelector<HTMLElement>('[data-dialog-focus]') ??
      focusable[0] ??
      dialogNode;
    if (initialFocus && (!dialogNode || !dialogNode.contains(document.activeElement))) {
      initialFocus.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (dialogNode && openDialogStack[openDialogStack.length - 1] !== dialogNode) return;
      if (event.key === 'Escape') {
        if (!closeDisabledRef.current) {
          event.preventDefault();
          onCloseRef.current();
        }
        return;
      }
      if (event.key !== 'Tab' || !dialogNode) return;
      const items = Array.from(
        dialogNode.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => isVisibleFocusable(el, dialogNode));
      if (items.length === 0) {
        event.preventDefault();
        dialogNode.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!dialogNode.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (dialogNode) {
        const idx = openDialogStack.lastIndexOf(dialogNode);
        if (idx >= 0) openDialogStack.splice(idx, 1);
      }
      releaseScrollLock();
      const active = document.activeElement;
      if (
        previousFocus?.isConnected &&
        (!active || active === document.body || (dialogNode && dialogNode.contains(active)))
      ) {
        previousFocus.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  const content = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role={role}
      aria-modal="true"
      aria-busy={ariaBusy || undefined}
      aria-label={ariaLabel}
      className={`fixed inset-0 ${zIndexClass} bg-overlay backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto ${className}`.trim()}
      onClick={(event) => {
        if (event.target === event.currentTarget && closeOnBackdrop && !closeDisabled) {
          onClose();
        }
      }}
    >
      {children}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};
