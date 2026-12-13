import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PACKAGE_NAME, PACKAGE_VERSION } from './constants/app.constants.js';
import { registerPrompts } from './prompts/index.js';
import { registerResources } from './resources/index.js';
import { registerBuildRotationTool } from './tools/build-rotation.tool.js';
import { registerCalculateDamageTool } from './tools/calculate-damage.tool.js';
import { registerDecodeShareLinkTool } from './tools/decode-share-link.tool.js';
import { registerEncodeShareLinkTool } from './tools/encode-share-link.tool.js';
import { registerEstimateCreaturesHitTool } from './tools/estimate-creatures-hit.tool.js';
import { registerHuntReportTool } from './tools/hunt-report.tool.js';
import { registerImportWheelTool } from './tools/import-wheel.tool.js';
import { registerMeasureCreaturesHitTool } from './tools/measure-creatures-hit.tool.js';
import { registerOpenBuildFormTool } from './tools/open-build-form.tool.js';
import { registerParseHuntAnalyserTool } from './tools/parse-hunt-analyser.tool.js';
import { registerRankSpellsTool } from './tools/rank-spells.tool.js';
import { registerSearchGameDataTool } from './tools/search-game-data.tool.js';
import { registerWeaponProficiencyTool } from './tools/weapon-proficiency.tool.js';
import type { ToolDependencies } from './tools/tool-dependencies.js';

const SERVER_INSTRUCTIONS = `Calcula dano de personagens de Tibia com o motor do TibiaTools (by Kikaro) e uma camada de "criaturas atingidas por cast".
- Sempre cite de onde veio cada número de criaturas atingidas (campo source: user, measured, default, fallback-1).
- "creaturesHit" = média de criaturas atingidas por cast de cada spell; "creatureMix" = quais criaturas a hunt tem. Não confunda os dois.
- Para montar uma build do zero, abra o formulário com tibia_open_build_form; se o app não mostrar janelas, faça a entrevista em texto.
- Nunca invente a rotação: monte-a com tibia_build_rotation a partir do ciclo que o jogador usa (ou de um preset).
- Proficiência da arma: mostre a árvore da arma com tibia_weapon_proficiency e pergunte qual opção o jogador escolheu em cada nível (e se algum nível foi personalizado).
- Wheel of Destiny: peça o link/código do planner do tibia.com antes da rotação e leia com tibia_import_wheel; use buildPatch.perks, rotationStages e stats.bonus (Damage and Healing da roda) no cálculo.
- Tabela do Classificador (by Porfz): para ver a hunt em gráficos, gere o relatório com tibia_hunt_report; para usar as criaturas medidas no cálculo, use tibia_measure_creatures_hit.
- Skills, magic level e crit devem ser os valores FINAIS da ficha do personagem (não some buffs de novo).
- Mostre os avisos (warnings) relevantes e o crédito ao TibiaTools.
- Responda ao jogador em português do Brasil.`;

/** Creates the MCP server with every tool, resource and prompt registered. */
export function createServer(dependencies: ToolDependencies): McpServer {
  const server = new McpServer({ name: PACKAGE_NAME, version: PACKAGE_VERSION }, { instructions: SERVER_INSTRUCTIONS });

  registerSearchGameDataTool(server, dependencies);
  registerBuildRotationTool(server, dependencies);
  registerCalculateDamageTool(server, dependencies);
  registerDecodeShareLinkTool(server, dependencies);
  registerEncodeShareLinkTool(server, dependencies);
  registerEstimateCreaturesHitTool(server, dependencies);
  registerRankSpellsTool(server, dependencies);
  registerParseHuntAnalyserTool(server, dependencies);
  registerMeasureCreaturesHitTool(server, dependencies);
  registerHuntReportTool(server, dependencies);
  registerImportWheelTool(server, dependencies);
  registerWeaponProficiencyTool(server, dependencies);
  registerOpenBuildFormTool(server, dependencies);
  registerResources(server, dependencies);
  registerPrompts(server, dependencies);

  return server;
}
