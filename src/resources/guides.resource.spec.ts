import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import {
  FORMULAS_GUIDE,
  GUIDE_RESOURCES,
  GuideResourceUri,
  HOW_TO_MEASURE_CREATURES_HIT_GUIDE,
  LIMITATIONS_GUIDE,
  registerGuideResources,
} from './guides.resource.js';

async function connectClient(): Promise<Client> {
  const server = new McpServer({ name: 'test-server', version: '0.0.0' });
  registerGuideResources(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('guide resources', () => {
  describe('protocol', () => {
    it('lists the three guides as markdown', async () => {
      const client = await connectClient();

      const result = await client.listResources();

      expect(result.resources.map((resource) => resource.uri)).toEqual(Object.values(GuideResourceUri));
      expect(result.resources.every((resource) => resource.mimeType === 'text/markdown')).toBe(true);
    });

    it.each(GUIDE_RESOURCES.map((guide) => [guide.uri, guide.markdown] as const))('serves %s', async (uri, markdown) => {
      const client = await connectClient();

      const result = await client.readResource({ uri });

      expect(result.contents).toEqual([{ uri, mimeType: 'text/markdown', text: markdown }]);
    });
  });

  describe('limitations guide', () => {
    it('credits TibiaTools with a link', () => {
      expect(LIMITATIONS_GUIDE).toContain('[TibiaTools](https://tibiatools.io), by Kikaro');
    });

    it.each(['fallback-1', 'creatureMix', 'Prey', 'Leech', 'Monk', 'Divine Empowerment', 'Boss', 'Front Sweep'])(
      'mentions %s',
      (term) => {
        expect(LIMITATIONS_GUIDE).toContain(term);
      },
    );
  });

  describe('formulas guide', () => {
    it.each(['ratioSum', 'DPT', 'DPH', 'turnCooldown', '0,78', 'EUPL-1.2'])('mentions %s', (term) => {
      expect(FORMULAS_GUIDE).toContain(term);
    });
  });

  describe('how-to-measure guide', () => {
    it.each([
      'maxChatBacklogLength=10000',
      '[CHAT]',
      '%LOCALAPPDATA%\\Tibia\\packages\\Tibia\\conf',
      'menos de 1 hora',
      'Não copie o cabeçalho do resumo, que tem o nome do personagem',
      'envia automaticamente ao ranking',
      'LGPD',
      'https://lucasporfz.github.io/classificador/',
      'https://tibiatools.io',
    ])('mentions %s', (term) => {
      expect(HOW_TO_MEASURE_CREATURES_HIT_GUIDE).toContain(term);
    });
  });
});
