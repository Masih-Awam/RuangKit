// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../../../src/components/ErrorBoundary';

function BrokenScreen(): never {
  throw new Error('render failed');
}

describe('src/components/ErrorBoundary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows a recoverable page when a child throws during render', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <ErrorBoundary>
        <BrokenScreen />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toHaveTextContent('RuangKit hit a problem');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });
});
