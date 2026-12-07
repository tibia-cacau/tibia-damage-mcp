/**
 * Codec of the TibiaTools calculator share link (`/tools/calculator?s=...`).
 *
 * Ported from TibiaTools src/lib/damage-calc/url-pack.ts and src/lib/damage-calc/build-state.ts
 * (EUPL-1.2, by Kikaro). Rotation-order derivation ported from
 * TibiaTools src/components/build-panel/RotationSection.svelte (EUPL-1.2, by Kikaro).
 *
 * Wire format (`s` = lz-string `compressToEncodedURIComponent` of the JSON below):
 * - v2: `[2, BuildA, BuildB, perkOrder, rotationOrder, targetOrder, showSecondBuild, collapsedMask, buildName?]`
 * - v1: `[1, BuildA, BuildB, perkOrder, rotationOrder, showSecondBuild, collapsedMask]` (no creature mix)
 * - Build: `[Stats, Weapon, Perks, Rotation, Targets]` (v1 has no Targets)
 * - Stats: `[presenceBitmask, ...nonNullValuesInStatsKeyOrder]`
 * - Weapon: `id | [id, ammoId] | [id, ammoId, shieldId]`
 * - Perks: `[[id, value], ...]`; Rotation: `[[id, creaturesHit, ratio], ...]`;
 *   Targets: `[[creatureId, ratio], ...]` or `[[creatureId, ratio, charmId, charmTier], ...]`
 *
 * Differences from the original, on purpose:
 * - decoding validates the payload and throws `ShareLinkError` (pt-BR) instead of returning null;
 * - builds are exposed as API `DamageRequest`s (null stats and empty `stanceIds` dropped);
 * - extra trailing values of rotation rows (seen in old guide links) are kept so re-encoding is byte-exact.
 */

import LZString from 'lz-string';
import { z } from 'zod';
import { AUTO_ATTACK_SPELL_ID, TIBIATOOLS_CALCULATOR_URL } from '../constants/app.constants.js';
import type {
  DamageCreatureTargetRequest,
  DamagePerkRequest,
  DamageRequest,
  DamageRotationEntryRequest,
  DamageStatsRequest,
  DamageWeaponRequest,
} from '../models/damage-api.models.js';
import type { MetaSpell, VocationId } from '../models/meta.models.js';

/** Format versions of the share link `s` value. */
export enum ShareLinkVersion {
  V1 = 1,
  V2 = 2,
}

/** Query parameter that carries the packed calculator state. */
export const SHARE_LINK_QUERY_PARAMETER = 's';

/** Weapon id of "Fists", the calculator's default weapon. */
export const DEFAULT_WEAPON_ID = 1;

/** Default of `rotation[].targets`, `rotation[].ratio` and `targets[].ratio` in the calculator and the API. */
const DEFAULT_ROTATION_VALUE = 1;

/** Error with a pt-BR message, thrown when a share link cannot be decoded or a build cannot be encoded. */
export class ShareLinkError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ShareLinkError';
  }
}

/** Which calculator sections are collapsed (UI state kept only for exact re-encoding). */
export interface ShareLinkCollapsedSections {
  readonly basicStats: boolean;
  readonly advancedStats: boolean;
  readonly weapon: boolean;
  readonly perks: boolean;
  readonly rotation: boolean;
  readonly targets: boolean;
}

/** A JSON primitive found after the third value of a rotation row. */
export type ShareLinkJsonPrimitive = number | string | boolean | null;

/**
 * Trailing values of one rotation row beyond `[id, creaturesHit, ratio]`.
 * Old links carry a 4th value the current calculator ignores; it is kept only to re-encode exactly.
 */
export interface LegacyRotationFields {
  readonly rowIndex: number;
  readonly spellId: number;
  readonly values: readonly ShareLinkJsonPrimitive[];
}

/** Display order and UI state of the calculator; does not change any damage number. */
export interface ShareLinkLayout {
  /** Perk ids in display order (union of both builds). */
  readonly perkOrder: readonly number[];
  /** Rotation keys in display order: a spell id, or the stage-1 id for staged spell groups. */
  readonly rotationOrder: readonly number[];
  /** Creature ids in display order (union of both builds). */
  readonly targetOrder: readonly number[];
  readonly collapsed: ShareLinkCollapsedSections;
  readonly legacyRotationFieldsA: readonly LegacyRotationFields[];
  readonly legacyRotationFieldsB: readonly LegacyRotationFields[];
}

