import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ANSWER_RULE,
  CITE_SOURCE_RULE,
  FINAL_STATS_RULE,
  SHARE_LINK_RULE,
  TibiaToolName,
  WHEEL_AREA_RULE,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

export const MELHOR_SPELL_PROMPT_NAME = 'melhor_spell';

const DESCRIPTION = 'Ranqueia as spells da build pelo dano por turno, para um número de criaturas atingidas por cast.';

/** Arguments of `melhor_spell` (MCP prompt arguments are always strings). */
export const MELHOR_SPELL_ARGS_SCHEMA = {
  creaturesHit: z
    .string()
    .optional()
    .describe('Média de criaturas atingidas por cast nas spells de área (ex.: "5" ou "5,5"). Vazio = estimar e citar a origem.'),
};

/** Parses a pt-BR or en number ("5,5" or "5.5"); returns `null` unless it is a positive finite number. */
export function parseCreaturesHitArgument(value: string | undefined): number | null {
  const normalized = value?.trim().replace(',', '.') ?? '';
  if (normalized === '') {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function describeCreaturesHitStep(rawValue: string | undefined): string {
  const creaturesHit = parseCreaturesHitArgument(rawValue);
  if (creaturesHit !== null) {
    return `Use creaturesHit = ${creaturesHit} (informado por mim, source "user") para as spells de área. Spells de alvo único continuam com 1.`;
  }

  const hasInvalidValue = (rawValue?.trim() ?? '') !== '';
  const prefix = hasInvalidValue ? `O valor "${rawValue}" não é um número de alvos válido. ` : '';
  return (
    `${prefix}Pergunte quantas criaturas as minhas spells de área costumam pegar por cast. ` +
    `Se eu não souber, use creaturesHit = "estimated" e diga de onde veio cada estimativa.`
  );
}

/** Builds the `melhor_spell` prompt for an optional creatures-hit value. */
export function buildMelhorSpellPrompt(args: { readonly creaturesHit?: string | undefined }): GetPromptResult {
  const text = `Quero saber qual spell rende mais dano para mim.

1. Pegue a minha build: se eu tiver um link da calculadora do TibiaTools, chame ${TibiaToolName.DecodeShareLink}; senão, pergunte vocação, level, arma, skill/magic level/crit e perks.
2. ${describeCreaturesHitStep(args.creaturesHit)}
3. Chame ${TibiaToolName.RankSpells} com a build e o número de alvos.
4. Explique o ranking: o critério é o dano por turno ocupado (dano por alvo × alvos ÷ turnos de cooldown), então spells de 2 turnos (Ultimate Explosions) são divididas por 2. Spells marcadas com method "requeried" não escalam em linha reta com o número de alvos e foram recalculadas pelo motor. O dano do charm elemental fica fora do ranking.
5. Mostre como o ranking muda com 1 alvo a mais e a menos nas primeiras posições; se a ordem inverter, diga que a resposta depende do número de alvos e sugira medir (prompt medir_alvos).

Regras:
${formatRules([CITE_SOURCE_RULE, WHEEL_AREA_RULE, FINAL_STATS_RULE, SHARE_LINK_RULE, ANSWER_RULE])}`;

  return buildUserPromptResult({ description: DESCRIPTION, text });
}

/** Registers the `melhor_spell` prompt with its optional `creaturesHit` argument. */
export function registerMelhorSpellPrompt(server: McpServer): void {
  server.registerPrompt(
    MELHOR_SPELL_PROMPT_NAME,
    { title: 'Melhor spell', description: DESCRIPTION, argsSchema: MELHOR_SPELL_ARGS_SCHEMA },
    (args) => buildMelhorSpellPrompt(args),
  );
}
