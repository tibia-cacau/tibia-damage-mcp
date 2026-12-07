import { describe, expect, it } from 'vitest';
import { ResultCache, toCanonicalJson } from './result-cache.js';

const TTL_MS = 1_000;

function createCache(maxEntries = 2) {
  let time = 0;
  const cache = new ResultCache<string>({ maxEntries, ttlMs: TTL_MS, now: () => time });
  const advance = (milliseconds: number): void => {
    time += milliseconds;
  };
  return { cache, advance };
}

describe('toCanonicalJson', () => {
  it('sorts object keys at every level', () => {
    const left = { b: 1, a: { d: [{ y: 1, x: 2 }], c: null } };
    const right = { a: { c: null, d: [{ x: 2, y: 1 }] }, b: 1 };

    const result = toCanonicalJson(left);

    expect(result).toBe('{"a":{"c":null,"d":[{"x":2,"y":1}]},"b":1}');
    expect(toCanonicalJson(right)).toBe(result);
  });

  it('keeps array order and primitives', () => {
    const value = [3, 'a', true, null];

    const result = toCanonicalJson(value);

    expect(result).toBe('[3,"a",true,null]');
  });

  it('drops undefined properties like JSON.stringify', () => {
    const value = { b: undefined, a: 1 };

    const result = toCanonicalJson(value);

    expect(result).toBe('{"a":1}');
  });
});

describe('ResultCache', () => {
  describe('get', () => {
    it('returns undefined for a missing key', () => {
      const { cache } = createCache();

      const value = cache.get('missing');

      expect(value).toBeUndefined();
    });

    it('returns a stored value before it expires', () => {
      const { cache, advance } = createCache();
      cache.set('a', 'value-a');

      advance(TTL_MS - 1);

      expect(cache.get('a')).toBe('value-a');
    });

    it('drops a value once it expires', () => {
      const { cache, advance } = createCache();
      cache.set('a', 'value-a');

      advance(TTL_MS);

      expect(cache.get('a')).toBeUndefined();
      expect(cache.size).toBe(0);
    });
  });

  describe('set', () => {
    it('evicts the least recently used entry when full', () => {
      const { cache } = createCache(2);
      cache.set('a', 'value-a');
      cache.set('b', 'value-b');
      cache.get('a');

      cache.set('c', 'value-c');

      expect(cache.get('b')).toBeUndefined();
      expect(cache.get('a')).toBe('value-a');
      expect(cache.get('c')).toBe('value-c');
    });

    it('replaces an existing key and renews its lifetime', () => {
      const { cache, advance } = createCache(2);
      cache.set('a', 'old');
      advance(TTL_MS - 1);

      cache.set('a', 'new');
      advance(TTL_MS - 1);

      expect(cache.get('a')).toBe('new');
      expect(cache.size).toBe(1);
    });
  });
});
