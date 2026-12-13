/**
 * Pure state model of the build form (no DOM), shared by the form UI and its tests.
 *
 * The form collects a player-facing build and turns it into the `BuildInput` accepted by
 * `tibia_calculate_damage`. Creatures-hit values left empty are estimated by the server.
 */

import type { BuildInput, CreatureMixInput, RotationInput } from '../../models/build-input.models.js';
import { CreaturesHitSource } from '../../models/creatures-hit.models.js';
import type { DamageRequest } from '../../models/damage-api.models.js';
import type { MetaSpell, VocationId } from '../../models/meta.models.js';

export const AUTO_ATTACK_ID = 1;
/** Every character has 5% crit chance and 10% extra crit damage (TibiaTools guide). */
export const BASE_CRIT_CHANCE = 5;
export const BASE_CRIT_DAMAGE = 10;
const MAGE_VOCATIONS: readonly VocationId[] = ['sorcerer', 'druid'];
const SINGLE_PART_LABEL = 'Principal';
/** Suffix of the base part in bundled spell names ("Executioner's Throw (No Bonus)"), hidden in the form. */
const BASE_PART_SUFFIX_PATTERN = /\s*\((?:No Bonus|Primary|Central)\)$/i;
/** Sources the form sends to the server; anything else (a suggested default) is re-estimated there. */
const SENT_SOURCES: readonly (string | undefined)[] = [undefined, CreaturesHitSource.User, CreaturesHitSource.Measured];

export interface FormReference {
  readonly id: number;
  readonly name: string;
}

export interface FormPerk extends FormReference {
  readonly value: number;
  /** Where the perk came from in the form ("proficiência", "wheel", "link"); display only. */
  readonly group?: string;
}

/** One target group of a rotation spell (e.g. "Red HP" and "No bonus" of Executioner's Throw). */
export interface FormSpellPart {
  readonly label: string;
  /** Average creatures hit per cast; `null` = let the server estimate it. */
  readonly creaturesHit: number | null;
  readonly source?: string;
  readonly sourceDetail?: string;
}

export interface FormRotationEntry {
  /** Base (selectable, non-extra) spell id. */
  readonly spellId: number;
  readonly name: string;
  readonly ratio: number;
  /** Wheel stage of the bonus part; 0 = no bonus part. */
  readonly stage: number;
  /** Stages available for this spell (empty when it has no bonus part). */
  readonly stageOptions: readonly number[];
  readonly parts: readonly FormSpellPart[];
}

/** Engine perk produced by the imported wheel. */
export interface FormWheelPerk {
  readonly perkId: number;
  readonly name: string;
  readonly value: number;
}

/** A supreme gem mod of the imported wheel and its grade (1 = I … 4 = IV). */
export interface FormWheelGem {
  readonly supremeModId: number;
  readonly mod: string;
  readonly grade: number;
}

/** At most this many proficiency levels can hold a shaped perk (Perk Shaping, Summer Update 2026). */
export const MAX_SHAPED_LEVELS = 2;

/** One option of a weapon proficiency level, as returned by `tibia_weapon_proficiency`. */
export interface FormProficiencyOption {
  readonly index: number;
  readonly text: string;
  /** Engine perk of the option; null when it does not change damage. */
  readonly perk: { readonly id: number; readonly name: string; readonly value: number } | null;
  /** Why the option is not in the calculation (pt-BR), when `perk` is null. */
  readonly info: string | null;
}

export interface FormProficiencyLevel {
  /** 1-based proficiency level. */
  readonly level: number;
  readonly options: readonly FormProficiencyOption[];
}

/** The player's pick for one level: one of the listed options, or a shaped perk. */
export interface FormProficiencyChoice {
  readonly optionIndex: number | null;
  /** Perk Shaping: the level's perk was replaced by this one (with its refined value). */
  readonly isShaped: boolean;
  readonly shaped: FormPerk | null;
}

/** Weapon proficiency tree of the chosen weapon and the player's picks. */
export interface FormProficiency {
  readonly weaponId: number;
  /** TibiaWiki table title; null when the wiki has no tree for the weapon. */
  readonly table: string | null;
  readonly levels: readonly FormProficiencyLevel[];
  /** Keyed by level (1-based). */
  readonly choices: Readonly<Record<number, FormProficiencyChoice>>;
}

