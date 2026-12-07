/**
 * Player-facing build description accepted by the tools.
 *
 * Differs from the API request on purpose:
 * - ids may be given by name (`IdOrName`), including incantations for spells;
 * - `creaturesHit` / `creaturesHitByPart` replace the ambiguous `rotation[].targets`;
 * - `creatureMix` replaces the ambiguous top-level `targets`.
 */

import type { CreaturesHitSource } from './creatures-hit.models.js';
import type { DamageStatsRequest } from './damage-api.models.js';

/** A numeric id or a name (case/accents-insensitive, pt-BR aliases allowed). */
export type IdOrName = number | string;

export interface StatsInput extends Omit<DamageStatsRequest, 'stanceIds' | 'imbuementValue'> {
  readonly stances?: readonly IdOrName[];
  /** Imbuement tier 1–3 (mapped to 0.1 / 0.25 / 0.5). */
  readonly imbuementTier?: 1 | 2 | 3;
}

export interface PerkInput {
  readonly perk: IdOrName;
  readonly value: number;
}

export interface RotationInput {
  /** Spell id, name or incantation (e.g. "exori gran"). */
  readonly spell: IdOrName;
  /**
   * Wheel stage (1–3) that selects the bundle variant: Executioner's Throw "Red HP" bonus,
   * beam sides (Beam Mastery), burst "Green HP", Spiritual Outburst repeat. Omitted means
   * no bonus part (base spell only). See `stage`/`isExtra`/`bundledSpellIds` in `/meta/spells`.
   */
  readonly stage?: 1 | 2 | 3;
  /** Average creatures hit per cast. For bundles, the total across parts. */
  readonly creaturesHit?: number;
  /** Per-part values keyed by the API `targetsLabel` (e.g. { "Red HP": 2.5, "No bonus": 0.6 }). */
  readonly creaturesHitByPart?: Readonly<Record<string, number>>;
  /**
   * Origin of `creaturesHit` / `creaturesHitByPart`: the player's own number (default) or a
   * measurement from `tibia_measure_creatures_hit`, so the origin and the Classificador credit survive.
   */
  readonly creaturesHitFrom?: CreaturesHitSource.User | CreaturesHitSource.Measured;
  /** Relative cast frequency in a full rotation cycle. Default 1. */
  readonly ratio?: number;
}

export interface CreatureMixInput {
  readonly creature: IdOrName;
  readonly killRatio?: number;
  readonly charm?: IdOrName;
  readonly charmTier?: 1 | 2 | 3;
}

export interface BuildInput {
  readonly stats: StatsInput;
  readonly weapon?: IdOrName;
  readonly ammo?: IdOrName;
  readonly shield?: IdOrName;
  readonly perks?: readonly PerkInput[];
  readonly rotation?: readonly RotationInput[];
  readonly creatureMix?: readonly CreatureMixInput[];
}
