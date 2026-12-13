/**
 * Summarizes a decoded wheel (what the official planner shows in its summary) and turns it into
 * picks for `resolveWheelSelections`. Layout and option data: `src/data/wheel-layout.json` and
 * `src/data/wheel-catalog.json`.
 */

import { z } from 'zod';
import catalogData from '../data/wheel-catalog.json' with { type: 'json' };
import layoutData from '../data/wheel-layout.json' with { type: 'json' };
import type { MetaPerk, VocationId } from '../models/meta.models.js';
import type { WheelEffect, WheelOption, WheelSelection } from '../models/wheel.models.js';
import type { DecodedWheel } from './wheel-code.js';
import { normalizeName } from './name-resolver.js';

const VOCATIONS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const;
const GRADE_COUNT = 4;
const DEFAULT_GRADE_INDEX = GRADE_COUNT - 1;
/** Promotion points a "Revelation Mastery" supreme mod adds, per grade (I–IV). */
const REVELATION_MASTERY_POINTS_BY_GRADE = [150, 165, 180, 225] as const;
const REVELATION_MASTERY_PREFIX = 'Revelation Mastery ';
/** "Damage and Healing" of one Revelation Perk by stage (0–3), per the official planner texts. */
const REVELATION_DAMAGE_HEALING_BY_STAGE = [0, 4, 9, 20] as const;
/** "Damage and Healing" of each unlocked gem vessel (official planner). */
const VESSEL_DAMAGE_HEALING = 1;
const QUALITY_NAMES = ['menor', 'normal', 'maior'] as const;

const sliceSchema = z.object({
  tile: z.string(),
  quarter: z.enum(['TL', 'TR', 'BL', 'BR']),
  maxPoints: z.number().int().positive(),
  convictionCategory: z.enum(['Unique', 'SkillBonus', 'Leech', 'Augmentation', 'GemVessel', 'RevelationMastery', 'Other']),
  convictionId: z.number().int(),
  convictionName: z.string(),
  convictionValue: z.number(),
  optionId: z.string().nullable(),
});

const layoutSchema = z.object({
  vesselQualities: z.array(z.number().int().min(0).max(2)).length(8),
  revelationThresholds: z.array(z.number().int().positive()),
  vocations: z.record(
    z.enum(VOCATIONS),
    z.object({
      revelations: z.array(z.object({ quarter: z.enum(['TL', 'TR', 'BL', 'BR']), largePerkId: z.number().int(), name: z.string(), optionId: z.string() })).length(4),
      slices: z.array(sliceSchema).length(36),
    }),
  ),
  supremeMods: z.record(z.string(), z.object({ name: z.string(), effectGradeIV: z.string() })),
});

const effectSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('perk'), perk: z.string(), value: z.number().optional(), valuesByLevel: z.array(z.number()).optional(), fromLevel: z.number().int() }),
  z.object({ type: z.literal('stagedPerk'), perk: z.string(), fromLevel: z.number().int() }),
  z.object({ type: z.literal('stage'), scopes: z.array(z.string()), fromLevel: z.number().int() }),
  z.object({ type: z.literal('creaturesHit'), scopes: z.array(z.string().nullable()), extraTargets: z.number().optional(), extraTargetsByLevel: z.array(z.number()).optional(), fromLevel: z.number().int() }),
  z.object({ type: z.literal('area'), scopes: z.array(z.string().nullable()), fromLevel: z.number().int() }),
  z.object({ type: z.literal('cooldown'), spells: z.array(z.string()), seconds: z.number(), fromLevel: z.number().int() }),
  z.object({ type: z.literal('focusMastery'), fromLevel: z.number().int() }),
]);

const catalogSchema = z.object({
  options: z.array(
    z.object({
      id: z.string(),
      vocations: z.array(z.enum(VOCATIONS)),
      kind: z.enum(['augment', 'gem', 'revelation', 'conviction']),
      name: z.string(),
      spells: z.array(z.string()).optional(),
      maxLevel: z.number().int().positive(),
      levelTexts: z.array(z.string()),
      summary: z.string().optional(),
      effects: z.array(effectSchema),
      note: z.string().optional(),
      convictionId: z.number().int().optional(),
      supremeModId: z.number().int().optional(),
    }),
  ),
});

type WheelLayout = z.infer<typeof layoutSchema>;
type Quarter = WheelLayout['vocations']['knight']['revelations'][number]['quarter'];

const WHEEL_LAYOUT: WheelLayout = layoutSchema.parse(layoutData);