/** The imported Wheel of Destiny, as returned by `tibia_import_wheel`. */
export interface FormWheel {
  readonly link: string;
  readonly vocation: VocationId;
  readonly spentPoints: number;
  readonly revelations: readonly { readonly name: string; readonly stage: number }[];
  /** Flat "Damage and Healing" of the wheel (Revelations + gem vessels); sent as `stats.bonus`. */
  readonly damageHealing: number;
  readonly convictions: readonly { readonly name: string; readonly effect: string }[];
  readonly gems: readonly FormWheelGem[];
  readonly perks: readonly FormWheelPerk[];
  /** Wheel stage per spell scope (e.g. { "exec-throw": 3 }). */
  readonly stagesByScope: Readonly<Record<string, number>>;
  /** Things the player should act on or know (extra targets, cooldowns, notes). */
  readonly hints: readonly string[];
}

export interface FormCreature extends FormReference {
  readonly killRatio: number;
  readonly charmId: number | null;
  readonly charmTier: 1 | 2 | 3 | null;
}

export type ImbuementElement = 'death' | 'earth' | 'energy' | 'fire' | 'ice';

export interface BuildFormState {
  readonly vocation: VocationId | null;
  readonly level: number | null;
  readonly skill: number | null;
  readonly magicLevel: number | null;
  readonly baseMagicLevel: number | null;
  readonly critChance: number;
  readonly critDamage: number;
  readonly fatalChance: number | null;
  readonly transcendenceChance: number | null;
  readonly hitPoints: number | null;
  readonly manaPoints: number | null;
  readonly stances: readonly FormReference[];
  readonly weapon: FormReference | null;
  readonly ammo: FormReference | null;
  readonly shield: FormReference | null;
  readonly imbuementElement: ImbuementElement | null;
  readonly imbuementTier: 1 | 2 | 3 | null;
  readonly perks: readonly FormPerk[];
  /** Proficiency tree of the weapon (`tibia_weapon_proficiency`) and the option picked per level. */
  readonly proficiency: FormProficiency | null;
  /** Wheel of Destiny imported from a tibia.com planner link (`tibia_import_wheel`). */
  readonly wheel: FormWheel | null;
  readonly rotation: readonly FormRotationEntry[];
  /** Creatures hit by the auto-attack (only paladins with area ammo hit more than 1). */
  readonly autoAttackCreaturesHit: number | null;
  readonly creatureMix: readonly FormCreature[];
  readonly huntType: 'area' | 'boss' | 'mixed';
  readonly partyMode: 'solo' | 'party';
}

/** Empty form with the base crit already filled in. */
export function createEmptyFormState(): BuildFormState {
  return {
    vocation: null,
    level: null,
    skill: null,
    magicLevel: null,
    baseMagicLevel: null,
    critChance: BASE_CRIT_CHANCE,
    critDamage: BASE_CRIT_DAMAGE,
    fatalChance: null,
    transcendenceChance: null,
    hitPoints: null,
    manaPoints: null,
    stances: [],
    weapon: null,
    ammo: null,
    shield: null,
    imbuementElement: null,
    imbuementTier: null,
    perks: [],
    proficiency: null,
    wheel: null,
    rotation: [],
    autoAttackCreaturesHit: null,
    creatureMix: [],
    huntType: 'area',
    partyMode: 'solo',
  };
}

/** True for vocations whose main damage stat is magic level. */
export function isMageVocation(vocation: VocationId | null): boolean {
  return vocation !== null && MAGE_VOCATIONS.includes(vocation);
}

function partLabel(spell: MetaSpell): string {
  return spell.targetsLabel ?? SINGLE_PART_LABEL;
}

/** Stages offered by the Wheel for a base spell (Executioner's Throw, beams, bursts, Outburst). */
export function stageOptionsFor(params: { readonly base: MetaSpell; readonly spells: readonly MetaSpell[] }): number[] {
  const stages = params.spells
    .filter((spell) => spell.scope === params.base.scope && spell.isExtra && spell.stage !== undefined)
    .map((spell) => spell.stage ?? 0);
  return [...new Set(stages)].sort((left, right) => left - right);
}

