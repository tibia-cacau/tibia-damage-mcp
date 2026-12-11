import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { loadResolverAliases, resolveByIdOrName } from '../domain/name-resolver.js';
import { buildPerkIndex, buildWeaponProficiency, ProficiencyInfoReason, type ProficiencyEffect } from '../domain/weapon-proficiency.js';
import { MetaResourceName } from '../models/meta.models.js';
import type { ToolDependencies } from './tool-dependencies.js';
import { buildProvenance, buildToolError, buildToolErrorFromException, buildToolResult } from './tool-response.js';

/** MCP name of the weapon proficiency tool. */
export const WEAPON_PROFICIENCY_TOOL_NAME = 'tibia_weapon_proficiency';

const MAX_REFERENCE_LENGTH = 120;
const MAX_CANDIDATES_SHOWN = 5;

const DESCRIPTION = `Mostra a árvore de Weapon Proficiency de uma arma (dados da TibiaWiki): os níveis 1 a 7 e as opções de cada nível, cada uma já traduzida no perk do TibiaTools (perkId e valor) quando ela muda o dano.
Use para montar build.perks: em cada nível o jogador escolhe UMA opção; some as escolhidas em perks (mesmo perkId = some os valores).
Opções com "perk: null" (leech, cura, defesa, cooldown, dano contra boss, magias que o motor não tem) aparecem só para o jogador escolher; não entram no cálculo.
Personalização (Perk Shaping, Summer Update 2026): até 2 níveis podem ter o perk trocado por outro de uma lista própria (o 1º a partir do nível 3 de proficiência, o 2º com a arma dominada); o valor do perk trocado varia (refino). Nesses níveis pergunte ao jogador o efeito e o valor.`;

const inputSchema = {
  weapon: z
    .union([z.number().int().positive(), z.string().trim().min(1).max(MAX_REFERENCE_LENGTH)])
    .describe('Nome ou id da arma (ex.: "Sanguine Claws").'),
};

interface WeaponProficiencyArgs {
  readonly weapon: number | string;
}

const INFO_LABELS: Readonly<Record<ProficiencyInfoReason, string>> = {
  [ProficiencyInfoReason.Sustain]: 'leech/recuperação: não entra no dano',
  [ProficiencyInfoReason.Healing]: 'cura: não entra no dano',
  [ProficiencyInfoReason.Defence]: 'defesa/alcance: não entra no dano',
  [ProficiencyInfoReason.Cooldown]: 'cooldown: não entra no cálculo (pode mudar o ratio)',
  [ProficiencyInfoReason.NotModeled]: 'o motor do TibiaTools não calcula este efeito',
};

/** Registers `tibia_weapon_proficiency`: a weapon's proficiency tree mapped to engine perks. */
export function registerWeaponProficiencyTool(server: McpServer, deps: ToolDependencies): void {
  server.registerTool(
    WEAPON_PROFICIENCY_TOOL_NAME,
    { title: 'Weapon Proficiency de uma arma', description: DESCRIPTION, inputSchema },
    async (args) => handleWeaponProficiency({ args, deps }),
  );
}

function describeEffect(effect: ProficiencyEffect) {
  return effect.kind === 'perk'
    ? { perk: { id: effect.perkId, name: effect.perkName, value: effect.value }, info: null }
    : { perk: null, info: INFO_LABELS[effect.reason] };
}

async function handleWeaponProficiency(params: { readonly args: WeaponProficiencyArgs; readonly deps: ToolDependencies }): Promise<CallToolResult> {
  const { args, deps } = params;
  try {
    const catalog = await deps.meta.getCatalog();
    const resolved = resolveByIdOrName({ items: catalog.weapons, reference: args.weapon, aliases: loadResolverAliases(MetaResourceName.Weapons) });
    if (!resolved.isResolved) {
      const candidates = resolved.candidates.slice(0, MAX_CANDIDATES_SHOWN).map((candidate) => candidate.item.name);
      const hint = candidates.length > 0 ? ` Você quis dizer: ${candidates.join(', ')}?` : ' Busque o nome com tibia_search_game_data.';
      return buildToolError({ message: `Não reconheci a arma "${String(args.weapon)}".${hint}` });
    }

    const weapon = resolved.item;
    const tree = buildWeaponProficiency({ weapon, perkIndex: buildPerkIndex(catalog.perks) });
    const provenance = buildProvenance({ engineUrl: deps.config.tibiatoolsApiUrl, catalog });
    const data = {
      weapon: { id: weapon.id, name: weapon.name },
      table: tree?.table ?? null,
      levels: (tree?.levels ?? []).map((level) => ({
        level: level.level,
        options: level.options.map((option) => ({ index: option.index, text: option.text, ...describeEffect(option.effect) })),
      })),
    };

    const summary = tree
      ? `${weapon.name}: ${tree.levels.length} níveis de proficiência (tabela "${tree.table}" da TibiaWiki). Escolha uma opção por nível; ${countEngineOptions(data.levels)} opções entram no cálculo.`
      : `${weapon.name}: a TibiaWiki ainda não tem a árvore de proficiência desta arma. Peça ao jogador os perks escolhidos e use tibia_search_game_data (resource "perks").`;
    return buildToolResult({ summary, payload: { data, warnings: [], provenance } });
  } catch (error) {
    return buildToolErrorFromException(error);
  }
}

function countEngineOptions(levels: readonly { readonly options: readonly { readonly perk: unknown }[] }[]): number {
  return levels.flatMap((level) => level.options).filter((option) => option.perk !== null).length;
}
