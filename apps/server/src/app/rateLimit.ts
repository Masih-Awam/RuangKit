/** Creates a bounded sliding-window in-memory rate limiter. */
export function createSlidingWindowRateLimiter(windowMs = 60_000, maxKeys = 4096) {
  const hits = new Map<string, number[]>();
  return (key: string, maxHits: number): boolean => {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (hits.get(key) || []).filter((time) => time > cutoff);
    if (recent.length >= maxHits) return false;
    if (hits.has(key)) hits.delete(key);
    hits.set(key, [...recent, now]);
    if (hits.size > maxKeys) {
      for (const [oldKey, times] of hits) {
        if ((times.at(-1) ?? 0) <= cutoff) hits.delete(oldKey);
      }
      while (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest === undefined) break;
        hits.delete(oldest);
      }
    }
    return true;
  };
}
