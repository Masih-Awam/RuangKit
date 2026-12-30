import type { Express, NextFunction, Request, Response } from 'express';
import { sendProblem, type TracedRequest } from '../../app/http.ts';
import type { ServerEnvConfig } from '../../infrastructure/envConfig.ts';
import { sanitizeOrigin } from './CoreInstallerService.ts';
import type { CoreInstallerService } from './CoreInstallerService.ts';

export interface InstallerRouteDeps {
  env: Pick<ServerEnvConfig, 'publicBaseUrl' | 'allowedOrigins' | 'port'>;
  coreInstaller: CoreInstallerService;
  cloudMqttBrokerUrl: () => string;
}

export function registerInstallerRoutes(app: Express, deps: InstallerRouteDeps): void {
  const { env, coreInstaller } = deps;
  const cloudMqttClient = { getStatus: () => ({ brokerUrl: deps.cloudMqttBrokerUrl() }) };

  // RuangKitCore Cross-Platform Native Installer & Self-Update Endpoints (Public, No Auth)
  app.use('/api/installer/core', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    next();
  });

  const getRequestOrigin = (req: Request): string => {
    if (env.publicBaseUrl) {
      try {
        const configured = new URL(env.publicBaseUrl);
        if (['http:', 'https:'].includes(configured.protocol) && !configured.username && !configured.password) return configured.origin;
      } catch { /* invalid configuration is ignored */ }
      return '';
    }
    if (process.env.NODE_ENV === 'production') return '';
    const candidate = sanitizeOrigin({ protocol: req.protocol, host: req.headers.host, fallbackPort: env.port });
    if (env.allowedOrigins.includes(candidate)) return candidate;
    if (process.env.NODE_ENV !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) return candidate;
    return '';
  };

  const installerHits = new Map<string, number[]>();
  app.use('/api/installer/core', (req: TracedRequest, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const cutoff = Date.now() - 60_000;
    const recent = (installerHits.get(key) || []).filter((time) => time > cutoff);
    if (recent.length >= 20) {
      sendProblem(req, res, 429, 'Too Many Requests', 'Installer downloads are temporarily rate limited.', 'installer-rate-limited');
      return;
    }
    if (!installerHits.has(key) && installerHits.size >= 4096) {
      for (const [oldKey, timestamps] of installerHits) {
        if (!timestamps.some((time) => time > cutoff)) installerHits.delete(oldKey);
      }
      if (installerHits.size >= 4096) installerHits.delete(installerHits.keys().next().value!);
    }
    recent.push(Date.now());
    installerHits.set(key, recent);
    next();
  });

  app.get('/api/installer/core/manifest', (req: Request, res: Response) => {
    const origin = getRequestOrigin(req);
    const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.json(coreInstaller.getManifest(origin, brokerUrl));
  });

  app.get('/api/installer/core/install.sh', (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const script = coreInstaller.renderInstallScript('sh', origin, brokerUrl);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="install-ruangkit-core.sh"');
      }
      res.type('text/x-shellscript; charset=utf-8').send(script);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/install.ps1', (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const script = coreInstaller.renderInstallScript('ps1', origin, brokerUrl);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="install-ruangkit-core.ps1"');
      }
      res.type('text/plain; charset=utf-8').send(script);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/bundle', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const format = req.query.format === 'zip' ? 'zip' : 'tar.gz';
      const archive = await coreInstaller.buildCoreBundleAsync(format);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${archive.filename}"`);
      res.type(archive.contentType).send(archive.buffer);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/installer/core/binary/:asset', (req: TracedRequest, res: Response) => {
    const asset = String(req.params.asset).trim();
    const resolved = coreInstaller.resolveBinaryAsset(asset);
    if (!resolved) {
      sendProblem(
        req,
        res,
        404,
        'Binary Not Found',
        'Prebuilt binary is not hosted for this platform yet. Use the installer script or source bundle.',
        'installer-binary-not-found'
      );
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${asset}"`);
    res.type('application/octet-stream').sendFile(resolved);
  });

  app.get('/api/installer/core/package/:packageId', async (req: TracedRequest, res: Response, next: NextFunction) => {
    try {
      const packageId = String(req.params.packageId).trim();
      const origin = getRequestOrigin(req);
      const brokerUrl = cloudMqttClient.getStatus().brokerUrl;
      const pkg = await coreInstaller.buildClickablePackageAsync(packageId, origin, brokerUrl);
      if (!pkg) {
        sendProblem(
          req,
          res,
          404,
          'Installer Not Found',
          'Installer package is not available for this platform.',
          'installer-package-not-found'
        );
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
      if (pkg.kind === 'file') {
        res.type(pkg.contentType).sendFile(pkg.filePath);
        return;
      }
      res.type(pkg.contentType).send(pkg.buffer);
    } catch (err) {
      next(err);
    }
  });
}
