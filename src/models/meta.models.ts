/**
 * Game data served by the TibiaTools `/api/v1/meta/*` endpoints.
 *
 * Shapes mirror the live API (recorded in `test/fixtures/meta/*.json` on 2026-12-05).
 * Optional fields are optional in the API itself.
 */

export enum MetaResourceName {
  Vocations = 'vocations',
  Stances = 'stances',
  Weapons = 'weapons',
  Ammo = 'ammo',
  Shields = 'shields',
  Perks = 'perks',
  Spells = 'spells',
  Creatures = 'creatures',
  Charms = 'charms',
}

export type VocationId = 'knight' | 'paladin' | 'sorcerer' | 'druid' | 'monk';

export type Element = 'physical' | 'death' | 'earth' | 'energy' | 'fire' | 'holy' | 'ice';

export interface MetaVocation {
  readonly id: VocationId;
  readonly name: string;
}

export interface MetaStance {
  readonly id: number;
  readonly name: string;
  readonly effect: string;
  readonly vocation: VocationId;
  readonly selectable: boolean;
}

export interface MetaWeapon {
  readonly id: number;
  readonly name: string;
  readonly skill: string;
  readonly hands?: 'one' | 'two';
  readonly attack?: number;
  readonly ammoType?: string;
  readonly damage?: number;
  readonly damageType?: string;
  readonly vocations: readonly VocationId[];
}

export interface MetaAmmo {
  readonly id: number;
  readonly name: string;
  readonly type: string;
  readonly attack: number;
  readonly hitChance: number;
  readonly aoe: boolean;
}

export interface MetaShield {
  readonly id: number;
  readonly name: string;
  readonly defense: number;
}

export interface MetaPerk {
  readonly id: number;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly bonusType: string;
  readonly valueType: string;
  readonly valueDescription: string;
  readonly appliesToSpell: boolean;
  readonly revelation: boolean;
  readonly selectable: boolean;
  readonly vocations: readonly VocationId[];
}

export interface MetaSpell {
  readonly id: number;
  readonly name: string;
  readonly scope: string;
  readonly spellType: 'auto' | 'spell' | 'rune' | string;
  readonly element: string;
  readonly scalesWith: string;
  readonly stage?: number;
  readonly turnCooldown: number;
  /** Label of the target group this part hits (e.g. "Red HP", "No bonus", "Central", "Sides"). */
  readonly targetsLabel?: string;
  /** Every spell id sent together when this spell is selected (bundle). */
  readonly bundledSpellIds: readonly number[];
  /** Extra parts of a bundle are excluded from the ratio sum (`rotation-metrics.ts:6-9`). */
  readonly isExtra: boolean;
  readonly selectable: boolean;
  readonly vocations: readonly VocationId[];
}

export interface MetaCreature {
  readonly id: number;
  readonly name: string;
  readonly bestiaryClass?: string;
  readonly bestiaryLevel?: string;
  readonly hitpoints: number;
  readonly armor: number;
  readonly mitigation: number;
  readonly damageMods: Readonly<Record<Element, number>>;
}

export interface MetaCharm {
  readonly id: number;
  readonly name: string;
  readonly effect: string;
}

/** Envelope of every `/meta/{resource}` response. */
export interface MetaResourceResponse<TItem> {
  readonly resource: string;
  readonly description: string;
  readonly count: number;
  readonly items: readonly TItem[];
}

/** All game data the server needs, loaded once and cached. */
export interface MetaCatalog {
  readonly vocations: readonly MetaVocation[];
  readonly stances: readonly MetaStance[];
  readonly weapons: readonly MetaWeapon[];
  readonly ammo: readonly MetaAmmo[];
  readonly shields: readonly MetaShield[];
  readonly perks: readonly MetaPerk[];
  readonly spells: readonly MetaSpell[];
  readonly creatures: readonly MetaCreature[];
  readonly charms: readonly MetaCharm[];
  /** sha256 of the canonical JSON of all resources; changes when TibiaTools data changes. */
  readonly fingerprint: string;
  /** ISO-8601 time the data was fetched from the engine. */
  readonly fetchedAt: string;
  /** True when served from the disk/memory cache instead of a fresh fetch. */
  readonly isFromCache: boolean;
  /** True when the cache was expired but the engine was unreachable (stale-while-error). */
  readonly isStale: boolean;
}

/** Source of the game data (live engine, self-hosted fork, or fixtures in tests). */
export interface MetaRepository {
  getCatalog(): Promise<MetaCatalog>;
}
