import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ANSWER_RULE,
  BUNDLE_SPLIT_RULE,
  CITE_SOURCE_RULE,
  CREATURES_HIT_VS_MIX_RULE,
  FINAL_STATS_RULE,
  SHARE_LINK_RULE,
  TibiaToolName,
  WHEEL_AREA_RULE,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

export const ANALISAR_HUNT_PROMPT_NAME = 'analisar_hunt';

const DESCRIPTION = 'Analisa uma hunt: Hunt Analyser → mix de criaturas → alvos por spell → dano, citando a origem dos alvos.';

/** Builds the `analisar_hunt` prompt: parse the analyser, estimate targets, calculate, explain. */
export function buildAnalisarHuntPrompt(): GetPromptResult {
  const text = `Quero saber quanto dano eu dou numa hunt específica. Siga esta ordem:

1. Peça que eu cole o Hunt Analyser da hunt (a parte "Killed Monsters") e chame ${TibiaToolName.ParseHuntAnalyser}. Isso define o creatureMix (quais criaturas e em que proporção), NÃO o número de alvos. Se houver criaturas em "unmatched", me pergunte o nome certo ou busque com ${TibiaToolName.SearchGameData}.
2. Pegue a minha build: se eu tiver um link da calculadora do TibiaTools, chame ${TibiaToolName.DecodeShareLink}; senão, faça as perguntas do prompt montar_build.
3. Pergunte o tipo de hunt (área, boss ou mista), se eu caço solo ou em party e o nome do spawn.
4. Para cada spell da rotação, use nesta ordem de preferência: o número que eu disser; o que eu medir no Classificador (prompt medir_alvos e ${TibiaToolName.MeasureCreaturesHit}); a estimativa de ${TibiaToolName.EstimateCreaturesHit} (com vocação, spells, tipo de hunt, solo/party e spawn). Mostre a estimativa e a origem antes de calcular e pergunte se bate com o que eu vejo no jogo.
5. Chame ${TibiaToolName.CalculateDamage} com a build, o creatureMix e os números de alvos.
6. Explique o resultado: DPT, DPH, a contribuição de cada spell, o efeito das resistências das criaturas desta hunt, e a origem de cada número de alvos. Se algum veio de "fallback-1", diga claramente que é um palpite de 1 alvo e sugira medir.

Regras:
${formatRules([CREATURES_HIT_VS_MIX_RULE, CITE_SOURCE_RULE, FINAL_STATS_RULE, WHEEL_AREA_RULE, BUNDLE_SPLIT_RULE, SHARE_LINK_RULE, ANSWER_RULE])}`;

  return buildUserPromptResult({ description: DESCRIPTION, text });
}

/** Registers the `analisar_hunt` prompt (no arguments). */
export function registerAnalisarHuntPrompt(server: McpServer): void {
  server.registerPrompt(ANALISAR_HUNT_PROMPT_NAME, { title: 'Analisar hunt', description: DESCRIPTION }, () => buildAnalisarHuntPrompt());
}
