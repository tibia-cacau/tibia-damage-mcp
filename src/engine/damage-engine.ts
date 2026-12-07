import type { DamageApiIssue, DamageRequest, DamageResponse } from '../models/damage-api.models.js';

/**
 * Computes damage for a build. The MVP implementation calls the TibiaTools HTTP API
 * (`ApiDamageEngine`); a self-hosted fork is used by pointing `TIBIATOOLS_API_URL` at it.
 */
export interface DamageEngine {
  calculate(request: DamageRequest): Promise<DamageResponse>;
}

export enum DamageEngineErrorKind {
  /** HTTP 400: the build is invalid; `issues` lists the fields. */
  Validation = 'validation',
  /** HTTP 429 or local token bucket exhausted after waiting. */
  RateLimited = 'rate-limited',
  /** Network error, 5xx, or circuit breaker open. */
  Unavailable = 'unavailable',
  Timeout = 'timeout',
  /** The response did not match the expected schema. */
  InvalidResponse = 'invalid-response',
}

/** Error thrown by a `DamageEngine`; tools map it to an `isError` result in pt-BR. */
export class DamageEngineError extends Error {
  public readonly kind: DamageEngineErrorKind;
  public readonly issues: readonly DamageApiIssue[];
  public readonly status: number | null;

  public constructor(params: {
    readonly kind: DamageEngineErrorKind;
    readonly message: string;
    readonly issues?: readonly DamageApiIssue[];
    readonly status?: number | null;
  }) {
    super(params.message);
    this.name = 'DamageEngineError';
    this.kind = params.kind;
    this.issues = params.issues ?? [];
    this.status = params.status ?? null;
  }
}
