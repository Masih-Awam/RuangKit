import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <main role="alert" className="min-h-dvh grid place-items-center bg-[#EFF4F0] px-6 text-[#142217]">
          <section className="max-w-md rounded-2xl bg-white p-6 text-center shadow-lg" aria-labelledby="app-error-title">
            <h1 id="app-error-title" className="text-lg font-semibold">RuangKit hit a problem</h1>
            <p className="mt-2 text-sm text-[#556358]">
              The app could not display this screen. Reload the page to try again.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 rounded-full bg-[#559129] px-4 py-2 text-sm font-semibold text-white"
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
