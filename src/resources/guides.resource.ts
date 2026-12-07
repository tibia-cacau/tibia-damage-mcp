import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Static pt-BR guides for players and assistants (PLANO §2.1, §2.2, §3, §12).
 *
 * The text is our own; it cites TibiaTools (EUPL-1.2, by Kikaro) and the Classificador
 * (Porfz) as sources and links to them. No text or code was copied from the Classificador.
 */

const MARKDOWN_MIME_TYPE = 'text/markdown';
const TIBIATOOLS_REPO_BLOB_URL = 'https://github.com/kik-tibia/tibiatools/blob/82f2394';

/** URIs of the guide resources. */
export enum GuideResourceUri {
  Limitations = 'tibia://guide/limitations',
  Formulas = 'tibia://guide/formulas',
  HowToMeasureCreaturesHit = 'tibia://guide/how-to-measure-creatures-hit',
}

/** One static markdown guide exposed as an MCP resource. */
export interface GuideResourceDefinition {
  readonly name: string;
  readonly uri: GuideResourceUri;
  readonly title: string;
  readonly description: string;
  readonly markdown: string;
}

export const LIMITATIONS_GUIDE = `# Limitações do cálculo de dano

Este servidor usa o motor da calculadora do [TibiaTools](https://tibiatools.io), by Kikaro, o mesmo do site
([guia oficial da calculadora](https://tibiatools.io/tools/calculator/guide)). Os números batem com o site, mas o
motor tem limites, e a camada de "criaturas atingidas" deste servidor tem os dela. Mostre ao jogador os que
afetam a pergunta dele.

## 1. O motor não sabe quantas criaturas cada spell atinge

- Os dados de spells não têm área nem forma. O número de alvos é sempre uma **entrada**: \`creaturesHit\`, a
  **média de criaturas atingidas por cast** daquela spell (aceita fração, como 6,5). Sem valor, a API usa 1.
- É a **maior fonte de erro** do resultado. Errar 1 alvo numa spell que pega 6 muda cerca de 17% da contribuição
  dela, mais do que a maioria dos perks vale.
- Por isso todo valor sai com a origem: \`user\` (o jogador informou), \`measured\` (medido no Classificador),
  \`default\` (tabela publicada, só com permissão do autor) ou \`fallback-1\` (nenhuma informação; usa 1).
  **Sempre cite a origem ao jogador.**
- A variação entre hunts é maior que o erro de medição. Uma medição vale para **aquela** hunt; o mesmo jogador
  pode ter médias bem diferentes em outro spawn (corredores e escadas derrubam a média).
- O servidor **não inventa** "spawn → alvos" para spawns que ninguém mediu.
- **Boss:** spells de área contam 1 alvo, exceto boss com adds, que precisa de medição.
- **Perks de área da Wheel mudam a contagem.** Exemplo: Front Sweep ampliado pega cerca de 4 alvos, contra cerca
  de 2,5 sem ampliação; o mesmo vale para o Energy Wave ampliado. Pergunte quais perks de área o jogador tem.
- \`creaturesHit\` **não é** \`creatureMix\`. O mix diz **quais** criaturas a hunt tem (para resistências, armadura
  e charms); o Hunt Analyser dá o mix, **não** o número de alvos.

## 2. Não existe tempo

- Não há segundos, DPS, mana nem cooldown. A unidade é o **turno de 2 s**.
- Algumas spells ocupam 2 turnos (\`turnCooldown: 2\`, como os Ultimate Explosions); o motor já divide por isso.
- \`ratio\` é a frequência relativa de cada spell num ciclo da rotação (2:1:1 é igual a 4:2:2).
- O motor assume auto-attack e spell em **todo** turno. Na hunt real há turnos perdidos.
- O "dano por turno" (DPT) é um cenário artificial: compara builds, mas não vira exp/h diretamente.

## 3. Mecânicas que o motor não modela

- Prey e talisman.
- Leech.
- Defesa (block) da criatura contra auto-attack corpo a corpo: o dano real pode ser bem menor contra
  criaturas com defesa alta.
- Chance de errar spells de distância de alvo único (não importa com diamond arrows).
- Charms Parry e Carnage.
- Divine Empowerment.
- Buffs ativáveis.
- **Monk é aproximado:** o motor assume Virtue of Harmony sem bônus extras.

## 4. O que a resposta não traz

- Não há separação de crit/fatal, dano por criatura, nem mínimo/máximo do dano efetivo.
- O dano do charm elemental não vem por spell; ele aparece só no total (\`unattributedDpt\`).
- "Dano por cast" = dano efetivo por alvo × criaturas atingidas, válido para o número usado no cálculo.

## 5. Spells com regras especiais

- **Spells agrupadas** (Executioner's Throw, Terra/Ice Burst, laterais dos beams): cada parte recebe a contagem
  de alvos **daquela parte**. No Executioner's Throw, "Red HP" são os alvos com HP vermelho e "No bonus" os demais;
  o total de criaturas = soma das partes. **Nunca** copie o total para todas as partes.
  - Se o jogador der só o total, pergunte a divisão ("quantos estavam com HP vermelho?"). Sem resposta, o servidor
    divide pela fração medida (Executioner's Throw 78% com bônus, Terra Burst 65%, Ice Burst 59%) e avisa.
  - O Classificador conta overkill como "com bônus" no Executioner's Throw, então a fração real pode ser menor.
  - Beams: central e lateral são contagens separadas, não uma divisão de um total. Peça os dois números.
- **Não lineares:** nestas o resultado não escala com o número de alvos, e o servidor reconsulta o motor:
  Beam Mastery (bônus limitado a 3 alvos centrais), Chained Penance (perde 5% por salto), auto-attack em área
  (o charm só ativa no alvo principal, exceto Low Blow) e Alpha/Omega Strike e Combat Mastery.
- **Death Echo** é uma linha só no motor (explosão + eco embutidos). Não use a soma das duas explosões como alvos.

## 6. Os dados do jogo mudam

- Criaturas e armas vêm da [TibiaWiki](https://tibia.fandom.com) (CC BY-SA) através do TibiaTools. A mesma build
  pode mudar de número entre semanas (exemplo real: a armadura do Choking Fear passou de 65 para 67).
- Toda resposta traz \`metaFingerprint\` e \`fetchedAt\`; se o fingerprint mudou, os dados mudaram.
- Se o motor estiver fora do ar, o servidor usa o cache antigo e avisa (\`STALE_GAME_DATA\`).

## 7. Erros comuns na entrada

- Skill, magic level e crit devem ser os valores **finais** da ficha do personagem. Não some de novo buffs ou
  perks que já estão na ficha (utito, Sharpshooter, +skill de equipamento).
- Mesmo perk de várias fontes: some e informe o total (ex.: gema 5% + arma 4% = 9%).
- O motor usa só o ataque da arma: +skill e +crit da arma entram como perks ou nos stats, uma vez só.
- Valores negativos são recusados. O motor para no primeiro erro de \`stats\`, então pode levar mais de uma
  correção.

## Referências

- TibiaTools, guia da calculadora: https://tibiatools.io/tools/calculator/guide
- Código do motor (EUPL-1.2): https://github.com/kik-tibia/tibiatools
- Classificador (Porfz): https://lucasporfz.github.io/classificador/
`;

