import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import { NON_LINEAR_SPELL_SCOPES } from '../constants/bundle-split.constants.js';
import {
  bonusPartOf,
  hasFocusMasteryPerk,
  isClassificadorUsed,
  isTibiaPalDefaultUsed,
  normalizeBuild,
  partLabel,
  resolveTurnCooldown,
  type BuildValidationError,
  type NormalizedRequest,
} from '../domain/build-normalizer.js';
import { estimateCreaturesHit } from '../domain/creatures-hit.js';
import type { BuildInput } from '../models/build-input.models.js';
import {
  CreaturesHitDefaultsMode,
  CreaturesHitSource,
  HuntType,
  PartyMode,
  type CreaturesHitEstimate,
} from '../models/creatures-hit.models.js';
import type { DamageRequest, DamageResponse, DamageRotationEntryRequest } from '../models/damage-api.models.js';
import type { MetaCatalog, MetaSpell, VocationId } from '../models/meta.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import { buildInputSchema, MAX_NAME_LENGTH } from './build-input.schema.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the spell ranking tool. */
export const RANK_SPELLS_TOOL_NAME = 'tibia_rank_spells';

/** Value of `creaturesHit` that asks for per-spell estimates instead of one number. */
export const ESTIMATED_CREATURES_HIT = 'estimated';

/** Which spells enter the ranking. */
export enum RankSpellsFilter {
  All = 'all',
  Aoe = 'aoe',
  Single = 'single',
}

/** How a spell's damage per turn slot was obtained. */
export enum RankMethod {
  /** `effective.avg` from the main call, scaled by creatures hit (linear spells). */
  Local = 'local',
  /** A second engine call with the creatures hit in the rotation (non-linear spells). */
  Requeried = 'requeried',
}

/** Whether a spell hits one creature or an area. */
export enum SpellTargeting {
  Single = 'single',
  Aoe = 'aoe',
}

/**
 * Spell scopes that always hit one creature (strikes, spears, single-target runes and punches).
 * Every other selectable spell is treated as area damage. Shield Bash, Mystic Repulse and
 * Devastating Knockout are single-target per the Classificador spell facts (topology "single").
 */
export const SINGLE_TARGET_SPELL_SCOPES: readonly string[] = [
  'annihilation',
  'brutal-strike',
  'whirlwind-throw',
  'strong-ethereal-spear',
  'ethereal-spear',
  'divine-missile',
  'holy-missile',
  'strong-flame-strike',
  'strong-energy-strike',
  'ultimate-flame-strike',
  'ultimate-energy-strike',
  'death-strike',
  'lightning',
  'flame-strike',
  'energy-strike',
  'ice-strike',
  'terra-strike',
  'strong-ice-strike',
  'strong-terra-strike',
  'ultimate-ice-strike',
  'ultimate-terra-strike',
  'physical-strike',
  'sudden-death',
  'icicle',
  'stalagmite',
  'fireball',
  'heavy-magic-missile',
  'light-magic-missile',
  'forceful-uppercut',
  'double-jab',
  'greater-tiger-clash',
  'devastating-knockout',
  'mystic-repulse',
  'shield-bash',
];

/** Spell scopes treated as area damage although no source confirmed how many creatures they hit. */
export const UNVERIFIED_TARGETING_SPELL_SCOPES: readonly string[] = ['thousand-fist-blows'];

const HOMING_MISSILE_SPELL_TYPE = 'homing-missile';
const SINGLE_TARGET_HITS = 1;
const DEFAULT_REQUERY_RATIO = 1;
const DAMAGE_ROUNDING_FACTOR = 100;

