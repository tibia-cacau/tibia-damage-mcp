import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import type { AppConfig } from '../config.js';
import { DamageEngineError, DamageEngineErrorKind } from '../engine/damage-engine.js';
import { MetaResourceName } from '../models/meta.models.js';
import {
  ApiMetaRepository,
  META_CACHE_FILE_NAME,
  META_CACHE_FORMAT_VERSION,
  META_COLD_RETRY_INTERVAL_MS,
  META_REFRESH_RETRY_INTERVAL_MS,
} from './meta-repository.js';
import { toCanonicalJson } from './result-cache.js';

const API_URL = 'https://engine.test/api/v1';
const TTL_MS = 60_000;
const START_TIME = Date.parse('2026-12-05T12:00:00.000Z');
const RESOURCE_NAMES = Object.values(MetaResourceName);
const META_FIXTURES_DIRECTORY = fileURLToPath(new URL('../../test/fixtures/meta/', import.meta.url));
const FIXTURE_BODIES = new Map(
  ['index', ...RESOURCE_NAMES].map((name) => [name, readFileSync(join(META_FIXTURES_DIRECTORY, `${name}.json`), 'utf8')]),
);

const BASE_CONFIG: AppConfig = {
  tibiatoolsApiUrl: API_URL,
  userAgent: 'tibia-damage-mcp/test',
  requestTimeoutMs: 10_000,
  rateLimitPerSecond: 1,
  rateLimitBurst: 8,
  metaTtlMs: TTL_MS,
  resultCacheSize: 10,
  cacheDirectory: null,
};

function fixtureBody(name: string): string {
  const body = FIXTURE_BODIES.get(name);
  if (body === undefined) {
    throw new Error(`No fixture for ${name}`);
  }
  return body;
}

/** Serves the recorded fixtures by URL; `overrides` replace the response of a resource ("index" for /meta). */
function createMetaFetch(params: { readonly origin?: string; readonly overrides?: Readonly<Record<string, () => Response>> } = {}) {
  const origin = params.origin ?? 'https://engine.test';
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    const name = url === `${origin}/api/v1/meta` ? 'index' : url.replace(`${origin}/api/v1/meta/`, '');
    const override = params.overrides?.[name];
    if (override) {
      return override();
    }
    return new Response(fixtureBody(name), { status: 200, headers: { 'content-type': 'application/json' } });
  });
}

function createClock() {
  let time = START_TIME;
  return {
    now: (): number => time,
    advance: (milliseconds: number): void => {
      time += milliseconds;
    },
  };
}

function expectedFingerprint(): string {
  const catalog = loadFixtureCatalog();
  const items = Object.fromEntries(RESOURCE_NAMES.map((name) => [name, catalog[name]]));
  return createHash('sha256').update(toCanonicalJson(items)).digest('hex');
}

async function captureError(promise: Promise<unknown>): Promise<DamageEngineError> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof DamageEngineError)) {
    throw new Error(`Expected a DamageEngineError, got ${String(error)}`);
  }
  return error;
}

function failingResponse(): Response {
  return new Response('down', { status: 503 });
}

