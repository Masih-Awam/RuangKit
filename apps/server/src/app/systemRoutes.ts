import type { Express } from 'express';
import { nowIso } from '@ruangkit/contracts';

export function registerSystemRoutes(app: Express, openApiSpec: unknown): void {
  app.get('/api/openapi.json', (_req, res) => {
    res.type('application/json').json(openApiSpec);
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: nowIso(),
    });
  });
}