/** Wheel options without engine perk ids (see `attachPerkIds`). */
export const WHEEL_OPTIONS: readonly WheelOption[] = catalogSchema.parse(catalogData).options.map((option) => ({
  ...option,
  effects: option.effects.map((effect): WheelEffect =>
    effect.type === 'creaturesHit' || effect.type === 'area' ? { ...effect, scopes: effect.scopes.filter((scope): scope is string => scope !== null) } : effect,
  ),
}));

/** Fills `perkId` on perk effects from `/meta/perks` (matched by normalized name). */
export function attachPerkIds(options: readonly WheelOption[], perks: readonly MetaPerk[]): WheelOption[] {
  const idByName = new Map(perks.map((perk) => [normalizeName(perk.name), perk.id]));
  return options.map((option) => ({
    ...option,
    effects: option.effects.map((effect) => {
      if (effect.type !== 'perk' && effect.type !== 'stagedPerk') return effect;
      const perkId = idByName.get(normalizeName(effect.perk));
      return perkId === undefined ? effect : { ...effect, perkId };
    }),
  }));
}

export interface WheelConvictionSummary {
  readonly name: string;
  readonly category: string;
  /** Slices of this perk that are full. */
  readonly count: number;
  /** Planner summary value: the count for augments, the summed bonus otherwise. */
  readonly value: number;
  readonly convictionId: number;
}

export interface WheelRevelationSummary {
  readonly name: string;
  readonly largePerkId: number;
  readonly points: number;
  readonly stage: number;
}

export interface WheelGemSummary {
  readonly vessel: number;
  readonly quality: string;
  readonly supremeModId: number;
  readonly supremeModName: string;
  /** 0 = I … 3 = IV. */
  readonly grade: number;
}

/** Flat "Damage and Healing" of the wheel, as the planner shows it; the engine's `stats.bonus`. */
export interface WheelDamageHealing {
  /** From the unlocked Revelation Perks (+4 / +9 / +20 per perk at stage 1 / 2 / 3). */
  readonly revelations: number;
  /** +1 per unlocked gem vessel, with or without a gem. */
  readonly vessels: number;
  readonly total: number;
}

export interface WheelSummary {
  readonly vocation: VocationId;
  readonly spentPoints: number;
  readonly convictions: readonly WheelConvictionSummary[];
  readonly revelations: readonly WheelRevelationSummary[];
  readonly unlockedVessels: number;
  readonly damageHealing: WheelDamageHealing;
  readonly gems: readonly WheelGemSummary[];
  /** Picks for `resolveWheelSelections`. */
  readonly selections: readonly WheelSelection[];
  /** Supreme mods with no catalog option (general ones such as Dodge), by name. */
  readonly otherGemMods: readonly string[];
}

/**
 * Summarizes a decoded wheel like the official planner. Gem grades default to IV, as in the
 * planner; `gemGrades` (TibiaPal keys "supreme:<id>" → 0–3) overrides them.
 */
export function summarizeWheel(params: { readonly wheel: DecodedWheel; readonly gemGrades?: Readonly<Record<string, number>> }): WheelSummary {
  const { wheel } = params;
  const layout = WHEEL_LAYOUT.vocations[wheel.vocation];
  const slices = layout.slices.map((slice, index) => ({ ...slice, points: Math.min(wheel.points[index] ?? 0, slice.maxPoints) }));
  const fullSlices = slices.filter((slice) => slice.points >= slice.maxPoints);
  const unlockedVessels = Math.min(fullSlices.filter((slice) => slice.convictionCategory === 'GemVessel').length, WHEEL_LAYOUT.vesselQualities.length);
  const gradeOf = (supremeModId: number): number => params.gemGrades?.[`supreme:${supremeModId}`] ?? DEFAULT_GRADE_INDEX;

  const gems = wheel.vessels.slice(0, unlockedVessels).flatMap((vessel, index): WheelGemSummary[] => {
    const quality = WHEEL_LAYOUT.vesselQualities[index] ?? 0;
    if (quality < 2 || vessel.supremeMod === null || vessel.basicMod1 === null) return [];
    const info = WHEEL_LAYOUT.supremeMods[String(vessel.supremeMod)];
    return [{ vessel: index + 1, quality: QUALITY_NAMES[quality] ?? 'maior', supremeModId: vessel.supremeMod, supremeModName: info?.name ?? `mod ${vessel.supremeMod}`, grade: gradeOf(vessel.supremeMod) }];
  });

  const convictions = summarizeConvictions(fullSlices);
  const revelations = layout.revelations.map((revelation): WheelRevelationSummary => {
    const points = revelationPoints({ quarter: revelation.quarter, name: revelation.name, slices, fullSlices, gems });
    return { name: revelation.name, largePerkId: revelation.largePerkId, points, stage: WHEEL_LAYOUT.revelationThresholds.filter((threshold) => points >= threshold).length };
  });

  const fromRevelations = revelations.reduce((sum, revelation) => sum + (REVELATION_DAMAGE_HEALING_BY_STAGE[revelation.stage] ?? 0), 0);
  const fromVessels = unlockedVessels * VESSEL_DAMAGE_HEALING;
  const damageHealing = { revelations: fromRevelations, vessels: fromVessels, total: fromRevelations + fromVessels };

  const selections = buildSelections({ vocation: wheel.vocation, convictions, revelations, layoutRevelations: layout.revelations, gems, fullSlices });
  const otherGemMods = gems.filter((gem) => !WHEEL_OPTIONS.some((option) => option.supremeModId === gem.supremeModId)).map((gem) => gem.supremeModName);

  return {
    vocation: wheel.vocation,
    spentPoints: slices.reduce((sum, slice) => sum + slice.points, 0),
    convictions,
    revelations,
    unlockedVessels,
    damageHealing,
    gems,
    selections,
    otherGemMods,
  };
}

