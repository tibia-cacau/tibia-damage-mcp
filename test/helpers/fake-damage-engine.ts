import type { DamageEngine } from '../../src/engine/damage-engine.js';
import type { DamageRequest, DamageResponse } from '../../src/models/damage-api.models.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A recorded call to the real API: the exact request sent and the response received. */
export interface GoldenCall {
  readonly link: number;
  readonly build: 'A' | 'B';
  readonly request: DamageRequest;
  readonly response: DamageResponse;
}

const GOLDEN_FILE = fileURLToPath(new URL('../fixtures/golden/links-2026-12-05.json', import.meta.url));

/** The 8 builds decoded from the user's 4 share links and their live API responses. */
export function loadGoldenCalls(): readonly GoldenCall[] {
  return JSON.parse(readFileSync(GOLDEN_FILE, 'utf8')) as GoldenCall[];
}

/**
 * Damage engine for tests: records every request and answers with `respond`.
 * Default `respond` returns the golden response whose request is deep-equal, else throws.
 */
export class FakeDamageEngine implements DamageEngine {
  public readonly requests: DamageRequest[] = [];
  private readonly respond: (request: DamageRequest) => DamageResponse;

  public constructor(respond?: (request: DamageRequest) => DamageResponse) {
    this.respond = respond ?? FakeDamageEngine.respondFromGolden;
  }

  public async calculate(request: DamageRequest): Promise<DamageResponse> {
    this.requests.push(request);
    return this.respond(request);
  }

  private static respondFromGolden(request: DamageRequest): DamageResponse {
    const serialized = JSON.stringify(request);
    const match = loadGoldenCalls().find((call) => JSON.stringify(call.request) === serialized);
    if (!match) {
      throw new Error('FakeDamageEngine: no golden response for this request');
    }
    return match.response;
  }
}