/** Variant spell sent for a base spell at a stage (the base itself when stage is 0 or unknown). */
export function variantFor(params: { readonly base: MetaSpell; readonly stage: number; readonly spells: readonly MetaSpell[] }): MetaSpell {
  if (params.stage === 0) {
    return params.base;
  }
  const variant = params.spells.find((spell) => spell.scope === params.base.scope && spell.isExtra && spell.stage === params.stage);
  return variant ?? params.base;
}

/** Target-group labels of a spell at a stage: the base part, plus the bonus part when staged. */
export function partLabelsFor(params: { readonly base: MetaSpell; readonly stage: number; readonly spells: readonly MetaSpell[] }): string[] {
  const variant = variantFor(params);
  return variant.id === params.base.id ? [partLabel(params.base)] : [partLabel(params.base), partLabel(variant)];
}

/** New rotation entry for a base spell, keeping any creatures-hit values already typed for the same labels. */
export function createRotationEntry(params: {
  readonly base: MetaSpell;
  readonly spells: readonly MetaSpell[];
  readonly ratio: number;
  readonly stage?: number;
  readonly previousParts?: readonly FormSpellPart[];
}): FormRotationEntry {
  const stageOptions = stageOptionsFor(params);
  const stage = stageOptions.includes(params.stage ?? 0) ? (params.stage ?? 0) : 0;
  const labels = partLabelsFor({ base: params.base, stage, spells: params.spells });
  const parts = labels.map((label) => params.previousParts?.find((part) => part.label === label) ?? { label, creaturesHit: null });

  const name = stageOptions.length > 0 ? params.base.name.replace(BASE_PART_SUFFIX_PATTERN, '') : params.base.name;
  return { spellId: params.base.id, name, ratio: params.ratio, stage, stageOptions, parts };
}

/**
 * True when the value was typed by the player, came from their share link or was measured with
 * the Classificador. Suggested defaults are NOT sent, so the server re-estimates them and reports
 * the real source.
 */
export function isPlayerValue(part: FormSpellPart): boolean {
  return part.creaturesHit !== null && SENT_SOURCES.includes(part.source);
}

/** `measured` only when every value sent for the spell came from a measurement. */
function creaturesHitFrom(parts: readonly FormSpellPart[]): CreaturesHitSource.Measured | undefined {
  const isMeasured = parts.length > 0 && parts.every((part) => part.source === CreaturesHitSource.Measured);
  return isMeasured ? CreaturesHitSource.Measured : undefined;
}

function toRotationInput(entry: FormRotationEntry): RotationInput {
  const stage = entry.stage > 0 ? (entry.stage as 1 | 2 | 3) : undefined;
  const filledParts = entry.parts.filter(isPlayerValue);
  const isBundle = entry.parts.length > 1;
  const from = creaturesHitFrom(filledParts);

  if (isBundle && filledParts.length > 0) {
    const creaturesHitByPart = Object.fromEntries(filledParts.map((part) => [part.label, part.creaturesHit ?? 0]));
    return { spell: entry.spellId, ratio: entry.ratio, stage, creaturesHitByPart, creaturesHitFrom: from };
  }
  const creaturesHit = filledParts[0]?.creaturesHit ?? undefined;
  return { spell: entry.spellId, ratio: entry.ratio, stage, creaturesHit, creaturesHitFrom: from };
}

function toCreatureMixInput(creature: FormCreature): CreatureMixInput {
  return {
    creature: creature.id,
    killRatio: creature.killRatio,
    charm: creature.charmId ?? undefined,
    charmTier: creature.charmTier ?? undefined,
  };
}

function optionalNumber(value: number | null): number | undefined {
  return value ?? undefined;
}

