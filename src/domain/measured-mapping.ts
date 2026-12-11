/**
 * Turns measured rows (Classificador "hits méd" or values the player typed) into
 * creatures-hit values per TibiaTools rotation part, applying the corrections D1–D10 of
 * PLANO §12.3 and the sample-size rule of §12.4.
 */

import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import { BUNDLE_SPLIT_RULES } from '../constants/bundle-split.constants.js';
import type { RotationInput } from '../models/build-input.models.js';
import { Confidence, CreaturesHitSource, type HuntType } from '../models/creatures-hit.models.js';
import { MetaResourceName, type MetaCatalog, type MetaSpell, type VocationId } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import {
  MeasuredRowKind,
  MeasuredTierKind,
  type BundleStage,
  type MeasuredRow,
  type MeasuredTier,
} from '../parsers/classificador-table.parser.js';
import { loadIncantations, loadResolverAliases, normalizeName } from './name-resolver.js';

/** How a creatures-hit value was obtained from the measurement. */
export enum MeasuredDerivation {
  /** From a sub-line (one bundle part). */
  Tier = 'tier',
  /** From the row itself (single-part spell, or bundle without sub-lines). */
  Row = 'row',
  /** Death Echo collapsed to the single TibiaTools line (D1). */
  DeathEcho = 'deathEcho(P+0.5E)/1.5',
}

/** Questions the assistant must ask the player before trusting the result. */
export enum MeasuredQuestionCode {
  ExecMultUnknown = 'EXEC_MULT_UNKNOWN',
  BeamStageUnknown = 'BEAM_STAGE_UNKNOWN',
  GrenadeStageUnknown = 'GRENADE_STAGE_UNKNOWN',
  BundleNoSublines = 'BUNDLE_NO_SUBLINES',
  /** Burst or Spiritual Outburst stage not shown in the table. */
  BundleStageUnknown = 'BUNDLE_STAGE_UNKNOWN',
  HuntTypeUnknown = 'HUNT_TYPE_UNKNOWN',
}

export interface MeasuredQuestion {
  readonly code: MeasuredQuestionCode;
  /** Question in pt-BR, ready to ask the player. */
  readonly text: string;
  readonly spellId?: number;
}

/** Wheel choices the player confirmed; they win over what the table inferred (D7). */
export interface MeasuredAssumptions {
  /** Executioner's Throw red-HP multiplier "A": 2, 2.25 or 2.5. */
  readonly execThrowMultiplier?: number;
  readonly beamMasteryStage?: BundleStage;
  readonly grenadeStage?: BundleStage;
}

/** One rotation part with its measured creatures hit. */
export interface MeasuredRotationEntry {
  /** TibiaTools id of this part; null when it depends on a stage nobody confirmed. */
  readonly spellId: number | null;
  /** Selectable spell id to send in the rotation (bundle base). */
  readonly baseSpellId: number;
  readonly name: string;
  /** TibiaTools `targetsLabel` of the part ("No bonus", "Red HP", "Sides"…); absent for single-part rows. */
  readonly part?: string;
  readonly stage?: BundleStage;
  readonly creaturesHit: number;
  /** Rotation ratio = turns of the row (every bundle part gets the parent's turns). */
  readonly ratio: number;
  /** Casts behind the value (turns in which the spell hit something). */
  readonly turns: number;
  /** Share of turns the component was used (uptime); never folded into creatures hit (D10). */
  readonly uptimePct?: number;
  readonly confidence: Confidence;
  readonly derivation: MeasuredDerivation;
  readonly warnings: readonly ToolWarning[];
  readonly note?: string;
}

export interface MeasuredAutoAttack {
  readonly spellId: number;
  readonly creaturesHit: number;
  readonly turns: number;
  readonly uptimePct?: number;
  readonly confidence: Confidence;
}

/** A measured row that TibiaTools cannot calculate (spell it lacks, unknown label). */
export interface MeasuredUnmodeledRow {
  readonly label: string;
  readonly turns: number;
  readonly hitsMean: number;
  readonly reason: string;
}

