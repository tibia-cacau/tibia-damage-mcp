import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig } from '../../src/config.js';
import type { DamageRequest, DamageResponse } from '../../src/models/damage-api.models.js';
import { createServer } from '../../src/server.js';
import { FakeDamageEngine } from './fake-damage-engine.js';
import { FixtureMetaRepository } from './fixture-catalog.js';

/** A connected in-memory client plus the fake engine it talks to. */
export interface TestSession {
  readonly client: Client;
  readonly engine: FakeDamageEngine;
  readonly close: () => Promise<void>;
}

/** Builds the full server (`createServer`) with fixture meta and a fake engine, connected over InMemoryTransport. */
export async function connectTestSession(respond?: (request: DamageRequest) => DamageResponse): Promise<TestSession> {
  const engine = new FakeDamageEngine(respond);
  const server = createServer({
    engine,
    meta: new FixtureMetaRepository(),
    config: loadConfig({ TIBIA_MCP_DISABLE_DISK_CACHE: '1' }),
  });
  const client = new Client({ name: 'protocol-test', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    engine,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** Calls a tool and narrows the result to `CallToolResult`. */
export async function callTool(params: {
  readonly client: Client;
  readonly name: string;
  readonly args: Record<string, unknown>;
}): Promise<CallToolResult> {
  const result = await params.client.callTool({ name: params.name, arguments: params.args });
  return result as CallToolResult;
}

interface ShareLinkFixture {
  readonly name: string;
  readonly goldenLink?: number;
  readonly url: string;
}

const SHARE_LINKS_FILE = fileURLToPath(new URL('../fixtures/golden/share-links.json', import.meta.url));

/** Share link URL of a golden link number (1–4). */
export function goldenShareLink(link: number): string {
  const links = JSON.parse(readFileSync(SHARE_LINKS_FILE, 'utf8')) as ShareLinkFixture[];
  const match = links.find((entry) => entry.goldenLink === link);
  if (!match) {
    throw new Error(`No share link fixture for golden link ${link}`);
  }
  return match.url;
}

/** Reads a fixture file as text (path relative to `test/fixtures/`). */
export function readTextFixture(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${relativePath}`, import.meta.url)), 'utf8');
}