/** Converts the form into the `build` argument of `tibia_calculate_damage`. */
export function toBuildInput(state: BuildFormState): BuildInput {
  const autoAttack: RotationInput = { spell: AUTO_ATTACK_ID, creaturesHit: optionalNumber(state.autoAttackCreaturesHit) };

  return {
    stats: {
      vocation: state.vocation ?? 'knight',
      level: optionalNumber(state.level),
      bonus: state.wheel?.damageHealing,
      skill: optionalNumber(state.skill),
      magicLevel: optionalNumber(state.magicLevel),
      baseMagicLevel: optionalNumber(state.baseMagicLevel),
      critChance: state.critChance,
      critDamage: state.critDamage,
      fatalChance: optionalNumber(state.fatalChance),
      transcendenceChance: optionalNumber(state.transcendenceChance),
      hitPoints: optionalNumber(state.hitPoints),
      manaPoints: optionalNumber(state.manaPoints),
      stances: state.stances.map((stance) => stance.id),
      imbuementElement: state.imbuementElement ?? undefined,
      imbuementTier: state.imbuementTier ?? undefined,
    },
    weapon: state.weapon?.id,
    ammo: state.ammo?.id,
    shield: state.shield?.id,
    perks: mergePerks([...state.perks, ...proficiencyPerks(state.proficiency)], state.wheel?.perks ?? []),
    rotation: [autoAttack, ...state.rotation.map(toRotationInput)],
    creatureMix: state.creatureMix.map(toCreatureMixInput),
  };
}

/** Problems that block the calculation, in pt-BR (empty when the form is complete enough). */
export function validateFormState(state: BuildFormState): string[] {
  const problems: string[] = [];
  if (state.vocation === null) problems.push('Escolha a vocação.');
  if (state.level === null || state.level < 1) problems.push('Informe o level.');
  if (isMageVocation(state.vocation) && state.magicLevel === null) problems.push('Informe o magic level final (da ficha).');
  if (!isMageVocation(state.vocation) && state.vocation !== null && state.skill === null) problems.push('Informe a skill da arma final (da ficha).');
  if (state.weapon === null) problems.push('Escolha a arma.');
  if (countShapedLevels(state.proficiency) > MAX_SHAPED_LEVELS) {
    problems.push(`A proficiência só permite personalizar ${MAX_SHAPED_LEVELS} níveis (Perk Shaping).`);
  }
  if (state.rotation.length === 0) problems.push('Monte a rotação (escolha um preset ou adicione as magias do ciclo).');
  const negativeRatio = state.rotation.find((entry) => !(entry.ratio > 0));
  if (negativeRatio) problems.push(`O ratio de ${negativeRatio.name} precisa ser maior que zero.`);
  return problems;
}

/** Rebuilds the rotation entries of a decoded share link, grouping bundle parts under their base spell. */
export function rotationFromRequest(params: {
  readonly request: DamageRequest;
  readonly spells: readonly MetaSpell[];
}): FormRotationEntry[] {
  const spellsById = new Map(params.spells.map((spell) => [spell.id, spell]));
  const groups = new Map<number, { base: MetaSpell; ratio: number; stage: number; parts: FormSpellPart[] }>();

  for (const row of params.request.rotation ?? []) {
    const spell = spellsById.get(row.id);
    if (!spell || spell.id === AUTO_ATTACK_ID) continue;
    const base = spell.isExtra ? params.spells.find((candidate) => candidate.scope === spell.scope && !candidate.isExtra) : spell;
    if (!base) continue;
    const group = groups.get(base.id) ?? { base, ratio: row.ratio ?? 1, stage: 0, parts: [] };
    if (spell.isExtra) group.stage = spell.stage ?? 0;
    group.parts.push({ label: spell.targetsLabel ?? SINGLE_PART_LABEL, creaturesHit: row.targets ?? null, source: 'user', sourceDetail: 'link do TibiaTools' });
    groups.set(base.id, group);
  }

  return [...groups.values()].map((group) =>
    createRotationEntry({ base: group.base, spells: params.spells, ratio: group.ratio, stage: group.stage, previousParts: group.parts }),
  );
}

/**
 * Engine perks of the picked proficiency options: a shaped level contributes its shaped perk,
 * any other level the perk of its option (options without an engine perk add nothing).
 */
