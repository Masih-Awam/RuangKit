import { describe, expect, it, vi } from 'vitest';
import { createShutdownHandler } from '../src/server.ts';

describe('server/shutdown', () => {
  it('enforces single 4000ms absolute deadline on stalled db.close and is idempotent on repeated signals', async () => {
    vi.useFakeTimers();
    try {
      const exitSpy = vi.fn();
      const stopScheduler = vi.fn();
      const wsClose = vi.fn();
      const httpClose = vi.fn((cb?: () => void) => cb?.());
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const shutdown = createShutdownHandler({
        httpServer: { close: httpClose, closeAllConnections: vi.fn() } as never,
        db: { close: () => new Promise<void>(() => {}) }, // stalled indefinitely
        historyRepo: {
          shutdown: vi.fn(),
          flushCompletedHours: () => new Promise<void>(() => {}), // also stalled
        },
        workspaceUseCases: { stopScheduler },
        webSocketGateway: { close: wsClose },
        exit: exitSpy,
      });

      shutdown();
      shutdown(); // repeated signal must be idempotent
      expect(stopScheduler).toHaveBeenCalledTimes(1);
      expect(wsClose).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1500);
      expect(exitSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2500);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
      errSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exits 0 cleanly when flush and db.close complete before deadline', async () => {
    vi.useFakeTimers();
    try {
      const exitSpy = vi.fn();
      const shutdown = createShutdownHandler({
        httpServer: { close: (cb?: () => void) => cb?.(), closeAllConnections: vi.fn() } as never,
        db: { close: async () => {} },
        historyRepo: { shutdown: vi.fn(), flushCompletedHours: async () => {} },
        exit: exitSpy,
      });

      shutdown();
      await vi.advanceTimersByTimeAsync(10);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
