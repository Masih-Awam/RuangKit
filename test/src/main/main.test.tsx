// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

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
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.appendChild(rootEl);

    await import('../../../src/main');

    expect(createRootSpy).toHaveBeenCalledWith(rootEl);
    expect(renderSpy).toHaveBeenCalledTimes(1);
  });
});
