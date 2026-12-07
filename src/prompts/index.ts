import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import { registerAnalisarHuntPrompt } from './analisar-hunt.prompt.js';
import { registerCompararEquipamentoPrompt } from './comparar-equipamento.prompt.js';
import { registerMedirAlvosPrompt } from './medir-alvos.prompt.js';
import { registerMelhorSpellPrompt } from './melhor-spell.prompt.js';
import { registerMontarBuildPrompt } from './montar-build.prompt.js';

/**
 * Registers the pt-BR prompts (slash commands, PLANO §5.3).
 *
 * The prompts are static text, so `deps` is unused today; it stays in the signature so every
 * `register*` entry point in `server.ts` has the same shape.
 */
export function registerPrompts(server: McpServer, _deps: ToolDependencies): void {
  registerMontarBuildPrompt(server);
  registerAnalisarHuntPrompt(server);
  registerMelhorSpellPrompt(server);
  registerCompararEquipamentoPrompt(server);
  registerMedirAlvosPrompt(server);
}
