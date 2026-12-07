import { describe, expect, it, vi } from 'vitest';
import { loadFixtureCatalog } from '../../test/helpers/fixture-catalog.js';
import { Confidence, CreaturesHitSource } from '../models/creatures-hit.models.js';
import { estimateCreaturesHitReport } from './creatures-hit.js';

vi.mock('../constants/bundle-split.constants.js', () => ({
  BUNDLE_SPLIT_RULES: [
    {
      scope: 'exec-throw',
      bonusTargetsLabel: 'Red HP',
      baseTargetsLabel: 'No bonus',
      bonusShare: 0.5,
      confidence: Confidence.Low,
      basis: 'regra de teste',
      caveat: 'sem ressalva',
    },
    {
      scope: 'spiritual-outburst',
      bonusTargetsLabel: 'Repeat',
      baseTargetsLabel: 'Primary',
      bonusShare: 0.25,
      confidence: Confidence.Low,
      basis: 'regra de teste',
      caveat: 'sem ressalva',
    },
  ],
}));

const SPIRITUAL_OUTBURST_PRIMARY = 59;
const SPIRITUAL_OUTBURST_REPEAT_1 = 60;

describe('creatures-hit with a split rule of an unknown bonus label', () => {
  it('names the bonus part by its label in the split note and question', () => {
    const report = estimateCreaturesHitReport({
      catalog: loadFixtureCatalog(),
      vocation: 'monk',
      spellIds: [SPIRITUAL_OUTBURST_REPEAT_1],
      explicitValues: [{ spellId: SPIRITUAL_OUTBURST_PRIMARY, creaturesHit: 4, source: CreaturesHitSource.User, isBundleTotal: true }],
    });

    expect(report.estimates.map((estimate) => estimate.creaturesHit)).toEqual([3, 1]);
    expect(report.estimates[0]?.note).toContain('25% na parte "Repeat"');
    expect(report.questions[0]?.text).toContain('quantas estavam na parte "Repeat"');
  });
});
