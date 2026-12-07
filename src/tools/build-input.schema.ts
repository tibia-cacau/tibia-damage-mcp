import { z } from 'zod';
import type { BuildInput } from '../models/build-input.models.js';
import { CreaturesHitSource } from '../models/creatures-hit.models.js';
import type { VocationId } from '../models/meta.models.js';

const VOCATION_IDS = ['knight', 'paladin', 'sorcerer', 'druid', 'monk'] as const satisfies readonly VocationId[];
const IMBUEMENT_ELEMENTS = ['death', 'earth', 'energy', 'fire', 'ice'] as const;

const tierSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

/** Longest name accepted anywhere: fuzzy matching cost grows with the query length. */
export const MAX_NAME_LENGTH = 100;
const MAX_STANCES = 10;
const MAX_PERKS = 100;
const MAX_ROTATION_ENTRIES = 50;
const MAX_CREATURE_MIX_ENTRIES = 300;

/** A numeric id or a name (case/accent-insensitive; incantations and pt-BR nicknames accepted for spells). */
export const idOrNameSchema = z
  .union([z.number().int(), z.string().min(1).max(MAX_NAME_LENGTH)])
  .describe('Id numérico ou nome (sem diferenciar maiúsculas/acentos; magias aceitam encantamento e apelidos).');

function statSchema(description: string): z.ZodOptional<z.ZodNumber> {
  return z.number().min(0).optional().describe(description);
}

/** Character stats; skills, magic level and crit are the FINAL values shown in the client. */
export const statsInputSchema = z.object({
  vocation: z.enum(VOCATION_IDS).describe('Vocação do personagem.'),
  stances: z
    .array(idOrNameSchema)
    .max(MAX_STANCES)
    .optional()
    .describe('Posturas/buffs de vocação modelados (ex.: "Master of Flames", "Expose Weakness", "Virtue of Harmony").'),
  level: statSchema('Nível do personagem.'),
  bonus: statSchema('Bônus de dano flat da Wheel/gems (o número "+X" de dano base), não percentual.'),
  skill: statSchema('Skill de ataque FINAL da arma usada (axe/sword/club/distance/fist), já com buffs.'),
  magicLevel: statSchema('Magic level FINAL (com buffs e equipamentos).'),
  critChance: statSchema('Chance de crítico em % (ex.: 10 para 10%).'),
  critDamage: statSchema('Dano extra do crítico em % (ex.: 50 para +50%).'),
  fatalChance: statSchema('Chance de Fatal (Onslaught) em %.'),
  transcendenceChance: statSchema('Chance de Transcendence (Momentum avatar) em %.'),
  hitPoints: statSchema('Pontos de vida máximos (usados por Overpower).'),
  manaPoints: statSchema('Pontos de mana máximos (usados por Overflux).'),
  baseMagicLevel: statSchema('Magic level base, sem bônus (usado por Runic Mastery).'),
  axe: statSchema('Skill de axe final.'),
  club: statSchema('Skill de club final.'),
  sword: statSchema('Skill de sword final.'),
  fist: statSchema('Skill de fist final.'),
  distance: statSchema('Skill de distance final.'),
  shielding: statSchema('Skill de shielding final (Shield Bash/Slam).'),
  fishing: statSchema('Skill de fishing.'),
  imbuementElement: z.enum(IMBUEMENT_ELEMENTS).optional().describe('Elemento do imbuement de dano da arma.'),
  imbuementTier: tierSchema.optional().describe('Tier do imbuement de dano: 1, 2 ou 3 (10%, 25% ou 50%).'),
});

/** One equipment, Wheel or gem perk. */
export const perkInputSchema = z.object({
  perk: idOrNameSchema.describe('Perk (id ou nome; ver tibia_search_game_data resource=perks).'),
  value: z
    .number()
    .min(0)
    .describe('Valor na unidade do perk (valueDescription): % como no jogo (5 = +5%), flat, estágio 0–3 ou id de spell.'),
});

