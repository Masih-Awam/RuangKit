import type { Express, Response } from 'express';
import type { AppState, DashboardHistorySourceDto, Device } from '@ruangkit/contracts';
import { extractBearer, sendProblem, type TracedRequest } from '../../app/http.ts';
import { resolveDeviceAdapterMode, resolveDeviceCoreId } from '../../domain/historyObservationExtractor.ts';
import type { IHistoryRepository, IWorkspaceRepository } from '../../domain/ports.ts';
import type { TraceErrorLogger } from '../../infrastructure/TraceErrorLogger.ts';

export interface HistoryRouteDeps {
  authenticateBearer: (token: string | undefined) => Promise<{ id: string } | null | undefined> | { id: string } | null | undefined;
  historyRepo: IHistoryRepository;
  workspaceRepo?: IWorkspaceRepository;
  traceLogger: TraceErrorLogger;
}

const ENERGY_PROPS = new Set(['wattage', 'power', 'watt', 'kwh', 'energy', 'energy_total']);
const NUMERIC_CAPABILITY_TYPES = new Set(['integer', 'float', 'number']);
const DEFAULT_UNIT_BY_PROP: Record<string, string> = {
  wattage: 'W',
  power: 'W',
  watt: 'W',
  kwh: 'kWh',
  energy: 'kWh',
  energy_total: 'kWh',
  volt: 'V',
  voltage: 'V',
  current: 'A',
  temperature: '°C',
  humidity: '%',
  co2: 'ppm',
};

function parseIsoParam(raw: unknown): string | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number | null {
  if (raw === undefined) return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return null;
  return num;
}

function parseBoundedQueryString(raw: unknown, maxLength = 256): string | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) return null;
  return trimmed;
}

function isValidTimeRange(from: string | undefined, to: string | undefined): boolean {
  return !from || !to || Date.parse(from) <= Date.parse(to);
}

function resolveCatalogSource(
  state: AppState,
  entry: { targetType: 'device' | 'virtualPin'; targetId: string; propertyKey: string; endpoint?: string }
): DashboardHistorySourceDto | null {
  const endpoint = entry.endpoint?.trim() ?? '';
  if (entry.targetType === 'virtualPin') {
    const mcu = state.microcontrollers.find((m) => m.id === entry.targetId);
    if (!mcu) return null;
    const pin = mcu.pins.find((p) => p.pin === entry.propertyKey);
    if (!pin) return null;
    if (pin.direction === 'output') return null;
    if (pin.dataType !== 'integer' && pin.dataType !== 'float') return null;
    const coreId = mcu.coreId ?? '';
    const adapterMode = mcu.boardModel === 'Zigbee2MQTT' ? 'zigbee' : 'mqtt';
    const unit = pin.unit ?? '';
    const kind = ENERGY_PROPS.has(pin.pin.toLowerCase()) || unit === 'W' || unit === 'kWh' ? 'energy' : 'sensor';
    return {
      sourceKey: `virtualPin:${coreId}:${adapterMode}:${mcu.id}:${pin.pin}:${endpoint}`,
      targetType: 'virtualPin',
      coreId,
      adapterMode,
      targetId: mcu.id,
      propertyKey: pin.pin,
      endpoint,
      unit,
      kind,
    };
  }

  const dev = state.devices.find((d) => d.id === entry.targetId);
  if (!dev) return null;
  const prop = entry.propertyKey;
  const coreId = resolveDeviceCoreId(dev);
  const adapterMode = resolveDeviceAdapterMode(dev);

  const caps = [...(dev.capabilities ?? []), ...(dev.tuyaCapabilities ?? [])];
  const matchingCaps = caps.filter((c) => c.id === prop && (c.endpoint ?? '') === endpoint);
  const matchedCap = matchingCaps.length === 1 ? matchingCaps[0] : undefined;
  if (caps.some((c) => c.id === prop) && !matchedCap) {
    return null;
  }
  if (matchedCap) {
    if (!matchedCap.access.includes('r') && matchedCap.access !== 'ro' && matchedCap.access !== 'rw') {
      return null;
    }
    if (!NUMERIC_CAPABILITY_TYPES.has(matchedCap.valueType)) {
      return null;
    }
    const unit = matchedCap.unit ?? DEFAULT_UNIT_BY_PROP[prop] ?? '';
    const kind = ENERGY_PROPS.has(prop) || unit === 'W' || unit === 'kWh' ? 'energy' : 'sensor';
    return {
      sourceKey: `device:${coreId}:${adapterMode}:${dev.id}:${prop}:${endpoint}`,
      targetType: 'device',
      coreId,
      adapterMode,
      targetId: dev.id,
      propertyKey: prop,
      endpoint,
      unit,
      kind,
    };
  }

  if (endpoint) return null;
  const isWattageProp = prop === 'wattage' && (dev.category === 'meters' || typeof dev.wattage === 'number' || typeof dev.metrics?.watt === 'number');
  const metricVal = dev.metrics?.[prop];
  const isNumericMetric = typeof metricVal === 'number' && Number.isFinite(metricVal);
  const isKnownMeterProp =
    (dev.category === 'meters' && ENERGY_PROPS.has(prop)) ||
    (dev.category === 'sensors' && (prop === 'temperature' || prop === 'humidity' || prop === 'co2')) ||
    (prop === 'volt' && dev.category === 'meters') ||
    (prop === 'level' && typeof dev.level === 'number') ||
    (prop === 'signalStrength' && typeof dev.signalStrength === 'number');

  if (!isWattageProp && !isNumericMetric && !isKnownMeterProp) {
    return null;
  }

  const unit = DEFAULT_UNIT_BY_PROP[prop] ?? dev.unit ?? '';
  const kind = ENERGY_PROPS.has(prop) || unit === 'W' || unit === 'kWh' ? 'energy' : 'sensor';
  return {
    sourceKey: `device:${coreId}:${adapterMode}:${dev.id}:${prop}:${endpoint}`,
    targetType: 'device',
    coreId,
    adapterMode,
    targetId: dev.id,
    propertyKey: prop,
    endpoint,
    unit,
    kind,
  };
}

