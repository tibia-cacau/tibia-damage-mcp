/**
 * Wheel of Destiny catalog: what each vocation can pick on the Wheel and how each pick enters the
 * TibiaTools damage engine (`src/data/wheel-catalog.json`).
 */

import type { VocationId } from './meta.models.js';

/** Kind of Wheel option, as the planner groups them. */
export type WheelOptionKind = 'augment' | 'gem' | 'revelation' | 'conviction';

/** A spell perk of the engine ("Chained Penance base damage"); `perkId` is filled from `/meta/perks`. */
export interface WheelPerkEffect {
  readonly type: 'perk';
  readonly perk: string;
  readonly perkId?: number;
  /** Fixed value (augments, conviction perks). */
  readonly value?: number;
  /** Value per level (gem grades I–IV). */
  readonly valuesByLevel?: readonly number[];
  readonly fromLevel: number;
}

/** Staged engine perk whose value is the stage itself (Combat Mastery, Lord of Destruction, Ascetic). */
export interface WheelStagedPerkEffect {
  readonly type: 'stagedPerk';
  readonly perk: string;
  readonly perkId?: number;
  readonly fromLevel: number;
}

/** Revelation that becomes the Wheel stage of rotation spells (Executioner's Throw, beams, bursts…). */
export interface WheelStageEffect {
  readonly type: 'stage';
  readonly scopes: readonly string[];
  readonly fromLevel: number;
}

/** More creatures hit per cast (extra chain jumps). */
export interface WheelCreaturesHitEffect {
  readonly type: 'creaturesHit';
  readonly scopes: readonly string[];
  readonly extraTargets?: number;
  readonly extraTargetsByLevel?: readonly number[];
  readonly fromLevel: number;
}

/** Bigger area: more creatures hit, by an amount nobody measured. */
export interface WheelAreaEffect {
  readonly type: 'area';
  readonly scopes: readonly string[];
  readonly fromLevel: number;
}

/** Shorter cooldown: the spell fits more often in the rotation cycle. */
export interface WheelCooldownEffect {
  readonly type: 'cooldown';
  readonly spells: readonly string[];
  readonly seconds: number;
  readonly fromLevel: number;
}

/** Focus Mastery: the engine perk value is the spell cast right after the focus spell. */
export interface WheelFocusMasteryEffect {
  readonly type: 'focusMastery';
  readonly fromLevel: number;
}

export type WheelEffect =
  | WheelPerkEffect
  | WheelStagedPerkEffect
  | WheelStageEffect
  | WheelCreaturesHitEffect
  | WheelAreaEffect
  | WheelCooldownEffect
  | WheelFocusMasteryEffect;

export interface WheelOption {
  readonly id: string;
  readonly vocations: readonly VocationId[];
  readonly kind: WheelOptionKind;
  readonly name: string;
  readonly spells?: readonly string[];
  /** 2 for augments (I, I+II), 4 for gem grades, 3 for revelation stages, 1 for other perks. */
  readonly maxLevel: number;
  /** In-game text of each level. */
  readonly levelTexts: readonly string[];
  readonly summary?: string;
  readonly effects: readonly WheelEffect[];
  /** Why the option does not change the damage per turn (or how to use it). */
  readonly note?: string;
  /** Official planner id of the Conviction perk (augments). */
  readonly convictionId?: number;
  /** Official planner id of the supreme gem mod (gems). */
  readonly supremeModId?: number;
}

/** One pick of the player: an option and its level (augment stage, gem grade, revelation stage). */
export interface WheelSelection {
  readonly optionId: string;
  readonly level: number;
}

/** An engine perk produced by the Wheel, summed across options. */
export interface WheelResolvedPerk {
  readonly perkId: number;
  readonly name: string;
  readonly value: number;
  readonly from: readonly string[];
}

/** A hint the player has to act on (creatures hit, cycle) because the engine cannot apply it alone. */
export interface WheelHint {
  readonly optionName: string;
  readonly text: string;
}

export interface WheelResolution {
  readonly perks: readonly WheelResolvedPerk[];
  /** Wheel stage per spell scope (e.g. { "exec-throw": 2 }). */
  readonly stagesByScope: Readonly<Record<string, number>>;
  readonly creaturesHitHints: readonly WheelHint[];
  readonly cooldownHints: readonly WheelHint[];
  /** Options with no effect on damage (or not modelled), with the reason. */
  readonly notes: readonly WheelHint[];
  /** Selections whose option id is unknown for the vocation. */
  readonly unknownOptions: readonly string[];
  readonly isFocusMasterySelected: boolean;
}
