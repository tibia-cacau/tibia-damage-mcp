import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { connectTestSession } from '../../test/helpers/test-client.js';

const KNIGHT_TABLE = readFileSync(new URL('../../test/fixtures/classificador/knight-pt.tsv.txt', import.meta.url), 'utf8');
const RAW_LOG = Array.from({ length: 30 }, () => '12:00:01 A dragon loses 120 hitpoints due to your attack.').join('\n');

describe('tibia_hunt_report', () => {
  it('opens the report View and returns the report plus a text summary', async () => {
    const session = await connectTestSession();

    const tools = await session.client.listTools();
    const result = await session.client.callTool({ name: 'tibia_hunt_report', arguments: { text: KNIGHT_TABLE } });

    const tool = tools.tools.find((candidate) => candidate.name === 'tibia_hunt_report');
    expect(tool?._meta).toMatchObject({ ui: { resourceUri: 'ui://tibia-damage/hunt-report.html' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { vocation: 'Knight', totalDamage: 922910 } });
    expect(JSON.stringify(result.structuredContent)).toContain('Classificador by Porfz');
    expect(JSON.stringify(result.content)).toContain('Fierce Berserk | 67 (32,2%)');
    await session.close();
  });

  it('serves the View as an MCP Apps resource', async () => {
    const session = await connectTestSession();

    const resource = await session.client.readResource({ uri: 'ui://tibia-damage/hunt-report.html' });

    const content = resource.contents[0];
    expect(content && 'text' in content ? content.text : '').toContain('Relatório da hunt');
    await session.close();
  });

  it('refuses the raw log with the pt-BR message', async () => {
    const session = await connectTestSession();

    const result = await session.client.callTool({ name: 'tibia_hunt_report', arguments: { text: RAW_LOG } });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Não cole o log bruto');
    await session.close();
  });
});