export const FORMULAS_GUIDE = `# Fórmulas do motor (resumo)

Resumo, em texto próprio, de como o motor do [TibiaTools](https://tibiatools.io) (by Kikaro, EUPL-1.2) calcula o
dano. As referências apontam para o código no commit \`82f2394\` (2026-11-28). Para valores, use sempre a tool
\`tibia_calculate_damage\`: este guia serve para explicar, não para recalcular à mão.

## 1. Ordem do cálculo

| Etapa | Regra | Código |
|---|---|---|
| Dano fixo (nível + Wheel) | \`step = floor((sqrt(2L + 2025) + 5) / 10)\`; \`flat = 100·step − 450 + floor((L + 1000)/step − 50·step) + bônus\` | [character-state.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/character-state.ts) |
| Auto-attack bruto | \`AV = floor(6W/5)·(skill + 4)/28\`; mínimo/médio/máximo = \`flat + AV·inc·{½, 1, 2}\`. Wand e rod usam o dano da arma. | [damage.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/damage.ts) |
| Auto-attack efetivo | Rolagem normal, mais "high roll" no crit/fatal (só alvo único). Chance de acerto vem da munição. | damage.ts |
| Spells e runas | \`F + round((P / skillFactor)·X + P/4)\`, onde X é skill × ataque, shielding × defesa, skill ou magic level, conforme a spell; depois × \`additionalDamageMultiplier\` (arredonda para cima). | damage.ts |
| Modificadores de spell | Stances "Master of", Focus Mastery (+35%), Beam Mastery, Runic Mastery, Chained Penance, divisão elemental | damage.ts |
| Crit, fatal, transcendence | Valor esperado: \`pNormal + pCrit·(1 + cd) + pFatal·1,6 + pCritFatal·(1,6 + cd)\`; transcendence com n = 3 (auto-attack) ou 3,9 (spell) | damage.ts |
| Lado da criatura | Resistência com pierce (no máximo 2×); armadura com rolagem uniforme (só dano físico); × (1 − mitigação) × (1 + bônus do bestiário) | [creature-damage.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/creature-damage.ts) |
| Charms | Elemental: \`min(2 × level, 5% do HP da criatura)\`, com resistência e mitigação. Overpower: \`min(5% do seu HP, 8% do HP da criatura)\`. Overflux: \`min(2,5% da sua mana, 8% do HP da criatura)\`. Low Blow e Savage Blow entram pelo crit. Em auto-attack de área o charm só ativa no alvo principal (exceto Low Blow). | creature-damage.ts, damage.ts |
| Alpha/Omega Strike, Combat Mastery | Simulação das faixas de HP da criatura ao longo da rotação, ponderada por \`ratio × alvos\` | [hp-bonus.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/hp-bonus.ts) |
| Mix de criaturas | Cada criatura pesa \`ratio × HP / Σ\`. Sem mix, não há resistências nem charms. | [calc.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/calc.ts) |

## 2. Dano por turno (DPT) e por hit (DPH)

Para cada linha *i* da rotação: \`eff_i\` = dano efetivo médio por alvo, \`charm_i\` = dano de charm por alvo,
\`t_i\` = criaturas atingidas por cast (\`creaturesHit\`), \`ratio_i\` = frequência relativa,
\`cd_i\` = \`turnCooldown\` (1 ou 2). AA = auto-attack. Partes "extra" de spells agrupadas não entram na soma de
ratios. Código: [rotation-metrics.ts](${TIBIATOOLS_REPO_BLOB_URL}/src/lib/damage-calc/rotation-metrics.ts).

\`\`\`
ratioSum = Σ (i ≠ AA, não extra) ratio_i · cd_i
aaRatio  = ratioSum > 0 ? Σ (i ≠ AA, não extra) ratio_i / ratioSum : 1
DPT      = aaRatio · (eff_AA + charm_AA) · t_AA  +  Σ (i ≠ AA, inclusive extras) (eff_i + charm_i) · t_i · ratio_i / ratioSum
DPH      = Σ eff_i · t_i · r_i  /  Σ t_i · r_i      (r_AA = soma dos ratios não extra; sem charm elemental)
\`\`\`

- **Sensibilidade:** \`∂DPT/∂t_i = (eff_i + charm_i) · ratio_i / ratioSum\`. O DPT cresce em linha reta com o número
  de alvos de cada spell, exceto nas 4 spells não lineares (Beam Mastery, Chained Penance, auto-attack em área com
  charm, Alpha/Omega/Combat Mastery). Nelas, mude o número e recalcule.
- **Dano por cast** = \`eff_i × t_i\`, válido só para o \`t_i\` usado no cálculo.
- O auto-attack também usa \`t\`: 1 para corpo a corpo e wand; paladin com munição de área usa a média medida.

## 3. Spells agrupadas (bundles)

- Todas as partes vão com o mesmo \`ratio\`, cada uma com a **sua** contagem de alvos.
- Executioner's Throw: "Red HP" (alvos com HP vermelho, dano com bônus) e "No bonus" (os demais). Total de
  criaturas = soma das partes. Terra/Ice Burst: "Green HP" e "No bonus". Beams: "Central" e "Sides".
- Se só houver o total, o servidor usa a fração medida no Classificador (Executioner's Throw 0,78; Terra Burst
  0,65; Ice Burst 0,59) e avisa. Exemplo: total 4 no Executioner's Throw vira 3,12 com HP vermelho e 0,88 sem.

## 4. Unidades

- Dano: pontos de vida por turno de 2 s (DPT) ou por hit (DPH), já com crit, fatal, resistências e charms.
- \`creaturesHit\`: criaturas por cast, média, pode ser fracionário.
- \`ratio\`: adimensional, só a proporção importa.
`;

