import { describe, expect, it } from 'vitest';
import { connectTestSession } from '../../test/helpers/test-client.js';

interface ImportedWheel {
  readonly data: {
    readonly vocation: string;
    readonly spentPoints: number;
    readonly gems: readonly { readonly supremeModId: number; readonly grade: string }[];
    readonly perks: readonly { readonly name: string; readonly value: number }[];
    readonly notes: readonly { readonly optionName: string; readonly text: string }[];
    readonly damageHealing: { readonly revelations: number; readonly vessels: number; readonly total: number };
    readonly buildPatch: {
      readonly perks: readonly { readonly perk: number; readonly value: number }[];
      readonly rotationStages: Readonly<Record<string, number>>;
      readonly stats: { readonly bonus: number };
    };
  };
}

function readData(structuredContent: unknown): ImportedWheel['data'] {
  const isStructured = typeof structuredContent === 'object' && structuredContent !== null && 'data' in structuredContent;
  if (!isStructured) throw new Error('expected structured content with data');
  return (structuredContent as ImportedWheel).data;
}

const KNIGHT_CODE = 'K1Y2BgSJl2goGBwRuIGYyMvCFkClhg2olpQAbDfzDQ5RcDknp87EBSRwBEAgA';
const MONK_LINK = 'https://www.tibia.com/community/?subtopic=wheelofdestinyplanner&code=M1Y2BgSJl2goGBwTsFSDAYeTNggv84AAA';

describe('tibia_import_wheel', () => {
  it('turns a knight wheel into engine perks and the Executioner\'s Throw stage', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_import_wheel', arguments: { link: KNIGHT_CODE } });

    const data = readData(result.structuredContent);
    expect(result.isError).toBeFalsy();
    expect(data.vocation).toBe('knight');
    expect(data.perks.map((perk) => [perk.name, perk.value])).toEqual(expect.arrayContaining([['Fierce Berserk base damage', 10], ['Front Sweep base damage', 40]]));
    expect(data.buildPatch.rotationStages).toEqual({ 'exec-throw': 3 });
    expect(data.notes.map((note) => note.optionName)).toContain('Weapon Skill Boost');
    await session.close();
  });

  it('fills stats.bonus with the Damage and Healing the official planner shows', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_import_wheel', arguments: { link: KNIGHT_CODE } });

    // Official planner for this code: 33 from the Revelation Perks + 7 unlocked gem vessels.
    const data = readData(result.structuredContent);
    expect(data.damageHealing).toEqual({ revelations: 33, vessels: 7, total: 40 });
    expect(data.buildPatch.stats).toEqual({ bonus: 40 });
    await session.close();
  });

  it('reads a tibia.com planner link', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_import_wheel', arguments: { link: MONK_LINK } });

    expect(readData(result.structuredContent)).toMatchObject({ vocation: 'monk', spentPoints: 750 });
    await session.close();
  });

  it('answers a broken code with a pt-BR error', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_import_wheel', arguments: { link: 'K1isso-nao-e-codigo' } });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('código da roda');
    await session.close();
  });
});
