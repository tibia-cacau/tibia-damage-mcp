/**
 * Ported from TibiaTools src/lib/damage-calc/rotation-metrics.ts (EUPL-1.2, by Kikaro).
 *
 * Splits the engine's damage per turn back into one line per rotation part (PLANO §3.3):
 *   ratioSum = Σ (non-AA, non-extra) ratio · turnCooldown
 *   AA weight = Σ (non-AA, non-extra) ratio / ratioSum   (1 when there are no spells)
 *   spell weight = ratio / ratioSum                      (extras carry the parent ratio)
 *   contribution = effective.avg · creaturesHit · weight
 *
 * The API does not return elemental charm damage (nor Overpower/Overflux) per spell, and homing
 * missiles are not in the rotation, so their share stays in `unattributedDpt`.
 */

import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import type { Confidence, CreaturesHitRange, CreaturesHitSource } from '../models/creatures-hit.models.js';
import type { DamageRange, DamageRequest, DamageResponse } from '../models/damage-api.models.js';
import { WarningCode, type ToolWarning } from '../models/tool-result.models.js';
import type { NormalizedRotationRow } from './build-normalizer.js';

/** Damage totals of the rotation, as returned by the engine. */
export interface InterpretedSummary {
  /** Effective damage per turn (DPT), all targets and charms included. */
  readonly damagePerTurn: number;
  /** Effective damage per hit (DPH), weighted by creatures hit; no elemental charm. */
  readonly damagePerHit: number;
  /** Charm damage per turn (elemental, Overpower/Overflux, Low Blow/Savage Blow). */
  readonly damageFromCharms: number;
}

/** One rotation part with its damage and approximate share of the DPT. */
export interface InterpretedRotationRow {
  readonly spellId: number;
  readonly name: string;
  readonly part?: string;
  readonly creaturesHit: number;
  readonly source: CreaturesHitSource;
  readonly confidence: Confidence;
  readonly range?: CreaturesHitRange;
  readonly sourceDetail: string;
  readonly ratio: number;
  readonly isExtra: boolean;
  readonly raw: DamageRange;
  /** Average effective damage on ONE creature per cast (after resistances, armor and crit). */
  readonly effectivePerTarget: number;
  /** `effectivePerTarget × creaturesHit`: damage of one cast on all creatures it hits. */
  readonly effectivePerCast: number;
  /** Damage this part adds to the DPT (`effectivePerCast × weight`). */
  readonly dptContribution: number;
  /** `dptContribution / damagePerTurn` (0–1); approximate because charms are not attributed. */
  readonly approxShareOfDpt: number;
}

/** Result of `interpretResult`. */
export interface InterpretedResult {
  readonly summary: InterpretedSummary;
  readonly rotation: readonly InterpretedRotationRow[];
  /** DPT not attributable to any row: elemental/Overpower/Overflux charms and homing missiles. */
  readonly unattributedDpt: number;
  readonly warnings: readonly ToolWarning[];
}

/** Input of `interpretResult`; `rows` are in the same order as `request.rotation`. */
export interface InterpretResultParams {
  readonly response: DamageResponse;
  readonly rows: readonly NormalizedRotationRow[];
  readonly request: DamageRequest;
}

const DAMAGE_ROUNDING_FACTOR = 100;
const SHARE_ROUNDING_FACTOR = 10_000;

/** Mechanics the engine does not model (PLANO §2.2); shown once per result. */
export const UNMODELED_MECHANICS_MESSAGE =
  'O TibiaTools não modela: prey e talisman, leech, block/defesa da criatura contra auto-ataque corpo a corpo, ' +
  'miss de magias de distância single-target, charms Parry e Carnage, Divine Empowerment e buffs ativáveis. ' +
  'Também não tem tempo (DPS, mana, cooldown em segundos) nem área: o número de criaturas atingidas vem do jogador ou de uma estimativa.';

/** Computes the weight of each row in the DPT, following `computeDamagePerTurn` of TibiaTools. */
export function computeRowWeights(rows: readonly NormalizedRotationRow[]): number[] {
  return rows.map(createWeightFunction(rows));
}

