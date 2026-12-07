import { describe, expect, it } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { MetaResourceName } from '../models/meta.models.js';
import type { NamedItem } from '../models/name-resolver.models.js';
import {
  loadAliases,
  loadIncantations,
  loadResolverAliases,
  MAX_FUZZY_QUERY_LENGTH,
  normalizeName,
  resolveByIdOrName,
  searchByName,
} from './name-resolver.js';

const catalog = loadFixtureCatalog();
/** Generous bound; fuzzy scoring of a 40 KB name against every creature took about 22 s. */
const MAX_LONG_QUERY_MS = 50;
const LONG_QUERY = 'ab '.repeat(10_000);
const spellAliases = loadResolverAliases(MetaResourceName.Spells);

function resolvedId(result: ReturnType<typeof resolveByIdOrName>): number | string | null {
  return result.isResolved ? result.item.id : null;
}

describe('name-resolver', () => {
  describe('normalizeName', () => {
    it('lowercases, strips accents and drops apostrophes', () => {
      const result = normalizeName("  Hell's   Core ");

      expect(result).toBe('hells core');
    });

    it('turns punctuation (including non-breaking hyphens) into single spaces', () => {
      const result = normalizeName('Critical % extra damage for auto‑attacks (Stage 1)');

      expect(result).toBe('critical extra damage for auto attacks stage 1');
    });

    it('removes combining accents', () => {
      const result = normalizeName('Dragão Demônio ataque automático');

      expect(result).toBe('dragao demonio ataque automatico');
    });

    it('handles typographic apostrophes', () => {
      const result = normalizeName('Executioner’s Throw');

      expect(result).toBe('executioners throw');
    });
  });

  describe('resolveByIdOrName', () => {
    describe('by id', () => {
      it('resolves a numeric id', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 26 });

        expect(resolvedId(result)).toBe(26);
      });

      it('resolves a numeric string as an id', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: ' 42 ' });

        expect(resolvedId(result)).toBe(42);
      });

      it('returns unresolved without candidates when the id does not exist', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 9999 });

        expect(result).toEqual({ isResolved: false, reference: 9999, candidates: [] });
      });
    });

    describe('by exact name', () => {
      it('ignores case, accents and apostrophes', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'HELLS CORE' });

        expect(resolvedId(result)).toBe(23);
      });

      it('prefers an exact match even when a longer name also contains the query', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'fire wave' });

        expect(resolvedId(result)).toBe(29);
      });

      it('matches string ids such as vocations', () => {
        const items: readonly NamedItem[] = [{ id: 'ek-id', name: 'Elite' }];

        const result = resolveByIdOrName({ items, reference: 'EK-ID' });

        expect(resolvedId(result)).toBe('ek-id');
      });
    });

    describe('by alias', () => {
      it('resolves an incantation to the base spell id', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'Exori Amp Kor', aliases: spellAliases });

        expect(resolvedId(result)).toBe(6);
      });

      it('resolves a rune nickname', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'GFB', aliases: spellAliases });

        expect(resolvedId(result)).toBe(73);
      });

      it('resolves a pt-BR vocation name to its string id', () => {
        const result = resolveByIdOrName({
          items: catalog.vocations,
          reference: 'Cavaleiro',
          aliases: loadAliases(MetaResourceName.Vocations),
        });

        expect(resolvedId(result)).toBe('knight');
      });

      it('falls back to fuzzy matching when the alias points to a missing id', () => {
        const result = resolveByIdOrName({
          items: catalog.spells,
          reference: 'ghost',
          aliases: { ghost: 9999 },
        });

        expect(result.isResolved).toBe(false);
      });
    });

    describe('by fuzzy match', () => {
      it('resolves a clear typo', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'Grat Fire Wave' });

        expect(resolvedId(result)).toBe(22);
      });

      it('resolves a unique partial name', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'hell core' });

        expect(resolvedId(result)).toBe(23);
      });

      it('returns ranked candidates when the name is ambiguous', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'strike' });

        expect(result.isResolved).toBe(false);
        const candidates = result.isResolved ? [] : result.candidates;
        expect(candidates).toHaveLength(5);
        expect(candidates.map((candidate) => candidate.score)).toEqual(
          [...candidates.map((candidate) => candidate.score)].sort((left, right) => right - left),
        );
      });

      it('honours candidateLimit', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'strike', candidateLimit: 2 });

        expect(result.isResolved ? [] : result.candidates).toHaveLength(2);
      });

      it('does not resolve when the best score is high but the runner-up is close', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'ethereal spea' });

        expect(result.isResolved).toBe(false);
        expect(result.isResolved ? [] : result.candidates.map((candidate) => candidate.item.id)).toContain(18);
      });

      it('does not resolve when even the best candidate is below 0.9', () => {
        const result = resolveByIdOrName({ items: catalog.creatures, reference: 'dragn' });

        expect(result.isResolved).toBe(false);
        expect(result.isResolved ? null : result.candidates[0]?.item.id).toBe(206);
      });

      it('returns no candidates for an unrelated name', () => {
        const result = resolveByIdOrName({ items: catalog.spells, reference: 'qwxz' });

        expect(result).toEqual({ isResolved: false, reference: 'qwxz', candidates: [] });
      });

      it('skips fuzzy scoring for a query longer than the limit', () => {
        const startedAt = performance.now();

        const result = resolveByIdOrName({ items: catalog.creatures, reference: LONG_QUERY });

        expect(performance.now() - startedAt).toBeLessThan(MAX_LONG_QUERY_MS);
        expect(result).toEqual({ isResolved: false, reference: LONG_QUERY, candidates: [] });
      });

      it('still scores a query of exactly the limit', () => {
        const reference = `dragon ${'x'.repeat(MAX_FUZZY_QUERY_LENGTH - 7)}`;

        const result = resolveByIdOrName({ items: catalog.creatures, reference });

        expect(normalizeName(reference)).toHaveLength(MAX_FUZZY_QUERY_LENGTH);
        expect(result.isResolved ? [] : result.candidates).not.toEqual([]);
      });

      it('returns no candidates for an empty name', () => {
        const result = resolveByIdOrName({ items: catalog.charms, reference: '' });

        expect(result).toEqual({ isResolved: false, reference: '', candidates: [] });
      });
    });
  });

  describe('searchByName', () => {
    it('returns an empty list for a blank query', () => {
      const result = searchByName({ items: catalog.spells, query: '  ', limit: 10 });

      expect(result).toEqual([]);
    });

    it('returns an empty list quickly for a query longer than the limit', () => {
      const startedAt = performance.now();

      const result = searchByName({ items: catalog.creatures, query: LONG_QUERY, limit: 10 });

      expect(performance.now() - startedAt).toBeLessThan(MAX_LONG_QUERY_MS);
      expect(result).toEqual([]);
    });

    it('ranks the exact name first with score 1', () => {
      const result = searchByName({ items: catalog.creatures, query: 'dragon lord', limit: 3 });

      expect(result[0]).toMatchObject({ item: { id: 208 }, score: 1 });
      expect(result.length).toBeLessThanOrEqual(3);
    });

    it('scores alias keys as names', () => {
      const result = searchByName({ items: catalog.spells, query: 'exevo max mort', limit: 5, aliases: spellAliases });

      expect(result[0]).toMatchObject({ item: { id: 26 }, score: 1 });
    });

    it('finds spells by a partial incantation', () => {
      const result = searchByName({ items: catalog.spells, query: 'exevo gran mas', limit: 10, aliases: spellAliases });

      expect(result.map((scored) => scored.item.id)).toEqual(expect.arrayContaining([23, 24, 46, 47]));
    });

    it('keeps fuzzy scores below 1', () => {
      const result = searchByName({ items: catalog.spells, query: 'throw executioners', limit: 1 });

      expect(result[0]?.score).toBeLessThan(1);
    });
  });

  describe('loadIncantations', () => {
    const incantations = Object.entries(loadIncantations());
    const spellsById = new Map(catalog.spells.map((spell) => [spell.id, spell]));

    it.each(incantations)('maps "%s" to a selectable base spell', (incantation, id) => {
      const spell = spellsById.get(id);

      expect(spell).toMatchObject({ spellType: 'spell', isExtra: false, selectable: true });
      expect(normalizeName(incantation)).toBe(incantation);
    });

    it.each([
      ['exori amp kor', 6],
      ['exevo max mort', 26],
      ['exevo ulus tera', 42],
      ['exevo ulus frigo', 38],
      ['exevo gran vis lux', 25],
      ['exori gran mas nia', 59],
      ['exevo tempo mas san', 14],
    ])('maps the bundle incantation "%s" to id %i', (incantation, id) => {
      const result = loadIncantations()[incantation];

      expect(result).toBe(id);
    });
  });

  describe('loadAliases', () => {
    it.each([
      [MetaResourceName.Spells, catalog.spells],
      [MetaResourceName.Creatures, catalog.creatures],
      [MetaResourceName.Vocations, catalog.vocations],
    ] as const)('points every %s alias to an existing item', (resource, items) => {
      const ids = new Set<number | string>(items.map((item) => item.id));

      const missing = Object.values(loadAliases(resource)).filter((id) => !ids.has(id));

      expect(missing).toEqual([]);
    });

    it('uses normalized keys only', () => {
      const keys = Object.values(MetaResourceName).flatMap((resource) => Object.keys(loadAliases(resource)));

      expect(keys.filter((key) => normalizeName(key) !== key)).toEqual([]);
    });

    it('never shadows the exact name of a different spell', () => {
      const conflicts = Object.entries(spellAliases).filter(([key, id]) =>
        catalog.spells.some((spell) => normalizeName(spell.name) === key && spell.id !== id),
      );

      expect(conflicts).toEqual([]);
    });

    it('returns an empty map for resources without aliases', () => {
      const result = loadAliases(MetaResourceName.Weapons);

      expect(result).toEqual({});
    });
  });

  describe('loadResolverAliases', () => {
    it('merges incantations and nicknames for spells', () => {
      const result = loadResolverAliases(MetaResourceName.Spells);

      expect(result).toMatchObject({ 'exori gran': 2, gfb: 73 });
    });

    it('does not overlap incantations with spell nicknames', () => {
      const incantationKeys = Object.keys(loadIncantations());

      const overlap = Object.keys(loadAliases(MetaResourceName.Spells)).filter((key) => incantationKeys.includes(key));

      expect(overlap).toEqual([]);
    });

    it('returns only the curated aliases for other resources', () => {
      const result = loadResolverAliases(MetaResourceName.Creatures);

      expect(result).toEqual(loadAliases(MetaResourceName.Creatures));
    });
  });
});
