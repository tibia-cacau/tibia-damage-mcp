/**
 * The creatures-hit layer: average creatures hit per cast for each rotation part,
 * where the value came from, and how much it can vary.
 */

import type { MetaCatalog, VocationId } from './meta.models.js';

/** Precedence order of a creatures-hit value (PLANO §3.4). */
export enum CreaturesHitSource {
  User = 'user',
  Measured = 'measured',
  Default = 'default',
  FallbackOne = 'fallback-1',
}

export enum Confidence {
  High = 'high',
  Medium = 'medium',
  Low = 'low',
}

export enum HuntType {
  Area = 'area',
  Boss = 'boss',
  Mixed = 'mixed',
}

export enum PartyMode {
  Solo = 'solo',
  Party = 'party',
}

/** How missing creatures-hit values are filled when calculating damage. */
export enum CreaturesHitDefaultsMode {
  /** Use defaults when available, else 1 with a warning. */
  Estimate = 'estimate',
  /** Always 1 (the API default) with a warning. */
  One = 'one',
  /** Fail with a question asking the player for the value. */
  None = 'none',
}

export interface CreaturesHitRange {
  readonly low: number;
  readonly high: number;
  /** What the range means, e.g. "variação entre spawns (estudo Porfz)". */
  readonly basis: string;
}

export interface CreaturesHitEstimate {
  readonly spellId: number;
  readonly spellName: string;
  /** Part label for bundled spells ("Red HP", "No bonus", "Sides"...), absent for single spells. */
  readonly part?: string;
  readonly creaturesHit: number;
  readonly source: CreaturesHitSource;
  readonly confidence: Confidence;
  readonly range?: CreaturesHitRange;
  /** Number of measured casts behind the value, when known. */
  readonly casts?: number;
  /** Short origin description, e.g. "tibiatools guide (FB 6–7)". */
  readonly sourceDetail: string;
  readonly note?: string;
}

export interface EstimateCreaturesHitParams {
  readonly vocation: VocationId;
  readonly spellIds: readonly number[];
  readonly huntType?: HuntType;
  readonly partyMode?: PartyMode;
  /** Free-text spawn the player hunts at (matched against defaults that carry a spawn). */
  readonly spawn?: string;
}

/** One row of the default table shipped in `src/data/creatures-hit.defaults.json`. */
export interface CreaturesHitDefaultRow {
  readonly spellId: number;
  readonly creaturesHit: number;
  readonly vocation: VocationId;
  readonly huntType: HuntType;
  readonly partyMode?: PartyMode;
  readonly spawn?: string;
  readonly casts?: number;
  readonly source: string;
  readonly sourceUrl?: string;
  /** Licence/permission status of this row; rows without permission are never served. */
  readonly permission: 'public-tibiatools' | 'granted' | 'pending';
  readonly recordedAt: string;
}

/**
 * Contract of `estimateCreaturesHit` in `src/domain/creatures-hit.ts`.
 *
 * Returns one estimate per spell part (bundled parts expanded), never throws, and never
 * serves default rows whose `permission` is `pending`. Falls back to 1 (`fallback-1`).
 */
export type EstimateCreaturesHitFn = (
  params: EstimateCreaturesHitParams & { readonly catalog: MetaCatalog },
) => readonly CreaturesHitEstimate[];
