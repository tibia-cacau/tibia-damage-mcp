import type { GetPromptResult } from '@modelcontextprotocol/sdk/types.js';
import { TIBIATOOLS_CREDIT } from '../constants/app.constants.js';

/** Tool names the prompts tell the assistant to call (registered by `src/tools/*.tool.ts`). */
export enum TibiaToolName {
  SearchGameData = 'tibia_search_game_data',
  DecodeShareLink = 'tibia_decode_share_link',
  EncodeShareLink = 'tibia_encode_share_link',
  CalculateDamage = 'tibia_calculate_damage',
  EstimateCreaturesHit = 'tibia_estimate_creatures_hit',
  RankSpells = 'tibia_rank_spells',
  ParseHuntAnalyser = 'tibia_parse_hunt_analyser',
  MeasureCreaturesHit = 'tibia_measure_creatures_hit',
  BuildRotation = 'tibia_build_rotation',
  OpenBuildForm = 'tibia_open_build_form',
  ImportWheel = 'tibia_import_wheel',
  WeaponProficiency = 'tibia_weapon_proficiency',
}

/** Rule: stats come from the character sheet, already including buffs and equipment. */
export const FINAL_STATS_RULE =
  'Skill, magic level, crit chance e crit damage são os valores FINAIS da ficha do personagem (Skills, com tudo equipado). ' +
  'Não some de novo buffs nem perks que já estão nesses números (utito, Sharpshooter, +skill ou +crit de equipamento): isso conta em dobro. ' +
  'O motor usa só o ataque da arma; +skill e +crit da arma entram uma vez só. ' +
  'Se o mesmo perk vem de várias fontes (ex.: gema 5% + arma 4%), some e informe o total (9%).';

/** URL of the TibiaTools calculator guide the filling rules below are based on. */
export const TIBIATOOLS_GUIDE_URL = 'https://tibiatools.io/tools/calculator/guide';

/** Rule (TibiaTools guide): every character has base crit; fatal/transcendence come from the skills window. */
export const BASE_CRIT_RULE =
  'Todo personagem tem crit base de 5% de chance e 10% de dano extra: mesmo sem imbuement de crit, informe pelo menos 5 e 10 (nunca 0). ' +
  'Fatal e transcendence: os valores da janela de skills, que já incluem as botas com tier.';

/** Rule (TibiaTools guide): when the off-type skills and base magic level are needed. */
export const ADVANCED_SKILLS_RULE =
  'As outras skills (axe, club, sword, fist, distance, shielding) só são necessárias quando a arma tem um perk que escala com uma skill ' +
  'diferente da dela (ex.: Deepling Staff tem perks de fist; Deepling Ceremonial Dagger, de sword; Falcon Bow, de shielding). ' +
  'O base magic level só importa para o Runic Mastery.';

/**
 * Rule: weapon proficiency. TibiaTools has no per-weapon proficiency tree; every chosen
 * proficiency perk is sent as an ordinary perk (see the `/meta/perks` families below).
 */
export const WEAPON_PROFICIENCY_RULE =
  'Proficiência da arma: o TibiaTools não tem a árvore de proficiência de cada arma, então cada perk escolhido entra como um perk comum. ' +
  'Pergunte quais perks o jogador escolheu em cada nível da proficiência da arma e ache cada um com tibia_search_game_data (resource perks): ' +
  '"% <skill> fighting as extra damage for spells" ou "for auto-attacks", "+ attack", "Damage against <classe>", "<elemento> pierce (weapon)", ' +
  '"Homing missile", "Armor penetration", "Hit chance", "Charm upgrade", dano base ou crítico de uma spell. ' +
  'Se o bônus (+skill, +crit) já aparece na ficha, não some de novo; se o mesmo perk também vem de gema ou da Wheel, some tudo num valor só. ' +
  'Para decidir entre dois perks da proficiência, compare build A e build B mudando só esse perk.';

/** Rule: the Wheel of Destiny comes from the official planner code, read by the import tool. */
export const WHEEL_IMPORT_RULE =
  'Wheel of Destiny: peça o link do planner oficial do tibia.com (botão de copiar link do planner; ou só o código, ex.: "K1Y2…") antes de montar a rotação, ' +
  `e leia com ${TibiaToolName.ImportWheel}. Some buildPatch.perks com os perks da proficiência e do equipamento (mesmo id = some os valores), ` +
  'use buildPatch.rotationStages como stage das magias na rotação (magia com estágio fora da lista = stage 0), ' +
  'use buildPatch.stats.bonus como stats.bonus (é o "Damage and Healing" da roda; não some com outro bônus flat) e mostre ao jogador os creaturesHitHints, cooldownHints e notes. ' +
  'O código não guarda o grau das gems: assume grau IV; pergunte e chame de novo com gemGrades se o jogador souber. ' +
  'Não some de novo o Skill Boost da roda: ele já está na ficha.';

/** Rule: never invent the rotation; build it from the player's real cycle. */
export const ROTATION_CYCLE_RULE =
  'Nunca invente a rotação nem coloque todas as magias da vocação: cada vocação usa ciclos específicos ' +
  '(ex.: monk GFoB → TFB → Chain → TFB → Sweeping Takedown ou Spiritual Outburst, conforme o cooldown; knight exori gran → exori → exori min). ' +
  `Pergunte o ciclo que o jogador usa, na ordem de cast, ou ofereça um preset, e monte com ${TibiaToolName.BuildRotation}: ` +
  'o ratio sai de quantas vezes cada magia aparece no ciclo. Não inclua magias que o jogador não usa (ex.: Flurry of Blows junto com Greater Flurry).';

