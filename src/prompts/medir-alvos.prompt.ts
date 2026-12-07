import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { GuideResourceUri } from '../resources/guides.resource.js';
import {
  ANSWER_RULE,
  BUNDLE_SPLIT_RULE,
  CITE_SOURCE_RULE,
  TibiaToolName,
  buildUserPromptResult,
  formatRules,
} from './shared-rules.prompt.js';

export const MEDIR_ALVOS_PROMPT_NAME = 'medir_alvos';

const DESCRIPTION = 'Guia a medição da média de criaturas atingidas por spell com o Classificador (Porfz) e importa o resultado.';

/** Builds the `medir_alvos` prompt: log collection guide, Classificador hand-off, import. */
export function buildMedirAlvosPrompt(): GetPromptResult {
  const text = `Quero medir quantas criaturas cada spell minha pega por cast. Me guie, usando o resource ${GuideResourceUri.HowToMeasureCreaturesHit} como roteiro.

1. Configuração do cliente (uma vez): com o Tibia fechado, em %LOCALAPPDATA%\\Tibia\\packages\\Tibia\\conf\\config.ini, na seção [CHAT], definir só maxChatBacklogLength=10000 (fazer backup antes; não trocar o arquivo inteiro). Em party: desligar "Show status messages of others" em Options → Interface → Console.
2. Caçar 10 a 15 minutos (paladin: cerca de 30) e salvar o Server Log e o Local Chat juntos, no mesmo dia, com menos de 1 hora de diferença entre os saves.
3. Antes de eu abrir o Classificador, me avise: o site dele envia automaticamente ao ranking um resumo com o nome do personagem depois de cada classificação; os logs brutos só vão se eu clicar em Submit. Este servidor não guarda nada.
4. Classificar os dois logs em https://lucasporfz.github.io/classificador/ (Classificador, by Porfz).
5. Copiar a tabela de rotação SEM o cabeçalho do resumo que tem o nome do personagem, e colar aqui. Nunca colar o log bruto. Se eu mandar um print, transcreva os números e avise que foram transcritos.
6. Pergunte o tipo de hunt (área, boss ou mista). Se faltar algo que a tool pedir (multiplicador do Executioner's Throw, estágio do beam ou da Divine Grenade), pergunte ou confira pelos perks da minha build.
7. Chame ${TibiaToolName.MeasureCreaturesHit} com a tabela colada (source "classificador_text") e o tipo de hunt. Mostre, por spell: alvos por cast, número de casts e a confiança. Responda as perguntas (questions) que a tool devolver.
8. Se eu quiser, use os valores medidos em ${TibiaToolName.CalculateDamage} ou ${TibiaToolName.RankSpells} (eles valem para ESTA hunt; em outro spawn a média muda).

Regras:
${formatRules([CITE_SOURCE_RULE, BUNDLE_SPLIT_RULE, 'Credite a medição: "Medição: Classificador by Porfz (https://lucasporfz.github.io/classificador/)".', ANSWER_RULE])}`;

  return buildUserPromptResult({ description: DESCRIPTION, text });
}

/** Registers the `medir_alvos` prompt (no arguments). */
export function registerMedirAlvosPrompt(server: McpServer): void {
  server.registerPrompt(MEDIR_ALVOS_PROMPT_NAME, { title: 'Medir alvos', description: DESCRIPTION }, () => buildMedirAlvosPrompt());
}
