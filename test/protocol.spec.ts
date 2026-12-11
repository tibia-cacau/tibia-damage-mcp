import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TIBIATOOLS_CREDIT } from '../src/constants/app.constants.js';
import { GOLDEN_LINK_2_A } from './fixtures/build-inputs/golden-build-inputs.js';
import { respondWithClosestGolden } from './helpers/golden-responder.js';
import { callTool, connectTestSession, goldenShareLink, readTextFixture, type TestSession } from './helpers/test-client.js';

const EXPECTED_TOOLS = [
  'tibia_build_rotation',
  'tibia_calculate_damage',
  'tibia_decode_share_link',
  'tibia_encode_share_link',
  'tibia_estimate_creatures_hit',
  'tibia_hunt_report',
  'tibia_import_wheel',
  'tibia_measure_creatures_hit',
  'tibia_open_build_form',
  'tibia_parse_hunt_analyser',
  'tibia_rank_spells',
  'tibia_search_game_data',
  'tibia_weapon_proficiency',
];

const EXPECTED_PROMPTS = ['analisar_hunt', 'comparar_equipamento', 'medir_alvos', 'melhor_spell', 'montar_build'];

const ENCODE_BUILD_A = {
  stats: { vocation: 'knight', level: 500, skill: 120, magicLevel: 10 },
  weapon: { id: 1 },
  rotation: [{ id: 1 }],
};

interface ToolCase {
  readonly name: string;
  readonly valid: () => Record<string, unknown>;
  readonly invalid: Record<string, unknown>;
}

const TOOL_CASES: readonly ToolCase[] = [
  {
    name: 'tibia_search_game_data',
    valid: () => ({ resource: 'spells', query: 'exori gran' }),
    invalid: { resource: 'not-a-resource' },
  },
  {
    name: 'tibia_calculate_damage',
    valid: () => ({ shareLink: goldenShareLink(1), whichBuild: 'A' }),
    invalid: {},
  },
  {
    name: 'tibia_decode_share_link',
    valid: () => ({ url: goldenShareLink(2) }),
    invalid: { url: 'https://tibiatools.io/tools/calculator?s=@@@' },
  },
  {
    name: 'tibia_encode_share_link',
    valid: () => ({ buildA: ENCODE_BUILD_A }),
    invalid: { buildA: { stats: { vocation: 'wizard' } } },
  },
  {
    name: 'tibia_estimate_creatures_hit',
    valid: () => ({ vocation: 'EK', spells: ['exori gran', 'Fierce Berserk'] }),
    invalid: { vocation: 'knight', spells: [] },
  },
  {
    name: 'tibia_rank_spells',
    valid: () => ({ build: GOLDEN_LINK_2_A, creaturesHit: 5 }),
    invalid: { build: GOLDEN_LINK_2_A, creaturesHit: -1 },
  },
  {
    name: 'tibia_parse_hunt_analyser',
    valid: () => ({ text: readTextFixture('hunt-analyser/session-en.txt') }),
    invalid: { text: 'Session: 01:00h\nNada aqui.' },
  },
  {
    name: 'tibia_build_rotation',
    valid: () => ({ vocation: 'monk', sequence: ['exori gran mas pug', 'Thousand Fist Blows', 'exori med pug', 'Thousand Fist Blows', 'exori mas nia'] }),
    invalid: { vocation: 'monk', sequence: ['exori gran'] },
  },
  {
    name: 'tibia_open_build_form',
    valid: () => ({}),
    invalid: { shareLink: 'x'.repeat(5000) },
  },
  {
    name: 'tibia_measure_creatures_hit',
    valid: () => ({ source: 'classificador_text', text: readTextFixture('classificador/knight-pt.tsv.txt') }),
    invalid: { source: 'rows' },
  },
];

interface StructuredPayload {
  readonly provenance: { readonly credits: readonly string[] };
}

function credits(result: CallToolResult): readonly string[] {
  const payload = result.structuredContent as StructuredPayload | undefined;
  return payload?.provenance.credits ?? [];
}

describe('MCP protocol (full server)', () => {
  let session: TestSession;

  beforeEach(async () => {
    session = await connectTestSession(respondWithClosestGolden);
  });

  afterEach(async () => {
    await session.close();
  });

  describe('listing', () => {
    it('lists exactly the 10 tibia_ tools, each with a description and input schema', async () => {
      const { tools } = await session.client.listTools();

      expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED_TOOLS);
      tools.forEach((tool) => {
        expect(tool.description?.length).toBeGreaterThan(0);
        expect(tool.inputSchema.type).toBe('object');
      });
    });

    it('lists the static resources and the meta resource template', async () => {
      const { resources } = await session.client.listResources();
      const { resourceTemplates } = await session.client.listResourceTemplates();

      const uris = resources.map((resource) => resource.uri);
      expect(uris).toEqual(
        expect.arrayContaining([
          'tibia://creatures-hit/defaults',
          'tibia://guide/limitations',
          'tibia://guide/formulas',
          'tibia://guide/how-to-measure-creatures-hit',
          'tibia://status',
          'tibia://meta/spells',
        ]),
      );
      expect(resourceTemplates.map((template) => template.uriTemplate)).toContain('tibia://meta/{resource}');
    });

    it('lists the 5 prompts', async () => {
      const { prompts } = await session.client.listPrompts();

      expect(prompts.map((prompt) => prompt.name).sort()).toEqual(EXPECTED_PROMPTS);
    });

    it('reads a meta resource through the template', async () => {
      const result = await session.client.readResource({ uri: 'tibia://meta/vocations' });

      const [content] = result.contents;
      expect(content?.mimeType).toBe('application/json');
    });
  });

  describe('tools', () => {
    it.each(TOOL_CASES)('$name succeeds on a happy-path input and credits TibiaTools', async (toolCase) => {
      const result = await callTool({ client: session.client, name: toolCase.name, args: toolCase.valid() });

      expect(result.isError ?? false).toBe(false);
      expect(credits(result)).toContain(TIBIATOOLS_CREDIT);
      expect(result.content[0]?.type).toBe('text');
    });

    it.each(TOOL_CASES)('$name returns isError (never throws) on an invalid input', async (toolCase) => {
      const result = await callTool({ client: session.client, name: toolCase.name, args: toolCase.invalid });

      expect(result.isError).toBe(true);
      expect(result.content.length).toBeGreaterThan(0);
    });

    it('returns isError for an unknown tool name', async () => {
      const result = await callTool({ client: session.client, name: 'tibia_does_not_exist', args: {} });

      expect(result.isError).toBe(true);
    });
  });
});