/** Rule (TibiaTools guide): ratio semantics and the auto-attack. */
export const ROTATION_RATIO_RULE =
  'ratio = quantas vezes cada spell é lançada num ciclo completo da rotação; só a proporção importa (2:1:1 dá o mesmo que 4:2:2). ' +
  'Quase sempre inclua o auto-attack: ele acontece todo turno e não tem ratio.';

/** Rule (TibiaTools guide): perks whose value or effect is special. */
export const SPECIAL_PERKS_RULE =
  'Perks especiais: Focus Mastery recebe como valor o id da spell lançada logo depois do UE (ache com tibia_search_game_data); ' +
  'Runic Mastery só precisa estar presente; Beam Mastery, Executioner\'s Throw, bursts e Spiritual Outburst NÃO são perks, viram o estágio ' +
  '(campo stage) da spell na rotação; Alpha Strike e Omega Strike só têm efeito com rotação E criaturas no creatureMix; ' +
  'os charms Overpower e Overflux exigem hitPoints e manaPoints nos stats.';

/** Rule (TibiaTools guide): how to make a fair A/B comparison and how to read the result. */
export const FAIR_COMPARISON_RULE =
  'Numa comparação, mude uma coisa só entre A e B. Um +skill ou +crit pode ir nos stats (ex.: skill 205) ou como perk (+5 sobre 200): ' +
  'o resultado é o mesmo, desde que não conte duas vezes. DPT é um cenário artificial, não exp/h, e não mede leech ' +
  '(uma build com auto-attack mais forte pode ter mais leech mesmo com DPT menor).';

/** Rule: where the filling rules come from. */
export const GUIDE_SOURCE_RULE = `Essas regras de preenchimento seguem o guia oficial da calculadora (${TIBIATOOLS_GUIDE_URL}); cite-o se o jogador tiver dúvida.`;

/** Rule: `creaturesHit` and `creatureMix` are different inputs. */
export const CREATURES_HIT_VS_MIX_RULE =
  'Não confunda os dois: "creaturesHit" é a MÉDIA de criaturas atingidas por cast de cada spell (alvos, aceita fração); ' +
  '"creatureMix" é QUAIS criaturas a hunt tem e em que proporção (resistências, armadura e charms). ' +
  'O Hunt Analyser dá o mix, nunca o número de alvos.';

/** Rule: Wheel area perks change how many creatures a spell hits. */
export const WHEEL_AREA_RULE =
  'Pergunte quais perks de área da Wheel o jogador tem: eles mudam o número de alvos ' +
  '(ex.: Front Sweep ampliado pega cerca de 4 alvos, contra cerca de 2,5 sem ampliação; o mesmo vale para o Energy Wave ampliado).';

/** Rule: bundled spells take one count per part; ask for the Executioner's Throw split. */
export const BUNDLE_SPLIT_RULE =
  'Spells agrupadas recebem um número por parte, nunca o total copiado em todas. ' +
  'No Executioner\'s Throw, pergunte: "desses alvos, quantos costumam estar com HP vermelho?" e mande os dois números em creaturesHitByPart ' +
  '("Red HP" e "No bonus"). Se o jogador não souber, a tool divide o total pela fração medida (78% com HP vermelho, confiança média) e avisa: ' +
  'diga a fração usada e pergunte de novo. Beams: central e lateral são números separados; peça os dois.';

/** Rule: always say where every creatures-hit number came from. */
export const CITE_SOURCE_RULE =
  'Sempre diga de onde veio cada número de criaturas atingidas, pelo campo source: "user" (o jogador informou), ' +
  '"measured" (medido no Classificador do Porfz), "default" (tabela publicada) ou "fallback-1" (sem informação, usou 1). ' +
  'Errar 1 alvo numa spell que pega 6 muda cerca de 17% da contribuição dela. Em boss sem adds, spells de área contam 1 alvo.';

/** Rule: show the share link so the player can check the build visually. */
export const SHARE_LINK_RULE =
  `Mostre o link da calculadora do TibiaTools (shareLink, ou gere com ${TibiaToolName.EncodeShareLink}) para o jogador conferir a build visualmente.`;

/** Rule: language, warnings and credit. */
export const ANSWER_RULE =
  'Responda em português do Brasil. Mostre os avisos (warnings) que afetam a resposta e termine com o crédito: ' +
  `"${TIBIATOOLS_CREDIT}". Limitações do motor: leia o resource tibia://guide/limitations se precisar.`;

/** Formats a list of rules as a markdown bullet list. */
export function formatRules(rules: readonly string[]): string {
  return rules.map((rule) => `- ${rule}`).join('\n');
}

/** Wraps prompt text as a single user message. */
export function buildUserPromptResult(params: { readonly description: string; readonly text: string }): GetPromptResult {
  return {
    description: params.description,
    messages: [{ role: 'user', content: { type: 'text', text: params.text } }],
  };
}