const DESCRIPTION = `Ordena as magias da vocação por dano efetivo por "slot" de turno, para responder "qual magia vale mais a pena usar?" (1 chamada à API, +1 se houver magia não linear).
perTurnSlot = perTarget × creaturesHit ÷ turnCooldown, onde perTarget = dano efetivo médio em UMA criatura por cast com a build informada, e turnCooldown = turnos que o cast ocupa (2 nos UEs; 1 com Focus Mastery).
creaturesHit: um número (média de criaturas por cast aplicada a toda magia de área) ou "estimated" (valor de referência por magia). Magias de alvo único sempre usam 1.
filter: all (padrão), aoe (só área) ou single (só alvo único). Auto-ataque, partes extras de magias agrupadas e homing missiles ficam de fora.
method: local = escalado linearmente; requeried = recalculado pela API com o número de criaturas (beams com Beam Mastery e Chained Penance não escalam linearmente).
Magias agrupadas (Executioner's Throw, bursts, beams, Spiritual Outburst) entram só pela parte base. Dano de charms elementais não entra no ranking.`;

const inputSchema = {
  build: buildInputSchema.describe('Build do personagem (stats, arma, perks; a rotação é opcional e só influencia Focus Mastery e Alpha/Omega).'),
  creaturesHit: z
    .union([z.number().min(0), z.literal(ESTIMATED_CREATURES_HIT)])
    .describe('Média de criaturas atingidas por cast nas magias de área, ou "estimated" para usar a estimativa de cada magia.'),
  filter: z.enum(RankSpellsFilter).default(RankSpellsFilter.All).describe('all, aoe ou single.'),
  huntType: z.enum(HuntType).optional().describe('Tipo de hunt para a estimativa: area, boss ou mixed.'),
  partyMode: z.enum(PartyMode).optional().describe('solo ou party, para a estimativa.'),
  spawn: z.string().min(1).max(MAX_NAME_LENGTH).optional().describe('Spawn onde o jogador caça (refina a estimativa).'),
};

/** Arguments of `tibia_rank_spells` after schema defaults. */
export interface RankSpellsArgs {
  readonly build: BuildInput;
  readonly creaturesHit: number | typeof ESTIMATED_CREATURES_HIT;
  readonly filter: RankSpellsFilter;
  readonly huntType?: HuntType | undefined;
  readonly partyMode?: PartyMode | undefined;
  readonly spawn?: string | undefined;
}

/** One ranked spell. */
export interface RankedSpell {
  readonly rank: number;
  readonly spellId: number;
  readonly name: string;
  readonly targeting: SpellTargeting;
  /** Average effective damage on one creature per cast. */
  readonly perTarget: number;
  readonly creaturesHit: number;
  /** Origin of `creaturesHit` (single-target spells: "single-target"). */
  readonly creaturesHitDetail: string;
  readonly turnCooldown: number;
  readonly perTurnSlot: number;
  readonly method: RankMethod;
  readonly note?: string;
}

/** `data` of the `tibia_rank_spells` result. */
export interface RankSpellsData {
  readonly ranking: readonly RankedSpell[];
  readonly creaturesHitSource: 'user' | typeof ESTIMATED_CREATURES_HIT;
  readonly apiCalls: number;
}

interface Candidate {
  readonly spell: MetaSpell;
  readonly targeting: SpellTargeting;
  readonly creaturesHit: number;
  readonly creaturesHitDetail: string;
  readonly isNonLinear: boolean;
}

/** Registers `tibia_rank_spells`: ranks the vocation's spells by damage per turn slot. */
export function registerRankSpellsTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    RANK_SPELLS_TOOL_NAME,
    { title: 'Ranking de magias por dano (TibiaTools)', description: DESCRIPTION, inputSchema },
    async (args) => handleRankSpells({ args, deps }),
  );
}

