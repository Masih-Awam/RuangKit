import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallback?: React.ReactNode | ((retry: () => void) => React.ReactNode);
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  retry = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback !== undefined) {
        return typeof this.props.fallback === 'function'
          ? this.props.fallback(this.retry)
          : this.props.fallback;
      }
      return (
        <main role="alert" className="min-h-dvh grid place-items-center bg-canvas px-6 text-ink">
          <section className="max-w-md rounded-2xl bg-surface p-6 text-center shadow-modal" aria-labelledby="app-error-title">
            <h1 id="app-error-title" className="text-lg font-semibold">RuangKit hit a problem</h1>
            <p className="mt-2 text-sm text-ink-muted">
              The app could not display this screen. Reload the page to try again.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover"
            >
              Reload page
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
