// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { isValidElement, StrictMode } from 'react';
import { ErrorBoundary } from '../../../src/components/ErrorBoundary';

const renderSpy = vi.fn();
const createRootSpy = vi.fn(() => ({ render: renderSpy }));

vi.mock('react-dom/client', () => ({
  createRoot: createRootSpy,
}));

vi.mock('../../../src/App.tsx', () => ({
  default: () => null,
}));

vi.mock('../../../src/index.css', () => ({}));

describe('src/main', () => {
  it('mounts App into #root via createRoot', async () => {
    vi.resetModules();
    createRootSpy.mockClear();
    renderSpy.mockClear();
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.appendChild(rootEl);

    await import('../../../src/main');

    expect(createRootSpy).toHaveBeenCalledWith(rootEl);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    const tree = renderSpy.mock.calls[0]?.[0];
    expect(isValidElement(tree)).toBe(true);
    expect((tree as { type?: unknown }).type).toBe(StrictMode);
    const boundary = (tree as { props: { children: unknown } }).props.children;
    const boundaryType = isValidElement(boundary) ? boundary.type : null;
    expect(boundaryType && (boundaryType as typeof ErrorBoundary).name).toBe('ErrorBoundary');
  });

  it('fails with a clear message when #root is missing', async () => {
    vi.resetModules();
    createRootSpy.mockClear();
    document.body.innerHTML = '';

    await expect(import('../../../src/main')).rejects.toThrow(
      'Unable to start RuangKit: the #root mount element is missing.'
    );
    expect(createRootSpy).not.toHaveBeenCalled();
  });
});