export interface MeasuredMappingResult {
  readonly rotation: readonly MeasuredRotationEntry[];
  /** Ready-to-use rotation for the damage tools (`creaturesHitByPart` keyed by `targetsLabel`). */
  readonly suggestedRotation: readonly RotationInput[];
  readonly autoAttack?: MeasuredAutoAttack;
  readonly huntType?: HuntType;
  /** True when a grav san adjusted column was present; it is never used as creatures hit (D9). */
  readonly gravSanAdjusted: boolean;
  /** Share of session turns the Classificador could align (0–1), when known. */
  readonly coverage?: number;
  readonly unmodeled: readonly MeasuredUnmodeledRow[];
  readonly questions: readonly MeasuredQuestion[];
  /** Every warning code raised, once each (entries carry their own copies). */
  readonly warnings: readonly ToolWarning[];
}

export interface MapMeasuredRowsParams {
  readonly rows: readonly MeasuredRow[];
  readonly catalog: MetaCatalog;
  readonly vocation?: VocationId;
  readonly huntType?: HuntType;
  readonly assume?: MeasuredAssumptions;
  /** 0–1; required for `high` confidence (PLANO §12.4). */
  readonly coverage?: number;
  readonly hasGravSanAdjustedColumn?: boolean;
}

/** Casts needed for a standard error of ≤ 0.5 / ≤ 0.3 targets (upper end of PLANO §12.4). */
interface SampleSizeThresholds {
  readonly medium: number;
  readonly high: number;
}

enum SampleSizeGroup {
  /** Knight spells, waves, Executioner's Throw, Groundshaker, single-target spells. */
  Small = 'small',
  /** Hell's Core, beams and other large AoE. */
  LargeArea = 'large-area',
  /** Paladin AoE auto-attack, area runes, Divine Caldera/Grenade, bursts. */
  Dense = 'dense',
  /** Death Echo and Spiritual Outburst (stages summed). */
  MultiStage = 'multi-stage',
}

const SAMPLE_SIZE_THRESHOLDS: Readonly<Record<SampleSizeGroup, SampleSizeThresholds>> = {
  [SampleSizeGroup.Small]: { medium: 27, high: 70 },
  [SampleSizeGroup.LargeArea]: { medium: 30, high: 95 },
  [SampleSizeGroup.Dense]: { medium: 110, high: 300 },
  [SampleSizeGroup.MultiStage]: { medium: 130, high: 360 },
};

const SAMPLE_SIZE_GROUP_BY_SCOPE: Readonly<Record<string, SampleSizeGroup>> = {
  'fierce-berserk': SampleSizeGroup.Small,
  berserk: SampleSizeGroup.Small,
  groundshaker: SampleSizeGroup.Small,
  'front-sweep': SampleSizeGroup.Small,
  'exec-throw': SampleSizeGroup.Small,
  annihilation: SampleSizeGroup.Small,
  'brutal-strike': SampleSizeGroup.Small,
  'whirlwind-throw': SampleSizeGroup.Small,
  'shield-bash': SampleSizeGroup.Small,
  'shield-slam': SampleSizeGroup.Small,
  'great-fire-wave': SampleSizeGroup.Small,
  'energy-wave': SampleSizeGroup.Small,
  'fire-wave': SampleSizeGroup.Small,
  'terra-wave': SampleSizeGroup.Small,
  'ice-wave': SampleSizeGroup.Small,
  'strong-ice-wave': SampleSizeGroup.Small,
  'great-fireball': SampleSizeGroup.Dense,
  avalanche: SampleSizeGroup.Dense,
  thunderstorm: SampleSizeGroup.Dense,
  'stone-shower': SampleSizeGroup.Dense,
  explosion: SampleSizeGroup.Dense,
  'divine-caldera': SampleSizeGroup.Dense,
  'divine-grenade': SampleSizeGroup.Dense,
  'ice-burst': SampleSizeGroup.Dense,
  'terra-burst': SampleSizeGroup.Dense,
  'death-echo': SampleSizeGroup.MultiStage,
  'spiritual-outburst': SampleSizeGroup.MultiStage,
};

/** Spells not listed above (Hell's Core, beams, ultimates…) use the middle group. */
const DEFAULT_SAMPLE_SIZE_GROUP = SampleSizeGroup.LargeArea;
const MIN_HIGH_CONFIDENCE_COVERAGE = 0.95;
/** Above this a non-paladin auto-attack is clearly AoE (ammo), so it needs a paladin-sized sample. */
const SINGLE_TARGET_HITS_CEILING = 1.05;