/** Calculator state read from a share link, with both builds as API requests. */
export interface DecodedShareLink {
  /** Format version of the decoded state; v1 links are upgraded, so this is always 2. */
  readonly version: number;
  /** Format version found in the link (1 or 2). */
  readonly sourceVersion: ShareLinkVersion;
  readonly buildA: DamageRequest;
  readonly buildB: DamageRequest;
  readonly showSecondBuild: boolean;
  /** Empty string when the link has no name. */
  readonly buildName: string;
  /** True when the visible builds are the calculator's default (knight level 8, fists, nothing else). */
  readonly isDefaultEmptyState: boolean;
  readonly layout: ShareLinkLayout;
}

/** Input of `encodeShareLink`; a `DecodedShareLink` is accepted as is. */
export interface EncodeShareLinkParams {
  readonly buildA: DamageRequest;
  /** Defaults to a copy of build A, so "Compare builds" starts from the same build. */
  readonly buildB?: DamageRequest;
  readonly buildName?: string;
  /** Defaults to true when `buildB` is given. */
  readonly showSecondBuild?: boolean;
  /** Missing parts are derived from the builds, like the calculator does. */
  readonly layout?: Partial<ShareLinkLayout>;
  /** Spell metadata used to derive `rotationOrder` (groups staged spells under one key). */
  readonly spells?: readonly MetaSpell[];
}

type StatKey = keyof DamageStatsRequest;
type ImbuementElement = NonNullable<DamageStatsRequest['imbuementElement']>;
type NumericStatKey = Exclude<StatKey, 'vocation' | 'imbuementElement' | 'imbuementValue' | 'stanceIds'>;
type MutableStats = { -readonly [K in StatKey]?: DamageStatsRequest[K] };

/** Stats field order; MUST remain stable (bit `i` of the mask is `STATS_KEYS[i]`). */
const STATS_KEYS: readonly StatKey[] = [
  'vocation',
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
  'imbuementElement',
  'imbuementValue',
  'hitPoints',
  'manaPoints',
  'stanceIds',
];

const VOCATIONS_BY_INDEX: readonly VocationId[] = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'];
const IMBUEMENT_ELEMENTS_BY_INDEX: readonly ImbuementElement[] = ['death', 'earth', 'energy', 'fire', 'ice'];
/** Imbuement value by tier (tier 1–3 is what the link stores). */
const IMBUEMENT_VALUES_BY_TIER: Readonly<Record<number, number>> = { 1: 0.1, 2: 0.25, 3: 0.5 };
const IMBUEMENT_TIERS_BY_VALUE: ReadonlyMap<number, number> = new Map([
  [0.1, 1],
  [0.25, 2],
  [0.5, 3],
]);

enum CollapsedBit {
  BasicStats = 1,
  AdvancedStats = 2,
  Weapon = 4,
  Perks = 8,
  Rotation = 16,
  Targets = 32,
}

const DEFAULT_COLLAPSED: ShareLinkCollapsedSections = {
  basicStats: false,
  advancedStats: true,
  weapon: false,
  perks: false,
  rotation: false,
  targets: false,
};

/** The calculator's default build (`defaultBuild()` in build-state.ts) as an API request. */
export const DEFAULT_BUILD_REQUEST: DamageRequest = {
  stats: { vocation: 'knight', level: 8, bonus: 0, skill: 10, magicLevel: 0, critChance: 10, critDamage: 50 },
  weapon: { id: DEFAULT_WEAPON_ID },
  perks: [],
  rotation: [],
  targets: [],
};