async function resolveHistoryWorkspaceId(
  req: TracedRequest,
  res: Response,
  deps: HistoryRouteDeps
): Promise<string | null> {
  const user = await deps.authenticateBearer(extractBearer(req));
  if (!user) {
    sendProblem(req, res, 401, 'Unauthorized', 'Valid Bearer token required.', 'unauthorized');
    return null;
  }
  const requested = typeof req.headers['x-workspace-id'] === 'string' ? req.headers['x-workspace-id'].trim() : '';
  const workspaceId = requested || user.id;
  if (deps.workspaceRepo?.getMemberRole) {
    const role = await deps.workspaceRepo.getMemberRole(workspaceId, user.id);
    if (!role) {
      sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
      return null;
    }
  } else if (workspaceId !== user.id) {
    sendProblem(req, res, 403, 'Forbidden', 'Workspace membership required.', 'forbidden');
    return null;
  }
  return workspaceId;
}

export function registerHistoryRoutes(app: Express, deps: HistoryRouteDeps): void {
  app.get('/api/v1/history/activity', async (req: TracedRequest, res: Response) => {
    const workspaceId = await resolveHistoryWorkspaceId(req, res, deps);
    if (!workspaceId) return;
    const from = parseIsoParam(req.query.from);
    const to = parseIsoParam(req.query.to);
    const page = parseBoundedInt(req.query.page, 1, 1, 10_000);
    const pageSize = parseBoundedInt(req.query.pageSize, 20, 1, 1000);
    const source = parseBoundedQueryString(req.query.source);
    const search = parseBoundedQueryString(req.query.search);
    const cursor = parseBoundedQueryString(req.query.cursor);
    const cursorValid = (() => {
      if (cursor === undefined) return true;
      if (cursor === null) return false;
      const sep = cursor.indexOf('|');
      if (sep <= 0) return false;
      const ts = cursor.slice(0, sep);
      const id = cursor.slice(sep + 1);
      return Boolean(id && id.length <= 128 && !Number.isNaN(Date.parse(ts)));
    })();
    if (from === null || to === null || page === null || pageSize === null || source === null || search === null || !cursorValid || !isValidTimeRange(from, to)) {
      sendProblem(req, res, 422, 'Validation Error', 'Invalid activity query parameters.', 'validation-error');
      return;
    }
    const result = await deps.historyRepo.queryActivity(workspaceId, {
      from,
      to,
      source,
      search,
      page,
      pageSize,
      cursor: cursor ?? undefined,
    });
    res.json(result);
  });

  app.get('/api/v1/history/energy', async (req: TracedRequest, res: Response) => {
    const workspaceId = await resolveHistoryWorkspaceId(req, res, deps);
    if (!workspaceId) return;
    const from = parseIsoParam(req.query.from);
    const to = parseIsoParam(req.query.to);
    const limit = parseBoundedInt(req.query.limit, 720, 1, 2000);
    const sourceKey = parseBoundedQueryString(req.query.sourceKey);
    const deviceId = parseBoundedQueryString(req.query.deviceId);
    if (from === null || to === null || limit === null || sourceKey === null || deviceId === null || !isValidTimeRange(from, to)) {
      sendProblem(req, res, 422, 'Validation Error', 'Invalid energy query parameters.', 'validation-error');
      return;
    }
    const bucket = req.query.bucket === 'hour' ? 'hour' : 'day';
    const result = await deps.historyRepo.queryEnergy(workspaceId, {
      from,
      to,
      sourceKey,
      deviceId,
      bucket,
      limit,
    });
    res.json(result);
  });

  app.get('/api/v1/history/sensor', async (req: TracedRequest, res: Response) => {
    const workspaceId = await resolveHistoryWorkspaceId(req, res, deps);
    if (!workspaceId) return;
    const from = parseIsoParam(req.query.from);
    const to = parseIsoParam(req.query.to);
    const limit = parseBoundedInt(req.query.limit, 720, 1, 2000);
    const sourceKey = parseBoundedQueryString(req.query.sourceKey);
    if (from === null || to === null || limit === null || sourceKey === null || !isValidTimeRange(from, to)) {
      sendProblem(req, res, 422, 'Validation Error', 'Invalid sensor query parameters.', 'validation-error');
      return;
    }
    if (!deps.historyRepo.querySensor) {
      res.json({ from: from ?? '', to: to ?? '', sources: [], series: [] });
      return;
    }
    const result = await deps.historyRepo.querySensor(workspaceId, {
      from,
      to,
      sourceKey,
      limit,
    });
    res.json(result);
  });

  app.get('/api/v1/history/selection', async (req: TracedRequest, res: Response) => {
    const workspaceId = await resolveHistoryWorkspaceId(req, res, deps);
    if (!workspaceId) return;
    if (deps.historyRepo.getDashboardHistorySelection) {
      res.json(await deps.historyRepo.getDashboardHistorySelection(workspaceId));
      return;
    }
    res.json({ revision: 0, sources: await deps.historyRepo.getDashboardHistorySources(workspaceId) });
  });

  app.put('/api/v1/history/selection', async (req: TracedRequest, res: Response) => {
    const workspaceId = await resolveHistoryWorkspaceId(req, res, deps);
    if (!workspaceId) return;
    const body = req.body as { sources?: unknown; expectedRevision?: unknown } | undefined;
    const raw = body?.sources;
    if (!Array.isArray(raw)) {
      sendProblem(req, res, 422, 'Validation Error', 'sources array is required.', 'validation-error');
      return;
    }
    if (raw.length > 64) {
      sendProblem(req, res, 422, 'Validation Error', 'At most 64 dashboard history sources are allowed.', 'validation-error');
      return;
    }
    const expectedRevision =
      body?.expectedRevision !== undefined
        ? parseBoundedInt(body.expectedRevision, 0, 0, Number.MAX_SAFE_INTEGER)
        : undefined;
    if (expectedRevision === null) {
      sendProblem(req, res, 422, 'Validation Error', 'expectedRevision must be a non-negative integer.', 'validation-error');
      return;
    }

    const workspace = deps.workspaceRepo ? await deps.workspaceRepo.get(workspaceId) : undefined;
    if (raw.length > 0 && !workspace) {
      sendProblem(req, res, 422, 'Validation Error', 'Workspace not initialized for history source validation.', 'validation-error');
      return;
    }

    const resolved: DashboardHistorySourceDto[] = [];
    const seenKeys = new Set<string>();
    for (const s of raw) {
      if (!s || typeof s !== 'object') {
        sendProblem(req, res, 422, 'Validation Error', 'Invalid dashboard history source entry.', 'validation-error');
        return;
      }
      const item = s as { targetType?: unknown; targetId?: unknown; propertyKey?: unknown; property?: unknown; endpoint?: unknown };
      const propRaw = typeof item.propertyKey === 'string' ? item.propertyKey : item.property;
      const targetType = item.targetType;
      if (targetType !== 'device' && targetType !== 'virtualPin') {
        sendProblem(req, res, 422, 'Validation Error', 'Invalid dashboard history source entry.', 'validation-error');
        return;
      }
      if (
        typeof item.targetId !== 'string' ||
        !item.targetId.trim() ||
        typeof propRaw !== 'string' ||
        !propRaw.trim()
      ) {
        sendProblem(req, res, 422, 'Validation Error', 'Invalid dashboard history source entry.', 'validation-error');
        return;
      }
      const entry: { targetType: 'device' | 'virtualPin'; targetId: string; propertyKey: string; endpoint?: string } = {
        targetType,
        targetId: item.targetId.trim(),
        propertyKey: propRaw.trim(),
        ...(typeof item.endpoint === 'string' && item.endpoint.trim() ? { endpoint: item.endpoint.trim() } : {}),
      };
      const catalogSource = workspace ? resolveCatalogSource(workspace, entry) : null;
      if (!catalogSource) {
        sendProblem(
          req,
          res,
          422,
          'Validation Error',
          `History source ${entry.targetType}:${entry.targetId}:${entry.propertyKey} is unknown, foreign, write-only, or non-numeric.`,
          'validation-error'
        );
        return;
      }
      if (!seenKeys.has(catalogSource.sourceKey)) {
        seenKeys.add(catalogSource.sourceKey);
        resolved.push(catalogSource);
      }
    }

    const committed = await deps.historyRepo.setDashboardHistorySources(workspaceId, resolved, expectedRevision);
    if (committed) {
      res.json(committed);
      return;
    }
    res.json({ revision: 1, sources: await deps.historyRepo.getDashboardHistorySources(workspaceId) });
  });
}