/** Death Echo: TibiaTools has one line with `additionalDamageMultiplier` 1.5 (D1). */
const DEATH_ECHO_SCOPE = 'death-echo';
const DEATH_ECHO_ECHO_WEIGHT = 0.5;
const DEATH_ECHO_TOTAL_WEIGHT = 1.5;
const GRENADE_SCOPE = 'divine-grenade';
const GREAT_FIREBALL_SCOPE = 'great-fireball';
const CHAINED_PENANCE_SCOPE = 'chained-penance';
const DERIVED_VALUE_FACTOR = 100;
const LEVEL_TOLERANCE = 0.01;
const TRAILING_PARENTHETICAL_PATTERN = /\s*\([^)]*\)\s*$/;
const TRAILING_PARENTHETICAL_CONTENT_PATTERN = /\(([^)]*)\)\s*$/;
const RUNE_SUFFIX_PATTERN = / Rune$/;

const EXEC_MULTIPLIERS_BY_STAGE: readonly number[] = [2, 2.25, 2.5];
const BURST_MULTIPLIERS_BY_STAGE: readonly number[] = [1.2, 1.4, 1.6];
const BEAM_SIDE_FRACTIONS_BY_STAGE: readonly number[] = [0.25, 0.4, 0.7];
const STAGES: readonly BundleStage[] = [1, 2, 3];

/** TibiaTools `targetsLabel` of a bundle part. */
type BundlePart = 'No bonus' | 'Red HP' | 'Green HP' | 'Central' | 'Sides' | 'Primary' | 'Repeat';

/** Warning codes this module raises with its own message. */
type MappingWarningCode =
  | WarningCode.ExecOverkillRule
  | WarningCode.BeamMasteryCountingOpen
  | WarningCode.MultistageUnprovenHits
  | WarningCode.BundleNoSublines
  | WarningCode.ZeroHitCastsExcluded
  | WarningCode.UnmodeledMechanics;

const PART_NAMES_PT: Readonly<Record<BundlePart, string>> = {
  'No bonus': 'sem bônus',
  'Red HP': 'HP vermelho',
  'Green HP': 'HP verde',
  Central: 'central',
  Sides: 'laterais',
  Primary: 'primeira explosão',
  Repeat: 'segunda explosão',
};

const WARNING_MESSAGES: Readonly<Record<MappingWarningCode, string>> = {
  [WarningCode.ExecOverkillRule]:
    'O Classificador conta overkill como "com bônus" no Executioner\'s Throw; a parte HP vermelho pode estar superestimada.',
  [WarningCode.BeamMasteryCountingOpen]:
    'O TibiaTools aplica o Beam Mastery sobre a média de alvos centrais (mín(3, média)), o que pode superestimar um pouco o bônus; a forma de contar ainda está em aberto.',
  [WarningCode.MultistageUnprovenHits]:
    'Hits sem estágio provado contam como primeira explosão no Classificador (cerca de 6–9% dos hits): a primeira parte fica um pouco inflada e a segunda, reduzida.',
  [WarningCode.BundleNoSublines]:
    'A linha veio sem sub-linhas: não dá para saber quantos hits foram de cada parte do bundle.',
  [WarningCode.ZeroHitCastsExcluded]:
    'O Classificador só conta casts que acertaram alguma criatura (viés de até ~1,5%); a média é por cast que acertou algo.',
  [WarningCode.UnmodeledMechanics]:
    'A coluna "Hits médios ajustados (grav san)" é uma contagem equivalente em dano, não número de criaturas; ela foi ignorada e o bônus do grav san deve ser aplicado à parte.',
};

/** A bundle that the Classificador splits into two sub-lines (PLANO §12.3 mapping table). */
interface BundleFamily {
  readonly scopes: readonly string[];
  readonly baseTierKind: MeasuredTierKind;
  readonly basePart: BundlePart;
  readonly extraTierKind: MeasuredTierKind;
  readonly extraPart: BundlePart;
  readonly stageQuestionCode: MeasuredQuestionCode;
  readonly partWarnings: readonly MappingWarningCode[];
  readonly extraPartWarnings: readonly MappingWarningCode[];
  readonly resolveStage: (params: StageParams) => StageResolution;
}

interface StageParams {
  readonly extraTier: MeasuredTier | undefined;
  readonly assume: MeasuredAssumptions;
}

interface StageResolution {
  readonly stage?: BundleStage;
  readonly note?: string;
}

