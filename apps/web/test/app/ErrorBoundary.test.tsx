// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../../src/app/ErrorBoundary.tsx';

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

  it('supports a scoped retry fallback for failed lazily loaded sections', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;
    function FlakySection() {
      if (shouldThrow) throw new Error('chunk failed');
      return <p>Recovered section</p>;
    }
    render(
      <ErrorBoundary
        fallback={(retry) => (
          <div role="alert">
            <span>Section failed to load.</span>
            <button type="button" onClick={retry}>Try again</button>
          </div>
        )}
      >
        <FlakySection />
      </ErrorBoundary>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Section failed to load.');
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered section')).toBeInTheDocument();
  });
});
