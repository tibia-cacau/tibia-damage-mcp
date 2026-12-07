import { describe, expect, it } from 'vitest';
import { connectTestSession } from '../../test/helpers/test-client.js';
import { summarizePresets } from './build-rotation.tool.js';

interface StructuredRotation {
  readonly data: {
    readonly presets?: readonly { readonly id: string }[];
    readonly entries?: readonly { readonly name: string; readonly ratio: number }[];
    readonly rotation?: readonly unknown[];
  };
}

function readData(structuredContent: unknown): StructuredRotation['data'] {
  const isStructured = typeof structuredContent === 'object' && structuredContent !== null && 'data' in structuredContent;
  if (!isStructured) {
    throw new Error('expected structured content with data');
  }
  return (structuredContent as StructuredRotation).data;
}

describe('tibia_build_rotation', () => {
  it('lists the presets of a vocation when no cycle is given', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_build_rotation', arguments: { vocation: 'knight' } });

    expect(result.isError).toBeFalsy();
    expect(readData(result.structuredContent).presets?.map((preset) => preset.id)).toEqual(['knight-exori-gran-exori-exori-min', 'knight-exori-gran-exori-exori-mas']);
    await session.close();
  });

  it('credits TibiaPal when its presets are listed', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_build_rotation', arguments: { vocation: 'druid' } });

    expect(JSON.stringify(result.structuredContent)).toContain('TibiaPal by Kusnier');
    await session.close();
  });

  it('does not credit TibiaPal for a cycle the player described', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_build_rotation', arguments: { vocation: 'knight', sequence: ['exori gran', 'exori'] } });

    expect(JSON.stringify(result.structuredContent)).not.toContain('TibiaPal');
    await session.close();
  });

  it('tells the assistant to ask the cycle when a vocation has no preset', () => {
    const summary = summarizePresets([]);

    expect(summary).toContain('pergunte ao jogador o ciclo');
  });

  it('converts the monk cycle into ratios', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({
      name: 'tibia_build_rotation',
      arguments: { vocation: 'monk', sequence: ['exori gran mas pug', 'Thousand Fist Blows', 'exori med pug', 'Thousand Fist Blows', 'exori mas nia'] },
    });

    const data = readData(result.structuredContent);
    expect(data.entries?.map((entry) => [entry.name, entry.ratio])).toEqual([
      ['Greater Flurry of Blows', 1],
      ['Thousand Fist Blows', 2],
      ['Chained Penance', 1],
      ['Sweeping Takedown', 1],
    ]);
    expect(data.rotation).toHaveLength(5);
    await session.close();
  });

  it('returns an error with candidates for spells of another vocation', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_build_rotation', arguments: { vocation: 'monk', sequence: ['exori gran'] } });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Não consegui montar a rotação');
    await session.close();
  });

  it('returns an error for an unknown preset id', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_build_rotation', arguments: { vocation: 'monk', presetId: 'x'.repeat(10) } });

    expect(result.isError).toBe(true);
    await session.close();
  });
});