/** One spell of the rotation with its creatures hit and cast frequency. */
export const rotationInputSchema = z.object({
  spell: idOrNameSchema.describe('Magia, runa ou auto-ataque (id 1): id, nome ou encantamento ("exori gran").'),
  stage: tierSchema
    .optional()
    .describe('Estágio da Wheel que ativa a parte bônus (Executioner\'s Throw HP vermelho, laterais do beam, bursts HP verde, repetição do Spiritual Outburst, Divine Grenade). Omitido = só a parte base.'),
  creaturesHit: z
    .number()
    .min(0)
    .optional()
    .describe('Média de criaturas atingidas POR CAST (aceita fração). Em magias agrupadas é o total somando as partes.'),
  creaturesHitByPart: z
    .record(z.string(), z.number().min(0))
    .optional()
    .describe('Criaturas por parte, pela targetsLabel da API (ex.: {"Red HP": 2.5, "No bonus": 0.6} ou {"Central": 2.4, "Sides": 5.5}). Beams e Spiritual Outburst com estágio exigem os dois valores (o total não é dividido).'),
  creaturesHitFrom: z
    .union([z.literal(CreaturesHitSource.User), z.literal(CreaturesHitSource.Measured)])
    .optional()
    .describe('Origem de creaturesHit/creaturesHitByPart: "user" (padrão, número dito pelo jogador) ou "measured" (valor da suggestedRotation do tibia_measure_creatures_hit).'),
  ratio: z
    .number()
    .min(0)
    .optional()
    .describe('Quantas vezes a magia é lançada num ciclo completo da rotação (padrão 1). Ignorado no auto-ataque.'),
});

/** One creature of the hunt (the creature mix, NOT creatures hit). */
export const creatureMixInputSchema = z.object({
  creature: idOrNameSchema.describe('Criatura da hunt (id ou nome; aceita nomes em pt-BR).'),
  killRatio: z.number().min(0).optional().describe('Peso relativo de abates dessa criatura (padrão 1).'),
  charm: idOrNameSchema.optional().describe('Charm aplicado nessa criatura (Low Blow, Overpower, Enflame…).'),
  charmTier: tierSchema.optional().describe('Tier do charm (1–3). Obrigatório quando charm é informado.'),
});

/** Player-facing build accepted by the damage tools (see `BuildInput`). */
export const buildInputSchema = z
  .object({
    stats: statsInputSchema,
    weapon: idOrNameSchema.optional().describe('Arma (wand/rod para magos). Omitida = Fists.'),
    ammo: idOrNameSchema.optional().describe('Munição (paladin). Munição de área faz o auto-ataque atingir várias criaturas.'),
    shield: idOrNameSchema.optional().describe('Escudo ou spellbook (exige weapon).'),
    perks: z
      .array(perkInputSchema)
      .max(MAX_PERKS)
      .optional()
      .describe('Perks de equipamento, Wheel e gems. O mesmo perk repetido (fontes diferentes) tem os valores % ou flat somados, como o TibiaTools recomenda.'),
    rotation: z
      .array(rotationInputSchema)
      .max(MAX_ROTATION_ENTRIES)
      .optional().describe('Rotação de magias com criaturas atingidas por cast e frequência.'),
    creatureMix: z
      .array(creatureMixInputSchema)
      .max(MAX_CREATURE_MIX_ENTRIES)
      .optional()
      .describe('Mix de criaturas da hunt (resistências, armadura, charms). NÃO é o número de criaturas atingidas.'),
  })
  .describe('Build do personagem.');

/** Type produced by `buildInputSchema`; assignable to `BuildInput`. */
export type BuildInputSchemaValue = z.infer<typeof buildInputSchema>;

type AssertBuildInput<TValue extends BuildInput> = TValue;

/** Compile-time guard: fails to type-check if the schema output stops matching the `BuildInput` contract. */
export type BuildInputSchemaCheck = AssertBuildInput<BuildInputSchemaValue>;
