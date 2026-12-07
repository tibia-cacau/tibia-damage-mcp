/**
 * Request and response of the TibiaTools `POST /api/v1/damage` endpoint.
 *
 * Field names are the API's own (`TT/src/lib/api/parse-build.ts`, `openapi.ts`).
 * Note the naming clash in the API: `rotation[].targets` is the average number of
 * creatures hit per cast, while top-level `targets` is the creature mix.
 */

import type { VocationId } from './meta.models.js';

export interface DamageStatsRequest {
  readonly vocation: VocationId;
  readonly stanceIds?: readonly number[];
  readonly level?: number;
  readonly bonus?: number;
  readonly skill?: number;
  readonly magicLevel?: number;
  readonly critChance?: number;
  readonly critDamage?: number;
  readonly fatalChance?: number;
  readonly transcendenceChance?: number;
  readonly hitPoints?: number;
  readonly manaPoints?: number;
  readonly baseMagicLevel?: number;
  readonly axe?: number;
  readonly club?: number;
  readonly sword?: number;
  readonly fist?: number;
  readonly distance?: number;
  readonly shielding?: number;
  readonly fishing?: number;
  readonly imbuementElement?: 'death' | 'earth' | 'energy' | 'fire' | 'ice';
  /** 0.1, 0.25 or 0.5 (tiers 1–3); the API does not validate this set. */
  readonly imbuementValue?: number;
}

export interface DamageWeaponRequest {
  readonly id: number;
  readonly ammoId?: number;
  readonly shieldId?: number;
}

export interface DamagePerkRequest {
  readonly id: number;
  readonly value: number;
}

export interface DamageRotationEntryRequest {
  readonly id: number;
  /** Average creatures hit per cast by this part. Defaults to 1 in the API. Never negative. */
  readonly targets?: number;
  /** Relative cast frequency. Defaults to 1. Ignored for auto-attack (id 1). */
  readonly ratio?: number;
}

export interface DamageCreatureTargetRequest {
  readonly id: number;
  readonly ratio?: number;
  readonly charmId?: number;
  readonly charmTier?: number;
}

export interface DamageRequest {
  readonly stats: DamageStatsRequest;
  readonly weapon?: DamageWeaponRequest;
  readonly perks?: readonly DamagePerkRequest[];
  readonly rotation?: readonly DamageRotationEntryRequest[];
  /** Creature mix (NOT creatures hit). */
  readonly targets?: readonly DamageCreatureTargetRequest[];
}

export interface DamageRange {
  readonly min: number | null;
  readonly avg: number;
  readonly max: number | null;
}

export interface DamageSpellResult {
  readonly id: number;
  readonly name: string;
  readonly raw: DamageRange;
  readonly effective: { readonly avg: number };
}

export interface DamageSummary {
  readonly effectiveDamagePerTurn: number;
  readonly effectiveDamagePerHit: number;
  readonly damageFromCharms: number;
}

export interface DamageResponse {
  readonly summary: DamageSummary;
  /** Every spell of the vocation, not only the rotation. */
  readonly spells: readonly DamageSpellResult[];
}

/** One validation problem reported by the API with HTTP 400. */
export interface DamageApiIssue {
  readonly field: string;
  readonly message: string;
}
