import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { DEFAULT_TIBIATOOLS_API_URL } from '../../src/constants/app.constants.js';
import { ApiDamageEngine } from '../../src/engine/api-damage-engine.js';
import type { DamageSummary } from '../../src/models/damage-api.models.js';
import { loadGoldenCalls } from '../helpers/fake-damage-engine.js';

/**
 * Opt-in contract test against the real public API (`npm run test:live`).
 * At most 3 calls, 1.2 s apart, so it stays far below the 1 req/s limit of the author's VPS.
 */
const CALL_SPACING_MS = 1_200;
const SUMMARY_TOLERANCE = 0.02;
const META_INDEX_FIXTURE = fileURLToPath(new URL('../fixtures/meta/index.json', import.meta.url));

const config = loadConfig({ TIBIATOOLS_API_URL: DEFAULT_TIBIATOOLS_API_URL, TIBIA_MCP_DISABLE_DISK_CACHE: '1' });
let lastCallAt = 0;

async function paced<T>(call: () => Promise<T>): Promise<T> {
  const waitMs = lastCallAt + CALL_SPACING_MS - Date.now();
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastCallAt = Date.now();
  return call();
}

async function getJson(path: string): Promise<unknown> {
  const response = await paced(() => fetch(`${config.tibiatoolsApiUrl}${path}`, { headers: { 'user-agent': config.userAgent } }));
  expect(response.status).toBe(200);
  return response.json();
}

function expectWithinTolerance(params: { readonly actual: number; readonly expected: number }): void {
  const allowed = Math.max(Math.abs(params.expected) * SUMMARY_TOLERANCE, 1e-6);
  expect(Math.abs(params.actual - params.expected)).toBeLessThanOrEqual(allowed);
}

describe('live TibiaTools API', () => {
  it('serves the same /meta resource list as the recorded fixture', async () => {
    const recorded = JSON.parse(readFileSync(META_INDEX_FIXTURE, 'utf8')) as { resources: { name: string }[] };

    const live = (await getJson('/meta')) as { resources: { name: string; count: number }[] };

    expect(live.resources.map((resource) => resource.name)).toEqual(recorded.resources.map((resource) => resource.name));
  });

  it('still knows every spell id used by golden link 1', async () => {
    const golden = loadGoldenCalls().find((call) => call.link === 1 && call.build === 'A');

    const live = (await getJson('/meta/spells')) as { items: { id: number }[] };

    const liveIds = new Set(live.items.map((item) => item.id));
    const missing = (golden?.request.rotation ?? []).map((entry) => entry.id).filter((id) => !liveIds.has(id));
    expect(missing).toEqual([]);
  });

  it('calculates golden link 1 build A within ±2% of the recorded summary', async () => {
    const golden = loadGoldenCalls().find((call) => call.link === 1 && call.build === 'A');
    if (!golden) {
      throw new Error('golden link 1 build A is missing');
    }
    const engine = new ApiDamageEngine({ config });

    const response = await paced(() => engine.calculate(golden.request));

    const keys: readonly (keyof DamageSummary)[] = ['effectiveDamagePerTurn', 'effectiveDamagePerHit', 'damageFromCharms'];
    keys.forEach((key) => expectWithinTolerance({ actual: response.summary[key], expected: golden.response.summary[key] }));
    process.stderr.write(`live summary: ${JSON.stringify(response.summary)}\n`);
  });
});
