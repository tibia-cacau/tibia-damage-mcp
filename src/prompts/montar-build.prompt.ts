import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ADVANCED_SKILLS_RULE,
  ANSWER_RULE,
  BASE_CRIT_RULE,
  BUNDLE_SPLIT_RULE,
  CITE_SOURCE_RULE,
  CREATURES_HIT_VS_MIX_RULE,
  FINAL_STATS_RULE,
  GUIDE_SOURCE_RULE,
  ROTATION_CYCLE_RULE,
  ROTATION_RATIO_RULE,
  SHARE_LINK_RULE,
  SPECIAL_PERKS_RULE,
  TibiaToolName,
  WEAPON_PROFICIENCY_RULE,
  WHEEL_AREA_RULE,
  WHEEL_IMPORT_RULE,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

export const MONTAR_BUILD_PROMPT_NAME = 'montar_build';

const DESCRIPTION = 'Entrevista o jogador para montar a build (stats finais, arma, perks, rotação, alvos) e calcula o dano.';

/** Builds the `montar_build` prompt: interview, resolve names, calculate, show the link. */
export function buildMontarBuildPrompt(): GetPromptResult {
  const text = `Quero calcular o dano do meu personagem de Tibia. Monte a build comigo, passo a passo.

0. Primeiro chame ${TibiaToolName.OpenBuildForm} (sem argumentos, ou com shareLink se eu já colei um link): ele abre um formulário com todas as etapas e me devolve o resultado no chat. Se o formulário abrir, espere eu preencher e depois explique o resultado que eu mandar. Se o seu app não mostrar o formulário, siga a entrevista abaixo em texto.
1. Pergunte se eu já tenho um link da calculadora do TibiaTools (https://tibiatools.io/tools/calculator?s=...). Se eu tiver, chame ${TibiaToolName.DecodeShareLink} e use a build decodificada como ponto de partida. Se vier isDefaultEmptyState = true, o link é a calculadora vazia: me avise e siga a entrevista.
2. Pergunte, poucas coisas por vez:
   - vocação e level;
   - arma (e munição ou escudo, se usar);
   - skill principal, magic level, crit chance e crit damage como aparecem na ficha do personagem; fatal e transcendence, se tiver;
   - proficiência da arma: quais perks escolhi em cada nível; chame ${TibiaToolName.WeaponProficiency} com a arma e me mostre as opções de cada nível para eu escolher (e pergunte se personalizei algum nível com Perk Shaping: aí peço o efeito e o valor);
   - Wheel of Destiny (antes da rotação, porque ela define o estágio de magias como Spiritual Outburst e Executioner's Throw): o link do planner do tibia.com; leia com ${TibiaToolName.ImportWheel};
   - stance, imbuements e perks de equipamento;
   - rotação: o ciclo que eu realmente uso, na ordem de cast (ex.: GFoB → TFB → Chain → TFB → Takedown). Se eu não souber descrever, chame ${TibiaToolName.BuildRotation} só com a vocação para listar os presets e me ofereça. Depois monte a rotação com ${TibiaToolName.BuildRotation} (sequence ou presetId) e use a saída "rotation" como build.rotation;
   - quantas criaturas cada spell de área costuma pegar (média por cast);
   - opcional: as criaturas da hunt (posso colar o Hunt Analyser; aí chame ${TibiaToolName.ParseHuntAnalyser}).
3. Resolva nomes de armas, munições, escudos, perks, spells, stances, criaturas e charms com ${TibiaToolName.SearchGameData}. Se der ambíguo, me mostre as opções em vez de chutar.
4. Se eu não souber o número de alvos de alguma spell, chame ${TibiaToolName.EstimateCreaturesHit} e me diga o valor sugerido e a origem antes de calcular. Se eu quiser medir de verdade, sugira o prompt medir_alvos.
5. Chame ${TibiaToolName.CalculateDamage} com a build completa.
6. Explique: dano por turno (DPT), dano por hit (DPH), quanto cada spell contribui, e os avisos.

Regras:
${formatRules([
  FINAL_STATS_RULE,
  BASE_CRIT_RULE,
  ADVANCED_SKILLS_RULE,
  WEAPON_PROFICIENCY_RULE,
  WHEEL_IMPORT_RULE,
  ROTATION_CYCLE_RULE,
  ROTATION_RATIO_RULE,
  SPECIAL_PERKS_RULE,
  CREATURES_HIT_VS_MIX_RULE,
  WHEEL_AREA_RULE,
  BUNDLE_SPLIT_RULE,
  CITE_SOURCE_RULE,
  SHARE_LINK_RULE,
  GUIDE_SOURCE_RULE,
  ANSWER_RULE,
])}`;

  return buildUserPromptResult({ description: DESCRIPTION, text });
}

/** Registers the `montar_build` prompt (no arguments). */
export function registerMontarBuildPrompt(server: McpServer): void {
  server.registerPrompt(MONTAR_BUILD_PROMPT_NAME, { title: 'Montar build', description: DESCRIPTION }, () => buildMontarBuildPrompt());
}