function createWeightFunction(rows: readonly NormalizedRotationRow[]): (row: NormalizedRotationRow) => number {
  const castRows = rows.filter((row) => row.spellId !== AUTO_ATTACK_SPELL_ID && !row.isExtra);
  const ratioSum = castRows.reduce((sum, row) => sum + row.ratio * row.turnCooldown, 0);
  const castRatioSum = castRows.reduce((sum, row) => sum + row.ratio, 0);
  const autoAttackWeight = ratioSum > 0 ? castRatioSum / ratioSum : 1;

  return (row) => {
    if (row.spellId === AUTO_ATTACK_SPELL_ID) {
      return autoAttackWeight;
    }
    return ratioSum > 0 ? row.ratio / ratioSum : 0;
  };
}

/** Turns the engine response into per-part damage, DPT shares and limitation warnings. */
export function interpretResult(params: InterpretResultParams): InterpretedResult {
  const { response, rows } = params;
  const spellsById = new Map(response.spells.map((spell) => [spell.id, spell]));
  const weightOf = createWeightFunction(rows);
  const damagePerTurn = response.summary.effectiveDamagePerTurn;
  const missingNames: string[] = [];

  const rotation = rows.map((row): InterpretedRotationRow => {
    const spell = spellsById.get(row.spellId);
    if (!spell) {
      missingNames.push(row.name);
    }
    const effectivePerTarget = spell?.effective.avg ?? 0;
    const effectivePerCast = effectivePerTarget * row.creaturesHit;
    const dptContribution = effectivePerCast * weightOf(row);

    return {
      spellId: row.spellId,
      name: spell?.name ?? row.name,
      ...(row.part ? { part: row.part } : {}),
      creaturesHit: row.creaturesHit,
      source: row.source,
      confidence: row.confidence,
      ...(row.range ? { range: row.range } : {}),
      sourceDetail: row.sourceDetail,
      ratio: row.ratio,
      isExtra: row.isExtra,
      raw: spell?.raw ?? { min: null, avg: 0, max: null },
      effectivePerTarget,
      effectivePerCast: roundDamage(effectivePerCast),
      dptContribution: roundDamage(dptContribution),
      approxShareOfDpt: damagePerTurn > 0 ? roundShare(dptContribution / damagePerTurn) : 0,
    };
  });

  const attributed = rotation.reduce((sum, row) => sum + row.dptContribution, 0);
  return {
    summary: {
      damagePerTurn,
      damagePerHit: response.summary.effectiveDamagePerHit,
      damageFromCharms: response.summary.damageFromCharms,
    },
    rotation,
    unattributedDpt: roundDamage(damagePerTurn - attributed),
    warnings: buildWarnings({ damageFromCharms: response.summary.damageFromCharms, missingNames }),
  };
}

function roundDamage(value: number): number {
  return Math.round(value * DAMAGE_ROUNDING_FACTOR) / DAMAGE_ROUNDING_FACTOR + 0;
}

function roundShare(value: number): number {
  return Math.round(value * SHARE_ROUNDING_FACTOR) / SHARE_ROUNDING_FACTOR + 0;
}

function buildWarnings(params: { readonly damageFromCharms: number; readonly missingNames: readonly string[] }): ToolWarning[] {
  const warnings: ToolWarning[] = [];
  if (params.damageFromCharms > 0) {
    warnings.push({
      code: WarningCode.ElementalCharmUnattributed,
      message:
        `Charms somam ${roundDamage(params.damageFromCharms)} de dano por turno. Charms elementais, Overpower e Overflux ` +
        'entram no DPT mas não nas linhas por magia (ficam em unattributedDpt); Low Blow e Savage Blow já estão dentro do dano das magias. ' +
        'Por isso as fatias (approxShareOfDpt) não somam 100%.',
    });
  }
  if (params.missingNames.length > 0) {
    warnings.push({
      code: WarningCode.UnmodeledSpell,
      message: `O motor não devolveu dano para: ${params.missingNames.join(', ')}. Essas linhas aparecem com dano 0.`,
    });
  }
  warnings.push({ code: WarningCode.UnmodeledMechanics, message: UNMODELED_MECHANICS_MESSAGE });
  return warnings;
}
