import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import LZString from 'lz-string';
import { describe, expect, it, vi } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import type { DamageRequest } from '../models/damage-api.models.js';
import {
  DEFAULT_BUILD_REQUEST,
  ShareLinkError,
  ShareLinkVersion,
  decodeShareLink,
  derivePerkOrder,
  deriveRotationOrder,
  deriveTargetOrder,
  encodeShareLink,
  encodeShareLinkValue,
  isDefaultBuildRequest,
} from './link-codec.js';

interface ShareLinkFixture {
  readonly name: string;
  readonly url: string;
  readonly goldenLink?: number;
  readonly isDefaultEmptyState?: boolean;
  readonly sourceVersion?: number;
}

function readFixture(relativePath: string): readonly ShareLinkFixture[] {
  const path = fileURLToPath(new URL(`../../test/fixtures/${relativePath}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as ShareLinkFixture[];
}

const USER_LINKS = readFixture('golden/share-links.json');
const GUIDE_LINKS = readFixture('share-links/guide-links.json');
const GOLDEN_CALLS = loadGoldenCalls();
const SPELLS = loadFixtureCatalog().spells;

function packedValueOf(url: string): string {
  return new URL(url).searchParams.get('s') ?? '';
}

function packJson(value: unknown): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify(value));
}

function findLink(name: string): ShareLinkFixture {
  const link = [...USER_LINKS, ...GUIDE_LINKS].find((candidate) => candidate.name === name);
  if (!link) {
    throw new Error(`missing fixture ${name}`);
  }
  return link;
}

const DEFAULT_COMPACT_BUILD = [[127, 0, 8, 0, 10, 0, 10, 50], 1, [], [], []];

function buildCompactState(overrides: { readonly buildA?: readonly unknown[]; readonly tail?: readonly unknown[] }): unknown[] {
  return [2, overrides.buildA ?? DEFAULT_COMPACT_BUILD, DEFAULT_COMPACT_BUILD, [], [], [], 0, 2, ...(overrides.tail ?? [])];
}

function decodeError(input: string): ShareLinkError {
  try {
    decodeShareLink(input);
  } catch (error) {
    if (error instanceof ShareLinkError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected decodeShareLink to throw');
}

describe('link-codec', () => {
  describe('decodeShareLink', () => {
    describe('golden user links', () => {
      it.each(USER_LINKS.filter((link) => link.goldenLink !== undefined))(
        'decodes $name into the exact API requests recorded for builds A and B',
        (link) => {
          const expectedA = GOLDEN_CALLS.find((call) => call.link === link.goldenLink && call.build === 'A');
          const expectedB = GOLDEN_CALLS.find((call) => call.link === link.goldenLink && call.build === 'B');

          const decoded = decodeShareLink(link.url);

          expect(JSON.stringify(decoded.buildA)).toBe(JSON.stringify(expectedA?.request));
          expect(JSON.stringify(decoded.buildB)).toBe(JSON.stringify(expectedB?.request));
        },
      );

      it.each(USER_LINKS)('reports isDefaultEmptyState of $name', (link) => {
        const decoded = decodeShareLink(link.url);

        expect(decoded.isDefaultEmptyState).toBe(link.isDefaultEmptyState === true);
      });

      it('decodes the empty link into the calculator default state', () => {
        const decoded = decodeShareLink(findLink('empty-default').url);

        expect(decoded).toEqual({
          version: 2,
          sourceVersion: ShareLinkVersion.V2,
          buildA: DEFAULT_BUILD_REQUEST,
          buildB: DEFAULT_BUILD_REQUEST,
          showSecondBuild: false,
          buildName: '',
          isDefaultEmptyState: true,
          layout: {
            perkOrder: [],
            rotationOrder: [],
            targetOrder: [],
            collapsed: {
              basicStats: false,
              advancedStats: true,
              weapon: false,
              perks: false,
              rotation: false,
              targets: false,
            },
            legacyRotationFieldsA: [],
            legacyRotationFieldsB: [],
          },
        });
      });

      it('reads the comparison flag and display order of link 1', () => {
        const decoded = decodeShareLink(findLink('link1-sorcerer').url);

        expect(decoded.showSecondBuild).toBe(true);
        expect(decoded.layout.rotationOrder).toEqual([26, 21, 85, 23]);
        expect(decoded.layout.targetOrder).toEqual([454, 201, 554, 405, 219, 673, 491]);
      });
    });

    describe('v1 guide links', () => {
      it.each(GUIDE_LINKS.filter((link) => link.sourceVersion === 1))('upgrades $name to v2', (link) => {
        const decoded = decodeShareLink(link.url);

        expect(decoded.version).toBe(2);
        expect(decoded.sourceVersion).toBe(ShareLinkVersion.V1);
        expect(decoded.buildA.targets).toEqual([]);
        expect(decoded.layout.targetOrder).toEqual([]);
        expect(decoded.buildName).toBe('');
      });

      it('keeps every v1 field of the Sanguine Razor example', () => {
        const decoded = decodeShareLink(findLink('guide-sanguine-razor-v1').url);

        expect(decoded.buildA).toEqual({
          stats: { vocation: 'knight', level: 1000, bonus: 17, skill: 200, magicLevel: 13, critChance: 12, critDamage: 72 },
          weapon: { id: 658 },
          perks: [
            { id: 45, value: 11.5 },
            { id: 46, value: 8 },
            { id: 51, value: 12.5 },
            { id: 13, value: 10 },
          ],
          rotation: [
            { id: 1, targets: 1, ratio: 1 },
            { id: 2, targets: 6.5, ratio: 30 },
            { id: 3, targets: 6, ratio: 28 },
            { id: 4, targets: 7, ratio: 26 },
            { id: 8, targets: 3, ratio: 8 },
            { id: 6, targets: 0.5, ratio: 8 },
          ],
          targets: [],
        });
        expect(decoded.buildB.perks).toContainEqual({ id: 1, value: 1 });
        expect(decoded.showSecondBuild).toBe(true);
        expect(decoded.layout.perkOrder).toEqual([45, 46, 51, 13, 1]);
        expect(decoded.layout.legacyRotationFieldsA[5]).toEqual({ rowIndex: 5, spellId: 6, values: [1] });
      });

      it('reads ammo and shielding of the Bow of Destruction example', () => {
        const decoded = decodeShareLink(findLink('guide-bow-of-destruction-v1').url);

        expect(decoded.buildA.weapon).toEqual({ id: 190, ammoId: 4 });
        expect(decoded.buildB.stats.shielding).toBe(110);
        expect(decoded.buildB.stats.vocation).toBe('paladin');
      });

      it('reads fatal chance and shielding of the Slayer of Destruction example', () => {
        const decoded = decodeShareLink(findLink('guide-slayer-of-destruction-v1').url);

        expect(decoded.buildA.stats.fatalChance).toBe(1.05);
        expect(decoded.buildB.stats.shielding).toBe(115);
        expect(decoded.layout.collapsed.advancedStats).toBe(false);
      });
    });

    describe('input normalization', () => {
      const link = findLink('link1-sorcerer');
      const expected = decodeShareLink(link.url);

      it('accepts the raw s value', () => {
        const decoded = decodeShareLink(packedValueOf(link.url));

        expect(decoded).toEqual(expected);
      });

      it('accepts the raw s value with %2B escapes', () => {
        const decoded = decodeShareLink(link.url.split('s=')[1] ?? '');

        expect(decoded).toEqual(expected);
      });

      it('accepts a URL whose "+" were turned into spaces', () => {
        const damaged = packedValueOf(link.url).replace(/\+/g, ' ');

        const decoded = decodeShareLink(`  tibiatools.io/tools/calculator?s=${damaged}  `);

        expect(decoded).toEqual(expected);
      });

      it('ignores line breaks from wrapped messages and other query parameters', () => {
        const value = packedValueOf(link.url);
        const wrapped = `${value.slice(0, 40)}\r\n${value.slice(40)}`;

        const decoded = decodeShareLink(`https://tibiatools.io/tools/calculator?lang=pt&s=${wrapped}#top`);

        expect(decoded).toEqual(expected);
      });
    });

    describe('invalid input', () => {
      it.each([
        { case: 'empty input', input: '   ', fragment: 'vazio' },
        { case: 'a URL without the s parameter', input: 'https://tibiatools.io/tools/calculator', fragment: 'parâmetro "s"' },
        { case: 'characters outside the lz-string alphabet', input: 'abc*def', fragment: 'caracteres inválidos' },
        { case: 'a broken percent escape', input: 'abc%E0%A4%A', fragment: 'caracteres inválidos' },
        { case: 'a value that does not decompress', input: 'A', fragment: 'corrompido' },
      ])('rejects $case', ({ input, fragment }) => {
        const error = decodeError(input);

        expect(error.message).toContain(fragment);
      });

      it('rejects a payload that is not JSON', () => {
        const error = decodeError(LZString.compressToEncodedURIComponent('[2,'));

        expect(error.message).toContain('corrompido');
      });

      it('rejects an unknown version', () => {
        const error = decodeError(packJson([3, DEFAULT_COMPACT_BUILD, DEFAULT_COMPACT_BUILD, [], [], [], 0, 2]));

        expect(error.message).toContain('formato que não reconheço');
      });

      it('rejects a payload that is not an array', () => {
        const error = decodeError(packJson({ version: 2 }));

        expect(error.message).toContain('formato que não reconheço');
      });

      it.each([
        { case: 'v2', state: [2, DEFAULT_COMPACT_BUILD] },
        { case: 'v1', state: [1, DEFAULT_COMPACT_BUILD] },
      ])('rejects a truncated $case state', ({ state }) => {
        const error = decodeError(packJson(state));

        expect(error.message).toContain('formato que não reconheço');
      });

      it.each([
        { case: 'a vocation index out of range', stats: [1, 9], field: 'vocation' },
        { case: 'a stance list given as a number', stats: [1 | (1 << 21), 0, 7], field: 'stanceIds' },
        { case: 'a numeric stat given as a list', stats: [3, 0, [8]], field: 'level' },
        { case: 'an imbuement element out of range', stats: [1 | (1 << 17), 0, 5], field: 'imbuementElement' },
        { case: 'an imbuement tier out of range', stats: [1 | (1 << 18), 0, 4], field: 'imbuementValue' },
        { case: 'an imbuement tier given as a list', stats: [1 | (1 << 18), 0, [2]], field: 'imbuementValue' },
      ])('rejects $case', ({ stats, field }) => {
        const error = decodeError(packJson(buildCompactState({ buildA: [stats, 1, [], [], []] })));

        expect(error.message).toContain(`"${field}"`);
      });

      it('rejects a stats mask with more bits than values', () => {
        const error = decodeError(packJson(buildCompactState({ buildA: [[3, 0], 1, [], [], []] })));

        expect(error.message).toContain('corrompido');
      });

      it('rejects a vocation given as a list', () => {
        const error = decodeError(packJson(buildCompactState({ buildA: [[1, [0]], 1, [], [], []] })));

        expect(error.message).toContain('"vocation"');
      });

      it('rejects a value when lz-string throws while decompressing', () => {
        vi.spyOn(LZString, 'decompressFromEncodedURIComponent').mockImplementation(() => {
          throw new Error('boom');
        });

        const error = decodeError('ABC');

        expect(error.message).toContain('corrompido');
      });

      it('rejects a build without vocation', () => {
        const error = decodeError(packJson(buildCompactState({ buildA: [[2, 8], 1, [], [], []] })));

        expect(error.message).toContain('vocação');
      });
    });

    describe('optional parts of the compact state', () => {
      it('decodes imbuements, stances and a build name', () => {
        const stats = [1 | (1 << 17) | (1 << 18) | (1 << 21), 2, 3, 2, [7, 8]];

        const decoded = decodeShareLink(packJson(buildCompactState({ buildA: [stats, 1, [], [], []], tail: ['Minha build'] })));

        expect(decoded.buildA.stats).toEqual({ vocation: 'sorcerer', imbuementElement: 'fire', imbuementValue: 0.25, stanceIds: [7, 8] });
        expect(decoded.buildName).toBe('Minha build');
      });

      it('drops an empty stance list', () => {
        const stats = [1 | (1 << 21), 0, []];

        const decoded = decodeShareLink(packJson(buildCompactState({ buildA: [stats, 1, [], [], []] })));

        expect(decoded.buildA.stats).toEqual({ vocation: 'knight' });
      });

      it('treats a missing creature list as empty', () => {
        const decoded = decodeShareLink(packJson(buildCompactState({ buildA: [[1, 4], 1, [], []] })));

        expect(decoded.buildA.targets).toEqual([]);
      });

      it('marks a hidden second build as irrelevant for the empty state', () => {
        const filledB = [[1, 2], 1, [], [], []];
        const state = [2, DEFAULT_COMPACT_BUILD, filledB, [], [], [], 0, 2];

        const decoded = decodeShareLink(packJson(state));

        expect(decoded.isDefaultEmptyState).toBe(true);
      });

      it('is not empty when a visible second build is filled', () => {
        const filledB = [[1, 2], 1, [], [], []];
        const state = [2, DEFAULT_COMPACT_BUILD, filledB, [], [], [], 1, 2];

        const decoded = decodeShareLink(packJson(state));

        expect(decoded.isDefaultEmptyState).toBe(false);
      });
    });
  });

  describe('encodeShareLink', () => {
    describe('round trip', () => {
      it.each([...USER_LINKS, ...GUIDE_LINKS.filter((link) => link.sourceVersion === 2)])(
        'reproduces the original s value of $name',
        (link) => {
          const url = encodeShareLink(decodeShareLink(link.url));

          expect(packedValueOf(url)).toBe(packedValueOf(link.url));
          expect(url).toBe(link.url);
        },
      );

      it.each(GUIDE_LINKS.filter((link) => link.sourceVersion === 1))('re-decodes upgraded $name without loss', (link) => {
        const decoded = decodeShareLink(link.url);

        const redecoded = decodeShareLink(encodeShareLink(decoded));

        expect(redecoded).toEqual({ ...decoded, sourceVersion: ShareLinkVersion.V2 });
      });
    });

    describe('layout derivation', () => {
      it.each(USER_LINKS)('derives the same display order as the calculator for $name', (link) => {
        const decoded = decodeShareLink(link.url);

        const url = encodeShareLink({
          buildA: decoded.buildA,
          buildB: decoded.buildB,
          showSecondBuild: decoded.showSecondBuild,
          spells: SPELLS,
        });

        expect(url).toBe(link.url);
      });

      it('uses build A as build B and hides the comparison when build B is missing', () => {
        const build: DamageRequest = { stats: { vocation: 'druid', level: 300 }, rotation: [{ id: 1 }] };

        const decoded = decodeShareLink(encodeShareLink({ buildA: build }));

        expect(decoded.buildB).toEqual(decoded.buildA);
        expect(decoded.showSecondBuild).toBe(false);
      });

      it('shows the comparison when build B is given', () => {
        const decoded = decodeShareLink(encodeShareLink({ buildA: DEFAULT_BUILD_REQUEST, buildB: DEFAULT_BUILD_REQUEST }));

        expect(decoded.showSecondBuild).toBe(true);
      });

      it('fills calculator defaults for omitted weapon, rotation values and creature ratio', () => {
        const build: DamageRequest = {
          stats: { vocation: 'paladin' },
          rotation: [{ id: 13 }],
          targets: [{ id: 533, charmId: 5 }],
        };

        const decoded = decodeShareLink(encodeShareLink({ buildA: build }));

        expect(decoded.buildA).toEqual({
          stats: { vocation: 'paladin' },
          weapon: { id: 1 },
          perks: [],
          rotation: [{ id: 13, targets: 1, ratio: 1 }],
          targets: [{ id: 533, ratio: 1 }],
        });
      });

      it('encodes imbuements, stances, ammo, shield and a build name', () => {
        const build: DamageRequest = {
          stats: { vocation: 'monk', stanceIds: [30], imbuementElement: 'ice', imbuementValue: 0.5 },
          weapon: { id: 900, shieldId: 12 },
        };
        const ranged: DamageRequest = { stats: { vocation: 'paladin', stanceIds: [] }, weapon: { id: 227, ammoId: 27 } };

        const decoded = decodeShareLink(encodeShareLink({ buildA: build, buildB: ranged, buildName: 'Teste' }));

        expect(decoded.buildA.stats).toEqual(build.stats);
        expect(decoded.buildA.weapon).toEqual({ id: 900, shieldId: 12 });
        expect(decoded.buildB.stats).toEqual({ vocation: 'paladin' });
        expect(decoded.buildB.weapon).toEqual({ id: 227, ammoId: 27 });
        expect(decoded.buildName).toBe('Teste');
      });

      it('applies legacy rotation fields only to rows whose spell still matches', () => {
        const build: DamageRequest = { stats: { vocation: 'knight' }, rotation: [{ id: 2 }, { id: 5 }] };
        const legacyRotationFieldsA = [
          { rowIndex: 0, spellId: 2, values: [1] },
          { rowIndex: 1, spellId: 99, values: [1] },
        ];

        const decoded = decodeShareLink(encodeShareLink({ buildA: build, layout: { legacyRotationFieldsA } }));

        expect(decoded.layout.legacyRotationFieldsA).toEqual([{ rowIndex: 0, spellId: 2, values: [1] }]);
      });

      it('keeps every collapsed section flag', () => {
        const collapsed = { basicStats: true, advancedStats: true, weapon: true, perks: true, rotation: true, targets: true };

        const decoded = decodeShareLink(encodeShareLink({ buildA: DEFAULT_BUILD_REQUEST, layout: { collapsed } }));

        expect(decoded.layout.collapsed).toEqual(collapsed);
      });

      it('rejects an imbuement value that has no tier', () => {
        const build: DamageRequest = { stats: { vocation: 'knight', imbuementValue: 0.3 } };

        expect(() => encodeShareLinkValue({ buildA: build })).toThrow(ShareLinkError);
      });

      it('returns a calculator URL with the packed value in the s parameter', () => {
        const url = encodeShareLink({ buildA: DEFAULT_BUILD_REQUEST });

        expect(url.startsWith('https://tibiatools.io/tools/calculator?s=')).toBe(true);
        expect(packedValueOf(url)).toBe(encodeShareLinkValue({ buildA: DEFAULT_BUILD_REQUEST }));
      });
    });
  });

  describe('deriveRotationOrder', () => {
    it('puts auto-attack first and groups staged spells under their stage-1 id', () => {
      const build: DamageRequest = {
        stats: { vocation: 'knight' },
        rotation: [{ id: 2 }, { id: 8 }, { id: 6 }, { id: 1 }],
      };

      const order = deriveRotationOrder({ builds: [build], spells: SPELLS });

      expect(order).toEqual([1, 2, 7]);
    });

    it('skips extra parts that do not belong to a staged group', () => {
      const build: DamageRequest = { stats: { vocation: 'paladin' }, rotation: [{ id: 100 }, { id: 13 }] };

      const order = deriveRotationOrder({ builds: [build], spells: SPELLS });

      expect(order).toEqual([13]);
    });

    it('skips spells missing from the metadata', () => {
      const build: DamageRequest = { stats: { vocation: 'knight' }, rotation: [{ id: 999_999 }, { id: 2 }] };

      const order = deriveRotationOrder({ builds: [build], spells: SPELLS });

      expect(order).toEqual([2]);
    });

    it('uses every spell id as a key without metadata', () => {
      const build: DamageRequest = { stats: { vocation: 'knight' }, rotation: [{ id: 8 }, { id: 6 }, { id: 1 }, { id: 8 }] };

      const order = deriveRotationOrder({ builds: [build, { stats: { vocation: 'knight' } }] });

      expect(order).toEqual([1, 8, 6]);
    });
  });

  describe('derivePerkOrder and deriveTargetOrder', () => {
    it('lists unique ids of build A, then the new ones of build B', () => {
      const buildA: DamageRequest = {
        stats: { vocation: 'paladin' },
        perks: [
          { id: 38, value: 1 },
          { id: 70, value: 1 },
        ],
        targets: [{ id: 533 }],
      };
      const buildB: DamageRequest = {
        stats: { vocation: 'paladin' },
        perks: [
          { id: 246, value: 1 },
          { id: 38, value: 2 },
        ],
        targets: [{ id: 49 }, { id: 533 }],
      };

      const perkOrder = derivePerkOrder([buildA, buildB]);
      const targetOrder = deriveTargetOrder([buildA, buildB, { stats: { vocation: 'knight' } }]);

      expect(perkOrder).toEqual([38, 70, 246]);
      expect(targetOrder).toEqual([533, 49]);
    });
  });

  describe('isDefaultBuildRequest', () => {
    it('treats omitted optional parts as the calculator defaults', () => {
      const build: DamageRequest = { stats: DEFAULT_BUILD_REQUEST.stats };

      const isDefault = isDefaultBuildRequest(build);

      expect(isDefault).toBe(true);
    });

    it('is false for a different level', () => {
      const build: DamageRequest = { ...DEFAULT_BUILD_REQUEST, stats: { ...DEFAULT_BUILD_REQUEST.stats, level: 9 } };

      const isDefault = isDefaultBuildRequest(build);

      expect(isDefault).toBe(false);
    });
  });
});
