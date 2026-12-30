import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  test: {
    environment: 'node',
    include: ['server/test/**/*.test.{ts,tsx}', 'src/test/**/*.test.{ts,tsx}'],
    setupFiles: ['./server/test/setup.ts', './src/test/setup.ts'],
    // scrypt password work (N=2^17) and real SQLite WAL files make the full
    // server integration test exceed Vitest's 5s default on slower hosts.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['server.ts', 'server/**/*.ts', 'src/**/*.ts', 'src/**/*.tsx'],
      exclude: [
        'src/types/**',
        'server/domain/ports.ts',
        'server/test/**',
        'src/test/**',
        '**/*.test.*',
      ],
    },
  },
});
