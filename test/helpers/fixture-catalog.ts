import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MetaCatalog, MetaRepository, MetaResourceResponse } from '../../src/models/meta.models.js';

const META_FIXTURES_DIRECTORY = fileURLToPath(new URL('../fixtures/meta/', import.meta.url));

function readResource<TItem>(name: string): readonly TItem[] {
  const content = readFileSync(`${META_FIXTURES_DIRECTORY}${name}.json`, 'utf8');
  const response = JSON.parse(content) as MetaResourceResponse<TItem>;
  return response.items;
}

/** Real `/meta` data recorded from tibiatools.io on 2026-12-05. */
export function loadFixtureCatalog(): MetaCatalog {
  return {
    vocations: readResource('vocations'),
    stances: readResource('stances'),
    weapons: readResource('weapons'),
    ammo: readResource('ammo'),
    shields: readResource('shields'),
    perks: readResource('perks'),
    spells: readResource('spells'),
    creatures: readResource('creatures'),
    charms: readResource('charms'),
    fingerprint: 'fixture-2026-12-05',
    fetchedAt: '2026-12-05T19:12:00.000Z',
    isFromCache: false,
    isStale: false,
  };
}

/** `MetaRepository` backed by the recorded fixtures, for unit and protocol tests. */
export class FixtureMetaRepository implements MetaRepository {
  private readonly catalog: MetaCatalog = loadFixtureCatalog();

  public async getCatalog(): Promise<MetaCatalog> {
    return this.catalog;
  }
}
