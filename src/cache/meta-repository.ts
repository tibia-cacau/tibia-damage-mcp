import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { ONE_SECOND_IN_MS } from '../constants/app.constants.js';
import { DamageEngineError, DamageEngineErrorKind } from '../engine/damage-engine.js';
import {
  type MetaAmmo,
  type MetaCatalog,
  type MetaCharm,
  type MetaCreature,
  type MetaPerk,
  type MetaRepository,
  MetaResourceName,
  type MetaShield,
  type MetaSpell,
  type MetaStance,
  type MetaVocation,
  type MetaWeapon,
} from '../models/meta.models.js';
import { toCanonicalJson } from './result-cache.js';

/** File name of the on-disk meta cache inside `config.cacheDirectory`. */
export const META_CACHE_FILE_NAME = 'meta-cache.json';
/** Bump when the disk format changes so older files are ignored. */
export const META_CACHE_FORMAT_VERSION = 1;
/** After a failed refresh, stale data is served for this long before trying the engine again. */
export const META_REFRESH_RETRY_INTERVAL_MS = 60 * ONE_SECOND_IN_MS;
/** Cool-down after a failed cold load (no data at all), so every call does not hit the upstream again. */
export const META_COLD_RETRY_INTERVAL_MS = 10 * ONE_SECOND_IN_MS;

/** Every resource of the catalog, fetched in this order. */
const REQUIRED_RESOURCES: readonly MetaResourceName[] = Object.values(MetaResourceName);

/** Catalog content without the per-call flags (`isFromCache`, `isStale`). */
interface MetaSnapshot {
  readonly vocations: readonly MetaVocation[];
  readonly stances: readonly MetaStance[];
  readonly weapons: readonly MetaWeapon[];
  readonly ammo: readonly MetaAmmo[];
  readonly shields: readonly MetaShield[];
  readonly perks: readonly MetaPerk[];
  readonly spells: readonly MetaSpell[];
  readonly creatures: readonly MetaCreature[];
  readonly charms: readonly MetaCharm[];
  readonly fingerprint: string;
  readonly fetchedAt: string;
}

interface MetaDiskCacheFile {
  readonly version: number;
  readonly apiUrl: string;
  readonly snapshot: MetaSnapshot;
}

