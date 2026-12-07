/**
 * Contract of `src/domain/name-resolver.ts` (implemented separately).
 *
 * The resolver turns an `IdOrName` into a catalog item. Matching is case- and
 * accent-insensitive, ignores punctuation, and also accepts:
 * - spell incantations (`exori gran`) via `src/data/incantations.json`;
 * - pt-BR aliases via `src/data/aliases.pt-br.json`.
 */

import type { IdOrName } from './build-input.models.js';

export interface NamedItem {
  readonly id: number | string;
  readonly name: string;
}

export interface ScoredItem<TItem extends NamedItem> {
  readonly item: TItem;
  /** 1 = exact match; lower values are fuzzier. */
  readonly score: number;
}

export type ResolveResult<TItem extends NamedItem> =
  | { readonly isResolved: true; readonly item: TItem }
  | { readonly isResolved: false; readonly reference: IdOrName; readonly candidates: readonly ScoredItem<TItem>[] };

export interface ResolveParams<TItem extends NamedItem> {
  readonly items: readonly TItem[];
  readonly reference: IdOrName;
  /** Extra name → id map (incantations, aliases) consulted before fuzzy matching. */
  readonly aliases?: Readonly<Record<string, number | string>>;
  /** Max candidates returned when unresolved (default 5). */
  readonly candidateLimit?: number;
}

export interface SearchParams<TItem extends NamedItem> {
  readonly items: readonly TItem[];
  readonly query: string;
  readonly limit: number;
  readonly aliases?: Readonly<Record<string, number | string>>;
}
