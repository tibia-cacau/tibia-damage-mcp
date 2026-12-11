/**
 * Weapon Proficiency trees: which perks each weapon offers at each proficiency level, and how
 * each option maps to a TibiaTools engine perk.
 *
 * Data: `src/data/weapon-proficiency.json`, generated from the TibiaWiki (fandom, CC BY-SA)
 * pages "Weapon Proficiency Tables" and "Template:Weapon Proficiency Name". It holds only the
 * option texts; this module parses them (e.g. "+4% critical extra damage" → perk
 * "Critical hit extra damage" = 4). Options that do not change damage (leech, healing, defence,
 * cooldown…) stay visible but carry no engine perk.
 */

import { z } from 'zod';
import proficiencyData from '../data/weapon-proficiency.json' with { type: 'json' };
import type { MetaPerk, MetaWeapon } from '../models/meta.models.js';
import { normalizeName } from './name-resolver.js';

const dataSchema = z.object({
  source: z.string(),
  license: z.string(),
  retrievedAt: z.string(),
  texts: z.array(z.string()),
  /** Table title → levels (index 0 = level 1) → indexes into `texts`. */
  tables: z.record(z.string(), z.array(z.array(z.number().int().nonnegative()))),
  /** Weapon name (as on the wiki) → table title. */
  weapons: z.record(z.string(), z.string()),
});

const DATA = dataSchema.parse(proficiencyData);

export const PROFICIENCY_SOURCE = DATA.source;
export const PROFICIENCY_LICENSE = DATA.license;

/** Why an option does not feed the engine. */
export enum ProficiencyInfoReason {
  /** Leech, mana/hit points on kill or hit. */
  Sustain = 'sustain',
  Healing = 'healing',
  Defence = 'defence',
  Cooldown = 'cooldown',
  /** A real damage effect the engine does not model (bosses, range, unlisted spells). */
  NotModeled = 'not-modeled',
}

export type ProficiencyEffect =
  | { readonly kind: 'perk'; readonly perkId: number; readonly perkName: string; readonly value: number }
  | { readonly kind: 'info'; readonly reason: ProficiencyInfoReason };

export interface ProficiencyOption {
  /** Position inside the level, stable for a given table. */
  readonly index: number;
  readonly text: string;
  readonly effect: ProficiencyEffect;
}

export interface ProficiencyLevel {
  /** 1-based proficiency level. */
  readonly level: number;
  readonly options: readonly ProficiencyOption[];
}

export interface WeaponProficiencyTree {
  readonly table: string;
  readonly levels: readonly ProficiencyLevel[];
}

const CHARGE_SUFFIX = /\s*\((?:charged|heavily charged|overcharged)\)\s*$/i;
const REPLICA_SET = /\bof (carving|mayhem|remedy)$/i;
const ELEMENTAL_REPLICA = /^(earth|energy|fiery|icy) /i;
const ELEMENTAL_REPLICA_SET: Readonly<Record<string, string>> = { earth: 'Earth', energy: 'Energy', fiery: 'Fire', icy: 'Ice' };
const REPLICA_TYPE_BY_SKILL: Readonly<Record<string, string>> = { axe: 'Axe', club: 'Club', sword: 'Sword', distance: 'Distance' };
/** Wands and rods have no skill in the engine data, only a damage type. */
const CASTER_TYPE = 'Caster';

const tableByWeapon = new Map(Object.entries(DATA.weapons).map(([name, table]) => [normalizeName(name), table]));

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

/**
 * Proficiency table of a weapon, following the wiki: the explicit list first, then charged
 * variants use the base weapon, and replica weapons ("Axe of Carving", "Fiery War Axe") use the
 * shared replica tables. Null when the wiki has no table for it.
 */
export function resolveProficiencyTable(weapon: Pick<MetaWeapon, 'name' | 'skill' | 'damageType'>): string | null {
  const baseName = weapon.name.replace(CHARGE_SUFFIX, '');
  const listed = tableByWeapon.get(normalizeName(baseName));
  if (listed) return listed;

  const type = weapon.skill ? REPLICA_TYPE_BY_SKILL[weapon.skill] : weapon.damageType ? CASTER_TYPE : undefined;
  if (!type) return null;
  const replicaSet = REPLICA_SET.exec(baseName)?.[1];
  const elemental = ELEMENTAL_REPLICA.exec(baseName)?.[1];
  const candidate = replicaSet
    ? `Replica ${capitalize(replicaSet)} ${type}`
    : elemental
      ? `Replica ${ELEMENTAL_REPLICA_SET[elemental.toLowerCase()] ?? ''} ${type}`
      : null;
  return candidate && DATA.tables[candidate] ? candidate : null;
}

