import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGoldenCalls } from './helpers/fake-damage-engine.js';
import { callTool, connectTestSession, goldenShareLink, type TestSession } from './helpers/test-client.js';

/** Max deviation accepted between Σ approxShareOfDpt and the share the rows should explain. */
const SHARE_TOLERANCE = 0.005;
/** Links whose rows have no Low Blow/Savage Blow, so charm damage is fully outside the spell rows. */
const LINKS_WITH_EXACT_CHARM_SPLIT = new Set([2, 3]);

type CalculateStructured = {
  readonly data: {
    readonly summary: { readonly damagePerTurn: number; readonly damagePerHit: number; readonly damageFromCharms: number };
    readonly rotation: readonly { readonly approxShareOfDpt: number }[];
    readonly unattributedDpt: number;
  };
};

describe('golden share links (tibia_calculate_damage)', () => {
  let session: TestSession;

  beforeEach(async () => {
    session = await connectTestSession();
  });

  afterEach(async () => {
    await session.close();
  });

  describe.each(loadGoldenCalls().map((call) => ({ ...call, label: `link ${call.link} build ${call.build}` })))('$label', (golden) => {
    it('sends exactly the golden request and reports the golden summary', async () => {
      const result = await callTool({
        client: session.client,
        name: 'tibia_calculate_damage',
        args: { shareLink: goldenShareLink(golden.link), whichBuild: golden.build },
      });

      expect(result.isError ?? false).toBe(false);
      expect(session.engine.requests).toEqual([golden.request]);
      const { data } = result.structuredContent as CalculateStructured;
      expect(data.summary).toEqual({
        damagePerTurn: golden.response.summary.effectiveDamagePerTurn,
        damagePerHit: golden.response.summary.effectiveDamagePerHit,
        damageFromCharms: golden.response.summary.damageFromCharms,
      });
    });

    it('splits the DPT into row shares that, with the unattributed part, sum to 1', async () => {
      const result = await callTool({
        client: session.client,
        name: 'tibia_calculate_damage',
        args: { shareLink: goldenShareLink(golden.link), whichBuild: golden.build },
      });

      const { data } = result.structuredContent as CalculateStructured;
      const shareSum = data.rotation.reduce((sum, row) => sum + row.approxShareOfDpt, 0);
      const unattributedShare = data.unattributedDpt / data.summary.damagePerTurn;
      expect(shareSum + unattributedShare).toBeCloseTo(1, 2);
    });
  });

  describe.each(
    loadGoldenCalls()
      .filter((call) => LINKS_WITH_EXACT_CHARM_SPLIT.has(call.link))
      .map((call) => ({ ...call, label: `link ${call.link} build ${call.build}` })),
  )('$label (no Low Blow / Savage Blow)', (golden) => {
    it('explains the whole DPT with row shares plus the charm share', async () => {
      const result = await callTool({
        client: session.client,
        name: 'tibia_calculate_damage',
        args: { shareLink: goldenShareLink(golden.link), whichBuild: golden.build },
      });

      const { data } = result.structuredContent as CalculateStructured;
      const shareSum = data.rotation.reduce((sum, row) => sum + row.approxShareOfDpt, 0);
      const charmShare = data.summary.damageFromCharms / data.summary.damagePerTurn;
      expect(Math.abs(shareSum + charmShare - 1)).toBeLessThan(SHARE_TOLERANCE);
    });
  });
});
