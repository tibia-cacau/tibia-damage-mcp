/**
 * Turns a player-facing `BuildInput` into the exact `POST /damage` request, plus one row per
 * rotation part that says where its creatures-hit value came from (PLANO §3.3, §3.4, §5.1).
 *
 * Validates more than the API does: negative or non-finite numbers, vocation fit, ammo/shield
 * pairing and charm/tier pairs are rejected locally with pt-BR messages.
 */

import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import { BUNDLE_SPLIT_RULES, type BundleSplitRule } from '../constants/bundle-split.constants.js';
import type {
  BuildInput,
  CreatureMixInput,
  IdOrName,
  PerkInput,
  RotationInput,
  StatsInput,
} from '../models/build-input.models.js';
import {
  Confidence,
  CreaturesHitDefaultsMode,
  CreaturesHitSource,
  type CreaturesHitEstimate,
  type CreaturesHitRange,
  type EstimateCreaturesHitFn,
  type HuntType,
  type PartyMode,
} from '../models/creatures-hit.models.js';
import type {
  DamageCreatureTargetRequest,
  DamagePerkRequest,
  DamageRequest,
  DamageRotationEntryRequest,
  DamageStatsRequest,
  DamageWeaponRequest,
} from '../models/damage-api.models.js';
import {
  MetaResourceName,
  type MetaCatalog,
  type MetaPerk,
  type MetaSpell,
  type MetaWeapon,
  type VocationId,
} from '../models/meta.models.js';
import type { NamedItem } from '../models/name-resolver.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import { loadResolverAliases, resolveByIdOrName, type AliasMap } from './name-resolver.js';

/** Codes of the follow-up questions the assistant should ask the player. */
export enum BuildQuestionCode {
  /** A bundle total was split with a measured fraction; ask the real split. */
  BundleSplit = 'BUNDLE_SPLIT',
  /** A spell with a Wheel bonus part was given without a stage. */
  StageNotInformed = 'STAGE_NOT_INFORMED',
}

/** A question to relay to the player (pt-BR). */
export interface BuildQuestion {
  readonly code: BuildQuestionCode;
  readonly text: string;
}

/** A catalog item suggested when a name could not be resolved. */
export interface BuildCandidate {
  readonly id: number | string;
  readonly name: string;
  readonly score: number;
}

/** One validation problem of a `BuildInput`. */
export interface BuildValidationError {
  /** Path in the `BuildInput`, e.g. `rotation[2].spell`. */
  readonly field: string;
  /** pt-BR message ready to show the player. */
  readonly message: string;
  readonly candidates?: readonly BuildCandidate[];
}

/** One rotation part sent to the API, with the origin of its creatures-hit value. */
export interface NormalizedRotationRow {
  readonly spellId: number;
  readonly name: string;
  /** `targetsLabel` of the part ("Red HP", "No bonus", "Central", "Sides"…); absent for plain spells. */
  readonly part?: string;
  readonly creaturesHit: number;
  readonly source: CreaturesHitSource;
  readonly confidence: Confidence;
  readonly range?: CreaturesHitRange;
  readonly sourceDetail: string;
  readonly ratio: number;
  readonly isExtra: boolean;
  /** Turn cost used by the engine (Focus Mastery makes every spell cost 1). */
  readonly turnCooldown: number;
}

/** API request built by `normalizeBuild`: the lists are always present. */
export interface NormalizedRequest extends DamageRequest {
  readonly perks: readonly DamagePerkRequest[];
  readonly rotation: readonly DamageRotationEntryRequest[];
  readonly targets: readonly DamageCreatureTargetRequest[];
}

/** Successful normalization. */
export interface NormalizedBuild {
  readonly isValid: true;
  readonly request: NormalizedRequest;
  readonly rows: readonly NormalizedRotationRow[];
  readonly warnings: readonly ToolWarning[];
  readonly questions: readonly BuildQuestion[];
}

/** Failed normalization: nothing should be sent to the engine. */
export interface BuildValidationFailure {
  readonly isValid: false;
  readonly errors: readonly BuildValidationError[];
}

/** Outcome of `normalizeBuild`: the API request, or the validation errors to show the player. */
export type NormalizeBuildResult = NormalizedBuild | BuildValidationFailure;

/** Input of `normalizeBuild`. */
export interface NormalizeBuildParams {
  readonly build: BuildInput;
  readonly catalog: MetaCatalog;
  readonly creaturesHitDefaults: CreaturesHitDefaultsMode;
  readonly estimate: EstimateCreaturesHitFn;
  readonly huntType?: HuntType;
  readonly partyMode?: PartyMode;
  /** Spawn the player hunts at, forwarded to the estimator. */
  readonly spawn?: string;
}

/** `sourceDetail` of rows rebuilt from a TibiaTools share link. */
export const SHARE_LINK_SOURCE_DETAIL = 'link do TibiaTools';

/** Imbuement value the API expects for each tier (the API does not validate this set). */
const IMBUEMENT_VALUE_BY_TIER: Readonly<Record<number, number>> = { 1: 0.1, 2: 0.25, 3: 0.5 };
const FOCUS_MASTERY_BONUS_TYPE = 'focus-mastery';
const SPELL_ID_VALUE_TYPE = 'spellId';
const STAGE_VALUE_TYPE = 'stage';
const MAX_PERK_STAGE = 3;
const SPELL_TYPE_SPELL = 'spell';
/** Perk value types whose duplicates are summed, as the TibiaTools guide asks ("add up all of the values"). */
const ADDITIVE_PERK_VALUE_TYPES: ReadonlySet<string> = new Set(['percent', 'flat']);
const DEFAULT_RATIO = 1;
const SINGLE_TARGET_HITS = 1;
/** Split values are rounded so "4 × 0.78" reads 3.12 instead of 3.1200000000000001. */
const SPLIT_ROUNDING_FACTOR = 10_000;
const PERCENT = 100;
const PORFZ_SOURCE_PATTERN = /porfz|classificador/i;
const TIBIAPAL_SOURCE_PATTERN = /tibiapal/i;