export const HOW_TO_MEASURE_CREATURES_HIT_GUIDE = `# Como medir quantas criaturas cada spell atinge

O número de criaturas atingidas por cast não aparece no cliente do Tibia. O jeito mais preciso de obtê-lo é o
**[Classificador](https://lucasporfz.github.io/classificador/)**, by Porfz, que lê o Server Log e o Local Chat de
uma hunt e mostra, por spell, os "hits méd" (média de alvos por cast). O próprio guia do
[TibiaTools](https://tibiatools.io/tools/calculator/guide) recomenda o Classificador. Este servidor **não** roda o
Classificador: você usa o site dele e cola aqui a tabela de resultado.

## 1. Prepare o cliente (uma vez)

1. Feche o Tibia.
2. Abra a pasta \`%LOCALAPPDATA%\\Tibia\\packages\\Tibia\\conf\` e faça um backup do \`config.ini\`.
3. No \`config.ini\`, na seção \`[CHAT]\`, defina **só** esta chave (crie se não existir):

   \`\`\`ini
   [CHAT]
   maxChatBacklogLength=10000
   \`\`\`

   Assim o log salvo guarda 10.000 linhas em vez de 1.000. Não troque o arquivo inteiro: ele guarda outras
   configurações suas.
4. Se você caça em **party**: em *Options → Interface → Console*, desligue "Show status messages of others" e
   deixe "Show status messages" ligado. Senão o dano dos outros entra no log.

## 2. Cace e salve os logs

1. Cace normalmente por **10 a 15 minutos** (60 a 130 casts da spell principal). **Paladin:** cerca de 30 minutos,
   porque o auto-attack em área varia mais.
2. Salve o **Server Log** e o **Local Chat** **juntos, no mesmo dia, com menos de 1 hora de diferença** entre os
   dois saves. O Classificador só junta as duas sessões dentro dessa janela; fora dela a hunt não é classificada.
3. Anote o tipo de hunt: **área**, **boss** ou **mista**. Medição de boss dá cerca de 1 alvo em toda spell de área e
   não serve para hunt de área (e vice-versa).

## 3. Classifique no site do Porfz

1. Abra https://lucasporfz.github.io/classificador/.
2. Carregue ou cole os dois arquivos. Se houver várias hunts, escolha o par de sessões.
3. Clique em **classificar**.

## 4. Copie a tabela de rotação

- Copie a **tabela de rotação** (colunas componente, turnos, hits méd...) com as sub-linhas (as que começam com
  \`└\`, como "com bônus"/"sem bônus" ou "central"/"lateral").
- **Não copie o cabeçalho do resumo, que tem o nome do personagem.** Se vier junto, o servidor ignora as linhas
  desconhecidas e nunca as devolve, mas o texto já terá ido para o seu provedor de IA.
- **Nunca cole o log bruto** (Server Log/Local Chat) no chat: é grande demais, tem dados de outros jogadores, e a
  tool recusa.
- Se não der para copiar, um print da tabela também serve: a IA transcreve os números e avisa que foram
  transcritos.

## 5. Cole aqui

Cole a tabela no chat. A IA chama \`tibia_measure_creatures_hit\`, que converte cada linha nos ids do TibiaTools:

- usa "hits méd", **não** "hits médios ajustados (grav san)" (que mede dano equivalente, não criaturas);
- Death Echo: converte as duas explosões numa linha só;
- Executioner's Throw e bursts: usa as sub-linhas; sem elas, pergunta a divisão;
- a confiança depende do número de casts (turnos) de cada spell.

## Limites da medição

- Mede **uma** hunt. Em outro spawn, outra party ou outro nível, a média muda.
- Casts que não acertaram ninguém não entram na média (diferença de até cerca de 1,5%).
- No Executioner's Throw, o Classificador conta overkill como "com bônus": a parte com HP vermelho pode sair um
  pouco alta.

## Privacidade (leia antes de usar)

- **O site do Classificador envia automaticamente ao ranking dele um resumo que inclui o nome do personagem**,
  depois de toda classificação elegível. Os logs brutos só são enviados se você clicar em Submit. Isso é do site do
  Porfz, não deste servidor; decida se quer usá-lo sabendo disso.
- Este servidor recebe só a tabela de números que você colar. Ele processa em memória, **não guarda** nada e nunca
  envia nada ao Classificador.
- O que você cola no chat vai para o provedor da sua IA (por exemplo, a Anthropic no Claude), conforme os termos
  dele.
- **LGPD:** nome de personagem é dado pessoal. Não cole nomes, chat ou logs de outros jogadores.

## Créditos

- Medição: [Classificador](https://lucasporfz.github.io/classificador/), by Porfz.
- Motor de dano: [TibiaTools](https://tibiatools.io), by Kikaro.
`;

