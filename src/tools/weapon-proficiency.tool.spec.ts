import { describe, expect, it } from 'vitest';
import { connectTestSession } from '../../test/helpers/test-client.js';

interface ProficiencyData {
  readonly weapon: { readonly id: number; readonly name: string };
  readonly table: string | null;
  readonly levels: readonly {
    readonly level: number;
    readonly options: readonly {
      readonly text: string;
      readonly perk: { readonly id: number; readonly name: string; readonly value: number } | null;
      readonly info: string | null;
    }[];
  }[];
}

function readData(structuredContent: unknown): ProficiencyData {
  const isStructured = typeof structuredContent === 'object' && structuredContent !== null && 'data' in structuredContent;
  if (!isStructured) throw new Error('expected structured content with data');
  return (structuredContent as { readonly data: ProficiencyData }).data;
}

describe('tibia_weapon_proficiency', () => {
  it('returns the Sanguine Claws tree with engine perks and info-only options', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_weapon_proficiency', arguments: { weapon: 'Sanguine Claws' } });

    const data = readData(result.structuredContent);
    expect(result.isError).toBeFalsy();
    expect(data.table).toBe('Sanguine 2H Fist');
    expect(data.levels).toHaveLength(7);
    expect(data.levels[0]?.options[0]).toMatchObject({ text: '+1 Fist Fighting', perk: { name: '+ fist fighting', value: 1 }, info: null });
    expect(data.levels[1]?.options[1]).toMatchObject({ perk: null, info: expect.stringContaining('leech') });
    await session.close();
  });

  it('says so when the wiki has no tree for the weapon', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_weapon_proficiency', arguments: { weapon: 'Test Weapon for Knights' } });

    expect(readData(result.structuredContent)).toMatchObject({ table: null, levels: [] });
    expect(JSON.stringify(result.content)).toContain('ainda não tem a árvore');
    await session.close();
  });

  it('answers an unknown weapon with a pt-BR error', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_weapon_proficiency', arguments: { weapon: 'xyzzy plokqwerty' } });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Não reconheci a arma');
    await session.close();
  });
});
