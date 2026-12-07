/**
 * Turns Wheel of Destiny picks into engine inputs: perks (summed), Wheel stages of rotation spells,
 * and hints for what the engine cannot apply alone (extra targets, shorter cooldowns).
 *
 * Pure and dependency-free: the build form bundles it as well as the server.
 */

import type {
  WheelEffect,
  WheelHint,
  WheelOption,
  WheelResolution,
  WheelResolvedPerk,
  WheelSelection,
} from '../models/wheel.models.js';
import type { VocationId } from '../models/meta.models.js';

const VALUE_ROUNDING = 100;
const NOT_IN_ENGINE_NOTE = 'Sem efeito no dano por turno.';
const AREA_HINT = 'área maior: pega mais criaturas por cast; ajuste o número de criaturas dessa magia.';

interface PerkAccumulator {
  name: string;
  value: number;
  from: string[];
}

/** Options a vocation can pick, in catalog order. */
export function wheelOptionsFor(options: readonly WheelOption[], vocation: VocationId): WheelOption[] {
  return options.filter((option) => option.vocations.includes(vocation));
}

/** True when at least one effect of the option changes the damage calculation. */
export function isDamageRelevant(option: WheelOption): boolean {
  return option.effects.length > 0;
}

/** Text of the option at a level, e.g. "Jumps to +1 additional target + +18% Base Damage" for augment I+II. */
export function describeLevel(option: WheelOption, level: number): string {
  if (level <= 0) return 'nenhum';
  if (option.kind === 'augment') return option.levelTexts.slice(0, level).join(' + ');
  return option.levelTexts[level - 1] ?? `nível ${level}`;
}

/** Resolves the player's picks for one vocation. Unknown ids are reported, never thrown. */
export function resolveWheelSelections(params: {
  readonly options: readonly WheelOption[];
  readonly vocation: VocationId;
  readonly selections: readonly WheelSelection[];
}): WheelResolution {
  const available = new Map(wheelOptionsFor(params.options, params.vocation).map((option) => [option.id, option]));
  const perks = new Map<number, PerkAccumulator>();
  const stagesByScope: Record<string, number> = {};
  const creaturesHitHints: WheelHint[] = [];
  const cooldownHints: WheelHint[] = [];
  const notes: WheelHint[] = [];
  const unknownOptions: string[] = [];
  let isFocusMasterySelected = false;

  for (const selection of params.selections) {
    if (selection.level <= 0) continue;
    const option = available.get(selection.optionId);
    if (!option) {
      unknownOptions.push(selection.optionId);
      continue;
    }
    const level = Math.min(selection.level, option.maxLevel);
    const label = `${option.name} (${describeLevel(option, level)})`;
    const activeEffects = option.effects.filter((effect) => effect.fromLevel <= level);
    if (activeEffects.length === 0) {
      notes.push({ optionName: option.name, text: option.note ?? NOT_IN_ENGINE_NOTE });
      continue;
    }
    if (option.note) notes.push({ optionName: option.name, text: option.note });

    for (const effect of activeEffects) {
      applyEffect({ effect, level, option, label, perks, stagesByScope, creaturesHitHints, cooldownHints, notes });
      if (effect.type === 'focusMastery') isFocusMasterySelected = true;
    }
  }

  return {
    perks: [...perks.entries()].map(([perkId, perk]): WheelResolvedPerk => ({ perkId, name: perk.name, value: round(perk.value), from: perk.from })),
    stagesByScope,
    creaturesHitHints,
    cooldownHints,
    notes,
    unknownOptions,
    isFocusMasterySelected,
  };
}

function applyEffect(params: {
  readonly effect: WheelEffect;
  readonly level: number;
  readonly option: WheelOption;
  readonly label: string;
  readonly perks: Map<number, PerkAccumulator>;
  readonly stagesByScope: Record<string, number>;
  readonly creaturesHitHints: WheelHint[];
  readonly cooldownHints: WheelHint[];
  readonly notes: WheelHint[];
}): void {
  const { effect, level, option, label } = params;
  switch (effect.type) {
    case 'perk': {
      const value = effect.valuesByLevel ? effect.valuesByLevel[level - 1] : effect.value;
      addPerk({ perks: params.perks, perkId: effect.perkId, name: effect.perk, value, label, notes: params.notes, optionName: option.name });
      return;
    }
    case 'stagedPerk':
      addPerk({ perks: params.perks, perkId: effect.perkId, name: effect.perk, value: level, label, notes: params.notes, optionName: option.name });
      return;
    case 'stage':
      for (const scope of effect.scopes) params.stagesByScope[scope] = Math.max(params.stagesByScope[scope] ?? 0, level);
      return;
    case 'creaturesHit': {
      const extra = effect.extraTargetsByLevel ? effect.extraTargetsByLevel[level - 1] : effect.extraTargets;
      params.creaturesHitHints.push({ optionName: option.name, text: `${spellList(option)}: até +${extra ?? 1} alvo(s) por cast (salto extra). Aumente o número de criaturas dessa magia se a sua média não considera isso.` });
      return;
    }
    case 'area':
      params.creaturesHitHints.push({ optionName: option.name, text: `${spellList(option)}: ${AREA_HINT}` });
      return;
    case 'cooldown':
      params.cooldownHints.push({ optionName: option.name, text: `${effect.spells.join(', ')}: -${effect.seconds}s de cooldown. Se a magia passa a caber mais vezes no ciclo, aumente o ratio dela na rotação.` });
      return;
    case 'focusMastery':
      params.notes.push({ optionName: option.name, text: 'Adicione o perk "Focus mastery" com o id da magia lançada logo depois do focus spell (UE).' });
      return;
  }
}

function addPerk(params: {
  readonly perks: Map<number, PerkAccumulator>;
  readonly perkId: number | undefined;
  readonly name: string;
  readonly value: number | undefined;
  readonly label: string;
  readonly notes: WheelHint[];
  readonly optionName: string;
}): void {
  if (params.perkId === undefined || params.value === undefined) {
    params.notes.push({ optionName: params.optionName, text: `O TibiaTools não tem o perk "${params.name}": não entra no cálculo.` });
    return;
  }
  const current = params.perks.get(params.perkId);
  if (current) {
    current.value += params.value;
    current.from.push(params.label);
    return;
  }
  params.perks.set(params.perkId, { name: params.name, value: params.value, from: [params.label] });
}

function spellList(option: WheelOption): string {
  return (option.spells ?? [option.name]).join(', ');
}

function round(value: number): number {
  return Math.round(value * VALUE_ROUNDING) / VALUE_ROUNDING;
}
