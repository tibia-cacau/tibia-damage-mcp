import { describe, expect, it } from 'vitest';
import { loadGoldenCalls } from '../../test/helpers/fake-damage-engine.js';
import { damageApiErrorBodySchema, damageResponseSchema } from './damage-response.schema.js';

describe('damageResponseSchema', () => {
  it('accepts every recorded API response, including null raw ranges', () => {
    const responses = loadGoldenCalls().map((call) => call.response);

    const results = responses.map((response) => damageResponseSchema.safeParse(response).success);

    expect(results.every(Boolean)).toBe(true);
  });

  it('strips unknown fields', () => {
    const body = {
      summary: { effectiveDamagePerTurn: 1, effectiveDamagePerHit: 2, damageFromCharms: 0, extra: 'x' },
      spells: [],
      version: 2,
    };

    const result = damageResponseSchema.parse(body);

    expect(result).toEqual({ summary: { effectiveDamagePerTurn: 1, effectiveDamagePerHit: 2, damageFromCharms: 0 }, spells: [] });
  });

  it('rejects a response without a summary', () => {
    const body = { spells: [] };

    const result = damageResponseSchema.safeParse(body);

    expect(result.success).toBe(false);
  });
});

describe('damageApiErrorBodySchema', () => {
  it('accepts the API error envelope with issues', () => {
    const body = { error: { status: 400, message: 'Invalid build.', issues: [{ field: 'stats.level', message: 'Expected a number.' }] } };

    const result = damageApiErrorBodySchema.safeParse(body);

    expect(result.success).toBe(true);
  });
});