const BUNDLE_FAMILIES: readonly BundleFamily[] = [
  {
    scopes: ['exec-throw'],
    baseTierKind: MeasuredTierKind.Base,
    basePart: 'No bonus',
    extraTierKind: MeasuredTierKind.Bonus,
    extraPart: 'Red HP',
    stageQuestionCode: MeasuredQuestionCode.ExecMultUnknown,
    partWarnings: [],
    extraPartWarnings: [WarningCode.ExecOverkillRule],
    resolveStage: resolveExecStage,
  },
  {
    scopes: ['ice-burst', 'terra-burst'],
    baseTierKind: MeasuredTierKind.Base,
    basePart: 'No bonus',
    extraTierKind: MeasuredTierKind.Bonus,
    extraPart: 'Green HP',
    stageQuestionCode: MeasuredQuestionCode.BundleStageUnknown,
    partWarnings: [],
    extraPartWarnings: [],
    resolveStage: (params) => withStage(matchStage({ value: params.extraTier?.multiplier, levels: BURST_MULTIPLIERS_BY_STAGE })),
  },
  {
    scopes: ['great-energy-beam', 'great-death-beam', 'energy-beam'],
    baseTierKind: MeasuredTierKind.Central,
    basePart: 'Central',
    extraTierKind: MeasuredTierKind.Side,
    extraPart: 'Sides',
    stageQuestionCode: MeasuredQuestionCode.BeamStageUnknown,
    partWarnings: [WarningCode.BeamMasteryCountingOpen],
    extraPartWarnings: [],
    resolveStage: (params) =>
      withStage(
        params.assume.beamMasteryStage ?? matchStage({ value: params.extraTier?.multiplier, levels: BEAM_SIDE_FRACTIONS_BY_STAGE }),
      ),
  },
  {
    scopes: ['spiritual-outburst'],
    baseTierKind: MeasuredTierKind.Primary,
    basePart: 'Primary',
    extraTierKind: MeasuredTierKind.Echo,
    extraPart: 'Repeat',
    stageQuestionCode: MeasuredQuestionCode.BundleStageUnknown,
    partWarnings: [WarningCode.MultistageUnprovenHits],
    extraPartWarnings: [],
    resolveStage: (params) => withStage(params.extraTier?.stage),
  },
];

/** What one row contributes to the result. */
interface RowMapping {
  readonly entries: readonly MeasuredRotationEntry[];
  readonly suggestion?: RotationInput;
  readonly questions: readonly MeasuredQuestion[];
  readonly warnings: readonly ToolWarning[];
}

interface RowContext {
  readonly row: MeasuredRow;
  readonly spell: MetaSpell;
  readonly params: MapMeasuredRowsParams;
}

/**
 * Maps measured rows to TibiaTools rotation parts.
 *
 * - Death Echo uses `(P + 0.5·E) / 1.5`, never the parent row (D1, D1b).
 * - Bundles without sub-lines keep the row total and raise a question (D2).
 * - Executioner's Throw "A" comes from `assume` first, then the table (D6, D7).
 * - Beams raise `BEAM_MASTERY_COUNTING_OPEN` (D8); grav san adjusted values are never used (D9);
 *   uptime stays separate (D10).
 * - Labels are matched exactly (name, incantation, curated alias); anything else goes to `unmodeled`.
 */
export function mapMeasuredRows(params: MapMeasuredRowsParams): MeasuredMappingResult {
  const lookup = buildSpellLookup(params.catalog);
  const rotation: MeasuredRotationEntry[] = [];
  const suggestedRotation: RotationInput[] = [];
  const questions: MeasuredQuestion[] = [];
  const unmodeled: MeasuredUnmodeledRow[] = [];
  const warnings: ToolWarning[] = [];
  let autoAttack: MeasuredAutoAttack | undefined;

  for (const row of params.rows) {
    const spell = resolveRowSpell({ row, lookup });
    if (!spell) {
      unmodeled.push(buildUnmodeledRow(row));
      continue;
    }

    if (spell.id === AUTO_ATTACK_SPELL_ID) {
      autoAttack = buildAutoAttack({ row, params });
      continue;
    }

    const mapping = mapSpellRow({ row, spell, params });
    rotation.push(...mapping.entries);
    suggestedRotation.push(...(mapping.suggestion ? [asMeasured(mapping.suggestion)] : []));
    questions.push(...mapping.questions);
    warnings.push(...mapping.warnings);
  }

  if (!params.huntType) {
    questions.push({
      code: MeasuredQuestionCode.HuntTypeUnknown,
      text: 'Essa medição foi em hunt de área, de boss ou mista? Em boss as magias de área ficam perto de 1 alvo, então a medição só vale para hunts parecidas.',
    });
  }

  const globalWarnings = buildGlobalWarnings({ params, rotation, unmodeled });

  return {
    rotation,
    suggestedRotation,
    ...(autoAttack ? { autoAttack } : {}),
    ...(params.huntType ? { huntType: params.huntType } : {}),
    gravSanAdjusted: params.hasGravSanAdjustedColumn ?? false,
    ...(params.coverage === undefined ? {} : { coverage: params.coverage }),
    unmodeled,
    questions,
    warnings: dedupeWarnings([...globalWarnings, ...warnings, ...rotation.flatMap((entry) => entry.warnings)]),
  };
}

