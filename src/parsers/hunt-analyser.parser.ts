/**
 * Parser of the in-game Hunting Session Analyser text (English and Portuguese clients).
 *
 * Reads only the session duration and the "Killed Monsters" section; every other section
 * (XP, loot, supplies, looted items…) is ignored and unknown lines are never echoed back.
 * The result is the CREATURE MIX of the hunt (which creatures, for resistances), not the
 * number of creatures each spell hits.
 *
 * Adapted from the project's own `shared-components/session-parser/session-parser.component.ts`
 * (same author), with the kill regex fixed to accept thousand separators ("1,234x").
 */

import { loadResolverAliases, normalizeName, resolveByIdOrName } from '../domain/name-resolver.js';
import { MetaResourceName, type MetaCreature } from '../models/meta.models.js';

/** One "Killed Monsters" line: the creature name as written by the client and its kill count. */
export interface HuntAnalyserKill {
  readonly name: string;
  readonly kills: number;
}

/** What the parser extracted from the pasted text. */
export interface ParsedHuntAnalyser {
  /** Session length in minutes ("Session: 01:21h" → 81); absent when the line is missing. */
  readonly durationMinutes?: number;
  readonly kills: readonly HuntAnalyserKill[];
  readonly hasKilledMonstersSection: boolean;
  /** Kill lines dropped because the section had more than `MAX_KILL_LINES` creatures. */
  readonly droppedKillLines: number;
}

/** One creature of the hunt, ready to be sent as `creatureMix` to the damage tools. */
export interface CreatureMixEntry {
  /** Catalog name when matched, otherwise the name as pasted (lowercase as the client writes it). */
  readonly creature: string;
  readonly creatureId: number | null;
  readonly kills: number;
  /** kills / total kills of the session (unmatched creatures included), rounded to 4 decimals. */
  readonly killRatio: number;
}

/** Creature mix of a session plus the names that matched no creature of the catalog. */
export interface CreatureMixResult {
  readonly creatureMix: readonly CreatureMixEntry[];
  readonly unmatched: readonly string[];
  readonly totalKills: number;
}

/** Upper bound of creature lines read from one paste; real sessions list a few dozen. */
export const MAX_KILL_LINES = 300;
/** Longest creature name accepted (the longest real ones have ~35 characters). */
export const MAX_CREATURE_NAME_LENGTH = 64;
/** Real Hunt Analyser lines stay under 100 characters; longer ones are skipped before any regex runs. */
export const MAX_LINE_LENGTH = 500;

const MINUTES_PER_HOUR = 60;
const RATIO_DECIMALS_FACTOR = 10_000;

/** Normalized headers of the kill section in the English and Portuguese clients. */
const KILLED_SECTION_HEADERS: ReadonlySet<string> = new Set([
  'killed monsters',
  'monstros mortos',
  'criaturas mortas',
  'monstros abatidos',
  'criaturas abatidas',
  'monstros derrotados',
  'criaturas derrotadas',
]);

