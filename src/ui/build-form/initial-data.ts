import type { MetaCharm, MetaSpell, MetaStance, MetaVocation } from '../../models/meta.models.js';

/** URI of the build form View (MCP Apps `ui://` resource). */
export const BUILD_FORM_RESOURCE_URI = 'ui://tibia-damage/build-form.html';

/**
 * Data the `tibia_open_build_form` tool hands to the form, so it can render every list
 * without extra tool calls (weapons, perks and creatures are searched on demand).
 */
export interface BuildFormInitialData {
  readonly vocations: readonly MetaVocation[];
  readonly stances: readonly MetaStance[];
  readonly charms: readonly MetaCharm[];
  readonly spells: readonly MetaSpell[];
  /** Share link to load right away, when the player passed one. */
  readonly shareLink: string | null;
}