/** Marks a suggestion as measured, so `tibia_calculate_damage` keeps the origin and credits the Classificador. */
function asMeasured(suggestion: RotationInput): RotationInput {
  return { ...suggestion, creaturesHitFrom: CreaturesHitSource.Measured };
}

/** Exact-match table: selectable spell names (with/without "Rune" and "(…)"), incantations, aliases. */
function buildSpellLookup(catalog: MetaCatalog): ReadonlyMap<string, MetaSpell> {
  const selectable = catalog.spells.filter((spell) => spell.selectable && !spell.isExtra);
  const byId = new Map(selectable.map((spell) => [spell.id, spell]));
  const lookup = new Map<string, MetaSpell>();

  for (const [alias, id] of Object.entries(loadResolverAliases(MetaResourceName.Spells))) {
    const spell = byId.get(Number(id));
    if (spell) {
      lookup.set(normalizeName(alias), spell);
    }
  }

  for (const spell of selectable) {
    const withoutParenthetical = toBaseName(spell);
    for (const key of [spell.name, withoutParenthetical, withoutParenthetical.replace(RUNE_SUFFIX_PATTERN, '')]) {
      lookup.set(normalizeName(key), spell);
    }
  }

  return lookup;
}

function resolveRowSpell(params: {
  readonly row: MeasuredRow;
  readonly lookup: ReadonlyMap<string, MetaSpell>;
}): MetaSpell | undefined {
  const { row, lookup } = params;
  if (row.kind === MeasuredRowKind.AutoAttack) {
    return lookup.get(normalizeName('Auto-attack'));
  }

  // The Classificador writes labels as "Spiritual Outburst (exori gran mas nia)".
  const parenthetical = TRAILING_PARENTHETICAL_CONTENT_PATTERN.exec(row.label)?.[1];
  const incantations = [row.incantation, parenthetical].filter((value): value is string => value !== undefined);
  for (const incantation of incantations) {
    const incantationId = loadIncantations()[normalizeName(incantation)];
    const byIncantation = [...lookup.values()].find((spell) => spell.id === incantationId);
    if (byIncantation) {
      return byIncantation;
    }
  }

  return lookup.get(normalizeName(row.label)) ?? lookup.get(normalizeName(row.label.replace(TRAILING_PARENTHETICAL_PATTERN, '')));
}

function mapSpellRow(context: RowContext): RowMapping {
  if (context.spell.scope === DEATH_ECHO_SCOPE) {
    return mapDeathEcho(context);
  }

  const family = BUNDLE_FAMILIES.find((candidate) => candidate.scopes.includes(context.spell.scope));
  if (family) {
    return mapBundle({ context, family });
  }

  if (context.spell.scope === GRENADE_SCOPE) {
    return mapGrenade(context);
  }

  return mapSingle(context);
}

function mapSingle(context: RowContext): RowMapping {
  const { row, spell } = context;
  const note = buildSingleNote(spell.scope);
  const entry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: spell.id, name: spell.name }),
    creaturesHit: row.hitsMean,
    derivation: MeasuredDerivation.Row,
    warnings: [],
    ...(note ? { note } : {}),
  };

  return {
    entries: [entry],
    suggestion: { spell: spell.id, creaturesHit: row.hitsMean, ratio: row.turns },
    questions: [],
    warnings: [],
  };
}

function buildSingleNote(scope: string): string | undefined {
  if (scope === GREAT_FIREBALL_SCOPE) {
    return 'O Classificador rotula a runa Fireball como Great Fireball; se você usou Fireball, troque para o id 79.';
  }

  if (scope === CHAINED_PENANCE_SCOPE) {
    return 'Chained Penance não é linear: cada salto foi contado como um alvo (não confirmado).';
  }

  return undefined;
}

