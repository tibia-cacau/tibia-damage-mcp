import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ADVANCED_SKILLS_RULE,
  ANSWER_RULE,
  BASE_CRIT_RULE,
  CITE_SOURCE_RULE,
  FAIR_COMPARISON_RULE,
  FINAL_STATS_RULE,
  GUIDE_SOURCE_RULE,
  SHARE_LINK_RULE,
  SPECIAL_PERKS_RULE,
  TibiaToolName,
  WEAPON_PROFICIENCY_RULE,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

export const COMPARAR_EQUIPAMENTO_PROMPT_NAME = 'comparar_equipamento';

const DESCRIPTION = 'Compara a build atual com a mesma build usando outro item (arma, munição, escudo ou equipamento com perks).';
const MAX_ITEM_NAME_LENGTH = 100;

/** Arguments of `comparar_equipamento`. */
export const COMPARAR_EQUIPAMENTO_ARGS_SCHEMA = {
  item: z
    .string()
    .trim()
    .min(1)
    .max(MAX_ITEM_NAME_LENGTH)
    .describe('Nome do item novo que o jogador quer comparar com o atual (ex.: "Sanguine Razor").'),
};

/** Builds the `comparar_equipamento` prompt for one candidate item. */
export function buildCompararEquipamentoPrompt(args: { readonly item: string }): GetPromptResult {
  const text = `Quero saber se vale a pena trocar meu equipamento atual por: ${args.item}.

1. Pegue a minha build atual (build A): se eu tiver um link da calculadora do TibiaTools, chame ${TibiaToolName.DecodeShareLink}; senão, faça as perguntas do prompt montar_build.
2. Busque o item com ${TibiaToolName.SearchGameData} (weapons, ammo ou shields; se for outro equipamento, procure os perks dele em perks). Se houver mais de um resultado, me pergunte qual.
3. Monte a build B = build A com o item trocado:
   - o motor usa só o ataque da arma: os +skill, +crit e perks do item novo entram nos stats ou nos perks, e os do item antigo saem;
   - pergunte quais perks/imbuements o item novo vai ter e, se for arma, quais perks de proficiência vou escolher nela (os da arma antiga saem);
   - mantenha iguais a rotação, os números de alvos (creaturesHit) e o creatureMix nas duas builds, para a comparação ser justa.
4. Chame ${TibiaToolName.CalculateDamage} para a build A e para a build B.
5. Chame ${TibiaToolName.EncodeShareLink} com buildA e buildB (nome da comparação: "atual vs ${args.item}") e me mostre o link para eu conferir lado a lado no site.
6. Mostre DPT e DPH das duas builds, a diferença em % e quais spells mudaram mais. Se a diferença for menor que a incerteza dos números de alvos, diga que o resultado é um empate técnico.

Regras:
${formatRules([
  FINAL_STATS_RULE,
  BASE_CRIT_RULE,
  ADVANCED_SKILLS_RULE,
  SPECIAL_PERKS_RULE,
  WEAPON_PROFICIENCY_RULE,
  FAIR_COMPARISON_RULE,
  CITE_SOURCE_RULE,
  SHARE_LINK_RULE,
  GUIDE_SOURCE_RULE,
  ANSWER_RULE,
])}`;

  return buildUserPromptResult({ description: DESCRIPTION, text });
}

/** Registers the `comparar_equipamento` prompt with its required `item` argument. */
export function registerCompararEquipamentoPrompt(server: McpServer): void {
  server.registerPrompt(
    COMPARAR_EQUIPAMENTO_PROMPT_NAME,
    { title: 'Comparar equipamento', description: DESCRIPTION, argsSchema: COMPARAR_EQUIPAMENTO_ARGS_SCHEMA },
    (args) => buildCompararEquipamentoPrompt(args),
  );
}