/** Every guide served under `tibia://guide/*`. */
export const GUIDE_RESOURCES: readonly GuideResourceDefinition[] = [
  {
    name: 'guide-limitations',
    uri: GuideResourceUri.Limitations,
    title: 'Limitações do cálculo de dano',
    description:
      'O que o motor do TibiaTools não calcula (número de alvos, tempo, prey, leech, block, monk) e as regras da camada de criaturas atingidas.',
    markdown: LIMITATIONS_GUIDE,
  },
  {
    name: 'guide-formulas',
    uri: GuideResourceUri.Formulas,
    title: 'Fórmulas do motor',
    description:
      'Resumo em pt-BR das fórmulas do TibiaTools: dano fixo, auto-attack, spells, crit, criatura, charms e DPT/DPH com criaturas atingidas.',
    markdown: FORMULAS_GUIDE,
  },
  {
    name: 'guide-how-to-measure-creatures-hit',
    uri: GuideResourceUri.HowToMeasureCreaturesHit,
    title: 'Como medir criaturas atingidas',
    description:
      'Passo a passo para medir a média de alvos por cast com o Classificador (Porfz): configuração do cliente, logs, o que copiar e privacidade.',
    markdown: HOW_TO_MEASURE_CREATURES_HIT_GUIDE,
  },
];

function buildGuideResult(params: { readonly uri: URL; readonly markdown: string }): ReadResourceResult {
  return { contents: [{ uri: params.uri.href, mimeType: MARKDOWN_MIME_TYPE, text: params.markdown }] };
}

/** Registers the static pt-BR guides (`tibia://guide/*`). */
export function registerGuideResources(server: McpServer): void {
  for (const guide of GUIDE_RESOURCES) {
    server.registerResource(
      guide.name,
      guide.uri,
      { title: guide.title, description: guide.description, mimeType: MARKDOWN_MIME_TYPE },
      (uri: URL): ReadResourceResult => buildGuideResult({ uri, markdown: guide.markdown }),
    );
  }
}
