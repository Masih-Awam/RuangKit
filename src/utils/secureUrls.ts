/** Returns a safe installer download href from a trusted manifest value. */
export function getSafeDownloadUrl(value: string, appendDownload = false): string | null {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  if (!candidate || candidate.startsWith('//') || candidate.includes('\\')) return null;

  let safeUrl: URL | null = null;
  if (candidate.startsWith('/')) {
    try {
      safeUrl = new URL(candidate, window.location.origin);
    } catch {
      return null;
    }
    if (safeUrl.origin !== window.location.origin) return null;
  } else {
    try {
      safeUrl = new URL(candidate);
    } catch {
      return null;
    }
    if (safeUrl.protocol !== 'https:' || safeUrl.username || safeUrl.password) return null;
  }

  if (appendDownload) safeUrl.searchParams.set('download', '1');
  return candidate.startsWith('/')
    ? `${safeUrl.pathname}${safeUrl.search}${safeUrl.hash}`
    : safeUrl.toString();
}

export type BrokerUrlValidation =
  | { valid: true; url: string; secure: boolean }
  | { valid: false; message: string };

export function validateBrokerUrl(value: string): BrokerUrlValidation {
  const candidate = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { valid: false, message: 'Enter a valid MQTT broker URL.' };
  }
  if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(parsed.protocol) || !parsed.hostname) {
    return { valid: false, message: 'Use mqtts:// or wss:// (mqtt:// and ws:// are supported with a cleartext warning).' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, message: 'Enter broker credentials in the username and password fields.' };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, message: 'Broker URL cannot include a query string or fragment.' };
  }
  return { valid: true, url: parsed.toString(), secure: parsed.protocol === 'mqtts:' || parsed.protocol === 'wss:' };
}

export type CoreUrlValidation =
  | { valid: true; url: string; secure: boolean }
  | { valid: false; message: string };

export function validateCoreUrl(value: string): CoreUrlValidation {
  const candidate = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { valid: false, message: 'Enter a valid Core URL.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    return { valid: false, message: 'Use an http:// or https:// Core URL.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, message: 'Do not include credentials in the Core URL.' };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, message: 'Core URL cannot include a query string or fragment.' };
  }
  return { valid: true, url: candidate, secure: parsed.protocol === 'https:' };
}