// ---------------------------------------------------------------- option text → engine perk

const NUMBER = String.raw`([+-]?\d+(?:\.\d+)?)`;
const ELEMENTS = 'death|earth|energy|fire|holy|ice|physical';
const SKILLS = 'axe|club|sword|fist|distance';

interface EffectRule {
  readonly pattern: RegExp;
  /** Engine perk name for this match, or an info reason. */
  readonly resolve: (match: RegExpExecArray) => { readonly perkName: string; readonly valueGroup?: number } | ProficiencyInfoReason;
}

const lower = (text: string | undefined): string => (text ?? '').toLowerCase();

/** Ordered: the first matching rule wins. Perk names are TibiaTools `/meta/perks` names. */
const EFFECT_RULES: readonly EffectRule[] = [
  // Non-damage effects first ("% life leech for <spell>" must not reach the spell rules).
  { pattern: /(life|mana) leech|(mana|hit points) on (kill|hit)/i, resolve: () => ProficiencyInfoReason.Sustain },
  { pattern: /healing/i, resolve: () => ProficiencyInfoReason.Healing },
  { pattern: /cooldown/i, resolve: () => ProficiencyInfoReason.Cooldown },
  { pattern: new RegExp(`^${NUMBER} (defence|defence modifier|shielding|range)$`, 'i'), resolve: (match) => (lower(match[2]) === 'defence modifier' ? { perkName: 'Defense modifier' } : ProficiencyInfoReason.Defence) },

  { pattern: new RegExp(`^${NUMBER}% critical extra damage$`, 'i'), resolve: () => ({ perkName: 'Critical hit extra damage' }) },
  { pattern: new RegExp(`^${NUMBER}% critical hit chance$`, 'i'), resolve: () => ({ perkName: 'Critical hit chance' }) },
  { pattern: new RegExp(`^${NUMBER}% critical extra damage for auto-attacks$`, 'i'), resolve: () => ({ perkName: 'Critical % extra damage for auto-attacks' }) },
  { pattern: new RegExp(`^${NUMBER}% critical hit chance for auto-attacks$`, 'i'), resolve: () => ({ perkName: 'Critical hit chance for auto-attacks' }) },
  { pattern: new RegExp(`^${NUMBER}% critical extra damage for offensive runes$`, 'i'), resolve: () => ({ perkName: 'Critical % extra damage for runes' }) },
  { pattern: new RegExp(`^${NUMBER}% critical hit chance for offensive runes$`, 'i'), resolve: () => ({ perkName: 'Critical hit chance for runes' }) },
  { pattern: new RegExp(`^${NUMBER}% critical extra damage for (${ELEMENTS}) spells and runes$`, 'i'), resolve: (match) => ({ perkName: `Critical % extra damage for ${lower(match[2])} spells and runes` }) },
  { pattern: new RegExp(`^${NUMBER}% critical extra hit chance for (${ELEMENTS}) spells and runes$`, 'i'), resolve: (match) => ({ perkName: `${lower(match[2])} critical hit chance` }) },

  { pattern: new RegExp(`^${NUMBER} attack$`, 'i'), resolve: () => ({ perkName: '+ attack' }) },
  { pattern: new RegExp(`^${NUMBER} (${SKILLS}) fighting$`, 'i'), resolve: (match) => ({ perkName: `+ ${lower(match[2])} fighting` }) },
  { pattern: new RegExp(`^${NUMBER} magic level$`, 'i'), resolve: () => ({ perkName: '+ magic level' }) },
  { pattern: new RegExp(`^${NUMBER} (${ELEMENTS}) magic level$`, 'i'), resolve: (match) => ({ perkName: `+ ${lower(match[2])} magic level` }) },

  {
    pattern: new RegExp(`^${NUMBER}% of your (${SKILLS}) fighting as extra damage for (auto-attacks|your spells)$`, 'i'),
    resolve: (match) => ({ perkName: `% ${lower(match[2])} fighting as extra damage for ${lower(match[3]) === 'your spells' ? 'spells' : 'auto-attacks'}` }),
  },
  {
    pattern: new RegExp(`^${NUMBER}% of your (magic level|shielding|fishing) as extra damage for (auto-attacks|your spells)$`, 'i'),
    resolve: (match) => ({ perkName: `% ${lower(match[2])} as extra damage for ${lower(match[3]) === 'your spells' ? 'spells' : 'auto-attacks'}` }),
  },

  { pattern: new RegExp(`^${NUMBER}% armor penetration$`, 'i'), resolve: () => ({ perkName: 'Armor penetration' }) },
  // Proficiency pierce is the engine's "weapon" pierce: it does not affect charms.
  { pattern: new RegExp(`^${NUMBER}% (${ELEMENTS}) pierce$`, 'i'), resolve: (match) => ({ perkName: `${lower(match[2])} pierce (weapon)` }) },
  { pattern: new RegExp(`^${NUMBER}% hit chance$`, 'i'), resolve: () => ({ perkName: 'Hit chance' }) },
  { pattern: new RegExp(`^${NUMBER}% damage against targets above \\d+% hit points$`, 'i'), resolve: () => ({ perkName: 'Alpha Strike' }) },
  { pattern: new RegExp(`^${NUMBER}% damage against targets below \\d+% hit points$`, 'i'), resolve: () => ({ perkName: 'Omega Strike' }) },
  { pattern: /damage against bosses/i, resolve: () => ProficiencyInfoReason.NotModeled },
  { pattern: new RegExp(`^${NUMBER}% damage against (.+)$`, 'i'), resolve: (match) => ({ perkName: `Damage against ${match[2] ?? ''}` }) },
  {
    // "…fire a homing missile that deals Earth damage equal to 200% of your level": the engine takes the level %.
    pattern: new RegExp(`chance to fire a homing missile that deals (${ELEMENTS}) damage equal to (\\d+)% of your level`, 'i'),
    resolve: (match) => ({ perkName: `Homing missile (${lower(match[1])})`, valueGroup: 2 }),
  },

  { pattern: new RegExp(`^${NUMBER}% base damage for (.+)$`, 'i'), resolve: (match) => ({ perkName: `${match[2] ?? ''} base damage` }) },
  { pattern: new RegExp(`^${NUMBER}% critical extra damage for (.+)$`, 'i'), resolve: (match) => ({ perkName: `${match[2] ?? ''} critical hit damage` }) },
  { pattern: new RegExp(`^${NUMBER}% critical hit chance for (.+)$`, 'i'), resolve: (match) => ({ perkName: `${match[2] ?? ''} critical hit chance` }) },
];