/** Numeric stats in the order the calculator (and the golden requests) serialize them. */
const LEADING_STAT_KEYS = [
  'level',
  'bonus',
  'skill',
  'magicLevel',
  'critChance',
  'critDamage',
  'fatalChance',
  'transcendenceChance',
  'baseMagicLevel',
  'axe',
  'club',
  'sword',
  'fist',
  'distance',
  'shielding',
  'fishing',
] as const satisfies readonly (keyof StatsInput)[];
const TRAILING_STAT_KEYS = ['hitPoints', 'manaPoints'] as const satisfies readonly (keyof StatsInput)[];

const AUTO_ATTACK_DETAIL = 'auto-ataque sem munição de área acerta 1 criatura';
const USER_DETAIL = 'informado pelo jogador';
const MEASURED_DETAIL = 'medição (tibia_measure_creatures_hit; ex.: Classificador by Porfz)';
const FALLBACK_DETAIL = 'sem valor informado: 1 (padrão da API)';
const NO_ESTIMATE_DETAIL = 'sem estimativa disponível: 1 (padrão da API)';

type MutableStats = { -readonly [K in keyof DamageStatsRequest]: DamageStatsRequest[K] };

interface NormalizeContext {
  readonly catalog: MetaCatalog;
  readonly vocation: VocationId;
  readonly spellsById: ReadonlyMap<number, MetaSpell>;
  readonly errors: BuildValidationError[];
  readonly warnings: ToolWarning[];
  readonly questions: BuildQuestion[];
}

interface PartValue {
  readonly creaturesHit: number;
  readonly source: CreaturesHitSource;
  readonly confidence: Confidence;
  readonly range?: CreaturesHitRange;
  readonly sourceDetail: string;
}

interface DraftPart {
  readonly spell: MetaSpell;
  /** `null` until filled by the estimator or the defaults mode. */
  readonly value: PartValue | null;
}

interface FilledPart {
  readonly spell: MetaSpell;
  readonly value: PartValue;
}

interface DraftEntry {
  readonly index: number;
  readonly base: MetaSpell;
  readonly parts: readonly DraftPart[];
  readonly ratio: number;
}

interface FilledEntry {
  readonly ratio: number;
  readonly parts: readonly FilledPart[];
}

interface MissingPart {
  readonly entry: DraftEntry;
  readonly spell: MetaSpell;
}

interface ResolvedPerk {
  readonly request: DamagePerkRequest;
  readonly perk: MetaPerk;
}

/** Player value of a single rotation part, with a note when it had to be derived. */
interface SinglePartInput {
  readonly creaturesHit: number;
  readonly sourceDetail?: string;
}

/**
 * Normalizes a `BuildInput` into the API request and per-part rotation rows.
 *
 * Duplicate percent/flat perks are summed into one entry (DUPLICATE_PERKS_MERGED): the engine
 * compounds repeated base-damage entries, while the TibiaTools guide and PLANO §4.2 ask for the sum.
 */
export function normalizeBuild(params: NormalizeBuildParams): NormalizeBuildResult {
  const numberErrors = collectNumberErrors(params.build);
  if (numberErrors.length > 0) {
    return { isValid: false, errors: numberErrors };
  }

  const vocation = params.build.stats.vocation;
  if (!params.catalog.vocations.some((item) => item.id === vocation)) {
    return {
      isValid: false,
      errors: [{ field: 'stats.vocation', message: `Vocação desconhecida: "${String(vocation)}". Use knight, paladin, sorcerer, druid ou monk.` }],
    };
  }

  const context: NormalizeContext = {
    catalog: params.catalog,
    vocation,
    spellsById: new Map(params.catalog.spells.map((spell) => [spell.id, spell])),
    errors: [],
    warnings: [],
    questions: [],
  };

  const stanceIds = resolveStances(context, params.build.stats.stances);
  const weaponResolution = resolveWeapon(context, params.build);
  const perks = (params.build.perks ?? []).map((perk, index) => resolvePerk(context, perk, index));
  const drafts = (params.build.rotation ?? []).map((entry, index) =>
    resolveRotationEntry({ context, input: entry, index, isAoeAmmo: weaponResolution.isAoeAmmo }),
  );
  const targets = (params.build.creatureMix ?? []).map((creature, index) => resolveCreature(context, creature, index));
  const resolvedDrafts = drafts.filter((draft): draft is DraftEntry => draft !== null);
  const filledEntries = fillMissingValues({ context, drafts: resolvedDrafts, params });
  if (!filledEntries) {
    return { isValid: false, errors: context.errors };
  }
  if (context.errors.length > 0) {
    return { isValid: false, errors: context.errors };
  }

  const resolvedPerks = mergeDuplicatePerks(context, perks.filter((perk): perk is ResolvedPerk => perk !== null));
  const isFocusMastery = hasFocusMasteryPerk({ perks: resolvedPerks, catalog: params.catalog });
  const rows = filledEntries.flatMap((entry) => toRows(entry, isFocusMastery));
  addGlobalWarnings(context, params.build);

  const request: NormalizedRequest = {
    stats: buildStats(params.build.stats, stanceIds),
    ...(weaponResolution.weapon ? { weapon: weaponResolution.weapon } : {}),
    perks: resolvedPerks,
    rotation: rows.map((row): DamageRotationEntryRequest => ({ id: row.spellId, targets: row.creaturesHit, ratio: row.ratio })),
    targets: targets.filter((target): target is DamageCreatureTargetRequest => target !== null),
  };

  return { isValid: true, request, rows, warnings: context.warnings, questions: context.questions };
}

/** True when the perks include Focus Mastery, which makes every spell cost one turn in the engine. */
export function hasFocusMasteryPerk(params: {
  readonly perks: readonly DamagePerkRequest[];
  readonly catalog: MetaCatalog;
}): boolean {
  const focusIds = new Set(params.catalog.perks.filter((perk) => perk.bonusType === FOCUS_MASTERY_BONUS_TYPE).map((perk) => perk.id));
  return params.perks.some((perk) => focusIds.has(perk.id));
}

