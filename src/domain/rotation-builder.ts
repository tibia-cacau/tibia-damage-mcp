import presetsData from '../data/rotation-presets.json' with { type: 'json' };
import { AUTO_ATTACK_SPELL_ID } from '../constants/app.constants.js';
import type { IdOrName, RotationInput } from '../models/build-input.models.js';
import { MetaResourceName, type MetaCatalog, type MetaSpell, type VocationId } from '../models/meta.models.js';
import { loadResolverAliases, resolveByIdOrName } from './name-resolver.js';

/** Origin of a preset: described by a project player, or a TibiaPal preset used with the author's permission. */
export type RotationPresetStatus = 'user-confirmed' | 'tibiapal';

/** Spell and casts per cycle of a ratio-based preset. */
export interface RotationPresetRatio {
  readonly spell: number;
  readonly ratio: number;
}

/**
 * A curated rotation: one cycle of casts.
 * - `sequence`: cast order (ratio = occurrences in the cycle);
 * - `ratios`: casts per cycle without a defined order (TibiaPal presets).
 */
export interface RotationPreset {
  readonly id: string;
  readonly vocation: VocationId;
  readonly name: string;
  readonly sequence?: readonly string[];
  readonly ratios?: readonly RotationPresetRatio[];
  readonly notes: string;
  readonly status: RotationPresetStatus;
  readonly source: string;
  readonly sourceUrl?: string;
  readonly recordedAt: string;
}

/** One rotation line derived from a cycle. */
export interface BuiltRotationEntry {
  readonly spellId: number;
  readonly name: string;
  /** Casts of this spell per cycle. */
  readonly ratio: number;
  /** 1-based positions of this spell in the cycle (empty when the order is unknown). */
  readonly positions: readonly number[];
}

export interface RotationBuildError {
  readonly position: number;
  readonly reference: IdOrName;
  readonly message: string;
  readonly candidates: readonly string[];
}

export type RotationBuildResult =
  | {
      readonly isValid: true;
      readonly vocation: VocationId;
      readonly cycle: readonly string[];
      /** False for ratio-based presets: the cycle lists the casts but not their real order. */
      readonly isOrderKnown: boolean;
      readonly entries: readonly BuiltRotationEntry[];
      /** Ready to paste into `build.rotation` of `tibia_calculate_damage` (add creaturesHit and stage). */
      readonly rotation: readonly RotationInput[];
      readonly preset: RotationPreset | null;
      readonly notes: readonly string[];
    }
  | { readonly isValid: false; readonly errors: readonly RotationBuildError[] };

const ROTATION_PRESETS: readonly RotationPreset[] = presetsData.presets.map((preset) => ({
  ...preset,
  vocation: preset.vocation as VocationId,
  status: preset.status as RotationPresetStatus,
}));

const MAX_CYCLE_LENGTH = 40;
const CANDIDATE_LIMIT = 5;

/** Curated presets, optionally filtered by vocation. */
export function listRotationPresets(vocation?: VocationId): readonly RotationPreset[] {
  return vocation ? ROTATION_PRESETS.filter((preset) => preset.vocation === vocation) : ROTATION_PRESETS;
}

/** Expands a preset into one cycle: its sequence, or each spell repeated `ratio` times. */
function presetCycle(preset: RotationPreset): readonly IdOrName[] {
  return preset.sequence ?? (preset.ratios ?? []).flatMap((entry) => Array.from({ length: entry.ratio }, () => entry.spell));
}

function findPreset(presetId: string): RotationPreset | null {
  return ROTATION_PRESETS.find((preset) => preset.id === presetId) ?? null;
}