/** Perk lookup by normalized name (the engine catalog). */
export type PerkIndex = ReadonlyMap<string, MetaPerk>;

export function buildPerkIndex(perks: readonly MetaPerk[]): PerkIndex {
  return new Map(perks.map((perk) => [normalizeName(perk.name), perk]));
}

/**
 * Engine perk of one option text, or why it has none. A rule that names a perk the engine does
 * not have (e.g. a low-level spell) becomes NotModeled.
 */
export function parseProficiencyEffect(text: string, perkIndex: PerkIndex): ProficiencyEffect {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  for (const rule of EFFECT_RULES) {
    const match = rule.pattern.exec(cleaned);
    if (!match) continue;
    const resolved = rule.resolve(match);
    if (typeof resolved === 'string') return { kind: 'info', reason: resolved };
    const perk = perkIndex.get(normalizeName(resolved.perkName));
    const value = Math.abs(Number(match[resolved.valueGroup ?? 1]));
    if (!perk || !Number.isFinite(value)) return { kind: 'info', reason: ProficiencyInfoReason.NotModeled };
    return { kind: 'perk', perkId: perk.id, perkName: perk.name, value };
  }
  return { kind: 'info', reason: ProficiencyInfoReason.NotModeled };
}

/** Proficiency tree of a weapon with every option parsed, or null when the wiki has none. */
export function buildWeaponProficiency(params: {
  readonly weapon: Pick<MetaWeapon, 'name' | 'skill' | 'damageType'>;
  readonly perkIndex: PerkIndex;
}): WeaponProficiencyTree | null {
  const table = resolveProficiencyTable(params.weapon);
  const levels = table ? DATA.tables[table] : undefined;
  if (!table || !levels) return null;
  return {
    table,
    levels: levels.map((textIndexes, levelIndex) => ({
      level: levelIndex + 1,
      options: textIndexes.map((textIndex, index) => {
        const text = DATA.texts[textIndex] ?? '';
        return { index, text, effect: parseProficiencyEffect(text, params.perkIndex) };
      }),
    })),
  };
}

/** Every distinct option text of the data (tests and coverage checks). */
export function allProficiencyTexts(): readonly string[] {
  return DATA.texts;
}