/**
 * Turn cost the engine uses for a spell: `turnCooldown` from `/meta`, except that Focus Mastery
 * resets it to 1 for every spell of type "spell" (`TT/src/lib/damage-calc/spell-perks.ts`).
 */
export function resolveTurnCooldown(params: { readonly spell: MetaSpell; readonly isFocusMastery: boolean }): number {
  const isReset = params.isFocusMastery && params.spell.spellType === SPELL_TYPE_SPELL;
  return isReset ? 1 : params.spell.turnCooldown;
}

/** Rebuilds rotation rows from a raw API request (share-link path): every value counts as the player's. */
export function buildRowsFromRequest(params: {
  readonly request: DamageRequest;
  readonly catalog: MetaCatalog;
  readonly sourceDetail: string;
}): NormalizedRotationRow[] {
  const spellsById = new Map(params.catalog.spells.map((spell) => [spell.id, spell]));
  const isFocusMastery = hasFocusMasteryPerk({ perks: params.request.perks ?? [], catalog: params.catalog });

  return (params.request.rotation ?? []).map((entry) => {
    const spell = spellsById.get(entry.id);
    return {
      spellId: entry.id,
      name: spell?.name ?? `Spell ${entry.id}`,
      ...(spell?.targetsLabel ? { part: spell.targetsLabel } : {}),
      creaturesHit: entry.targets ?? SINGLE_TARGET_HITS,
      source: CreaturesHitSource.User,
      confidence: Confidence.Medium,
      sourceDetail: params.sourceDetail,
      ratio: entry.ratio ?? DEFAULT_RATIO,
      isExtra: spell?.isExtra ?? false,
      turnCooldown: spell ? resolveTurnCooldown({ spell, isFocusMastery }) : 1,
    };
  });
}

/** Rejects negative or non-finite numbers in a raw API request (the API accepts them and returns negative damage). */
export function findInvalidRequestNumbers(request: DamageRequest): BuildValidationError[] {
  const statKeys = [...LEADING_STAT_KEYS, 'imbuementValue', ...TRAILING_STAT_KEYS] as const;
  const checks: { readonly field: string; readonly value: number | undefined }[] = [
    ...statKeys.map((key) => ({ field: `stats.${key}`, value: request.stats[key] })),
    ...(request.rotation ?? []).flatMap((entry, index) => [
      { field: `rotation[${index}].targets`, value: entry.targets },
      { field: `rotation[${index}].ratio`, value: entry.ratio },
    ]),
    ...(request.perks ?? []).map((perk, index) => ({ field: `perks[${index}].value`, value: perk.value })),
    ...(request.targets ?? []).map((target, index) => ({ field: `targets[${index}].ratio`, value: target.ratio })),
  ];
  return checks.flatMap((check) => numberError(check.field, check.value));
}

/** True when any creatures-hit value came from the Porfz study / Classificador (credit required). */
export function isClassificadorUsed(rows: readonly NormalizedRotationRow[]): boolean {
  return rows.some(
    (row) =>
      row.source === CreaturesHitSource.Measured ||
      (row.source === CreaturesHitSource.Default && PORFZ_SOURCE_PATTERN.test(row.sourceDetail)),
  );
}

/** True when a creatures-hit value came from the TibiaPal default table (its credit is then required). */
export function isTibiaPalDefaultUsed(rows: readonly NormalizedRotationRow[]): boolean {
  return rows.some((row) => row.source === CreaturesHitSource.Default && TIBIAPAL_SOURCE_PATTERN.test(row.sourceDetail));
}

function numberError(field: string, value: unknown): BuildValidationError[] {
  if (value === undefined) {
    return [];
  }
  const isValid = typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (isValid) {
    return [];
  }
  return [{ field, message: `${field} deve ser um número finito maior ou igual a zero (recebido: ${String(value)}).` }];
}

function collectNumberErrors(build: BuildInput): BuildValidationError[] {
  const statKeys = [...LEADING_STAT_KEYS, ...TRAILING_STAT_KEYS];
  const statErrors = statKeys.flatMap((key) => numberError(`stats.${key}`, build.stats[key]));
  const perkErrors = (build.perks ?? []).flatMap((perk, index) => numberError(`perks[${index}].value`, perk.value));
  const rotationErrors = (build.rotation ?? []).flatMap((entry, index) => [
    ...numberError(`rotation[${index}].creaturesHit`, entry.creaturesHit),
    ...numberError(`rotation[${index}].ratio`, entry.ratio),
    ...Object.entries(entry.creaturesHitByPart ?? {}).flatMap(([label, value]) =>
      numberError(`rotation[${index}].creaturesHitByPart.${label}`, value),
    ),
  ]);
  const mixErrors = (build.creatureMix ?? []).flatMap((creature, index) =>
    numberError(`creatureMix[${index}].killRatio`, creature.killRatio),
  );
  const tier = build.stats.imbuementTier;
  const tierErrors =
    tier === undefined || IMBUEMENT_VALUE_BY_TIER[tier] !== undefined
      ? []
      : [{ field: 'stats.imbuementTier', message: 'stats.imbuementTier deve ser 1, 2 ou 3.' }];

  return [...statErrors, ...perkErrors, ...rotationErrors, ...mixErrors, ...tierErrors];
}

function resolveReference<T extends NamedItem>(params: {
  readonly context: NormalizeContext;
  readonly items: readonly T[];
  readonly reference: IdOrName;
  readonly field: string;
  readonly label: string;
  readonly aliases: AliasMap;
}): T | null {
  const result = resolveByIdOrName({ items: params.items, reference: params.reference, aliases: params.aliases });
  if (result.isResolved) {
    return result.item;
  }

  const candidates = result.candidates.map(({ item, score }) => ({ id: item.id, name: item.name, score }));
  const suggestion = candidates.length > 0 ? ` Você quis dizer: ${candidates.map((candidate) => candidate.name).join(', ')}?` : '';
  params.context.errors.push({
    field: params.field,
    message: `Não encontrei ${params.label} "${String(params.reference)}".${suggestion}`,
    ...(candidates.length > 0 ? { candidates } : {}),
  });
  return null;
}