export function proficiencyPerks(proficiency: FormProficiency | null): FormPerk[] {
  if (!proficiency) return [];
  return proficiency.levels.flatMap((level): FormPerk[] => {
    const choice = proficiency.choices[level.level];
    if (!choice) return [];
    if (choice.isShaped) return choice.shaped ? [{ ...choice.shaped, group: 'proficiência' }] : [];
    const option = level.options.find((item) => item.index === choice.optionIndex);
    return option?.perk ? [{ id: option.perk.id, name: option.perk.name, value: option.perk.value, group: 'proficiência' }] : [];
  });
}

export function countShapedLevels(proficiency: FormProficiency | null): number {
  return proficiency ? Object.values(proficiency.choices).filter((choice) => choice.isShaped).length : 0;
}

/** New picks with one level changed (the other levels keep theirs). */
export function setProficiencyChoice(params: {
  readonly proficiency: FormProficiency;
  readonly level: number;
  readonly choice: FormProficiencyChoice;
}): FormProficiency {
  return { ...params.proficiency, choices: { ...params.proficiency.choices, [params.level]: params.choice } };
}

/** Manual perks plus the wheel's, summed by perk id (the same perk from two sources adds up). */
export function mergePerks(manual: readonly FormPerk[], wheel: readonly FormWheelPerk[]): { perk: number; value: number }[] {
  const totals = new Map<number, number>();
  for (const perk of [...manual.map((item) => ({ perkId: item.id, value: item.value })), ...wheel]) {
    totals.set(perk.perkId, Math.round(((totals.get(perk.perkId) ?? 0) + perk.value) * 100) / 100);
  }
  return [...totals.entries()].map(([perk, value]) => ({ perk, value }));
}

/**
 * Applies the wheel's revelation stages to rotation spells that have them (Executioner's Throw,
 * beams, bursts, Spiritual Outburst). The wheel decides the stage: it replaces a stage that came
 * from a share link, and a spell whose Revelation is off in the wheel goes back to stage 0. The
 * player can still change it afterwards.
 */
export function applyWheelStages(params: {
  readonly rotation: readonly FormRotationEntry[];
  readonly stagesByScope: Readonly<Record<string, number>>;
  readonly spells: readonly MetaSpell[];
}): FormRotationEntry[] {
  return params.rotation.map((entry) => {
    const base = params.spells.find((spell) => spell.id === entry.spellId);
    const stage = base ? (params.stagesByScope[base.scope] ?? 0) : 0;
    const isAllowed = stage === 0 || entry.stageOptions.includes(stage);
    if (!base || entry.stageOptions.length === 0 || entry.stage === stage || !isAllowed) return entry;
    return createRotationEntry({ base, spells: params.spells, ratio: entry.ratio, stage, previousParts: entry.parts.filter(isPlayerValue) });
  });
}

/** One measured part from `tibia_measure_creatures_hit` (`data.rotation[]`). */
export interface MeasuredPartView {
  readonly baseSpellId: number;
  readonly part?: string;
  readonly creaturesHit: number;
  readonly turns: number;
}

/**
 * Fills the rotation with Classificador measurements. A value the player typed is kept (the
 * player wins over a measurement); suggested defaults and empty fields are replaced.
 */
export function applyMeasuredParts(params: {
  readonly rotation: readonly FormRotationEntry[];
  readonly measured: readonly MeasuredPartView[];
}): { readonly rotation: FormRotationEntry[]; readonly matched: number } {
  let matched = 0;
  const rotation = params.rotation.map((entry) => ({
    ...entry,
    parts: entry.parts.map((part) => {
      const label = entry.parts.length === 1 ? undefined : part.label;
      const measurement = params.measured.find((item) => item.baseSpellId === entry.spellId && (label === undefined ? item.part === undefined || item.part === part.label : item.part === label));
      if (!measurement || part.source === CreaturesHitSource.User) return part;
      matched += 1;
      return { label: part.label, creaturesHit: measurement.creaturesHit, source: CreaturesHitSource.Measured, sourceDetail: `Classificador, ${measurement.turns} casts` };
    }),
  }));
  return { rotation, matched };
}
