import { Confidence } from '../models/creatures-hit.models.js';

/**
 * Measured share of a bundled spell's total creatures hit that falls on the bonus part,
 * used only when the player gives a single total (PLANO §3.3).
 *
 * Values come from Classificador measurements (PLANO §12.4); "rep." values were reported
 * by a research agent and not re-derived.
 */
export interface BundleSplitRule {
  /** `scope` of the spells in `/meta/spells` (e.g. "exec-throw"). */
  readonly scope: string;
  /** `targetsLabel` of the bonus part(s). */
  readonly bonusTargetsLabel: string;
  /** `targetsLabel` of the base part. */
  readonly baseTargetsLabel: string;
  readonly bonusShare: number;
  readonly confidence: Confidence;
  readonly basis: string;
  readonly caveat: string;
}

export const BUNDLE_SPLIT_RULES: readonly BundleSplitRule[] = [
  {
    scope: 'exec-throw',
    bonusTargetsLabel: 'Red HP',
    baseTargetsLabel: 'No bonus',
    bonusShare: 0.78,
    confidence: Confidence.Medium,
    basis: 'Classificador (Porfz): sessão EK 2,5/0,625 e agregado 2,45/0,76 (130 casts)',
    caveat: 'O Classificador conta overkill como "com bônus"; a fração real pode ser menor.',
  },
  {
    scope: 'terra-burst',
    bonusTargetsLabel: 'Green HP',
    baseTargetsLabel: 'No bonus',
    bonusShare: 0.65,
    confidence: Confidence.Low,
    basis: 'Classificador (Porfz): 5,84/3,10 (136 casts, fonte única)',
    caveat: 'Uma única fonte de medição.',
  },
  {
    scope: 'ice-burst',
    bonusTargetsLabel: 'Green HP',
    baseTargetsLabel: 'No bonus',
    bonusShare: 0.59,
    confidence: Confidence.Low,
    basis: 'Classificador (Porfz): 5,63/3,85 (62 casts, 1 hunt)',
    caveat: 'Amostra pequena; prefira perguntar ao jogador.',
  },
];

/**
 * Spells whose damage per target depends non-linearly on the number of targets, so
 * changing creatures hit requires a new engine call instead of scaling (PLANO §3.3).
 */
export const NON_LINEAR_SPELL_SCOPES: readonly string[] = ['great-death-beam', 'great-energy-beam', 'energy-beam', 'chained-penance'];