function resolveStances(context: NormalizeContext, stances: readonly IdOrName[] | undefined): number[] | undefined {
  if (!stances) {
    return undefined;
  }

  const aliases = loadResolverAliases(MetaResourceName.Stances);
  return stances.flatMap((reference, index) => {
    const field = `stats.stances[${index}]`;
    const stance = resolveReference({ context, items: context.catalog.stances, reference, field, label: 'a postura', aliases });
    if (!stance) {
      return [];
    }
    if (stance.vocation !== context.vocation) {
      context.errors.push({ field, message: `A postura "${stance.name}" é de ${stance.vocation}, não de ${context.vocation}.` });
      return [];
    }
    if (!stance.selectable) {
      context.warnings.push({
        code: WarningCode.UnmodeledMechanics,
        message: `A postura "${stance.name}" não é modelada pelo TibiaTools e foi ignorada; use skills e magic level finais (já com o buff).`,
      });
      return [];
    }
    return [stance.id];
  });
}

function resolveWeapon(
  context: NormalizeContext,
  build: BuildInput,
): { readonly weapon?: DamageWeaponRequest; readonly isAoeAmmo: boolean } {
  if (build.weapon === undefined) {
    const isOrphanEquipment = build.ammo !== undefined || build.shield !== undefined;
    if (isOrphanEquipment) {
      context.errors.push({ field: 'weapon', message: 'Informe a arma junto com a munição ou o escudo.' });
    }
    return { isAoeAmmo: false };
  }

  const weapon = resolveReference({
    context,
    items: context.catalog.weapons,
    reference: build.weapon,
    field: 'weapon',
    label: 'a arma',
    aliases: loadResolverAliases(MetaResourceName.Weapons),
  });
  if (!weapon) {
    return { isAoeAmmo: false };
  }
  if (!weapon.vocations.includes(context.vocation)) {
    context.errors.push({ field: 'weapon', message: `A arma "${weapon.name}" não pode ser usada por ${context.vocation}.` });
    return { isAoeAmmo: false };
  }

  const ammo = resolveAmmo(context, weapon, build.ammo);
  const shieldId = resolveShieldId(context, weapon, build.shield);
  return {
    weapon: {
      id: weapon.id,
      ...(ammo ? { ammoId: ammo.id } : {}),
      ...(shieldId !== null ? { shieldId } : {}),
    },
    isAoeAmmo: ammo?.aoe ?? false,
  };
}

function resolveAmmo(
  context: NormalizeContext,
  weapon: MetaWeapon,
  reference: IdOrName | undefined,
): { readonly id: number; readonly aoe: boolean } | null {
  if (reference === undefined) {
    return null;
  }

  const ammo = resolveReference({
    context,
    items: context.catalog.ammo,
    reference,
    field: 'ammo',
    label: 'a munição',
    aliases: loadResolverAliases(MetaResourceName.Ammo),
  });
  if (!ammo) {
    return null;
  }
  if (ammo.type !== weapon.ammoType) {
    const expected = weapon.ammoType ? `usa ${weapon.ammoType}` : 'não usa munição';
    context.errors.push({ field: 'ammo', message: `A munição "${ammo.name}" (${ammo.type}) não serve: "${weapon.name}" ${expected}.` });
    return null;
  }
  return ammo;
}

function resolveShieldId(context: NormalizeContext, weapon: MetaWeapon, reference: IdOrName | undefined): number | null {
  if (reference === undefined) {
    return null;
  }

  const shield = resolveReference({
    context,
    items: context.catalog.shields,
    reference,
    field: 'shield',
    label: 'o escudo',
    aliases: loadResolverAliases(MetaResourceName.Shields),
  });
  if (!shield) {
    return null;
  }
  if (weapon.hands === 'two') {
    context.errors.push({ field: 'shield', message: `"${weapon.name}" é de duas mãos e não permite escudo.` });
    return null;
  }
  return shield.id;
}

function resolvePerk(context: NormalizeContext, input: PerkInput, index: number): ResolvedPerk | null {
  const field = `perks[${index}]`;
  const perk = resolveReference({
    context,
    items: context.catalog.perks,
    reference: input.perk,
    field: `${field}.perk`,
    label: 'o perk',
    aliases: loadResolverAliases(MetaResourceName.Perks),
  });
  if (!perk) {
    return null;
  }
  if (!perk.vocations.includes(context.vocation)) {
    context.errors.push({ field: `${field}.perk`, message: `O perk "${perk.name}" não existe para ${context.vocation}.` });
    return null;
  }

  const valueError = perkValueError({ context, valueType: perk.valueType, value: input.value, perkName: perk.name });
  if (valueError) {
    context.errors.push({ field: `${field}.value`, message: valueError });
    return null;
  }
  return { request: { id: perk.id, value: input.value }, perk };
}

/** Sums repeated percent/flat perks into the first entry; staged and spell-id perks stay as given. */
function mergeDuplicatePerks(context: NormalizeContext, perks: readonly ResolvedPerk[]): DamagePerkRequest[] {
  const merged: DamagePerkRequest[] = [];
  const mergedNames = new Set<string>();
  for (const { request, perk } of perks) {
    const isAdditive = ADDITIVE_PERK_VALUE_TYPES.has(perk.valueType);
    const index = isAdditive ? merged.findIndex((item) => item.id === request.id) : -1;
    const existing = merged[index];
    if (!existing) {
      merged.push(request);
      continue;
    }
    merged[index] = { id: request.id, value: roundSplit(existing.value + request.value) };
    mergedNames.add(perk.name);
  }

  if (mergedNames.size > 0) {
    context.warnings.push({
      code: WarningCode.DuplicatePerksMerged,
      message: `Perks repetidos foram somados num valor só, como o TibiaTools recomenda (ex.: 5% + 4% = 9%): ${[...mergedNames].join(', ')}.`,
    });
  }
  return merged;
}

