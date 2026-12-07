import type { DamageRequest, DamageResponse } from '../../src/models/damage-api.models.js';
import { loadGoldenCalls } from './fake-damage-engine.js';

/**
 * Responder for `FakeDamageEngine` that never throws: the golden response of an identical request,
 * else the first golden response of the same vocation, else the first golden response.
 * Used where the request is not one of the 8 recorded ones (rank requeries, hand-written builds).
 */
export function respondWithClosestGolden(request: DamageRequest): DamageResponse {
  const calls = loadGoldenCalls();
  const serialized = JSON.stringify(request);
  const exact = calls.find((call) => JSON.stringify(call.request) === serialized);
  const sameVocation = calls.find((call) => call.request.stats.vocation === request.stats.vocation);
  const fallback = exact ?? sameVocation ?? calls[0];
  if (!fallback) {
    throw new Error('respondWithClosestGolden: no golden calls recorded');
  }
  return fallback.response;
}