const LINE_BREAK_PATTERN = /\r\n|\r|\n/;
const HEADER_SUFFIX = ':';
/** "Session: 01:21h" (EN) or "Sessão: 01:21h" (PT); "Session data: From…" is not a duration line. */
const DURATION_PATTERN = /^sess(?:ion|ão|ao)\s*:\s*(\d{1,4}):([0-5]\d)\s*h?$/iu;
/** "25x dragon", "1,234x dragon lord", "1.234 x dragon", "6×cave rat". */
const KILL_LINE_PATTERN = /^(\d{1,3}(?:[.,]\d{3})+|\d+)\s*[x×]\s*(\p{L}[\p{L}\p{M}'’ .\-()]*)$/u;
const THOUSAND_SEPARATOR_PATTERN = /[.,]/g;

/** Extracts the duration and the "Killed Monsters" lines of a Hunt Analyser paste. */
export function parseHuntAnalyser(text: string): ParsedHuntAnalyser {
  const lines = text.split(LINE_BREAK_PATTERN).map((line) => line.trim());
  const kills: HuntAnalyserKill[] = [];
  let durationMinutes: number | undefined;
  let hasKilledMonstersSection = false;
  let isInKilledSection = false;
  let droppedKillLines = 0;

  for (const line of lines) {
    if (line.length > MAX_LINE_LENGTH) {
      isInKilledSection = false;
      continue;
    }

    const duration = parseDurationMinutes(line);
    if (duration !== null) {
      durationMinutes = (durationMinutes ?? 0) + duration;
      isInKilledSection = false;
      continue;
    }

    if (isKilledSectionHeader(line)) {
      hasKilledMonstersSection = true;
      isInKilledSection = true;
      continue;
    }

    if (!isInKilledSection || line === '') {
      continue;
    }

    const kill = parseKillLine(line);
    if (!kill) {
      isInKilledSection = false;
      continue;
    }

    if (kill.kills === 0) {
      continue;
    }

    if (kills.length >= MAX_KILL_LINES) {
      droppedKillLines++;
      continue;
    }

    kills.push(kill);
  }

  const base = { kills, hasKilledMonstersSection, droppedKillLines };
  return durationMinutes === undefined ? base : { ...base, durationMinutes };
}

/**
 * Turns parsed kills into a creature mix resolved against the catalog.
 *
 * Matching: exact name (case/accent-insensitive) → de-pluralised name ("dragon lords") →
 * the shared resolver (aliases, confident fuzzy match). Lines resolving to the same creature are merged.
 */
export function buildCreatureMix(params: {
  readonly kills: readonly HuntAnalyserKill[];
  readonly creatures: readonly MetaCreature[];
}): CreatureMixResult {
  const creaturesByName = new Map(params.creatures.map((creature) => [normalizeName(creature.name), creature]));
  const aliases = loadResolverAliases(MetaResourceName.Creatures);
  const totalKills = params.kills.reduce((sum, kill) => sum + kill.kills, 0);
  const entriesByKey = new Map<string, { creature: string; creatureId: number | null; kills: number }>();

  for (const kill of params.kills) {
    const creature = matchCreature({ name: kill.name, creaturesByName, creatures: params.creatures, aliases });
    const key = creature ? `id:${creature.id}` : `name:${normalizeName(kill.name)}`;
    const current = entriesByKey.get(key);
    entriesByKey.set(key, {
      creature: creature?.name ?? kill.name,
      creatureId: creature?.id ?? null,
      kills: (current?.kills ?? 0) + kill.kills,
    });
  }

  const creatureMix = [...entriesByKey.values()]
    .map((entry) => ({ ...entry, killRatio: roundRatio(entry.kills / totalKills) }))
    .sort((left, right) => right.kills - left.kills);

  return {
    creatureMix,
    unmatched: creatureMix.filter((entry) => entry.creatureId === null).map((entry) => entry.creature),
    totalKills,
  };
}

function parseDurationMinutes(line: string): number | null {
  const match = DURATION_PATTERN.exec(line);
  if (!match) {
    return null;
  }

  const [, hours = '0', minutes = '0'] = match;
  return Number(hours) * MINUTES_PER_HOUR + Number(minutes);
}

/** `line` is already trimmed. A plain suffix check avoids a lazy regex that backtracked quadratically. */
function isKilledSectionHeader(line: string): boolean {
  if (!line.endsWith(HEADER_SUFFIX)) {
    return false;
  }

  const label = line.slice(0, -HEADER_SUFFIX.length).trimEnd();
  return KILLED_SECTION_HEADERS.has(normalizeName(label));
}

function parseKillLine(line: string): HuntAnalyserKill | null {
  const match = KILL_LINE_PATTERN.exec(line);
  if (!match) {
    return null;
  }

  const [, count = '', rawName = ''] = match;
  const name = rawName.trim().toLowerCase();
  const kills = Number(count.replace(THOUSAND_SEPARATOR_PATTERN, ''));
  if (name.length > MAX_CREATURE_NAME_LENGTH) {
    return null;
  }

  return { name, kills };
}

function matchCreature(params: {
  readonly name: string;
  readonly creaturesByName: ReadonlyMap<string, MetaCreature>;
  readonly creatures: readonly MetaCreature[];
  readonly aliases: Readonly<Record<string, number | string>>;
}): MetaCreature | undefined {
  const normalized = normalizeName(params.name);
  const exact = params.creaturesByName.get(normalized);
  if (exact) {
    return exact;
  }

  const singular = singularCandidates(normalized)
    .map((candidate) => params.creaturesByName.get(candidate))
    .find((creature) => creature !== undefined);
  if (singular) {
    return singular;
  }

  const resolved = resolveByIdOrName({ items: params.creatures, reference: params.name, aliases: params.aliases });
  return resolved.isResolved ? resolved.item : undefined;
}

/** English plural forms of the last word: "lords" → "lord", "witches" → "witch", "harpies" → "harpy". */
function singularCandidates(name: string): readonly string[] {
  const candidates: string[] = [];
  if (name.endsWith('ies')) {
    candidates.push(`${name.slice(0, -'ies'.length)}y`);
  }

  if (name.endsWith('es')) {
    candidates.push(name.slice(0, -'es'.length));
  }

  if (name.endsWith('s')) {
    candidates.push(name.slice(0, -'s'.length));
  }

  return candidates;
}

function roundRatio(ratio: number): number {
  return Math.round(ratio * RATIO_DECIMALS_FACTOR) / RATIO_DECIMALS_FACTOR;
}
