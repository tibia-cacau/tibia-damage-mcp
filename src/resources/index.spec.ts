import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { fromPartial } from '@total-typescript/shoehorn';
import { describe, expect, it, vi } from 'vitest';
import { FixtureMetaRepository } from '../../test/helpers/fixture-catalog.js';
import { loadConfig } from '../config.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import { registerCreaturesHitDefaultsResource } from './creatures-hit-defaults.resource.js';
import { registerResources } from './index.js';

vi.mock('./creatures-hit-defaults.resource.js', () => ({ registerCreaturesHitDefaultsResource: vi.fn() }));

async function connectClient(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('registerResources', () => {
  it('registers the creatures-hit defaults resource with the dependencies', () => {
    const server = new McpServer({ name: 'test-server', version: '0.0.0' });
    const deps = fromPartial<ToolDependencies>({ meta: new FixtureMetaRepository(), config: loadConfig({}) });

    registerResources(server, deps);

    expect(registerCreaturesHitDefaultsResource).toHaveBeenCalledWith(server, deps);
  });

  it('exposes meta, guides and status resources', async () => {
    const server = new McpServer({ name: 'test-server', version: '0.0.0' });
    registerResources(server, fromPartial<ToolDependencies>({ meta: new FixtureMetaRepository(), config: loadConfig({}) }));
    const client = await connectClient(server);

    const [resources, templates] = await Promise.all([client.listResources(), client.listResourceTemplates()]);

    const uris = resources.resources.map((resource) => resource.uri);
    expect(uris).toEqual(
      expect.arrayContaining([
        'tibia://meta/spells',
        'tibia://guide/limitations',
        'tibia://guide/formulas',
        'tibia://guide/how-to-measure-creatures-hit',
        'tibia://status',
      ]),
    );
    expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toContain('tibia://meta/{resource}');
  });
});