function perkValueError(params: {
  readonly context: NormalizeContext;
  readonly valueType: string;
  readonly value: number;
  readonly perkName: string;
}): string | null {
  if (params.valueType === SPELL_ID_VALUE_TYPE) {
    const spell = params.context.spellsById.get(params.value);
    const isValid = spell !== undefined && spell.vocations.includes(params.context.vocation);
    return isValid ? null : `O valor de "${params.perkName}" deve ser o id de uma magia de ${params.context.vocation} (recebido: ${params.value}).`;
  }
  if (params.valueType === STAGE_VALUE_TYPE) {
    const isValid = Number.isInteger(params.value) && params.value <= MAX_PERK_STAGE;
    return isValid ? null : `O valor de "${params.perkName}" é um estágio inteiro de 0 a ${MAX_PERK_STAGE} (recebido: ${params.value}).`;
  }
  return null;
}

/** Label of a bundle part ("Red HP", "Sides"…); falls back to the spell name when the data has none. */
export function partLabel(spell: MetaSpell): string {
  return spell.targetsLabel ?? spell.name;
}

/** The first Wheel bonus part (`isExtra`) of a spell's bundle, or `null` when the spell has none. */
export function bonusPartOf(params: { readonly spell: MetaSpell; readonly catalog: MetaCatalog }): MetaSpell | null {
  return params.catalog.spells.find((item) => item.scope === params.spell.scope && item.isExtra) ?? null;
}

function familyName(spell: MetaSpell): string {
  return spell.name.replace(/\s*\(.*\)$/, '');
}

function resolveRotationEntry(params: {
  readonly context: NormalizeContext;
  readonly input: RotationInput;
  readonly index: number;
  readonly isAoeAmmo: boolean;
}): DraftEntry | null {
  const { context, input, index } = params;
  const field = `rotation[${index}].spell`;
  const spell = resolveReference({
    context,
    items: context.catalog.spells,
    reference: input.spell,
    field,
    label: 'a magia',
    aliases: loadResolverAliases(MetaResourceName.Spells),
  });
  if (!spell) {
    return null;
  }
  if (!spell.vocations.includes(context.vocation)) {
    context.errors.push({ field, message: `"${spell.name}" não é magia de ${context.vocation}.` });
    return null;
  }

  const selection = resolveSelection({ context, spell, stage: input.stage, field });
  if (!selection) {
    return null;
  }
  const parts = selectParts({ context, base: selection.base, stage: selection.stage, field: `rotation[${index}].stage` });
  if (!parts) {
    return null;
  }

  const draftParts = assignCreaturesHit({ context, base: selection.base, parts, input, index, isAoeAmmo: params.isAoeAmmo });
  if (!draftParts) {
    return null;
  }
  const isAutoAttack = spell.id === AUTO_ATTACK_SPELL_ID;
  if (isAutoAttack && input.ratio !== undefined && input.ratio !== DEFAULT_RATIO) {
    warnAutoAttackRatio(context);
  }
  const ratio = isAutoAttack ? DEFAULT_RATIO : (input.ratio ?? DEFAULT_RATIO);
  return { index, base: selection.base, parts: draftParts, ratio };
}

function resolveSelection(params: {
  readonly context: NormalizeContext;
  readonly spell: MetaSpell;
  readonly stage: number | undefined;
  readonly field: string;
}): { readonly base: MetaSpell; readonly stage: number | undefined } | null {
  const { context, spell, stage, field } = params;
  if (spell.selectable) {
    return { base: spell, stage };
  }

  const base = context.catalog.spells.find((item) => item.scope === spell.scope && item.selectable && !item.isExtra);
  if (spell.stage === undefined || !base) {
    context.errors.push({ field, message: `"${spell.name}" não pode ser escolhida na rotação.` });
    return null;
  }
  if (stage !== undefined && stage !== spell.stage) {
    context.errors.push({ field, message: `"${spell.name}" é do estágio ${spell.stage}, mas stage = ${stage}.` });
    return null;
  }
  return { base, stage: spell.stage };
}

function selectParts(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly stage: number | undefined;
  readonly field: string;
}): MetaSpell[] | null {
  const { context, base, stage } = params;
  if (stage === undefined) {
    askStageWhenBonusExists(context, base);
    return [base];
  }

  const variants = context.catalog.spells.filter((item) => item.scope === base.scope && item.stage === stage);
  const variant = variants.find((item) => item.isExtra) ?? variants[0];
  if (!variant) {
    context.errors.push({ field: params.field, message: `"${familyName(base)}" não tem estágio ${stage}.` });
    return null;
  }

  return variant.bundledSpellIds
    .map((id) => context.spellsById.get(id))
    .filter((item): item is MetaSpell => item !== undefined);
}

function askStageWhenBonusExists(context: NormalizeContext, base: MetaSpell): void {
  const bonusPart = bonusPartOf({ spell: base, catalog: context.catalog });
  if (!bonusPart) {
    return;
  }
  context.questions.push({
    code: BuildQuestionCode.StageNotInformed,
    text: `Qual estágio da Wheel você tem no ${familyName(base)} (1, 2 ou 3)? Sem estágio calculei só a parte base, sem a parte "${partLabel(bonusPart)}".`,
  });
}

/** Value the player gave (or measured, when `creaturesHitFrom` = "measured"). */
function explicitPart(params: {
  readonly input: RotationInput;
  readonly creaturesHit: number;
  readonly sourceDetail?: string | undefined;
  readonly confidence?: Confidence;
}): PartValue {
  const isMeasured = params.input.creaturesHitFrom === CreaturesHitSource.Measured;
  const defaultDetail = isMeasured ? MEASURED_DETAIL : USER_DETAIL;
  return {
    creaturesHit: params.creaturesHit,
    source: isMeasured ? CreaturesHitSource.Measured : CreaturesHitSource.User,
    confidence: params.confidence ?? Confidence.Medium,
    sourceDetail: params.sourceDetail ?? defaultDetail,
  };
}

