import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { buildHuntReport, type HuntReport } from '../domain/hunt-report.js';
import { ClassificadorParseError } from '../parsers/classificador-table.parser.js';
import { HUNT_REPORT_HTML } from '../ui/generated/hunt-report.html.js';
import { HUNT_REPORT_RESOURCE_URI } from '../ui/hunt-report/resource.js';
import { CLASSIFICADOR_URL, MAX_TEXT_BYTES } from './measure-creatures-hit.tool.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the tool that turns the Classificador table into a visual hunt report. */
export const HUNT_REPORT_TOOL_NAME = 'tibia_hunt_report';

const TOO_LARGE_MESSAGE = 'Texto maior que 64 KB. Cole só a tabela de resultados do Classificador, não o log bruto.';

const DESCRIPTION = `Gera um RELATÓRIO visual da hunt (janela dentro do chat, MCP Apps) a partir da tabela de resultados do Classificador (by Porfz, ${CLASSIFICADOR_URL}): resumo, composição do dano, tabela da rotação (turnos, uptime, hits méd, dano por hit sem e com crítico, ganho do crítico, dano efetivo por turno, dano total) e gráficos de criaturas atingidas, dano por hit e uptime por componente.
Entrada: text = a tabela copiada do Classificador (PT ou EN, com ou sem cabeçalho; até 64 KB). NUNCA envie o Server Log nem o Local Chat brutos. O nome do personagem é ignorado.
Sem os logs brutos não há dados por turno: o relatório não traz histogramas nem gráficos turno a turno.
Se o seu app não mostrar a janela, use o resumo em texto do resultado. Para usar as criaturas medidas num cálculo, chame tibia_measure_creatures_hit com a mesma tabela. Cite sempre o Classificador (Porfz).`;

const inputSchema = {
  text: z.string().min(1).max(MAX_TEXT_BYTES, TOO_LARGE_MESSAGE).describe('Tabela de resultados copiada do Classificador.'),
};

const integerFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const decimalFormat = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

/** Registers the hunt report View (ui:// resource) and the tool that opens it. */
export function registerHuntReportTool(server: McpServer, deps: ToolDependencies): void {
  registerAppResource(
    server,
    'hunt-report',
    HUNT_REPORT_RESOURCE_URI,
    { mimeType: RESOURCE_MIME_TYPE, description: 'Relatório visual da hunt medida pelo Classificador.' },
    async (): Promise<ReadResourceResult> => ({
      contents: [{ uri: HUNT_REPORT_RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: HUNT_REPORT_HTML }],
    }),
  );

  registerAppTool(
    server,
    HUNT_REPORT_TOOL_NAME,
    { title: 'Relatório da hunt (Classificador)', description: DESCRIPTION, inputSchema, _meta: { ui: { resourceUri: HUNT_REPORT_RESOURCE_URI } } },
    async (args: { readonly text: string }) => handleHuntReport({ text: args.text, deps }),
  );
}

function handleHuntReport(params: { readonly text: string; readonly deps: ToolDependencies }): CallToolResult {
  try {
    const report = buildHuntReport(params.text);

    return buildToolResult({
      summary: buildSummary(report),
      payload: {
        data: report,
        warnings: [],
        provenance: buildProvenance({ engineUrl: params.deps.config.tibiatoolsApiUrl, catalog: null, isClassificadorUsed: true }),
      },
    });
  } catch (error) {
    if (error instanceof ClassificadorParseError) {
      return buildToolError({ message: error.message, details: { kind: error.kind } });
    }

    return buildToolErrorFromException(error);
  }
}

/** Text version of the report, for apps that do not show the View. */
export function buildSummary(report: HuntReport): string {
  const header = [
    'Relatório da hunt (Classificador by Porfz)',
    [report.vocation, report.window ? `${report.window.start}–${report.window.end}` : null, report.totalTurns === null ? null : `${report.totalTurns} turnos`]
      .filter((item) => item !== null)
      .join(' · '),
    report.totalDamage === null ? null : `Dano total: ${integerFormat.format(report.totalDamage)}`,
    report.effectivePerTurn === null ? null : `Dano efetivo por turno: ${decimalFormat.format(report.effectivePerTurn)}`,
  ].filter((line) => line !== null && line !== '');
  const rows = report.components.map((component) =>
    [
      component.label,
      `${component.turns}${component.uptime === null ? '' : ` (${decimalFormat.format(component.uptime)}%)`}`,
      decimalFormat.format(component.hitsMean),
      formatOptional(component.perHitNoCrit, integerFormat),
      formatOptional(component.perHitWithCrit, integerFormat),
      formatOptional(component.effectivePerTurn, decimalFormat),
      component.share === null ? '—' : `${decimalFormat.format(component.share)}%`,
    ].join(' | '),
  );

  return [
    ...header,
    '',
    'componente | turnos (uptime) | hits méd | dano/hit sem crit | dano/hit com crit | efetivo/turno | % do dano',
    ...rows,
  ].join('\n');
}

function formatOptional(value: number | null, format: Intl.NumberFormat): string {
  return value === null ? '—' : format.format(value);
}
