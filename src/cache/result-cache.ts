/** Options of a `ResultCache`. */
export interface ResultCacheOptions {
  /** Entries kept before the least recently used one is evicted. */
  readonly maxEntries: number;
  /** Lifetime of an entry since it was stored. */
  readonly ttlMs: number;
  readonly now: () => number;
}

interface CacheEntry<TValue> {
  readonly value: TValue;
  readonly expiresAt: number;
}

/**
 * Serializes a value as JSON with object keys sorted at every level, so two requests
 * that differ only in key order produce the same cache key and fingerprint.
 */
export function toCanonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const sortedEntries = Object.entries(value)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, entryValue]): [string, unknown] => [key, sortKeysDeep(entryValue)]);
  return Object.fromEntries(sortedEntries);
}

/**
 * In-memory LRU cache with a per-entry TTL.
 *
 * Relies on `Map` keeping insertion order: re-inserting on read moves an entry to the
 * most-recent end, so the first key is always the least recently used.
 */
export class ResultCache<TValue> {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, CacheEntry<TValue>>();

  public constructor(options: ResultCacheOptions) {
    this.maxEntries = options.maxEntries;
    this.ttlMs = options.ttlMs;
    this.now = options.now;
  }

  /** Number of entries currently stored (expired ones included until touched). */
  public get size(): number {
    return this.entries.size;
  }

  /** Returns the cached value, or `undefined` when missing or expired. */
  public get(key: string): TValue | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    this.entries.delete(key);
    if (entry.expiresAt <= this.now()) {
      return undefined;
    }
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Stores a value, evicting the least recently used entries beyond `maxEntries`. */
  public set(key: string, value: TValue): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
    this.evictOverflow();
  }

  private evictOverflow(): void {
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) {
        return;
      }
      this.entries.delete(key);
    }
  }
}