function assignCreaturesHit(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly parts: readonly MetaSpell[];
  readonly input: RotationInput;
  readonly index: number;
  readonly isAoeAmmo: boolean;
}): DraftPart[] | null {
  const [onlyPart] = params.parts;
  if (params.parts.length === 1 && onlyPart) {
    return [{ spell: onlyPart, value: assignSinglePart({ context: params.context, spell: onlyPart, input: params.input, isAoeAmmo: params.isAoeAmmo }) }];
  }
  return assignBundleParts(params);
}

function assignSinglePart(params: {
  readonly context: NormalizeContext;
  readonly spell: MetaSpell;
  readonly input: RotationInput;
  readonly isAoeAmmo: boolean;
}): PartValue | null {
  const { spell, input } = params;
  const userInput = readSinglePartInput(spell, input);
  const isSingleTargetAutoAttack = spell.id === AUTO_ATTACK_SPELL_ID && !params.isAoeAmmo;
  if (isSingleTargetAutoAttack) {
    return assignMeleeAutoAttack({ context: params.context, input, userValue: userInput?.creaturesHit });
  }
  return userInput ? explicitPart({ input, ...userInput }) : null;
}

/**
 * Player value of a part sent alone. Without a Wheel stage, every creature of a split bundle
 * (Executioner's Throw, bursts) takes the base damage, so the disjoint base and bonus values add up.
 */
function readSinglePartInput(spell: MetaSpell, input: RotationInput): SinglePartInput | undefined {
  const byPart = input.creaturesHitByPart ?? {};
  const ownValue = byPart[partLabel(spell)];
  const rule = BUNDLE_SPLIT_RULES.find((item) => item.scope === spell.scope && item.baseTargetsLabel === partLabel(spell));
  const bonusValue = rule ? byPart[rule.bonusTargetsLabel] : undefined;
  if (!rule || bonusValue === undefined) {
    const value = ownValue ?? input.creaturesHit;
    return value === undefined ? undefined : { creaturesHit: value };
  }
  if (ownValue === undefined && input.creaturesHit !== undefined) {
    return { creaturesHit: input.creaturesHit };
  }

  const baseValue = ownValue ?? 0;
  return {
    creaturesHit: roundSplit(baseValue + bonusValue),
    sourceDetail: `sem estágio da Wheel todas as criaturas recebem o dano base: somadas as partes "${rule.baseTargetsLabel}" (${baseValue}) e "${rule.bonusTargetsLabel}" (${bonusValue})`,
  };
}

function assignMeleeAutoAttack(params: {
  readonly context: NormalizeContext;
  readonly input: RotationInput;
  readonly userValue: number | undefined;
}): PartValue {
  const { userValue } = params;
  if (userValue === SINGLE_TARGET_HITS) {
    return explicitPart({ input: params.input, creaturesHit: SINGLE_TARGET_HITS, sourceDetail: AUTO_ATTACK_DETAIL, confidence: Confidence.High });
  }

  const isIgnored = userValue !== undefined;
  if (isIgnored) {
    params.context.warnings.push({
      code: WarningCode.AutoAttackTargetsIgnored,
      message: `Auto-ataque: o valor informado (${userValue} criaturas) foi trocado por 1, porque sem munição de área o auto-ataque acerta uma criatura só. Se o jogador usa munição de área (paladin), informe "ammo" na build.`,
    });
  }
  return {
    creaturesHit: SINGLE_TARGET_HITS,
    source: CreaturesHitSource.Default,
    confidence: Confidence.High,
    sourceDetail: isIgnored ? `${AUTO_ATTACK_DETAIL} (valor informado ${userValue} ignorado)` : AUTO_ATTACK_DETAIL,
  };
}

function assignBundleParts(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly parts: readonly MetaSpell[];
  readonly input: RotationInput;
  readonly index: number;
}): DraftPart[] | null {
  const { parts, input } = params;
  const byPart = input.creaturesHitByPart ?? {};
  const draftParts = parts.map((spell): DraftPart => {
    const value = byPart[partLabel(spell)];
    return { spell, value: value === undefined ? null : explicitPart({ input, creaturesHit: value }) };
  });
  const total = input.creaturesHit;
  const isComplete = draftParts.every((part) => part.value !== null);
  if (total === undefined || isComplete) {
    return draftParts;
  }

  const hasSomePart = draftParts.some((part) => part.value !== null);
  if (hasSomePart) {
    return completeFromTotal({ ...params, draftParts, total });
  }

  const rule = BUNDLE_SPLIT_RULES.find((item) => item.scope === params.base.scope);
  if (rule && isRuleApplicable(rule, parts)) {
    return splitByRule({ ...params, rule, total });
  }
  rejectUnsplittableTotal({ ...params, total });
  return null;
}

function completeFromTotal(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly draftParts: readonly DraftPart[];
  readonly input: RotationInput;
  readonly total: number;
  readonly index: number;
}): DraftPart[] {
  const assignedSum = params.draftParts.reduce((sum, part) => sum + (part.value?.creaturesHit ?? 0), 0);
  const remaining = roundSplit(params.total - assignedSum);
  if (remaining < 0) {
    params.context.errors.push({
      field: `rotation[${params.index}].creaturesHit`,
      message: `O total de ${familyName(params.base)} (${params.total}) é menor que a soma das partes informadas (${assignedSum}).`,
    });
    return [...params.draftParts];
  }
  return params.draftParts.map((part) => ({
    spell: part.spell,
    value: part.value ?? explicitPart({ input: params.input, creaturesHit: remaining, sourceDetail: 'total informado menos as outras partes' }),
  }));
}

function isRuleApplicable(rule: BundleSplitRule, parts: readonly MetaSpell[]): boolean {
  const labels = parts.map(partLabel);
  return labels.includes(rule.bonusTargetsLabel) && labels.includes(rule.baseTargetsLabel);
}

function roundSplit(value: number): number {
  return Math.round(value * SPLIT_ROUNDING_FACTOR) / SPLIT_ROUNDING_FACTOR;
}