function mapGrenade(context: RowContext): RowMapping {
  const { row, spell, params } = context;
  const stage = params.assume?.grenadeStage;
  const stageSpell = stage === undefined ? undefined : findStageSpell({ catalog: params.catalog, scope: spell.scope, stage });
  const entry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: stageSpell?.id ?? null, name: stageSpell?.name ?? toBaseName(spell) }),
    ...(stage === undefined ? {} : { stage }),
    creaturesHit: row.hitsMean,
    derivation: MeasuredDerivation.Row,
    warnings: [],
  };
  const questions: MeasuredQuestion[] =
    stage === undefined
      ? [
          {
            code: MeasuredQuestionCode.GrenadeStageUnknown,
            text: 'Qual é o estágio da Divine Grenade no seu Wheel (1, 2 ou 3)? O Classificador não mostra esse estágio.',
            spellId: spell.id,
          },
        ]
      : [];

  return {
    entries: [entry],
    suggestion: { spell: spell.id, ...(stage === undefined ? {} : { stage }), creaturesHit: row.hitsMean, ratio: row.turns },
    questions,
    warnings: [],
  };
}

function mapDeathEcho(context: RowContext): RowMapping {
  const { row, spell } = context;
  const primary = row.tiers.find((tier) => tier.kind === MeasuredTierKind.Primary);
  const echo = row.tiers.find((tier) => tier.kind === MeasuredTierKind.Echo);
  if (!primary || !echo) {
    return {
      entries: [],
      questions: [
        {
          code: MeasuredQuestionCode.BundleNoSublines,
          text: 'A linha Death Echo veio sem as sub-linhas "primeira explosão" e "segunda explosão". O total da linha soma os dois estágios e não pode ser usado. Cole a tabela com as sub-linhas ou informe as duas médias.',
          spellId: spell.id,
        },
      ],
      warnings: [buildWarning(WarningCode.BundleNoSublines)],
    };
  }

  const creaturesHit = roundDerived((primary.hitsMean + DEATH_ECHO_ECHO_WEIGHT * echo.hitsMean) / DEATH_ECHO_TOTAL_WEIGHT);
  const entry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: spell.id, name: spell.name }),
    creaturesHit,
    derivation: MeasuredDerivation.DeathEcho,
    warnings: [buildWarning(WarningCode.MultistageUnprovenHits)],
    note: `Primeira explosão ${primary.hitsMean} e eco ${echo.hitsMean} viraram uma linha só: (P + 0,5·E) / 1,5. A linha-pai (soma dos dois) não é usada.`,
  };

  return {
    entries: [entry],
    suggestion: { spell: spell.id, creaturesHit, ratio: row.turns },
    questions: [],
    warnings: [],
  };
}

function mapBundle(params: { readonly context: RowContext; readonly family: BundleFamily }): RowMapping {
  const { context, family } = params;
  const { row, spell } = context;
  const baseTier = row.tiers.find((tier) => tier.kind === family.baseTierKind);
  const extraTier = row.tiers.find((tier) => tier.kind === family.extraTierKind);
  const resolution = family.resolveStage({ extraTier, assume: context.params.assume ?? {} });
  const stage = resolution.stage;
  const stageQuestions = stage === undefined ? [buildStageQuestion({ family, spell })] : [];
  const stageFields = stage === undefined ? {} : { stage };

  if (!baseTier || !extraTier) {
    return mapBundleWithoutSublines({ context, family, stage, stageQuestions });
  }

  const extraSpell =
    stage === undefined
      ? undefined
      : findStageSpell({ catalog: context.params.catalog, scope: spell.scope, stage, targetsLabel: family.extraPart });
  const partWarnings = family.partWarnings.map(buildWarning);
  const baseEntry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: spell.id, name: spell.name }),
    part: family.basePart,
    creaturesHit: baseTier.hitsMean,
    derivation: MeasuredDerivation.Tier,
    warnings: partWarnings,
  };
  const extraEntry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: extraSpell?.id ?? null, name: extraSpell?.name ?? `${toBaseName(spell)} (${family.extraPart})` }),
    part: family.extraPart,
    ...stageFields,
    creaturesHit: extraTier.hitsMean,
    derivation: MeasuredDerivation.Tier,
    warnings: [...partWarnings, ...family.extraPartWarnings.map(buildWarning)],
    ...(resolution.note ? { note: resolution.note } : {}),
  };

  return {
    entries: [baseEntry, extraEntry],
    suggestion: {
      spell: spell.id,
      ...stageFields,
      creaturesHitByPart: { [family.basePart]: baseTier.hitsMean, [family.extraPart]: extraTier.hitsMean },
      ratio: row.turns,
    },
    questions: stageQuestions,
    warnings: [],
  };
}

