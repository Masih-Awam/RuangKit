import type { TuyaMappedCapability } from '@ruangkit/contracts';

/** Preserves only verified Core catalog capability fields, including native mapping. */
export function sanitizeMappedCapabilities(input: unknown): TuyaMappedCapability[] {
  if (!Array.isArray(input)) return [];
  const out: TuyaMappedCapability[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (typeof item.access !== 'string' || typeof item.valueType !== 'string') continue;
    const cap: TuyaMappedCapability = {
      id: item.id.trim(), access: item.access, valueType: item.valueType,
    };
    if (typeof item.endpoint === 'string') cap.endpoint = item.endpoint;
    if (typeof item.kind === 'string') cap.kind = item.kind;
    if (typeof item.deviceClass === 'string') cap.deviceClass = item.deviceClass;
    if (typeof item.displayName === 'string') cap.displayName = item.displayName;
    if (typeof item.unit === 'string') cap.unit = item.unit;
    if (typeof item.min === 'number' && Number.isFinite(item.min)) cap.min = item.min;
    if (typeof item.max === 'number' && Number.isFinite(item.max)) cap.max = item.max;
    if (typeof item.step === 'number' && Number.isFinite(item.step)) cap.step = item.step;
    if (Array.isArray(item.enum)) {
      cap.enum = item.enum.filter((v): v is string | number | boolean =>
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
      );
    }
    if (Array.isArray(item.fields)) {
      cap.fields = item.fields.filter((v): v is string => typeof v === 'string');
    }
    if (item.mapping && typeof item.mapping === 'object' && !Array.isArray(item.mapping)) {
      cap.mapping = item.mapping as Record<string, unknown>;
    }
    out.push(cap);
  }
  return out;
}