type SliceWithPoints = WheelLayout['vocations']['knight']['slices'][number] & { readonly points: number };

/** Revelation Mastery slices feed their own domain, so the planner lists them per domain. */
function summarizeConvictions(fullSlices: readonly SliceWithPoints[]): WheelConvictionSummary[] {
  const byKey = new Map<string, { convictionId: number; name: string; category: string; count: number; value: number }>();
  for (const slice of fullSlices) {
    const key = slice.convictionCategory === 'RevelationMastery' ? `${slice.convictionId}:${slice.quarter}` : String(slice.convictionId);
    const current = byKey.get(key) ?? { convictionId: slice.convictionId, name: slice.convictionName, category: slice.convictionCategory, count: 0, value: 0 };
    current.count += 1;
    current.value += slice.convictionValue;
    byKey.set(key, current);
  }
  return [...byKey.values()];
}

function revelationPoints(params: {
  readonly quarter: Quarter;
  readonly name: string;
  readonly slices: readonly SliceWithPoints[];
  readonly fullSlices: readonly SliceWithPoints[];
  readonly gems: readonly WheelGemSummary[];
}): number {
  const fromSlices = params.slices.filter((slice) => slice.quarter === params.quarter).reduce((sum, slice) => sum + slice.points, 0);
  const fromMastery = params.fullSlices
    .filter((slice) => slice.quarter === params.quarter && slice.convictionCategory === 'RevelationMastery')
    .reduce((sum, slice) => sum + slice.convictionValue, 0);
  const fromGems = params.gems
    .filter((gem) => gem.supremeModName === `${REVELATION_MASTERY_PREFIX}${params.name}`)
    .reduce((sum, gem) => sum + (REVELATION_MASTERY_POINTS_BY_GRADE[gem.grade] ?? 0), 0);
  return fromSlices + fromMastery + fromGems;
}

function buildSelections(params: {
  readonly vocation: VocationId;
  readonly convictions: readonly WheelConvictionSummary[];
  readonly revelations: readonly WheelRevelationSummary[];
  readonly layoutRevelations: WheelLayout['vocations']['knight']['revelations'];
  readonly gems: readonly WheelGemSummary[];
  readonly fullSlices: readonly SliceWithPoints[];
}): WheelSelection[] {
  const selections: WheelSelection[] = [];
  for (const conviction of params.convictions) {
    const optionId = params.fullSlices.find((slice) => slice.convictionId === conviction.convictionId)?.optionId;
    if (optionId) selections.push({ optionId, level: conviction.category === 'Augmentation' ? conviction.count : 1 });
  }
  for (const revelation of params.revelations) {
    const optionId = params.layoutRevelations.find((entry) => entry.largePerkId === revelation.largePerkId)?.optionId;
    if (optionId && revelation.stage > 0) selections.push({ optionId, level: revelation.stage });
  }
  for (const gem of params.gems) {
    const option = WHEEL_OPTIONS.find((candidate) => candidate.supremeModId === gem.supremeModId && candidate.vocations.includes(params.vocation));
    if (option) selections.push({ optionId: option.id, level: gem.grade + 1 });
  }
  return selections;
}