function mapBundleWithoutSublines(params: {
  readonly context: RowContext;
  readonly family: BundleFamily;
  readonly stage: BundleStage | undefined;
  readonly stageQuestions: readonly MeasuredQuestion[];
}): RowMapping {
  const { context, family, stage } = params;
  const { row, spell } = context;
  const stageFields = stage === undefined ? {} : { stage };
  const entry: MeasuredRotationEntry = {
    ...buildEntryBase({ context, spellId: spell.id, name: toBaseName(spell) }),
    ...stageFields,
    creaturesHit: row.hitsMean,
    derivation: MeasuredDerivation.Row,
    warnings: [buildWarning(WarningCode.BundleNoSublines), ...family.partWarnings.map(buildWarning)],
  };
  const baseName = PART_NAMES_PT[family.basePart];
  const extraName = PART_NAMES_PT[family.extraPart];
  const isSplittable = BUNDLE_SPLIT_RULES.some((rule) => family.scopes.includes(rule.scope));
  const consequence = isSplittable
    ? 'Sem isso, o total é dividido por uma fração medida.'
    : 'As duas partes atingem grupos diferentes e não há fração medida para dividir o total, então a linha ficou fora da suggestedRotation: informe a média de cada parte.';
  const question: MeasuredQuestion = {
    code: MeasuredQuestionCode.BundleNoSublines,
    text: `A linha ${row.label} veio sem as sub-linhas (${baseName} / ${extraName}). Dos ${row.hitsMean} alvos por cast, quantos foram da parte "${extraName}"? ${consequence}`,
    spellId: spell.id,
  };

  return {
    entries: [entry],
    ...(isSplittable ? { suggestion: { spell: spell.id, ...stageFields, creaturesHit: row.hitsMean, ratio: row.turns } } : {}),
    questions: [question, ...params.stageQuestions],
    warnings: [],
  };
}

function resolveExecStage(params: StageParams): StageResolution {
  const assumed = params.assume.execThrowMultiplier;
  const measured = params.extraTier?.multiplier;
  const stage = matchStage({ value: assumed ?? measured, levels: EXEC_MULTIPLIERS_BY_STAGE });
  const isConflicting = assumed !== undefined && measured !== undefined && Math.abs(assumed - measured) > LEVEL_TOLERANCE;
  const note = isConflicting ? `A tabela inferiu ×${measured}; foi usado ×${assumed}, informado pelo jogador.` : undefined;

  return { ...(stage === undefined ? {} : { stage }), ...(note ? { note } : {}) };
}

function withStage(stage: BundleStage | undefined): StageResolution {
  return stage === undefined ? {} : { stage };
}

function matchStage(params: { readonly value: number | undefined; readonly levels: readonly number[] }): BundleStage | undefined {
  const { value } = params;
  if (value === undefined) {
    return undefined;
  }

  const index = params.levels.findIndex((level) => Math.abs(level - value) <= LEVEL_TOLERANCE);
  return STAGES[index];
}

function findStageSpell(params: {
  readonly catalog: MetaCatalog;
  readonly scope: string;
  readonly stage: BundleStage;
  readonly targetsLabel?: string;
}): MetaSpell | undefined {
  return params.catalog.spells.find(
    (spell) =>
      spell.scope === params.scope &&
      spell.stage === params.stage &&
      (params.targetsLabel === undefined || spell.targetsLabel === params.targetsLabel),
  );
}

function buildStageQuestion(params: { readonly family: BundleFamily; readonly spell: MetaSpell }): MeasuredQuestion {
  const { family, spell } = params;
  const texts: Readonly<Record<string, string>> = {
    [MeasuredQuestionCode.ExecMultUnknown]:
      'Qual é o bônus do Executioner\'s Throw no seu Wheel (×2, ×2,25 ou ×2,5)? Ele define qual parte "HP vermelho" usar (ids 7, 8 ou 9).',
    [MeasuredQuestionCode.BeamStageUnknown]: `Qual é o estágio do Beam Mastery no seu Wheel (1, 2 ou 3)? Sem ele, as laterais de ${spell.name} não entram no cálculo.`,
  };
  const fallback = `Qual é o estágio de ${spell.name} no seu Wheel (1, 2 ou 3)? A tabela não mostrou o estágio da parte "${PART_NAMES_PT[family.extraPart]}".`;

  return { code: family.stageQuestionCode, text: texts[family.stageQuestionCode] ?? fallback, spellId: spell.id };
}