function splitByRule(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly parts: readonly MetaSpell[];
  readonly input: RotationInput;
  readonly rule: BundleSplitRule;
  readonly total: number;
}): DraftPart[] {
  const { rule, total } = params;
  const bonus = roundSplit(total * rule.bonusShare);
  const rest = roundSplit(total - bonus);
  const percent = Math.round(rule.bonusShare * PERCENT);
  const name = familyName(params.base);
  const sourceDetail = `total informado (${total}) dividido em ${percent}% "${rule.bonusTargetsLabel}" (${rule.basis})`;

  params.context.warnings.push({
    code: WarningCode.BundleTargetsSplitAssumed,
    message: `${name}: dividi o total de ${total} criaturas em ${bonus} "${rule.bonusTargetsLabel}" e ${rest} "${rule.baseTargetsLabel}", usando a fração medida de ${percent}% (${rule.basis}; confiança ${rule.confidence}). ${rule.caveat}`,
  });
  params.context.questions.push({
    code: BuildQuestionCode.BundleSplit,
    text: `Dos ${total} alvos por cast do ${name}, quantos estavam com "${rule.bonusTargetsLabel}"? Usei ${bonus} (fração medida de ${percent}%).`,
  });

  return params.parts.map((spell) => ({
    spell,
    value: explicitPart({
      input: params.input,
      creaturesHit: partLabel(spell) === rule.bonusTargetsLabel ? bonus : rest,
      confidence: rule.confidence,
      sourceDetail,
    }),
  }));
}

/**
 * Beams and Spiritual Outburst: the parts hit different creatures and there is no measured
 * fraction, so a single total cannot be split (PLANO §3.3). The player must give each part.
 */
function rejectUnsplittableTotal(params: {
  readonly context: NormalizeContext;
  readonly base: MetaSpell;
  readonly parts: readonly MetaSpell[];
  readonly total: number;
  readonly index: number;
}): void {
  const labels = params.parts.map(partLabel);
  const example = labels.map((label) => `"${label}": <número>`).join(', ');
  params.context.errors.push({
    field: `rotation[${params.index}].creaturesHitByPart`,
    message: `${familyName(params.base)}: as partes ${labels.map((label) => `"${label}"`).join(' e ')} atingem grupos diferentes de criaturas e não há fração medida para dividir o total (${params.total}). Informe creaturesHitByPart com o valor de cada parte ({${example}}) ou omita creaturesHit para usar valores de referência por parte.`,
  });
}

/**
 * Fills parts without a value according to the defaults mode. Returns `null` (errors recorded)
 * in mode "none" when a value is missing, so the player is asked instead.
 */
function fillMissingValues(params: {
  readonly context: NormalizeContext;
  readonly drafts: readonly DraftEntry[];
  readonly params: NormalizeBuildParams;
}): FilledEntry[] | null {
  const { context } = params;
  const mode = params.params.creaturesHitDefaults;
  const missing: MissingPart[] = params.drafts.flatMap((entry) =>
    entry.parts.filter((part) => part.value === null).map((part) => ({ entry, spell: part.spell })),
  );
  if (missing.length > 0 && mode === CreaturesHitDefaultsMode.None) {
    missing.forEach((item) => context.errors.push(missingValueError(item)));
    return null;
  }

  const filled = params.drafts.map((entry) => fillEntry({ context, entry, params: params.params }));
  warnAboutFilledValues(context, filled.flatMap((item) => item.filledParts));
  return filled.map((item) => item.entry);
}

/**
 * Asks the estimator about every part of the entry (not only the missing ones), so it knows the
 * Wheel stage: a lone base part means "no stage" and gets the whole spell total.
 */
function fillEntry(params: {
  readonly context: NormalizeContext;
  readonly entry: DraftEntry;
  readonly params: NormalizeBuildParams;
}): { readonly entry: FilledEntry; readonly filledParts: readonly FilledPart[] } {
  const { entry } = params;
  const mode = params.params.creaturesHitDefaults;
  const hasMissing = entry.parts.some((part) => part.value === null);
  const estimates =
    hasMissing && mode === CreaturesHitDefaultsMode.Estimate
      ? requestEstimates({ context: params.context, spellIds: entry.parts.map((part) => part.spell.id), params: params.params })
      : [];
  const parts = entry.parts.map((part) => ({
    spell: part.spell,
    value: part.value ?? valueForMissing({ spell: part.spell, estimates, mode }),
    isFilled: part.value === null,
  }));

  return {
    entry: { ratio: entry.ratio, parts: parts.map(({ spell, value }) => ({ spell, value })) },
    filledParts: parts.filter((part) => part.isFilled).map(({ spell, value }) => ({ spell, value })),
  };
}

function requestEstimates(params: {
  readonly context: NormalizeContext;
  readonly spellIds: readonly number[];
  readonly params: NormalizeBuildParams;
}): readonly CreaturesHitEstimate[] {
  return params.params.estimate({
    vocation: params.context.vocation,
    spellIds: params.spellIds,
    huntType: params.params.huntType,
    partyMode: params.params.partyMode,
    spawn: params.params.spawn,
    catalog: params.context.catalog,
  });
}

function valueForMissing(params: {
  readonly spell: MetaSpell;
  readonly estimates: readonly CreaturesHitEstimate[];
  readonly mode: CreaturesHitDefaultsMode;
}): PartValue {
  const estimate = params.estimates.find((candidate) => candidate.spellId === params.spell.id);
  if (estimate) {
    return {
      creaturesHit: estimate.creaturesHit,
      source: estimate.source,
      confidence: estimate.confidence,
      ...(estimate.range ? { range: estimate.range } : {}),
      sourceDetail: estimate.sourceDetail,
    };
  }

  const sourceDetail = params.mode === CreaturesHitDefaultsMode.Estimate ? NO_ESTIMATE_DETAIL : FALLBACK_DETAIL;
  return { creaturesHit: SINGLE_TARGET_HITS, source: CreaturesHitSource.FallbackOne, confidence: Confidence.Low, sourceDetail };
}

