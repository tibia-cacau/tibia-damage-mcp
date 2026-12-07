/**
 * Shared shapes of every tool output: warnings and provenance.
 */

export enum WarningCode {
  CreaturesHitFallbackOne = 'CREATURES_HIT_FALLBACK_ONE',
  CreaturesHitDefaultUsed = 'CREATURES_HIT_DEFAULT_USED',
  BundleTargetsSplitAssumed = 'BUNDLE_TARGETS_SPLIT_ASSUMED',
  BundleNoSublines = 'BUNDLE_NO_SUBLINES',
  EmptyShareLink = 'EMPTY_SHARE_LINK',
  MultistageUnprovenHits = 'MULTISTAGE_UNPROVEN_HITS',
  ExecOverkillRule = 'EXEC_OVERKILL_RULE',
  BeamMasteryCountingOpen = 'BEAM_MASTERY_COUNTING_OPEN',
  ZeroHitCastsExcluded = 'ZERO_HIT_CASTS_EXCLUDED',
  MeasuredContextMismatch = 'MEASURED_CONTEXT_MISMATCH',
  ExtraContentIgnored = 'EXTRA_CONTENT_IGNORED',
  TranscribedByAi = 'TRANSCRIBED_BY_AI',
  UnmodeledMechanics = 'UNMODELED_MECHANICS',
  MonkApproximation = 'MONK_APPROXIMATION',
  ElementalCharmUnattributed = 'ELEMENTAL_CHARM_UNATTRIBUTED',
  StaleGameData = 'STALE_GAME_DATA',
  NonLinearSpellRequeried = 'NON_LINEAR_SPELL_REQUERIED',
  DuplicatePerksMerged = 'DUPLICATE_PERKS_MERGED',
  AutoAttackRatioIgnored = 'AUTO_ATTACK_RATIO_IGNORED',
  AutoAttackTargetsIgnored = 'AUTO_ATTACK_TARGETS_IGNORED',
  NoCreatureMix = 'NO_CREATURE_MIX',
  UnmodeledSpell = 'UNMODELED_SPELL',
}

export interface ToolWarning {
  readonly code: WarningCode;
  /** Short explanation in Brazilian Portuguese, ready to show the player. */
  readonly message: string;
}

/** Credit and data-origin information attached to every tool output. */
export interface Provenance {
  readonly engine: string;
  readonly engineUrl: string;
  readonly licence: string;
  readonly metaFingerprint: string | null;
  readonly fetchedAt: string | null;
  readonly isFromCache: boolean;
  /** Human-readable credits, e.g. "Powered by TibiaTools (https://tibiatools.io), by Kikaro". */
  readonly credits: readonly string[];
}

/** Structured payload returned by every tool (also serialized as the text content). */
export interface ToolPayload<TData> {
  readonly data: TData;
  readonly warnings: readonly ToolWarning[];
  readonly provenance: Provenance;
}