function resolveCycleSpell(params: {
  readonly catalog: MetaCatalog;
  readonly vocation: VocationId;
  readonly reference: IdOrName;
  readonly position: number;
}): MetaSpell | RotationBuildError {
  const vocationSpells = params.catalog.spells.filter((spell) => spell.vocations.includes(params.vocation));
  const result = resolveByIdOrName({
    items: vocationSpells,
    reference: params.reference,
    aliases: loadResolverAliases(MetaResourceName.Spells),
    candidateLimit: CANDIDATE_LIMIT,
  });

  if (!result.isResolved) {
    return {
      position: params.position,
      reference: params.reference,
      message: `Não reconheci "${String(params.reference)}" como magia de ${params.vocation}.`,
      candidates: result.candidates.map((candidate) => candidate.item.name),
    };
  }
  if (result.item.isExtra) {
    return {
      position: params.position,
      reference: params.reference,
      message: `"${result.item.name}" é uma parte de bônus: use a magia base e informe o estágio (campo stage).`,
      candidates: [],
    };
  }
  return result.item;
}

/**
 * Turns one rotation cycle (spells in cast order) into rotation lines.
 *
 * - `ratio` is how many times each spell appears in the cycle, which is exactly what the
 *   TibiaTools ratio means (only proportions matter).
 * - The auto-attack is always included with ratio 1 (it happens every turn and the API
 *   ignores its ratio); listing it in the cycle is allowed and ignored.
 * - Accepts a preset id or a free sequence (names, ids or incantations). Never invents spells.
 */
export function buildRotation(params: {
  readonly catalog: MetaCatalog;
  readonly vocation: VocationId;
  readonly sequence?: readonly IdOrName[];
  readonly presetId?: string;
}): RotationBuildResult {
  const preset = params.presetId ? findPreset(params.presetId) : null;
  if (params.presetId && (!preset || preset.vocation !== params.vocation)) {
    const available = listRotationPresets(params.vocation).map((item) => item.id);
    return {
      isValid: false,
      errors: [{ position: 0, reference: params.presetId, message: `Preset "${params.presetId}" não existe para ${params.vocation}.`, candidates: available }],
    };
  }

  const cycle = preset ? presetCycle(preset) : (params.sequence ?? []);
  const isOrderKnown = !preset?.ratios;
  if (cycle.length === 0 || cycle.length > MAX_CYCLE_LENGTH) {
    return {
      isValid: false,
      errors: [{ position: 0, reference: '', message: `Informe um ciclo de 1 a ${MAX_CYCLE_LENGTH} magias, na ordem em que são lançadas.`, candidates: [] }],
    };
  }

  const errors: RotationBuildError[] = [];
  const cycleNames: string[] = [];
  const entriesById = new Map<number, { spell: MetaSpell; positions: number[] }>();
  cycle.forEach((reference, index) => {
    const resolved = resolveCycleSpell({ catalog: params.catalog, vocation: params.vocation, reference, position: index + 1 });
    if ('message' in resolved) {
      errors.push(resolved);
      return;
    }
    cycleNames.push(resolved.name);
    if (resolved.id === AUTO_ATTACK_SPELL_ID) {
      return;
    }
    const entry = entriesById.get(resolved.id) ?? { spell: resolved, positions: [] };
    entry.positions.push(index + 1);
    entriesById.set(resolved.id, entry);
  });

  if (errors.length > 0) {
    return { isValid: false, errors };
  }

  const entries: BuiltRotationEntry[] = [...entriesById.values()].map(({ spell, positions }) => ({
    spellId: spell.id,
    name: spell.name,
    ratio: positions.length,
    positions: isOrderKnown ? positions : [],
  }));
  const autoAttack = params.catalog.spells.find((spell) => spell.id === AUTO_ATTACK_SPELL_ID);
  const rotation: RotationInput[] = [
    { spell: AUTO_ATTACK_SPELL_ID },
    ...entries.map((entry): RotationInput => ({ spell: entry.spellId, ratio: entry.ratio })),
  ];
  const notes = [
    `Auto-attack (${autoAttack?.name ?? 'id 1'}) incluído: acontece todo turno.`,
    ...(preset && preset.notes !== '' ? [preset.notes] : []),
    ...(preset ? [`Fonte do preset: ${preset.source}.`] : []),
    ...(isOrderKnown ? [] : ['Preset em proporções: a ordem real dos casts não é conhecida (o motor só usa a proporção).']),
  ];

  return { isValid: true, vocation: params.vocation, cycle: cycleNames, isOrderKnown, entries, rotation, preset, notes };
}