function buildEntryBase(params: {
  readonly context: RowContext;
  readonly spellId: number | null;
  readonly name: string;
}): Pick<MeasuredRotationEntry, 'spellId' | 'baseSpellId' | 'name' | 'ratio' | 'turns' | 'uptimePct' | 'confidence'> {
  const { row, spell, params: mapParams } = params.context;
  const group = SAMPLE_SIZE_GROUP_BY_SCOPE[spell.scope] ?? DEFAULT_SAMPLE_SIZE_GROUP;

  return {
    spellId: params.spellId,
    baseSpellId: spell.id,
    name: params.name,
    ratio: row.turns,
    turns: row.turns,
    ...(row.turnsPct === undefined ? {} : { uptimePct: row.turnsPct }),
    confidence: rateConfidence({ group, casts: row.turns, coverage: mapParams.coverage }),
  };
}

function buildAutoAttack(params: { readonly row: MeasuredRow; readonly params: MapMeasuredRowsParams }): MeasuredAutoAttack {
  const { row } = params;
  const isAreaAutoAttack = params.params.vocation === 'paladin' || row.hitsMean > SINGLE_TARGET_HITS_CEILING;
  const group = isAreaAutoAttack ? SampleSizeGroup.Dense : SampleSizeGroup.Small;

  return {
    spellId: AUTO_ATTACK_SPELL_ID,
    creaturesHit: row.hitsMean,
    turns: row.turns,
    ...(row.turnsPct === undefined ? {} : { uptimePct: row.turnsPct }),
    confidence: rateConfidence({ group, casts: row.turns, coverage: params.params.coverage }),
  };
}

function buildUnmodeledRow(row: MeasuredRow): MeasuredUnmodeledRow {
  return {
    label: row.label,
    turns: row.turns,
    hitsMean: row.hitsMean,
    reason: 'Não existe no TibiaTools (ou o nome não foi reconhecido); fica fora do cálculo de dano.',
  };
}

function rateConfidence(params: {
  readonly group: SampleSizeGroup;
  readonly casts: number;
  readonly coverage: number | undefined;
}): Confidence {
  const thresholds = SAMPLE_SIZE_THRESHOLDS[params.group];
  const isCoverageHigh = params.coverage !== undefined && params.coverage >= MIN_HIGH_CONFIDENCE_COVERAGE;
  if (params.casts >= thresholds.high && isCoverageHigh) {
    return Confidence.High;
  }

  return params.casts >= thresholds.medium ? Confidence.Medium : Confidence.Low;
}

function buildGlobalWarnings(params: {
  readonly params: MapMeasuredRowsParams;
  readonly rotation: readonly MeasuredRotationEntry[];
  readonly unmodeled: readonly MeasuredUnmodeledRow[];
}): ToolWarning[] {
  const warnings: ToolWarning[] = [];
  if (params.rotation.length > 0) {
    warnings.push(buildWarning(WarningCode.ZeroHitCastsExcluded));
  }

  if (params.params.hasGravSanAdjustedColumn) {
    warnings.push(buildWarning(WarningCode.UnmodeledMechanics));
  }

  if (params.unmodeled.length > 0) {
    warnings.push({
      code: WarningCode.UnmodeledSpell,
      message: `${params.unmodeled.length} linha(s) da medição não existem no TibiaTools e ficaram fora do cálculo (veja unmodeled).`,
    });
  }

  return warnings;
}

function buildWarning(code: MappingWarningCode): ToolWarning {
  return { code, message: WARNING_MESSAGES[code] };
}

function dedupeWarnings(warnings: readonly ToolWarning[]): ToolWarning[] {
  const byCode = new Map<WarningCode, ToolWarning>();
  for (const warning of warnings) {
    if (!byCode.has(warning.code)) {
      byCode.set(warning.code, warning);
    }
  }

  return [...byCode.values()];
}

/** "Divine Grenade (Stage 1)" → "Divine Grenade": the part suffix is wrong when the row is a total. */
function toBaseName(spell: MetaSpell): string {
  return spell.name.replace(TRAILING_PARENTHETICAL_PATTERN, '');
}

function roundDerived(value: number): number {
  return Math.round(value * DERIVED_VALUE_FACTOR) / DERIVED_VALUE_FACTOR;
}
