import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { decodeWheelCode, extractWheelInput, WheelCodeError } from '../domain/wheel-code.js';
import { describeLevel, resolveWheelSelections } from '../domain/wheel-resolver.js';
import { attachPerkIds, summarizeWheel, WHEEL_OPTIONS, type WheelSummary } from '../domain/wheel-summary.js';
import type { PerkInput } from '../models/build-input.models.js';
import type { WheelHint, WheelOption, WheelResolution } from '../models/wheel.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the Wheel of Destiny import tool. */
export const IMPORT_WHEEL_TOOL_NAME = 'tibia_import_wheel';

const MAX_LINK_LENGTH = 4000;
const MAX_GRADES = 16;
const GRADE_LABELS = ['I', 'II', 'III', 'IV'] as const;
const SKILL_BONUS_CATEGORY = 'SkillBonus';

const DESCRIPTION = `Lê a Wheel of Destiny do jogador a partir do código/link do planner oficial do tibia.com (ex.: "...wheelofdestinyplanner&code=K1Y2…" ou só "K1Y2…") e traduz a roda em entradas do TibiaTools.
Saída:
- revelations (estágio de cada Revelation), convictions (augments I/II e outros perks) e gems (mods supremos com grau);
- buildPatch.perks: perks do TibiaTools da roda (base damage, critical hit damage, Combat Mastery…). SOME com os da proficiência e do equipamento em build.perks (mesmo id = some os valores);
- buildPatch.rotationStages: o stage (1–3) de cada magia com bônus da Wheel (Executioner's Throw, beams, bursts, Spiritual Outburst) — use em rotation[].stage; magia com estágio que não aparece aqui fica com stage 0;
- buildPatch.stats.bonus: o "Damage and Healing" flat da roda (Revelations +4/+9/+20 por estágio + 1 por gem vessel desbloqueado), como no planner — use em stats.bonus (não some com outro valor: é o mesmo bônus);
- creaturesHitHints (saltos/área extras: aumente o creaturesHit dessas magias), cooldownHints (o ratio pode subir) e notes (o que não entra no cálculo ou já está na ficha).
O código do tibia.com não guarda o grau das gems: sem gemGrades, vale grau IV (como no planner oficial). Pergunte o grau ao jogador e chame de novo se ele souber.`;

const inputSchema = {
  link: z.string().trim().min(1).max(MAX_LINK_LENGTH).describe('Link do planner do tibia.com ou só o código da roda.'),
  gemGrades: z
    .array(z.object({ supremeModId: z.number().int().nonnegative(), grade: z.number().int().min(1).max(4) }))
    .max(MAX_GRADES)
    .optional()
    .describe('Grau (1 = I … 4 = IV) de mods supremos, pelo supremeModId da saída "gems".'),
};

interface ImportWheelArgs {
  readonly link: string;
  readonly gemGrades?: readonly { readonly supremeModId: number; readonly grade: number }[] | undefined;
}

/** Registers `tibia_import_wheel`: Wheel of Destiny from a tibia.com planner code into engine perks. */
export function registerImportWheelTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    IMPORT_WHEEL_TOOL_NAME,
    { title: 'Importar Wheel of Destiny (tibia.com)', description: DESCRIPTION, inputSchema },
    async (args) => handleImportWheel({ args, deps }),
  );
}

