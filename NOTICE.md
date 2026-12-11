# NOTICE

tibia-damage-mcp
Copyright (c) 2026 os autores do tibia-damage-mcp.

Licenciado sob a European Union Public Licence v1.2 (EUPL-1.2). Você só pode usar esta obra de acordo com a
Licença. O texto completo está em [LICENCE](LICENCE) e em https://joinup.ec.europa.eu/collection/eupl/eupl-text-eupl-12.
Salvo exigência legal ou acordo por escrito, a obra é distribuída "como está", sem garantias de qualquer tipo.

Código-fonte: https://github.com/tibia-cacau/tibia-damage-mcp

## Atribuições

### TibiaTools, by Kikaro

- Site: https://tibiatools.io
- Código: https://github.com/kik-tibia/tibiatools (EUPL-1.2, Copyright (c) 2025-2026 Kikaro)
- O que usamos: o motor de dano e os dados do jogo, pela API (`POST /api/v1/damage`, `GET /api/v1/meta/*`) do site
  ou de um fork self-hosted sem modificações; e o formato dos links `?s=` da calculadora.
- Permissão: o autor autorizou fork, hospedagem e uso em 2026-12-02, com quatro condições: cumprir a licença;
  usar a EUPL-1.2 ou licença compatível; manter o código-fonte do fork disponível; creditar o site com link.
- Crédito exibido em toda resposta: "Powered by TibiaTools (https://tibiatools.io), by Kikaro".
- "TibiaTools" é usado só como crédito, não como marca deste projeto. O autor não endossa este projeto.

#### Arquivos portados do TibiaTools

Estes arquivos contêm lógica adaptada do código do TibiaTools (EUPL-1.2), com um cabeçalho
"Ported from TibiaTools <caminho> (EUPL-1.2, by Kikaro)". As modificações estão no histórico deste repositório.

| Arquivo deste projeto | Origem no TibiaTools (commit `82f2394`) | Modificação |
|---|---|---|
| `src/domain/link-codec.ts` | `src/lib/damage-calc/url-pack.ts`, `src/lib/damage-calc/build-state.ts`, `src/components/build-panel/RotationSection.svelte` | adaptado a este projeto (codec dos links `?s=` e ordem da rotação); detalhes no cabeçalho e no histórico do arquivo |
| `src/domain/result-interpreter.ts` | `src/lib/damage-calc/rotation-metrics.ts` | pesos da rotação reaproveitados para repartir o dano por turno entre as linhas da rotação |

As fórmulas resumidas em `tibia://guide/formulas` descrevem o comportamento do motor do TibiaTools com texto próprio
e referências ao código original.

### Classificador, by Porfz

- Site: https://lucasporfz.github.io/classificador/
- O que usamos: o método de medição (fatos) e o **formato** da tabela de resultado, que o jogador copia do site e
  cola no chat. A tool `tibia_measure_creatures_hit` lê essa tabela.
- **Nenhum código nem dado do Classificador foi copiado.** O repositório dele não tem licença, então todos os
  direitos são reservados ao autor. O parser da tabela e a tabela de palavras mágicas são obras próprias deste
  projeto.
- Crédito exibido quando um valor medido é usado: "Medição: Classificador by Porfz
  (https://lucasporfz.github.io/classificador/)".

### TibiaPal, by Kusnier

- Site: https://tibiapal.com/damage-calculator
- O que usamos:
  - os presets "Common rotations" da calculadora de dano (proporções de spells por vocação), em
    `src/data/rotation-presets.json` com `status: "tibiapal"`;
  - a tabela "Average Targets" (média de criaturas atingidas por cast de cada spell), em
    `src/data/creatures-hit.defaults.json`. Segundo o vídeo do Porfz (X7Zr_E1jeKY), esses números saíram do
    estudo dele feito com o Classificador; por isso o crédito cita os dois.
- Permissão: o autor autorizou o uso das informações do site (registrado em 2026-12-06).
- Crédito exibido quando um preset do TibiaPal é listado ou usado: "Rotações: TibiaPal by Kusnier
  (https://tibiapal.com/damage-calculator), usadas com permissão". Quando uma média da tabela é usada: "Médias de
  alvos: TibiaPal by Kusnier (https://tibiapal.com/damage-calculator), a partir do estudo do Porfz com o
  Classificador; usadas com permissão".

### TibiaWiki

- Site: https://tibia.fandom.com
- Dados de criaturas, armas, munições e escudos usados pelo TibiaTools vêm da TibiaWiki (CC BY-SA), em parte via
  [tibia-json](https://github.com/mathiasbynens/tibia-json).
- Esses dados de jogo **não são redistribuídos**: são lidos da API do TibiaTools em tempo de execução e guardados
  só em cache local. Os arquivos em `test/fixtures/meta/` são respostas da API gravadas em 2026-12-05 para testes,
  com os mesmos créditos.
- **Dados derivados da TibiaWiki incluídos neste repositório** (CC BY-SA 3.0, créditos aos colaboradores da
  TibiaWiki; esses arquivos continuam sob CC BY-SA, e não sob a EUPL):
  - `src/data/weapon-proficiency.json`: textos das árvores de Weapon Proficiency de cada arma, das páginas
    "Weapon Proficiency Tables" e "Template:Weapon Proficiency Name" (lidos em 2026-12-07);
  - `src/data/wheel-catalog.json`: estrutura das opções da Wheel of Destiny, com valores conferidos no planner oficial.

### Tibia

Tibia e todo o conteúdo do jogo são propriedade da CipSoft GmbH. Este projeto não é oficial e não tem afiliação com a
CipSoft nem é endossado por ela.

## Fontes de dados

| Dado | Fonte | Situação |
|---|---|---|
| Dano, spells, perks, criaturas, armas, charms | API do TibiaTools (`/api/v1/damage`, `/api/v1/meta/*`) | lido em tempo de execução; cache local de 12 h |
| Criaturas atingidas medidas | tabela do Classificador colada pelo jogador | processada em memória; nada é guardado |
| Frações de divisão das spells agrupadas (Executioner's Throw 0,78; Terra Burst 0,65; Ice Burst 0,59) | medições feitas com o Classificador (números, não código) | `src/constants/bundle-split.constants.ts` |
| Criaturas atingidas padrão | tabela "Average Targets" do TibiaPal (Kusnier, com permissão), feita a partir do estudo do Porfz | `tibia://creatures-hit/defaults`, com fonte, data e permissão por linha |
| Mix de criaturas | Hunt Analyser colado pelo jogador | processado em memória |

## Dependências de terceiros

As dependências npm (`@modelcontextprotocol/sdk`, `zod`, `lz-string` e as de desenvolvimento) mantêm as próprias
licenças; veja `node_modules/<pacote>/LICENSE` depois do `npm install`.