describe('ApiMetaRepository', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('fetching', () => {
    it('loads every resource and assembles the catalog', async () => {
      const clock = createClock();
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });

      const catalog = await repository.getCatalog();

      const fixture = loadFixtureCatalog();
      for (const name of RESOURCE_NAMES) {
        expect(catalog[name]).toEqual(fixture[name]);
      }
      expect(catalog.fingerprint).toBe(expectedFingerprint());
      expect(catalog.fetchedAt).toBe('2026-12-05T12:00:00.000Z');
      expect(catalog.isFromCache).toBe(false);
      expect(catalog.isStale).toBe(false);
    });

    it('fetches the index first, then each resource one at a time', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const serveFixture = createMetaFetch();
      const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return serveFixture(input, init);
      });
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl });

      await repository.getCatalog();

      const urls = fetchImpl.mock.calls.map(([input]) => String(input));
      expect(urls).toEqual([`${API_URL}/meta`, ...RESOURCE_NAMES.map((name) => `${API_URL}/meta/${name}`)]);
      expect(maxInFlight).toBe(1);
      const init = fetchImpl.mock.calls[0]![1];
      expect(init?.headers).toEqual({ accept: 'application/json', 'user-agent': 'tibia-damage-mcp/test' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('resolves index urls against the origin of a self-hosted engine', async () => {
      const origin = 'http://127.0.0.1:4321';
      const fetchImpl = createMetaFetch({ origin });
      const config = { ...BASE_CONFIG, tibiatoolsApiUrl: `${origin}/api/v1` };
      const repository = new ApiMetaRepository({ config, fetchImpl });

      await repository.getCatalog();

      expect(String(fetchImpl.mock.calls[1]![0])).toBe(`${origin}/api/v1/meta/vocations`);
    });

    it('changes the fingerprint when the game data changes', async () => {
      const changedSpells = JSON.stringify({ resource: 'spells', description: '', count: 1, items: [{ id: 1, name: 'Changed' }] });
      const fetchImpl = createMetaFetch({ overrides: { spells: () => new Response(changedSpells) } });
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl });

      const catalog = await repository.getCatalog();

      expect(catalog.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(catalog.fingerprint).not.toBe(expectedFingerprint());
    });

    it('uses the global fetch and clock when none are injected', async () => {
      const fetchImpl = createMetaFetch();
      vi.stubGlobal('fetch', fetchImpl);
      const repository = new ApiMetaRepository({ config: BASE_CONFIG });

      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
      expect(fetchImpl).toHaveBeenCalledTimes(RESOURCE_NAMES.length + 1);
    });
  });

  describe('memory cache', () => {
    it('serves later calls from memory while fresh', async () => {
      const clock = createClock();
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });
      const first = await repository.getCatalog();

      clock.advance(TTL_MS - 1);
      const second = await repository.getCatalog();

      expect(second.isFromCache).toBe(true);
      expect(second.fingerprint).toBe(first.fingerprint);
      expect(fetchImpl).toHaveBeenCalledTimes(RESOURCE_NAMES.length + 1);
    });

    it('shares one load between concurrent callers', async () => {
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl });

      const catalogs = await Promise.all([repository.getCatalog(), repository.getCatalog(), repository.getCatalog()]);

      expect(new Set(catalogs).size).toBe(1);
      expect(fetchImpl).toHaveBeenCalledTimes(RESOURCE_NAMES.length + 1);
    });

    it('refreshes once the TTL expires', async () => {
      const clock = createClock();
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });
      await repository.getCatalog();

      clock.advance(TTL_MS);
      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
      expect(catalog.fetchedAt).toBe(new Date(START_TIME + TTL_MS).toISOString());
      expect(fetchImpl).toHaveBeenCalledTimes(2 * (RESOURCE_NAMES.length + 1));
    });
  });

  describe('stale-while-error', () => {
    async function expiredRepositoryWithFailingEngine() {
      const clock = createClock();
      let isEngineDown = false;
      const serveFixture = createMetaFetch();
      const fetchImpl = vi.fn<typeof fetch>(async (input, init) => (isEngineDown ? failingResponse() : serveFixture(input, init)));
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });
      const original = await repository.getCatalog();
      clock.advance(TTL_MS);
      isEngineDown = true;
      fetchImpl.mockClear();
      const recover = (): void => {
        isEngineDown = false;
      };
      return { repository, fetchImpl, clock, original, recover };
    }

    it('serves the expired catalog flagged as stale when the refresh fails', async () => {
      const { repository, original } = await expiredRepositoryWithFailingEngine();

      const catalog = await repository.getCatalog();

      expect(catalog.isStale).toBe(true);
      expect(catalog.isFromCache).toBe(true);
      expect(catalog.fingerprint).toBe(original.fingerprint);
    });

    it('waits before trying the engine again after a failed refresh', async () => {
      const { repository, fetchImpl, clock } = await expiredRepositoryWithFailingEngine();
      await repository.getCatalog();
      fetchImpl.mockClear();

      clock.advance(META_REFRESH_RETRY_INTERVAL_MS - 1);
      const catalog = await repository.getCatalog();

      expect(catalog.isStale).toBe(true);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('refreshes again once the retry interval has passed', async () => {
      const { repository, clock, recover } = await expiredRepositoryWithFailingEngine();
      await repository.getCatalog();
      recover();

      clock.advance(META_REFRESH_RETRY_INTERVAL_MS);
      const catalog = await repository.getCatalog();

      expect(catalog.isStale).toBe(false);
      expect(catalog.isFromCache).toBe(false);
    });
  });

  describe('no data at all', () => {
    const notListed = JSON.stringify({ resources: [{ name: 'vocations', description: '', count: 5, url: '/api/v1/meta/vocations' }] });

    it.each([
      ['the index fails', { index: failingResponse }, 'HTTP 503'],
      ['the index has an unexpected shape', { index: () => new Response('{"items":[]}') }, 'resources'],
      ['a resource is missing from the index', { index: () => new Response(notListed) }, 'does not list the "stances" resource'],
      ['a resource has an unexpected shape', { charms: () => new Response('{"items":[{"id":1}]}') }, '/meta/charms response'],
      ['a resource is not JSON', { perks: () => new Response('<html>') }, 'JSON'],
    ])('throws Unavailable when %s', async (_label, overrides, expectedMessage) => {
      const fetchImpl = createMetaFetch({ overrides });
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl });

      const error = await captureError(repository.getCatalog());

      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
      expect(error.message).toContain(expectedMessage);
    });

    it('describes non-Error failures', async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue('socket hang up');
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl });

      const error = await captureError(repository.getCatalog());

      expect(error.message).toContain('socket hang up');
    });

    it('fails fast without calling the engine during the cold cool-down', async () => {
      const clock = createClock();
      const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });
      await captureError(repository.getCatalog());
      fetchImpl.mockClear();

      clock.advance(META_COLD_RETRY_INTERVAL_MS - 1);
      const error = await captureError(repository.getCatalog());

      expect(error.kind).toBe(DamageEngineErrorKind.Unavailable);
      expect(error.message).toContain('fetch failed');
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('tries again once the cold cool-down has passed', async () => {
      const clock = createClock();
      const serveFixture = createMetaFetch();
      const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'));
      fetchImpl.mockImplementation(serveFixture);
      const repository = new ApiMetaRepository({ config: BASE_CONFIG, fetchImpl, now: clock.now });
      await captureError(repository.getCatalog());

      clock.advance(META_COLD_RETRY_INTERVAL_MS);
      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
    });
  });

  describe('disk cache', () => {
    let directory = '';

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), 'tibia-meta-cache-'));
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    function diskConfig(cacheDirectory: string = join(directory, 'nested', 'cache')): AppConfig {
      return { ...BASE_CONFIG, cacheDirectory };
    }

    async function writeCacheFile(params: { readonly cacheDirectory: string; readonly content: unknown }): Promise<void> {
      await writeFile(join(params.cacheDirectory, META_CACHE_FILE_NAME), JSON.stringify(params.content), 'utf8');
    }

    function snapshotFile(params: { readonly fetchedAt: string; readonly apiUrl?: string }) {
      const { isFromCache: _isFromCache, isStale: _isStale, ...snapshot } = loadFixtureCatalog();
      return {
        version: META_CACHE_FORMAT_VERSION,
        apiUrl: params.apiUrl ?? API_URL,
        snapshot: { ...snapshot, fetchedAt: params.fetchedAt },
      };
    }

    it('writes the catalog atomically to the cache directory', async () => {
      const config = diskConfig();
      const repository = new ApiMetaRepository({ config, fetchImpl: createMetaFetch() });

      const catalog = await repository.getCatalog();

      const files = await readdir(join(directory, 'nested', 'cache'));
      expect(files).toEqual([META_CACHE_FILE_NAME]);
      const content: unknown = JSON.parse(await readFile(join(directory, 'nested', 'cache', META_CACHE_FILE_NAME), 'utf8'));
      expect(content).toMatchObject({
        version: META_CACHE_FORMAT_VERSION,
        apiUrl: API_URL,
        snapshot: { fingerprint: catalog.fingerprint, fetchedAt: catalog.fetchedAt },
      });
    });

    it('serves a fresh disk cache in a new process without calling the engine', async () => {
      const clock = createClock();
      const config = diskConfig();
      await new ApiMetaRepository({ config, fetchImpl: createMetaFetch(), now: clock.now }).getCatalog();
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config, fetchImpl, now: clock.now });

      clock.advance(TTL_MS - 1);
      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(true);
      expect(catalog.isStale).toBe(false);
      expect(catalog.fingerprint).toBe(expectedFingerprint());
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('refreshes an expired disk cache', async () => {
      await writeCacheFile({ cacheDirectory: directory, content: snapshotFile({ fetchedAt: '2026-12-01T00:00:00.000Z' }) });
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: diskConfig(directory), fetchImpl, now: createClock().now });

      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
      expect(catalog.fetchedAt).toBe('2026-12-05T12:00:00.000Z');
    });

    it('serves an expired disk cache as stale when the engine is down', async () => {
      await writeCacheFile({ cacheDirectory: directory, content: snapshotFile({ fetchedAt: '2026-12-01T00:00:00.000Z' }) });
      const fetchImpl = createMetaFetch({ overrides: { index: failingResponse } });
      const repository = new ApiMetaRepository({ config: diskConfig(directory), fetchImpl, now: createClock().now });

      const catalog = await repository.getCatalog();

      expect(catalog.isStale).toBe(true);
      expect(catalog.fetchedAt).toBe('2026-12-01T00:00:00.000Z');
    });

    it.each([
      ['written for another engine url', snapshotFile({ fetchedAt: '2026-12-05T11:59:00.000Z', apiUrl: 'https://other.test/api/v1' })],
      ['from an older format', { ...snapshotFile({ fetchedAt: '2026-12-05T11:59:00.000Z' }), version: 0 }],
      ['without the catalog', { version: META_CACHE_FORMAT_VERSION, apiUrl: API_URL }],
    ])('ignores a disk cache %s', async (_label, content) => {
      await writeCacheFile({ cacheDirectory: directory, content });
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: diskConfig(directory), fetchImpl, now: createClock().now });

      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
      expect(fetchImpl).toHaveBeenCalled();
    });

    it('ignores a corrupt disk cache', async () => {
      await writeFile(join(directory, META_CACHE_FILE_NAME), '{ not json', 'utf8');
      const fetchImpl = createMetaFetch();
      const repository = new ApiMetaRepository({ config: diskConfig(directory), fetchImpl });

      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
    });

    it('keeps working when the cache directory cannot be written', async () => {
      const blockingFile = join(directory, 'not-a-directory');
      await writeFile(blockingFile, 'x', 'utf8');
      const repository = new ApiMetaRepository({ config: diskConfig(join(blockingFile, 'cache')), fetchImpl: createMetaFetch() });

      const catalog = await repository.getCatalog();

      expect(catalog.isFromCache).toBe(false);
      expect(await readdir(directory)).toEqual(['not-a-directory']);
    });
  });
});