async function handleImportWheel(params: { readonly args: ImportWheelArgs; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  const { args, deps } = params;
  try {
    const input = extractWheelInput(args.link);
    const wheel = decodeWheelCode(input.code);
    const gemGrades = Object.fromEntries((args.gemGrades ?? []).map((entry) => [`supreme:${entry.supremeModId}`, entry.grade - 1]));
    const summary = summarizeWheel({ wheel, gemGrades });
    const catalog = await deps.meta.getCatalog();
    const options = attachPerkIds(WHEEL_OPTIONS, catalog.perks);
    const resolution = resolveWheelSelections({ options, vocation: summary.vocation, selections: summary.selections });
    const data = buildData({ summary, resolution, options, source: input.source, code: wheel.code });
    const provenance = buildProvenance({ engineUrl: deps.config.tibiatoolsApiUrl, catalog });

    return buildToolResult({
      summary: describeImport(data.vocation, summary, resolution),
      payload: { data, warnings: [], provenance },
    });
  } catch (error) {
    if (error instanceof WheelCodeError) return buildToolError({ message: error.message });
    return buildToolErrorFromException(error);
  }
}

function buildData(params: {
  readonly summary: WheelSummary;
  readonly resolution: WheelResolution;
  readonly options: readonly WheelOption[];
  readonly source: string;
  readonly code: string;
}) {
  const { summary, resolution, options } = params;
  const optionsById = new Map(options.map((option) => [option.id, option]));
  const skillNotes: WheelHint[] = summary.convictions
    .filter((conviction) => conviction.category === SKILL_BONUS_CATEGORY)
    .map((conviction) => ({ optionName: conviction.name, text: `+${conviction.value}: já aparece na skill/magic level da ficha; não some de novo.` }));
  const otherGemNotes: WheelHint[] = summary.otherGemMods.map((name) => ({
    optionName: name,
    text: name.startsWith('Revelation Mastery')
      ? 'Soma pontos de promoção para essa Revelation (já considerado no estágio; o grau da gem muda a soma).'
      : 'Mod geral da gem: se for crítico, já aparece na ficha; leech/dodge não entram no dano.',
  }));
  const perks: PerkInput[] = resolution.perks.map((perk) => ({ perk: perk.perkId, value: perk.value }));

  return {
    source: params.source,
    code: params.code,
    vocation: summary.vocation,
    spentPoints: summary.spentPoints,
    revelations: summary.revelations.map((revelation) => ({ name: revelation.name, stage: revelation.stage, points: revelation.points })),
    damageHealing: summary.damageHealing,
    convictions: summary.selections
      .map((selection) => optionsById.get(selection.optionId))
      .filter((option): option is WheelOption => option !== undefined && option.kind !== 'revelation' && option.kind !== 'gem')
      .map((option) => {
        const level = summary.selections.find((selection) => selection.optionId === option.id)?.level ?? 1;
        return { name: option.name, level, effect: describeLevel(option, level) };
      }),
    gems: summary.gems.map((gem) => ({ vessel: gem.vessel, supremeModId: gem.supremeModId, mod: gem.supremeModName, grade: GRADE_LABELS[gem.grade] ?? 'IV' })),
    perks: resolution.perks,
    stages: resolution.stagesByScope,
    creaturesHitHints: resolution.creaturesHitHints,
    cooldownHints: resolution.cooldownHints,
    notes: [...resolution.notes, ...skillNotes, ...otherGemNotes],
    isFocusMasterySelected: resolution.isFocusMasterySelected,
    buildPatch: { perks, rotationStages: resolution.stagesByScope, stats: { bonus: summary.damageHealing.total } },
  };
}

function describeImport(vocation: string, summary: WheelSummary, resolution: WheelResolution): string {
  const revelations = summary.revelations.filter((revelation) => revelation.stage > 0).map((revelation) => `${revelation.name} ${revelation.stage}`);
  const perks = resolution.perks.map((perk) => `${perk.name} ${perk.value}`);
  return [
    `Roda de ${vocation} (${summary.spentPoints} pontos).`,
    revelations.length > 0 ? `Revelations: ${revelations.join(', ')}.` : 'Nenhuma Revelation ativa.',
    `Damage and Healing: +${summary.damageHealing.total} (Revelations ${summary.damageHealing.revelations} + gem vessels ${summary.damageHealing.vessels}) → stats.bonus.`,
    perks.length > 0 ? `Perks para o TibiaTools: ${perks.join('; ')}.` : 'Nenhum perk de dano.',
    summary.gems.length > 0 ? `${summary.gems.length} gem(s) com mod supremo (grau IV se não informado).` : '',
  ]
    .filter((line) => line !== '')
    .join(' ');
}