const LZ_URI_ALPHABET_PATTERN = /^[A-Za-z0-9+\-$]+$/;
const SHARE_PARAMETER_PATTERN = /[?&]s=([^&#]*)/;
const URL_HINT_PATTERN = /:\/\/|tibiatools|\?/i;
const WHITESPACE_EXCEPT_SPACE_PATTERN = /[\t\r\n\f\v]/g;

const compactStatValueSchema = z.union([z.number(), z.array(z.number())]);
const compactStatsSchema = z.tuple([z.number().int().nonnegative()], compactStatValueSchema);
const compactWeaponSchema = z.union([
  z.number(),
  z.tuple([z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number()]),
]);
const compactPerkSchema = z.tuple([z.number(), z.number()]);
const jsonPrimitiveSchema = z.union([z.number(), z.string(), z.boolean(), z.null()]);
const compactRotationSchema = z.tuple([z.number(), z.number(), z.number()], jsonPrimitiveSchema);
const compactTargetSchema = z.union([
  z.tuple([z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number(), z.number()]),
]);
const idListSchema = z.array(z.number());
const compactBuildV1Schema = z.tuple(
  [compactStatsSchema, compactWeaponSchema, z.array(compactPerkSchema), z.array(compactRotationSchema)],
  z.unknown(),
);
const compactBuildV2Schema = z.tuple(
  [compactStatsSchema, compactWeaponSchema, z.array(compactPerkSchema), z.array(compactRotationSchema)],
  z.array(compactTargetSchema),
);
const compactStateV1Schema = z.tuple(
  [z.literal(ShareLinkVersion.V1), compactBuildV1Schema, compactBuildV1Schema, idListSchema, idListSchema, z.number(), z.number()],
  z.unknown(),
);
const compactStateV2Schema = z.tuple(
  [
    z.literal(ShareLinkVersion.V2),
    compactBuildV2Schema,
    compactBuildV2Schema,
    idListSchema,
    idListSchema,
    idListSchema,
    z.number(),
    z.number(),
  ],
  z.string(),
);

type CompactStatValue = z.infer<typeof compactStatValueSchema>;
type CompactStats = z.infer<typeof compactStatsSchema>;
type CompactWeapon = z.infer<typeof compactWeaponSchema>;
type CompactPerk = z.infer<typeof compactPerkSchema>;
type CompactRotation = z.infer<typeof compactRotationSchema>;
type CompactTarget = z.infer<typeof compactTargetSchema>;

interface ExpandBuildParams {
  readonly stats: CompactStats;
  readonly weapon: CompactWeapon;
  readonly perks: readonly CompactPerk[];
  readonly rotation: readonly CompactRotation[];
  readonly targets: readonly CompactTarget[];
}

interface ExpandedBuild {
  readonly request: DamageRequest;
  readonly legacyRotationFields: readonly LegacyRotationFields[];
}

const ERROR_EMPTY_INPUT = 'O link está vazio. Envie o link completo da calculadora do TibiaTools (botão "Share").';
const ERROR_MISSING_PARAMETER =
  'Esse link não tem o parâmetro "s" da calculadora do TibiaTools. Copie o link pelo botão "Share" da calculadora.';
const ERROR_INVALID_CHARACTERS =
  'O link do TibiaTools tem caracteres inválidos; provavelmente foi cortado ou alterado ao ser copiado.';
const ERROR_CORRUPTED = 'Não consegui ler o link do TibiaTools: ele está incompleto ou corrompido. Copie o link de novo.';
const ERROR_UNKNOWN_FORMAT = 'O link do TibiaTools está num formato que não reconheço (versão ou estrutura inesperada).';

/** Error for an invalid stat value found while decoding. */
function invalidStatError(key: StatKey): ShareLinkError {
  return new ShareLinkError(`O link do TibiaTools tem um valor inválido no campo "${key}".`);
}

function bitmaskToCollapsed(mask: number): ShareLinkCollapsedSections {
  return {
    basicStats: (mask & CollapsedBit.BasicStats) !== 0,
    advancedStats: (mask & CollapsedBit.AdvancedStats) !== 0,
    weapon: (mask & CollapsedBit.Weapon) !== 0,
    perks: (mask & CollapsedBit.Perks) !== 0,
    rotation: (mask & CollapsedBit.Rotation) !== 0,
    targets: (mask & CollapsedBit.Targets) !== 0,
  };
}

function collapsedToBitmask(collapsed: ShareLinkCollapsedSections): number {
  return (
    (collapsed.basicStats ? CollapsedBit.BasicStats : 0) |
    (collapsed.advancedStats ? CollapsedBit.AdvancedStats : 0) |
    (collapsed.weapon ? CollapsedBit.Weapon : 0) |
    (collapsed.perks ? CollapsedBit.Perks : 0) |
    (collapsed.rotation ? CollapsedBit.Rotation : 0) |
    (collapsed.targets ? CollapsedBit.Targets : 0)
  );
}

function readIndexedValue<TValue>(params: {
  readonly key: StatKey;
  readonly value: CompactStatValue;
  readonly values: readonly TValue[];
}): TValue {
  const item = typeof params.value === 'number' ? params.values[params.value] : undefined;
  if (item === undefined) {
    throw invalidStatError(params.key);
  }
  return item;
}

function readImbuementValue(value: CompactStatValue): number {
  const imbuementValue = typeof value === 'number' ? IMBUEMENT_VALUES_BY_TIER[value] : undefined;
  if (imbuementValue === undefined) {
    throw invalidStatError('imbuementValue');
  }
  return imbuementValue;
}

function assignStat(params: { readonly stats: MutableStats; readonly key: StatKey; readonly value: CompactStatValue }): void {
  const { stats, key, value } = params;
  if (key === 'vocation') {
    stats.vocation = readIndexedValue({ key, value, values: VOCATIONS_BY_INDEX });
    return;
  }
  if (key === 'imbuementElement') {
    stats.imbuementElement = readIndexedValue({ key, value, values: IMBUEMENT_ELEMENTS_BY_INDEX });
    return;
  }
  if (key === 'imbuementValue') {
    stats.imbuementValue = readImbuementValue(value);
    return;
  }
  if (key === 'stanceIds') {
    if (typeof value === 'number') {
      throw invalidStatError(key);
    }
    // Empty stance lists are dropped, like null stats, so the request matches what the API receives.
    if (value.length > 0) {
      stats.stanceIds = value;
    }
    return;
  }
  if (typeof value !== 'number') {
    throw invalidStatError(key);
  }
  stats[key] = value;
}

function expandStats(compact: CompactStats): DamageStatsRequest {
  const [mask, ...values] = compact;
  const stats: MutableStats = {};
  let valueIndex = 0;
  STATS_KEYS.forEach((key, bit) => {
    if ((mask & (1 << bit)) === 0) {
      return;
    }
    const value = values[valueIndex];
    valueIndex += 1;
    if (value === undefined) {
      throw new ShareLinkError(ERROR_CORRUPTED);
    }
    assignStat({ stats, key, value });
  });

  const { vocation } = stats;
  if (vocation === undefined) {
    throw new ShareLinkError('O link do TibiaTools não informa a vocação da build.');
  }
  return { ...stats, vocation };
}

function expandWeapon(compact: CompactWeapon): DamageWeaponRequest {
  if (typeof compact === 'number') {
    return { id: compact };
  }
  const [id, ammoId, shieldId] = compact;
  // 0 means "none" in the 3-tuple form (an ammo slot is needed to reach the shield slot).
  return {
    id,
    ...(ammoId ? { ammoId } : {}),
    ...(shieldId ? { shieldId } : {}),
  };
}

function expandPerks(compact: readonly CompactPerk[]): DamagePerkRequest[] {
  return compact.map(([id, value]) => ({ id, value }));
}

function expandRotation(compact: readonly CompactRotation[]): DamageRotationEntryRequest[] {
  return compact.map(([id, targets, ratio]) => ({ id, targets, ratio }));
}

function readLegacyRotationFields(compact: readonly CompactRotation[]): LegacyRotationFields[] {
  return compact.flatMap(([spellId, , , ...values], rowIndex) => (values.length > 0 ? [{ rowIndex, spellId, values }] : []));
}

function expandTargets(compact: readonly CompactTarget[]): DamageCreatureTargetRequest[] {
  return compact.map((target) =>
    target.length === 4
      ? { id: target[0], ratio: target[1], charmId: target[2], charmTier: target[3] }
      : { id: target[0], ratio: target[1] },
  );
}

function expandBuild(params: ExpandBuildParams): ExpandedBuild {
  return {
    request: {
      stats: expandStats(params.stats),
      weapon: expandWeapon(params.weapon),
      perks: expandPerks(params.perks),
      rotation: expandRotation(params.rotation),
      targets: expandTargets(params.targets),
    },
    legacyRotationFields: readLegacyRotationFields(params.rotation),
  };
}

function compactStats(stats: DamageStatsRequest): (number | readonly number[])[] {
  let mask = 0;
  const values: (number | readonly number[])[] = [];
  STATS_KEYS.forEach((key, bit) => {
    const value = compactStatValue({ stats, key });
    if (value === null) {
      return;
    }
    mask |= 1 << bit;
    values.push(value);
  });
  return [mask, ...values];
}

function compactStatValue(params: { readonly stats: DamageStatsRequest; readonly key: StatKey }): number | readonly number[] | null {
  const { stats, key } = params;
  if (key === 'vocation') {
    return VOCATIONS_BY_INDEX.indexOf(stats.vocation);
  }
  if (key === 'imbuementElement') {
    return stats.imbuementElement === undefined ? null : IMBUEMENT_ELEMENTS_BY_INDEX.indexOf(stats.imbuementElement);
  }
  if (key === 'imbuementValue') {
    return stats.imbuementValue === undefined ? null : imbuementTierOf(stats.imbuementValue);
  }
  if (key === 'stanceIds') {
    return stats.stanceIds !== undefined && stats.stanceIds.length > 0 ? stats.stanceIds : null;
  }
  return readNumericStat({ stats, key });
}

function readNumericStat(params: { readonly stats: DamageStatsRequest; readonly key: NumericStatKey }): number | null {
  return params.stats[params.key] ?? null;
}

function imbuementTierOf(value: number): number {
  const tier = IMBUEMENT_TIERS_BY_VALUE.get(value);
  if (tier === undefined) {
    throw new ShareLinkError(
      `Valor de imbuement inválido (${value}). Use 0.1, 0.25 ou 0.5 (tiers 1, 2 e 3); o link do TibiaTools só guarda o tier.`,
    );
  }
  return tier;
}

function compactWeapon(weapon: DamageWeaponRequest): number | number[] {
  // shieldId needs the 3-tuple form; ammoId fits the legacy 2-tuple.
  if (weapon.shieldId) {
    return [weapon.id, weapon.ammoId ?? 0, weapon.shieldId];
  }
  if (weapon.ammoId) {
    return [weapon.id, weapon.ammoId];
  }
  return weapon.id;
}

function compactRotation(params: {
  readonly rotation: readonly DamageRotationEntryRequest[];
  readonly legacyFields: readonly LegacyRotationFields[];
}): ShareLinkJsonPrimitive[][] {
  return params.rotation.map((entry, rowIndex) => {
    const legacy = params.legacyFields.find((fields) => fields.rowIndex === rowIndex && fields.spellId === entry.id);
    return [
      entry.id,
      entry.targets ?? DEFAULT_ROTATION_VALUE,
      entry.ratio ?? DEFAULT_ROTATION_VALUE,
      ...(legacy?.values ?? []),
    ];
  });
}

function compactTargets(targets: readonly DamageCreatureTargetRequest[]): number[][] {
  return targets.map((target) => {
    const ratio = target.ratio ?? DEFAULT_ROTATION_VALUE;
    return target.charmId != null && target.charmTier != null
      ? [target.id, ratio, target.charmId, target.charmTier]
      : [target.id, ratio];
  });
}

function compactBuild(params: {
  readonly build: DamageRequest;
  readonly legacyFields: readonly LegacyRotationFields[];
}): unknown[] {
  const { build } = params;
  return [
    compactStats(build.stats),
    compactWeapon(build.weapon ?? { id: DEFAULT_WEAPON_ID }),
    (build.perks ?? []).map((perk) => [perk.id, perk.value]),
    compactRotation({ rotation: build.rotation ?? [], legacyFields: params.legacyFields }),
    compactTargets(build.targets ?? []),
  ];
}

const DEFAULT_BUILD_FINGERPRINT = JSON.stringify(compactBuild({ build: DEFAULT_BUILD_REQUEST, legacyFields: [] }));

/** True when the build is the calculator's default (knight level 8, fists, no perks/rotation/creatures). */
export function isDefaultBuildRequest(build: DamageRequest): boolean {
  return JSON.stringify(compactBuild({ build, legacyFields: [] })) === DEFAULT_BUILD_FINGERPRINT;
}

function isDefaultState(params: {
  readonly buildA: DamageRequest;
  readonly buildB: DamageRequest;
  readonly showSecondBuild: boolean;
}): boolean {
  if (!isDefaultBuildRequest(params.buildA)) {
    return false;
  }
  return !params.showSecondBuild || isDefaultBuildRequest(params.buildB);
}

function uniqueInOrder(ids: readonly number[]): number[] {
  return [...new Set(ids)];
}

/** Perk display order the calculator derives: unique perk ids of build A, then of build B. */
export function derivePerkOrder(builds: readonly DamageRequest[]): number[] {
  return uniqueInOrder(builds.flatMap((build) => (build.perks ?? []).map((perk) => perk.id)));
}

/** Creature display order the calculator derives: unique creature ids of build A, then of build B. */
export function deriveTargetOrder(builds: readonly DamageRequest[]): number[] {
  return uniqueInOrder(builds.flatMap((build) => (build.targets ?? []).map((target) => target.id)));
}

function buildRotationKeyResolver(spells: readonly MetaSpell[] | undefined): (spellId: number) => number | null {
  if (!spells) {
    return (spellId) => spellId;
  }

  const spellsById = new Map(spells.map((spell) => [spell.id, spell]));
  const groupKeyByScope = new Map<string, { readonly id: number; readonly stage: number }>();
  for (const spell of spells) {
    if (spell.stage == null) {
      continue;
    }
    const current = groupKeyByScope.get(spell.scope);
    if (!current || spell.stage < current.stage) {
      groupKeyByScope.set(spell.scope, { id: spell.id, stage: spell.stage });
    }
  }

  return (spellId) => {
    const spell = spellsById.get(spellId);
    if (!spell) {
      return null;
    }
    const groupKey = groupKeyByScope.get(spell.scope);
    if (groupKey) {
      return groupKey.id;
    }
    return spell.isExtra ? null : spell.id;
  };
}

/**
 * Rotation display order the calculator derives: one key per spell (staged spell groups use their
 * stage-1 spell id, extra parts are skipped), auto-attack first. Without `spells`, every id is a key.
 */
export function deriveRotationOrder(params: {
  readonly builds: readonly DamageRequest[];
  readonly spells?: readonly MetaSpell[];
}): number[] {
  const resolveKey = buildRotationKeyResolver(params.spells);
  const keys = params.builds.flatMap((build) => (build.rotation ?? []).map((entry) => resolveKey(entry.id)));
  const order = uniqueInOrder(keys.filter((key): key is number => key !== null));
  if (!order.includes(AUTO_ATTACK_SPELL_ID)) {
    return order;
  }
  return [AUTO_ATTACK_SPELL_ID, ...order.filter((key) => key !== AUTO_ATTACK_SPELL_ID)];
}

/** Builds the packed `s` value of a share link (no URL around it). */
export function encodeShareLinkValue(params: EncodeShareLinkParams): string {
  const buildA = params.buildA;
  const buildB = params.buildB ?? params.buildA;
  const builds = [buildA, buildB];
  const layout = params.layout ?? {};
  const compact: unknown[] = [
    ShareLinkVersion.V2,
    compactBuild({ build: buildA, legacyFields: layout.legacyRotationFieldsA ?? [] }),
    compactBuild({ build: buildB, legacyFields: layout.legacyRotationFieldsB ?? [] }),
    layout.perkOrder ?? derivePerkOrder(builds),
    layout.rotationOrder ?? deriveRotationOrder({ builds, spells: params.spells }),
    layout.targetOrder ?? deriveTargetOrder(builds),
    +(params.showSecondBuild ?? params.buildB !== undefined),
    collapsedToBitmask(layout.collapsed ?? DEFAULT_COLLAPSED),
  ];
  if (params.buildName) {
    compact.push(params.buildName);
  }
  return LZString.compressToEncodedURIComponent(JSON.stringify(compact));
}

/** Builds the full calculator URL (`https://tibiatools.io/tools/calculator?s=...`) for the builds. */
export function encodeShareLink(params: EncodeShareLinkParams): string {
  const url = new URL(TIBIATOOLS_CALCULATOR_URL);
  url.searchParams.set(SHARE_LINK_QUERY_PARAMETER, encodeShareLinkValue(params));
  return url.toString();
}

function decodePercentEscapes(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ShareLinkError(ERROR_INVALID_CHARACTERS);
  }
}

/** Extracts the packed `s` value from a full URL or a raw value, undoing common copy/paste damage. */
function extractPackedValue(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '') {
    throw new ShareLinkError(ERROR_EMPTY_INPUT);
  }

  const parameterMatch = SHARE_PARAMETER_PATTERN.exec(trimmed);
  if (!parameterMatch && URL_HINT_PATTERN.test(trimmed)) {
    throw new ShareLinkError(ERROR_MISSING_PARAMETER);
  }

  const rawValue = parameterMatch?.[1] ?? trimmed;
  // Line breaks come from wrapped chat messages; a space is a "+" that a form decoder turned into a space.
  const value = decodePercentEscapes(rawValue.replace(WHITESPACE_EXCEPT_SPACE_PATTERN, '')).replace(/ /g, '+');
  if (!LZ_URI_ALPHABET_PATTERN.test(value)) {
    throw new ShareLinkError(ERROR_INVALID_CHARACTERS);
  }
  return value;
}

