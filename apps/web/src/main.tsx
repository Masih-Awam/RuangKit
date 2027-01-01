import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App.tsx';
import { ErrorBoundary } from './app/ErrorBoundary.tsx';
import 'react-grid-layout/css/styles.css';
import './index.css';

const AgentationOverlay = import.meta.env.DEV
  ? lazy(() => import('agentation').then((mod) => ({ default: mod.Agentation })))
  : null;

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Unable to start RuangKit: the #root mount element is missing.');
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      {AgentationOverlay && (
        <Suspense fallback={null}>
          <AgentationOverlay />
        </Suspense>
      )}
    </ErrorBoundary>
  </StrictMode>
);
