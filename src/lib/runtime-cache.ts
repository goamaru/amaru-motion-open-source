export interface TtlCacheEntry<T> {
  value?: T;
  hasValue: boolean;
  expiresAt: number;
  inFlight?: Promise<T>;
}

export function createTtlCache<T>(): TtlCacheEntry<T> {
  return {
    value: undefined,
    hasValue: false,
    expiresAt: 0,
  };
}

export async function getCachedValue<T>(
  cache: TtlCacheEntry<T>,
  ttlMs: number,
  loader: () => Promise<T>
): Promise<T> {
  const now = Date.now();

  if (cache.hasValue && cache.expiresAt > now) {
    return cache.value as T;
  }

  if (cache.inFlight) {
    return cache.inFlight;
  }

  cache.inFlight = (async () => {
    const value = await loader();
    cache.value = value;
    cache.hasValue = true;
    cache.expiresAt = Date.now() + ttlMs;
    return value;
  })();

  try {
    return await cache.inFlight;
  } finally {
    cache.inFlight = undefined;
  }
}