function parsePackedJson(packed: string): unknown {
  let json: string | null;
  try {
    json = LZString.decompressFromEncodedURIComponent(packed);
  } catch {
    throw new ShareLinkError(ERROR_CORRUPTED);
  }
  if (!json) {
    throw new ShareLinkError(ERROR_CORRUPTED);
  }

  try {
    const parsed: unknown = JSON.parse(json);
    return parsed;
  } catch {
    throw new ShareLinkError(ERROR_CORRUPTED);
  }
}

function buildDecodedLink(params: {
  readonly sourceVersion: ShareLinkVersion;
  readonly a: ExpandedBuild;
  readonly b: ExpandedBuild;
  readonly perkOrder: readonly number[];
  readonly rotationOrder: readonly number[];
  readonly targetOrder: readonly number[];
  readonly showSecondBuild: number;
  readonly collapsedMask: number;
  readonly buildName: string;
}): DecodedShareLink {
  const showSecondBuild = params.showSecondBuild !== 0;
  const buildA = params.a.request;
  const buildB = params.b.request;
  return {
    version: ShareLinkVersion.V2,
    sourceVersion: params.sourceVersion,
    buildA,
    buildB,
    showSecondBuild,
    buildName: params.buildName,
    isDefaultEmptyState: isDefaultState({ buildA, buildB, showSecondBuild }),
    layout: {
      perkOrder: params.perkOrder,
      rotationOrder: params.rotationOrder,
      targetOrder: params.targetOrder,
      collapsed: bitmaskToCollapsed(params.collapsedMask),
      legacyRotationFieldsA: params.a.legacyRotationFields,
      legacyRotationFieldsB: params.b.legacyRotationFields,
    },
  };
}