/** Runs `tibia_rank_spells`; never throws. */
export async function handleRankSpells(params: {
  readonly args: RankSpellsArgs;
  readonly deps: ToolDependencies;
}): Promise<CallToolResult> {
  const { args, deps } = params;
  try {
    const catalog = await deps.meta.getCatalog();
    const normalized = normalizeBuild({
      build: args.build,
      catalog,
      creaturesHitDefaults: CreaturesHitDefaultsMode.Estimate,
      estimate: estimateCreaturesHit,
      huntType: args.huntType,
      partyMode: args.partyMode,
      spawn: args.spawn,
    });
    if (!normalized.isValid) {
      return validationError(normalized.errors);
    }

    const warnings: ToolWarning[] = [...normalized.warnings];
    const candidates = buildCandidates({ args, catalog, vocation: normalized.request.stats.vocation, warnings });
    const response = await deps.engine.calculate(normalized.request);
    const nonLinear = candidates.filter((candidate) => candidate.isNonLinear);
    const requeried = nonLinear.length > 0 ? await deps.engine.calculate(withCreaturesHit(normalized.request, nonLinear)) : null;
    const isFocusMastery = hasFocusMasteryPerk({ perks: normalized.request.perks, catalog });
    const ranking = rankCandidates({ candidates, response, requeried, isFocusMastery, catalog, warnings });

    addRankingWarnings({ warnings, request: normalized.request, nonLinear, catalog });
    const data: RankSpellsData = {
      ranking,
      creaturesHitSource: args.creaturesHit === ESTIMATED_CREATURES_HIT ? ESTIMATED_CREATURES_HIT : 'user',
      apiCalls: requeried ? 2 : 1,
    };

    return buildToolResult({
      summary: buildSummary(ranking),
      payload: {
        data,
        warnings,
        provenance: buildProvenance({
          engineUrl: deps.config.tibiatoolsApiUrl,
          catalog,
          isClassificadorUsed: isClassificadorUsed(normalized.rows),
          isTibiaPalDefaultUsed: isTibiaPalDefaultUsed(normalized.rows),
        }),
      },
    });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}

/** Tells whether a spell hits one creature or an area. */
export function spellTargeting(spell: MetaSpell): SpellTargeting {
  return SINGLE_TARGET_SPELL_SCOPES.includes(spell.scope) ? SpellTargeting.Single : SpellTargeting.Aoe;
}

function isRankable(spell: MetaSpell, vocation: VocationId): boolean {
  return (
    spell.selectable &&
    !spell.isExtra &&
    spell.id !== AUTO_ATTACK_SPELL_ID &&
    spell.spellType !== HOMING_MISSILE_SPELL_TYPE &&
    spell.vocations.includes(vocation)
  );
}

function isAllowedByFilter(targeting: SpellTargeting, filter: RankSpellsFilter): boolean {
  if (filter === RankSpellsFilter.All) {
    return true;
  }
  return filter === RankSpellsFilter.Single ? targeting === SpellTargeting.Single : targeting === SpellTargeting.Aoe;
}

function buildCandidates(params: {
  readonly args: RankSpellsArgs;
  readonly catalog: MetaCatalog;
  readonly vocation: VocationId;
  readonly warnings: ToolWarning[];
}): Candidate[] {
  const { args, catalog, vocation } = params;
  const spells = catalog.spells
    .filter((spell) => isRankable(spell, vocation))
    .filter((spell) => isAllowedByFilter(spellTargeting(spell), args.filter));
  const aoeIds = spells.filter((spell) => spellTargeting(spell) === SpellTargeting.Aoe).map((spell) => spell.id);
  const estimates =
    args.creaturesHit === ESTIMATED_CREATURES_HIT && aoeIds.length > 0
      ? estimateCreaturesHit({ vocation, spellIds: aoeIds, huntType: args.huntType, partyMode: args.partyMode, spawn: args.spawn, catalog })
      : [];

  const candidates = spells.map((spell) => toCandidate({ spell, creaturesHit: args.creaturesHit, estimates }));
  const isEstimated = args.creaturesHit === ESTIMATED_CREATURES_HIT;
  warnAboutEstimates({ warnings: params.warnings, candidates, estimates, isEstimated });
  return candidates;
}

function toCandidate(params: {
  readonly spell: MetaSpell;
  readonly creaturesHit: number | typeof ESTIMATED_CREATURES_HIT;
  readonly estimates: readonly CreaturesHitEstimate[];
}): Candidate {
  const { spell } = params;
  const targeting = spellTargeting(spell);
  const isNonLinear = targeting === SpellTargeting.Aoe && NON_LINEAR_SPELL_SCOPES.includes(spell.scope);
  if (targeting === SpellTargeting.Single) {
    return { spell, targeting, creaturesHit: SINGLE_TARGET_HITS, creaturesHitDetail: 'single-target', isNonLinear };
  }
  if (params.creaturesHit !== ESTIMATED_CREATURES_HIT) {
    return { spell, targeting, creaturesHit: params.creaturesHit, creaturesHitDetail: 'informado pelo jogador', isNonLinear };
  }

  const estimate = params.estimates.find((item) => item.spellId === spell.id);
  return {
    spell,
    targeting,
    creaturesHit: estimate?.creaturesHit ?? SINGLE_TARGET_HITS,
    creaturesHitDetail: estimate ? `${estimate.source}: ${estimate.sourceDetail}` : 'sem estimativa disponível: 1',
    isNonLinear,
  };
}

function warnAboutEstimates(params: {
  readonly warnings: ToolWarning[];
  readonly candidates: readonly Candidate[];
  readonly estimates: readonly CreaturesHitEstimate[];
  readonly isEstimated: boolean;
}): void {
  if (!params.isEstimated) {
    return;
  }

  const isFallback = (candidate: Candidate): boolean => {
    const estimate = params.estimates.find((item) => item.spellId === candidate.spell.id);
    return estimate === undefined || estimate.source === CreaturesHitSource.FallbackOne;
  };
  const estimatedCandidates = params.candidates.filter((item) => item.targeting === SpellTargeting.Aoe);
  const fallbackNames = estimatedCandidates.filter(isFallback).map((candidate) => candidate.spell.name);
  if (fallbackNames.length > 0) {
    params.warnings.push({
      code: WarningCode.CreaturesHitFallbackOne,
      message: `Sem estimativa de criaturas atingidas para ${fallbackNames.join(', ')}: usei 1, o que subestima magias de área. Informe um número em creaturesHit.`,
    });
  }
  if (estimatedCandidates.length > fallbackNames.length) {
    params.warnings.push({
      code: WarningCode.CreaturesHitDefaultUsed,
      message: 'creaturesHit = "estimated": cada magia de área usa um valor de referência (ver creaturesHitDetail), não a média da sua hunt.',
    });
  }
}

/** Puts each non-linear spell in the rotation with the ranked creatures hit (replacing its targets if present). */
function withCreaturesHit(request: NormalizedRequest, candidates: readonly Candidate[]): DamageRequest {
  const hitsById = new Map(candidates.map((candidate) => [candidate.spell.id, candidate.creaturesHit]));
  const rotation = request.rotation;
  const updated = rotation.map((entry): DamageRotationEntryRequest => {
    const creaturesHit = hitsById.get(entry.id);
    return creaturesHit === undefined ? entry : { ...entry, targets: creaturesHit };
  });
  const presentIds = new Set(rotation.map((entry) => entry.id));
  const added = candidates
    .filter((candidate) => !presentIds.has(candidate.spell.id))
    .map((candidate): DamageRotationEntryRequest => ({ id: candidate.spell.id, targets: candidate.creaturesHit, ratio: DEFAULT_REQUERY_RATIO }));
  return { ...request, rotation: [...updated, ...added] };
}

function rankCandidates(params: {
  readonly candidates: readonly Candidate[];
  readonly response: DamageResponse;
  readonly requeried: DamageResponse | null;
  readonly isFocusMastery: boolean;
  readonly catalog: MetaCatalog;
  readonly warnings: ToolWarning[];
}): RankedSpell[] {
  const mainById = new Map(params.response.spells.map((spell) => [spell.id, spell]));
  const requeriedById = new Map((params.requeried?.spells ?? []).map((spell) => [spell.id, spell]));
  const missingNames: string[] = [];

  const unranked = params.candidates.flatMap((candidate) => {
    const result = candidate.isNonLinear ? requeriedById.get(candidate.spell.id) : mainById.get(candidate.spell.id);
    if (!result) {
      missingNames.push(candidate.spell.name);
      return [];
    }
    const turnCooldown = resolveTurnCooldown({ spell: candidate.spell, isFocusMastery: params.isFocusMastery });
    const perTurnSlot = (result.effective.avg * candidate.creaturesHit) / turnCooldown;
    const note = joinNotes([bundleNote(candidate.spell, params.catalog), targetingNote(candidate.spell)]);
    return [
      {
        spellId: candidate.spell.id,
        name: result.name,
        targeting: candidate.targeting,
        perTarget: result.effective.avg,
        creaturesHit: candidate.creaturesHit,
        creaturesHitDetail: candidate.creaturesHitDetail,
        turnCooldown,
        perTurnSlot: Math.round(perTurnSlot * DAMAGE_ROUNDING_FACTOR) / DAMAGE_ROUNDING_FACTOR,
        method: candidate.isNonLinear ? RankMethod.Requeried : RankMethod.Local,
        ...(note ? { note } : {}),
      },
    ];
  });

  if (missingNames.length > 0) {
    params.warnings.push({
      code: WarningCode.UnmodeledSpell,
      message: `O motor não devolveu dano para: ${missingNames.join(', ')}; ficaram fora do ranking.`,
    });
  }

  return unranked
    .sort((first, second) => second.perTurnSlot - first.perTurnSlot)
    .map((item, index) => ({ rank: index + 1, ...item }));
}

function bundleNote(spell: MetaSpell, catalog: MetaCatalog): string | null {
  const bonusPart = bonusPartOf({ spell, catalog });
  if (!bonusPart) {
    return null;
  }
  return `Só a parte base; a parte "${partLabel(bonusPart)}" do estágio da Wheel não entra no ranking.`;
}

function targetingNote(spell: MetaSpell): string | null {
  if (!UNVERIFIED_TARGETING_SPELL_SCOPES.includes(spell.scope)) {
    return null;
  }
  return 'Alcance não confirmado: tratada como magia de área (multiplicada por creaturesHit). Se ela acertar só 1 criatura, considere creaturesHit = 1.';
}

function joinNotes(notes: readonly (string | null)[]): string | null {
  const present = notes.filter((note): note is string => note !== null);
  return present.length > 0 ? present.join(' ') : null;
}

function addRankingWarnings(params: {
  readonly warnings: ToolWarning[];
  readonly request: NormalizedRequest;
  readonly nonLinear: readonly Candidate[];
  readonly catalog: MetaCatalog;
}): void {
  if (params.nonLinear.length > 0) {
    params.warnings.push({
      code: WarningCode.NonLinearSpellRequeried,
      message: `${params.nonLinear.map((candidate) => candidate.spell.name).join(', ')}: o dano por criatura depende do número de criaturas, então foi recalculado pela API com esse número (method = requeried).`,
    });
  }

  const hasCharms = params.request.targets.some((target) => target.charmId !== undefined);
  if (hasCharms) {
    params.warnings.push({
      code: WarningCode.ElementalCharmUnattributed,
      message: 'O ranking não inclui dano de charms elementais, Overpower e Overflux (a API não o separa por magia); Low Blow e Savage Blow já estão no perTarget.',
    });
  }

  if (params.catalog.isStale) {
    params.warnings.push({
      code: WarningCode.StaleGameData,
      message: 'Os dados do jogo vieram de um cache vencido (TibiaTools fora do ar); nomes e ids podem estar desatualizados.',
    });
  }
}

function validationError(errors: readonly BuildValidationError[]): CallToolResult {
  const list = errors.map((error) => `- ${error.field}: ${error.message}`).join('\n');
  return buildToolError({
    message: `A build tem ${errors.length} problema(s); corrija e tente de novo:\n${list}`,
    details: { errors },
  });
}

function buildSummary(ranking: readonly RankedSpell[]): string {
  const top = ranking
    .slice(0, 3)
    .map((item) => `${item.rank}. ${item.name} (${Math.round(item.perTurnSlot).toLocaleString('pt-BR')}/turno)`)
    .join('; ');
  return ranking.length > 0 ? `Ranking por dano efetivo por slot de turno: ${top}.` : 'Nenhuma magia passou no filtro.';
}
