import { describe, expect, it } from 'vitest';
import {
  ADVANCED_SKILLS_RULE,
  ANSWER_RULE,
  BASE_CRIT_RULE,
  BUNDLE_SPLIT_RULE,
  CITE_SOURCE_RULE,
  CREATURES_HIT_VS_MIX_RULE,
  FAIR_COMPARISON_RULE,
  FINAL_STATS_RULE,
  GUIDE_SOURCE_RULE,
  ROTATION_CYCLE_RULE,
  ROTATION_RATIO_RULE,
  SHARE_LINK_RULE,
  SPECIAL_PERKS_RULE,
  TIBIATOOLS_GUIDE_URL,
  WEAPON_PROFICIENCY_RULE,
  WHEEL_AREA_RULE,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

describe('shared prompt rules', () => {
  describe('rule texts', () => {
    it('asks for final character-sheet values without double counting', () => {
      expect(FINAL_STATS_RULE).toMatch(/FINAIS da ficha/);
      expect(FINAL_STATS_RULE).toMatch(/conta em dobro/);
    });

    it('separates creaturesHit from creatureMix', () => {
      expect(CREATURES_HIT_VS_MIX_RULE).toContain('"creaturesHit"');
      expect(CREATURES_HIT_VS_MIX_RULE).toContain('"creatureMix"');
    });

    it('gives the enlarged Front Sweep example', () => {
      expect(WHEEL_AREA_RULE).toContain('Front Sweep ampliado pega cerca de 4 alvos, contra cerca de 2,5');
    });

    it('asks for the Executioner\'s Throw split', () => {
      expect(BUNDLE_SPLIT_RULE).toContain('quantos costumam estar com HP vermelho');
      expect(BUNDLE_SPLIT_RULE).toContain('78%');
    });

    it('lists every creatures-hit source', () => {
      expect(CITE_SOURCE_RULE).toMatch(/"user".*"measured".*"default".*"fallback-1"/);
    });

    it('asks to show the share link', () => {
      expect(SHARE_LINK_RULE).toContain('tibia_encode_share_link');
    });

    it('asks for the base crit instead of zero', () => {
      expect(BASE_CRIT_RULE).toContain('5% de chance e 10% de dano extra');
      expect(BASE_CRIT_RULE).toContain('botas com tier');
    });

    it('explains when off-type skills and base magic level are needed', () => {
      expect(ADVANCED_SKILLS_RULE).toContain('Deepling Staff');
      expect(ADVANCED_SKILLS_RULE).toContain('Runic Mastery');
    });

    it('maps weapon proficiency choices to ordinary perks', () => {
      expect(WEAPON_PROFICIENCY_RULE).toContain('não tem a árvore de proficiência de cada arma');
      expect(WEAPON_PROFICIENCY_RULE).toContain('"% <skill> fighting as extra damage for spells"');
      expect(WEAPON_PROFICIENCY_RULE).toContain('"<elemento> pierce (weapon)"');
      expect(WEAPON_PROFICIENCY_RULE).toContain('some tudo num valor só');
    });

    it('forbids inventing the rotation and points to tibia_build_rotation', () => {
      expect(ROTATION_CYCLE_RULE).toContain('Nunca invente a rotação');
      expect(ROTATION_CYCLE_RULE).toContain('GFoB → TFB → Chain → TFB');
      expect(ROTATION_CYCLE_RULE).toContain('tibia_build_rotation');
    });

    it('explains ratio proportions and the auto-attack', () => {
      expect(ROTATION_RATIO_RULE).toContain('2:1:1 dá o mesmo que 4:2:2');
      expect(ROTATION_RATIO_RULE).toContain('auto-attack');
    });

    it('covers perks with special values or requirements', () => {
      expect(SPECIAL_PERKS_RULE).toContain('Focus Mastery recebe como valor o id da spell');
      expect(SPECIAL_PERKS_RULE).toContain('campo stage');
      expect(SPECIAL_PERKS_RULE).toMatch(/Alpha Strike e Omega Strike só têm efeito com rotação E criaturas/);
      expect(SPECIAL_PERKS_RULE).toMatch(/Overpower e Overflux exigem hitPoints e manaPoints/);
    });

    it('asks to change one thing at a time and warns that DPT is not exp/h', () => {
      expect(FAIR_COMPARISON_RULE).toContain('mude uma coisa só entre A e B');
      expect(FAIR_COMPARISON_RULE).toContain('não exp/h');
    });

    it('points to the official calculator guide', () => {
      expect(GUIDE_SOURCE_RULE).toContain(TIBIATOOLS_GUIDE_URL);
      expect(TIBIATOOLS_GUIDE_URL).toBe('https://tibiatools.io/tools/calculator/guide');
    });

    it('requires the TibiaTools credit', () => {
      expect(ANSWER_RULE).toContain('Powered by TibiaTools (https://tibiatools.io), by Kikaro');
    });
  });

  describe('formatRules', () => {
    it('formats rules as a markdown list', () => {
      const text = formatRules(['a', 'b']);

      expect(text).toBe('- a\n- b');
    });
  });

  describe('buildUserPromptResult', () => {
    it('wraps the text in one user message', () => {
      const result = buildUserPromptResult({ description: 'desc', text: 'olá' });

      expect(result).toEqual({ description: 'desc', messages: [{ role: 'user', content: { type: 'text', text: 'olá' } }] });
    });
  });
});