function missingValueError(item: MissingPart): BuildValidationError {
  const label = partLabel(item.spell);
  const isBundle = item.entry.parts.length > 1;
  const field = isBundle ? `rotation[${item.entry.index}].creaturesHitByPart.${label}` : `rotation[${item.entry.index}].creaturesHit`;
  const partText = isBundle ? ` (parte "${label}")` : '';
  return {
    field,
    message: `Quantas criaturas o ${familyName(item.entry.base)}${partText} atinge por cast, em média? Informe ${field}.`,
  };
}

function warnAboutFilledValues(context: NormalizeContext, filledParts: readonly FilledPart[]): void {
  const namesBySource = (source: CreaturesHitSource): string[] => [
    ...new Set(filledParts.filter((part) => part.value.source === source).map((part) => part.spell.name)),
  ];

  const fallbackNames = namesBySource(CreaturesHitSource.FallbackOne);
  if (fallbackNames.length > 0) {
    context.warnings.push({
      code: WarningCode.CreaturesHitFallbackOne,
      message: `Sem valor de criaturas atingidas para ${fallbackNames.join(', ')}: usei 1 (padrão da API). Em hunt de área o dano fica subestimado; informe a média real por cast.`,
    });
  }

  const defaultNames = namesBySource(CreaturesHitSource.Default);
  if (defaultNames.length > 0) {
    context.warnings.push({
      code: WarningCode.CreaturesHitDefaultUsed,
      message: `Criaturas atingidas de ${defaultNames.join(', ')} vieram de valores padrão (fonte em sourceDetail), não da sua hunt. Confirme com o jogador.`,
    });
  }
}

function toRows(entry: FilledEntry, isFocusMastery: boolean): NormalizedRotationRow[] {
  return entry.parts.map(({ spell, value }) => ({
    spellId: spell.id,
    name: spell.name,
    ...(spell.targetsLabel ? { part: spell.targetsLabel } : {}),
    creaturesHit: value.creaturesHit,
    source: value.source,
    confidence: value.confidence,
    ...(value.range ? { range: value.range } : {}),
    sourceDetail: value.sourceDetail,
    ratio: entry.ratio,
    isExtra: spell.isExtra,
    turnCooldown: resolveTurnCooldown({ spell, isFocusMastery }),
  }));
}

function resolveCreature(context: NormalizeContext, input: CreatureMixInput, index: number): DamageCreatureTargetRequest | null {
  const field = `creatureMix[${index}]`;
  const creature = resolveReference({
    context,
    items: context.catalog.creatures,
    reference: input.creature,
    field: `${field}.creature`,
    label: 'a criatura',
    aliases: loadResolverAliases(MetaResourceName.Creatures),
  });
  const charm = resolveCharm(context, input, field);
  if (!creature || charm === undefined) {
    return null;
  }

  return {
    id: creature.id,
    ratio: input.killRatio ?? DEFAULT_RATIO,
    ...(charm ? { charmId: charm.id, charmTier: charm.tier } : {}),
  };
}

/** Returns the charm, `null` when none is set, or `undefined` when invalid (error recorded). */
function resolveCharm(
  context: NormalizeContext,
  input: CreatureMixInput,
  field: string,
): { readonly id: number; readonly tier: number } | null | undefined {
  if (input.charm === undefined && input.charmTier === undefined) {
    return null;
  }
  if (input.charm === undefined) {
    context.errors.push({ field: `${field}.charm`, message: 'charmTier foi informado sem charm.' });
    return undefined;
  }
  if (input.charmTier === undefined) {
    context.errors.push({ field: `${field}.charmTier`, message: 'Informe o tier do charm (1, 2 ou 3).' });
    return undefined;
  }

  const charm = resolveReference({
    context,
    items: context.catalog.charms,
    reference: input.charm,
    field: `${field}.charm`,
    label: 'o charm',
    aliases: loadResolverAliases(MetaResourceName.Charms),
  });
  return charm ? { id: charm.id, tier: input.charmTier } : undefined;
}

function warnAutoAttackRatio(context: NormalizeContext): void {
  const isAlreadyWarned = context.warnings.some((warning) => warning.code === WarningCode.AutoAttackRatioIgnored);
  if (isAlreadyWarned) {
    return;
  }
  context.warnings.push({
    code: WarningCode.AutoAttackRatioIgnored,
    message: 'O ratio do auto-ataque é ignorado: o TibiaTools assume um auto-ataque por turno, no ritmo das magias.',
  });
}

function addGlobalWarnings(context: NormalizeContext, build: BuildInput): void {
  if ((build.creatureMix ?? []).length === 0) {
    context.warnings.push({
      code: WarningCode.NoCreatureMix,
      message: 'Sem creatureMix: o cálculo não aplica resistências, armadura nem charms. Informe as criaturas da hunt (ex.: pelo Hunt Analyser).',
    });
  }

  if (context.vocation === 'monk') {
    context.warnings.push({
      code: WarningCode.MonkApproximation,
      message: 'Monk é aproximado no TibiaTools (fixo em Virtue of Harmony); trate os números como estimativa.',
    });
  }
}

function buildStats(stats: StatsInput, stanceIds: readonly number[] | undefined): DamageStatsRequest {
  const request: MutableStats = { vocation: stats.vocation };
  for (const key of LEADING_STAT_KEYS) {
    const value = stats[key];
    if (value !== undefined) {
      request[key] = value;
    }
  }
  if (stats.imbuementElement !== undefined) {
    request.imbuementElement = stats.imbuementElement;
  }
  if (stats.imbuementTier !== undefined) {
    request.imbuementValue = IMBUEMENT_VALUE_BY_TIER[stats.imbuementTier];
  }
  for (const key of TRAILING_STAT_KEYS) {
    const value = stats[key];
    if (value !== undefined) {
      request[key] = value;
    }
  }
  if (stanceIds && stanceIds.length > 0) {
    request.stanceIds = stanceIds;
  }
  return request;
}