/** Options of `ApiMetaRepository`; `fetchImpl` and `now` default to the real ones. */
export interface ApiMetaRepositoryOptions {
  readonly config: AppConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

const metaIndexSchema = z.object({
  resources: z.array(z.object({ name: z.string(), url: z.string() })),
});

// Every meta item has an id and a name; deeper shapes are trusted to the engine's own contract.
const metaItemSchema = z.looseObject({ id: z.union([z.number(), z.string()]), name: z.string() });
const metaItemsSchema = z.array(metaItemSchema);
const metaResourceResponseSchema = z.looseObject({ items: metaItemsSchema });

const snapshotShape = Object.fromEntries(REQUIRED_RESOURCES.map((name) => [name, metaItemsSchema]));
const metaDiskCacheFileSchema = z.object({
  version: z.literal(META_CACHE_FORMAT_VERSION),
  apiUrl: z.string(),
  snapshot: z.looseObject({ ...snapshotShape, fingerprint: z.string(), fetchedAt: z.iso.datetime() }),
});

function isMetaDiskCacheFile(value: unknown): value is MetaDiskCacheFile {
  return metaDiskCacheFileSchema.safeParse(value).success;
}

function isItemsResponse<TItem>(value: unknown): value is { readonly items: readonly TItem[] } {
  return metaResourceResponseSchema.safeParse(value).success;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toCatalog(params: {
  readonly snapshot: MetaSnapshot;
  readonly isFromCache: boolean;
  readonly isStale: boolean;
}): MetaCatalog {
  return { ...params.snapshot, isFromCache: params.isFromCache, isStale: params.isStale };
}

/**
 * `MetaRepository` that loads game data from the TibiaTools `/meta` endpoints.
 *
 * - Cached in memory and on disk for `config.metaTtlMs` (12 h by default).
 * - Resources are fetched one at a time to stay gentle with the API rate limit.
 * - Stale-while-error: when a refresh fails, the expired catalog is served with `isStale`.
 * - Concurrent callers share a single in-flight load.
 */
export class ApiMetaRepository implements MetaRepository {
  private readonly config: AppConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly diskCachePath: string | null;
  private snapshot: MetaSnapshot | null = null;
  private isDiskCacheRead = false;
  private nextRefreshAttemptAt = 0;
  private coldFailure: { readonly retryAt: number; readonly message: string } | null = null;
  private pendingLoad: Promise<MetaCatalog> | null = null;

  public constructor(options: ApiMetaRepositoryOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.diskCachePath = options.config.cacheDirectory === null ? null : join(options.config.cacheDirectory, META_CACHE_FILE_NAME);
  }

  /** Returns the catalog; throws `DamageEngineError` (`Unavailable`) only when no data exists at all. */
  public async getCatalog(): Promise<MetaCatalog> {
    if (this.snapshot && this.isFresh(this.snapshot)) {
      return toCatalog({ snapshot: this.snapshot, isFromCache: true, isStale: false });
    }
    if (this.pendingLoad) {
      return this.pendingLoad;
    }

    const load = this.load().finally(() => {
      this.pendingLoad = null;
    });
    this.pendingLoad = load;
    return load;
  }

  private async load(): Promise<MetaCatalog> {
    const cached = this.snapshot ?? (await this.readDiskCacheOnce());
    if (cached && this.isFresh(cached)) {
      this.snapshot = cached;
      return toCatalog({ snapshot: cached, isFromCache: true, isStale: false });
    }
    if (cached && this.now() < this.nextRefreshAttemptAt) {
      return toCatalog({ snapshot: cached, isFromCache: true, isStale: true });
    }
    if (!cached && this.coldFailure && this.now() < this.coldFailure.retryAt) {
      throw new DamageEngineError({ kind: DamageEngineErrorKind.Unavailable, message: this.coldFailure.message });
    }

    try {
      const fresh = await this.fetchSnapshot();
      this.coldFailure = null;
      this.snapshot = fresh;
      await this.writeDiskCache(fresh);
      return toCatalog({ snapshot: fresh, isFromCache: false, isStale: false });
    } catch (error) {
      return this.handleRefreshFailure({ cached, error });
    }
  }

  private handleRefreshFailure(params: { readonly cached: MetaSnapshot | null; readonly error: unknown }): MetaCatalog {
    if (!params.cached) {
      const message = `Could not load game data from ${this.config.tibiatoolsApiUrl}/meta: ${describeError(params.error)}`;
      this.coldFailure = { retryAt: this.now() + META_COLD_RETRY_INTERVAL_MS, message };
      throw new DamageEngineError({ kind: DamageEngineErrorKind.Unavailable, message });
    }

    this.snapshot = params.cached;
    this.nextRefreshAttemptAt = this.now() + META_REFRESH_RETRY_INTERVAL_MS;
    return toCatalog({ snapshot: params.cached, isFromCache: true, isStale: true });
  }

  private isFresh(snapshot: MetaSnapshot): boolean {
    return this.now() - Date.parse(snapshot.fetchedAt) < this.config.metaTtlMs;
  }

  private async fetchSnapshot(): Promise<MetaSnapshot> {
    const index = metaIndexSchema.parse(await this.fetchJson(`${this.config.tibiatoolsApiUrl}/meta`));
    const urlByName = new Map(index.resources.map((resource) => [resource.name, resource.url]));

    const vocations = await this.fetchItems<MetaVocation>({ urlByName, name: MetaResourceName.Vocations });
    const stances = await this.fetchItems<MetaStance>({ urlByName, name: MetaResourceName.Stances });
    const weapons = await this.fetchItems<MetaWeapon>({ urlByName, name: MetaResourceName.Weapons });
    const ammo = await this.fetchItems<MetaAmmo>({ urlByName, name: MetaResourceName.Ammo });
    const shields = await this.fetchItems<MetaShield>({ urlByName, name: MetaResourceName.Shields });
    const perks = await this.fetchItems<MetaPerk>({ urlByName, name: MetaResourceName.Perks });
    const spells = await this.fetchItems<MetaSpell>({ urlByName, name: MetaResourceName.Spells });
    const creatures = await this.fetchItems<MetaCreature>({ urlByName, name: MetaResourceName.Creatures });
    const charms = await this.fetchItems<MetaCharm>({ urlByName, name: MetaResourceName.Charms });

    const items = { vocations, stances, weapons, ammo, shields, perks, spells, creatures, charms };
    const fingerprint = createHash('sha256').update(toCanonicalJson(items)).digest('hex');
    return { ...items, fingerprint, fetchedAt: new Date(this.now()).toISOString() };
  }

  private async fetchItems<TItem>(params: {
    readonly urlByName: ReadonlyMap<string, string>;
    readonly name: MetaResourceName;
  }): Promise<readonly TItem[]> {
    const relativeUrl = params.urlByName.get(params.name);
    if (relativeUrl === undefined) {
      throw new Error(`The /meta index does not list the "${params.name}" resource.`);
    }

    // Index urls are origin-relative ("/api/v1/meta/weapons"), so they resolve against the API origin.
    const body = await this.fetchJson(new URL(relativeUrl, this.config.tibiatoolsApiUrl).toString());
    if (!isItemsResponse<TItem>(body)) {
      throw new Error(`The /meta/${params.name} response does not match the expected shape.`);
    }
    return body.items;
  }

  private async fetchJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': this.config.userAgent },
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`GET ${url} answered HTTP ${response.status}.`);
    }
    return response.json();
  }

  private async readDiskCacheOnce(): Promise<MetaSnapshot | null> {
    if (this.diskCachePath === null || this.isDiskCacheRead) {
      return null;
    }
    this.isDiskCacheRead = true;

    try {
      const content: unknown = JSON.parse(await readFile(this.diskCachePath, 'utf8'));
      const isUsable = isMetaDiskCacheFile(content) && content.apiUrl === this.config.tibiatoolsApiUrl;
      return isUsable ? content.snapshot : null;
    } catch {
      // A missing or corrupt cache file only means a cold start.
      return null;
    }
  }

  private async writeDiskCache(snapshot: MetaSnapshot): Promise<void> {
    if (this.diskCachePath === null) {
      return;
    }

    const file: MetaDiskCacheFile = { version: META_CACHE_FORMAT_VERSION, apiUrl: this.config.tibiatoolsApiUrl, snapshot };
    const temporaryPath = `${this.diskCachePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(this.diskCachePath), { recursive: true });
      await writeFile(temporaryPath, JSON.stringify(file), 'utf8');
      await rename(temporaryPath, this.diskCachePath);
    } catch {
      // The disk cache is best effort: a read-only or full disk must not break the tools.
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }
}
