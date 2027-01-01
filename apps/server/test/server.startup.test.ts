import { describe, it, expect } from 'vitest';
import { startServer } from '../src/server.ts';

describe('server.ts startup guard', () => {
  it('fails startup clearly when DATABASE_URL is missing', async () => {
    const prev = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      await expect(startServer()).rejects.toThrow(/DATABASE_URL is required/);
    } finally {
      if (prev !== undefined) process.env.DATABASE_URL = prev;
    }
  });
});