function decodeV1(compact: unknown): DecodedShareLink {
  const parsed = compactStateV1Schema.safeParse(compact);
  if (!parsed.success) {
    throw new ShareLinkError(ERROR_UNKNOWN_FORMAT);
  }
  const [, a, b, perkOrder, rotationOrder, showSecondBuild, collapsedMask] = parsed.data;
  const expand = ([stats, weapon, perks, rotation]: typeof a): ExpandedBuild =>
    expandBuild({ stats, weapon, perks, rotation, targets: [] });

  return buildDecodedLink({
    sourceVersion: ShareLinkVersion.V1,
    a: expand(a),
    b: expand(b),
    perkOrder,
    rotationOrder,
    targetOrder: [],
    showSecondBuild,
    collapsedMask,
    buildName: '',
  });
}

function decodeV2(compact: unknown): DecodedShareLink {
  const parsed = compactStateV2Schema.safeParse(compact);
  if (!parsed.success) {
    throw new ShareLinkError(ERROR_UNKNOWN_FORMAT);
  }
  const [, a, b, perkOrder, rotationOrder, targetOrder, showSecondBuild, collapsedMask, buildName] = parsed.data;
  const expand = ([stats, weapon, perks, rotation, targets]: typeof a): ExpandedBuild =>
    expandBuild({ stats, weapon, perks, rotation, targets: targets ?? [] });

  return buildDecodedLink({
    sourceVersion: ShareLinkVersion.V2,
    a: expand(a),
    b: expand(b),
    perkOrder,
    rotationOrder,
    targetOrder,
    showSecondBuild,
    collapsedMask,
    buildName: buildName ?? '',
  });
}

/**
 * Decodes a TibiaTools calculator share link.
 *
 * Accepts the full URL (with or without `https://`) or the raw `s` value; repairs `%2B` and
 * spaces that should be `+`. v1 links are upgraded to v2. Throws `ShareLinkError` (pt-BR) when invalid.
 */
export function decodeShareLink(input: string): DecodedShareLink {
  const compact = parsePackedJson(extractPackedValue(input));
  const version = Array.isArray(compact) ? compact[0] : undefined;
  if (version === ShareLinkVersion.V1) {
    return decodeV1(compact);
  }
  if (version === ShareLinkVersion.V2) {
    return decodeV2(compact);
  }
  throw new ShareLinkError(ERROR_UNKNOWN_FORMAT);
}
