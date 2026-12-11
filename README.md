# tibia-damage-mcp

Servidor [MCP](https://modelcontextprotocol.io) que deixa assistentes de IA (Claude Code, Claude Desktop e outros
hosts MCP) calcularem o dano de personagens de Tibia.

> **Powered by [TibiaTools](https://tibiatools.io), by Kikaro.** Todo cálculo de dano é feito pelo motor da
> calculadora do TibiaTools, pela API dele ou por um fork self-hosted. Este projeto não é afiliado ao TibiaTools nem
> endossado pelo autor.

## O que é

- **Motor de dano:** o mesmo da [calculadora do TibiaTools](https://tibiatools.io/tools/calculator). Os números
  batem com o site.
- **Camada de "criaturas atingidas":** o motor não sabe quantas criaturas cada spell pega; esse número é uma
  entrada. O servidor recebe esse número do jogador, importa a medição do
  [Classificador](https://lucasporfz.github.io/classificador/) (by Porfz) ou estima, e **sempre informa a origem**
  (`user`, `measured`, `default`, `fallback-1`).
- **Ferramentas no nível da pergunta do jogador:** "quanto eu tiro com essa build?", "qual spell rende mais com 5
  alvos?", "vale trocar de arma?", "quanto eu dou nessa hunt?".
- **Links da calculadora:** lê e gera os links `?s=` do TibiaTools, para o jogador conferir a build no site.
- Respostas e avisos em português do Brasil.

## Créditos

- **[TibiaTools](https://tibiatools.io), by Kikaro** — motor de dano, dados do jogo (`/meta`) e formato dos links
  da calculadora. Código em https://github.com/kik-tibia/tibiatools, sob EUPL-1.2. **O crédito com link é condição
  da permissão do autor** para uso e hospedagem; ele aparece em toda resposta das tools (`provenance.credits`) e
  precisa aparecer em qualquer página que use este servidor.
- **[Classificador](https://lucasporfz.github.io/classificador/), by Porfz** — método e ferramenta recomendados
  para medir criaturas atingidas por spell. Este projeto **não** usa nem copia código do Classificador: ele só lê a
  tabela que o jogador copia do site.
- **[TibiaPal](https://tibiapal.com/damage-calculator), by Kusnier** — presets de rotação e a tabela de médias de
  criaturas atingidas por spell (feita a partir do estudo do Porfz com o Classificador), usados com permissão.
- **[TibiaWiki](https://tibia.fandom.com)** (CC BY-SA) — origem dos dados de criaturas, armas e equipamentos que o
  TibiaTools usa (em parte via [tibia-json](https://github.com/mathiasbynens/tibia-json)).
- Tibia e todo o conteúdo do jogo são propriedade da CipSoft GmbH. Projeto não oficial, sem afiliação com a CipSoft.

Detalhes em [NOTICE.md](NOTICE.md).

## Licença

[EUPL-1.2](LICENCE) (European Union Public Licence v1.2). Código-fonte:
https://github.com/tibia-cacau/tibia-damage-mcp.

A EUPL vale também para uso em rede: se você hospedar uma versão **modificada** deste servidor (ou do fork do
TibiaTools), publique o código das modificações sob a EUPL-1.2 ou licença compatível.

## Requisitos

- Node.js 20 ou mais novo.
- Acesso à API do TibiaTools (`https://tibiatools.io/api/v1`) ou a um fork self-hosted (veja abaixo).

## Instalação

```sh
npm install
npm run build      # gera dist/stdio.js
npm test           # testes unitários (sem rede)
```

Outros scripts:

| Script | O que faz |
|---|---|
| `npm run dev` | roda `src/stdio.ts` direto com tsx |
| `npm run preview:form` | abre o formulário de build no navegador (http://127.0.0.1:5199; o relatório da hunt fica em `/?view=hunt-report`), com o MCP real; F5 recarrega o formulário com o código atual e o painel ao lado mostra as ferramentas chamadas e a mensagem que iria para o chat |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:coverage` | testes com cobertura |
| `npm run test:live` | testes contra a API real (opt-in; poucas chamadas, respeitando 1 req/s) |

## Configuração no Claude Code

Por arquivo `.mcp.json` na raiz do projeto em que você vai usar o servidor:

```json
{
  "mcpServers": {
    "tibia-damage": {
      "command": "node",
      "args": ["C:/caminho/para/tibia-damage-mcp/dist/stdio.js"],
      "env": { "TIBIATOOLS_API_URL": "https://tibiatools.io/api/v1" }
    }
  }
}
```

Ou pela linha de comando:

```sh
claude mcp add tibia-damage -- node C:/caminho/para/tibia-damage-mcp/dist/stdio.js
```

## Configuração no Claude Desktop

Edite `%APPDATA%\Claude\claude_desktop_config.json` (Windows) e reinicie o Claude Desktop:

```json
{
  "mcpServers": {
    "tibia-damage": {
      "command": "node",
      "args": ["C:\\caminho\\para\\tibia-damage-mcp\\dist\\stdio.js"],
      "env": { "TIBIATOOLS_API_URL": "https://tibiatools.io/api/v1" }
    }
  }
}
```

No JSON, use `\\` ou `/` nos caminhos do Windows.

## Variáveis de ambiente

Todas são opcionais (veja [.env.example](.env.example)).

| Variável | Padrão | Para que serve |
|---|---|---|
| `TIBIATOOLS_API_URL` | `https://tibiatools.io/api/v1` | URL base da API do TibiaTools. Em uso público, aponte para o seu fork (ex.: `http://127.0.0.1:21001/api/v1`). |
| `TIBIA_MCP_TIMEOUT_MS` | `10000` | tempo máximo de cada chamada ao motor |
| `TIBIA_MCP_RATE_PER_SECOND` | `1` | limite de chamadas por segundo ao motor |
| `TIBIA_MCP_RATE_BURST` | `8` | rajada inicial permitida (a API pública aceita 10) |
| `TIBIA_MCP_META_TTL_MS` | `43200000` (12 h) | validade do cache dos dados do jogo |
| `TIBIA_MCP_RESULT_CACHE_SIZE` | `500` | resultados de cálculo guardados em memória |
| `TIBIA_MCP_CACHE_DIR` | `%LOCALAPPDATA%\tibia-damage-mcp` | pasta do cache em disco dos dados do jogo |
| `TIBIA_MCP_DISABLE_DISK_CACHE` | — | `1` desliga o cache em disco |

O servidor se identifica com `User-Agent: tibia-damage-mcp/<versão>` e nunca registra conteúdo das conversas.

## O que o servidor oferece

### Tools

| Tool | Para que serve |
|---|---|
| `tibia_search_game_data` | busca vocações, stances, armas, munições, escudos, perks, spells, criaturas e charms por nome (inclusive palavras mágicas) |
| `tibia_open_build_form` | abre um **formulário interativo** (MCP Apps) com todas as etapas da build e calcula dentro da janela; o resumo vai para o chat. Em apps sem janelas, devolve o roteiro da entrevista em texto |
| `tibia_build_rotation` | monta a rotação a partir do ciclo real do jogador (ex.: GFoB → TFB → Chain → TFB → Takedown); o ratio sai de quantas vezes cada spell aparece. Sem ciclo, lista os presets da vocação (do projeto e do TibiaPal, com permissão do Kusnier) |
| `tibia_calculate_damage` | calcula DPT, DPH e a contribuição de cada spell para uma build ou um link da calculadora |
| `tibia_decode_share_link` | lê um link `?s=` do TibiaTools e devolve as builds A e B (detecta a calculadora vazia) |
| `tibia_encode_share_link` | gera um link `?s=` para o jogador abrir a build no site |
| `tibia_estimate_creatures_hit` | sugere criaturas atingidas por spell, com origem, confiança e faixa quando houver dados |
| `tibia_rank_spells` | ranqueia as spells pelo dano por turno para um número de alvos |
| `tibia_parse_hunt_analyser` | lê o Hunt Analyser e devolve o mix de criaturas da hunt (não o número de alvos) |
| `tibia_measure_creatures_hit` | importa a tabela copiada do Classificador e converte em criaturas atingidas por spell |
| `tibia_hunt_report` | gera o relatório visual da hunt (janela no chat) a partir da tabela do Classificador: resumo, composição do dano, rotação e gráficos por componente |
| `tibia_weapon_proficiency` | árvore de Weapon Proficiency da arma (TibiaWiki): níveis, opções e o perk do TibiaTools de cada opção; o formulário usa para o jogador marcar as escolhas e os níveis personalizados (Perk Shaping) |
| `tibia_import_wheel` | lê a Wheel of Destiny do link/código do planner oficial do tibia.com e devolve os perks do TibiaTools e o estágio das magias com Revelation |

### Resources

| URI | Conteúdo |
|---|---|
| `tibia://meta/{resource}` | dados do jogo do TibiaTools em JSON (`vocations`, `stances`, `weapons`, `ammo`, `shields`, `perks`, `spells`, `creatures`, `charms`) |
| `tibia://creatures-hit/defaults` | tabela de criaturas atingidas padrão, com fonte, data e permissão por linha |
| `tibia://guide/limitations` | o que o motor não calcula e as regras da camada de alvos |
| `tibia://guide/formulas` | resumo das fórmulas do motor |
| `tibia://guide/how-to-measure-creatures-hit` | passo a passo para medir alvos com o Classificador, com notas de privacidade |
| `tibia://status` | URL do motor, fingerprint e idade dos dados do jogo, cache vencido |

### Prompts (slash commands)

| Prompt | Argumentos | O que faz |
|---|---|---|
| `montar_build` | — | entrevista com os stats finais da ficha, perks e rotação; calcula e mostra o link |
| `analisar_hunt` | — | Hunt Analyser → mix de criaturas → alvos por spell → dano, citando a origem dos alvos |
| `melhor_spell` | `creaturesHit?` | ranqueia as spells para um número de alvos (ou estima) |
| `comparar_equipamento` | `item` | compara a build atual com a mesma build usando outro item |
| `medir_alvos` | — | guia a medição com o Classificador e importa o resultado |

## Exemplos de perguntas

- "Quanto meu EK tira com Fierce Berserk pegando 6?"
- "Qual spell rende mais pegando 5 criaturas?"
- "Esse link da calculadora está certo? `https://tibiatools.io/tools/calculator?s=...`"
- "Vale trocar minha arma pela Falcon Bow?"

## Limitações

Resumo; a lista completa está em `tibia://guide/limitations`.

- **O número de criaturas atingidas é a maior fonte de erro.** Errar 1 alvo numa spell que pega 6 muda cerca de
  17% da contribuição dela. A origem de cada valor sempre aparece na resposta.
- A média de alvos varia muito entre hunts; uma medição vale para aquela hunt. Em boss sem adds, spells de área
  contam 1 alvo. O servidor não inventa valores por spawn que ninguém mediu.
- O motor não tem tempo (só turnos de 2 s), nem prey, talisman, leech, block da criatura, Divine Empowerment ou
  buffs ativáveis. Monk é aproximado (Virtue of Harmony fixo).
- A resposta do motor não separa crit/fatal nem dano por criatura; o charm elemental aparece só no total.
- Os dados do jogo vêm da TibiaWiki via TibiaTools e mudam com o tempo; toda resposta traz o `metaFingerprint`.
- Skill, magic level e crit devem ser os valores **finais** da ficha; somar buffs de novo conta em dobro.

## Privacidade

- O servidor processa tudo em memória e **não guarda** builds, tabelas ou textos colados. Só os dados públicos do
  jogo (`/meta`) ficam em cache em disco.
- Para medir alvos, o jogador cola a **tabela de números** do Classificador, não os logs. Copie a tabela **sem o
  cabeçalho que tem o nome do personagem**; linhas desconhecidas são ignoradas e nunca devolvidas.
- **Atenção ao site do Classificador:** depois de cada classificação elegível, ele envia automaticamente ao ranking
  dele um resumo que inclui o nome do personagem. Isso é do site do Porfz, não deste servidor.
- O que você escreve no chat vai para o provedor da sua IA, conforme os termos dele.
- Nome de personagem é dado pessoal (LGPD). Não cole nomes, chats ou logs de outros jogadores.

## Uso público: hospede o seu fork do TibiaTools

A API pública do TibiaTools é uma VPS pessoal do autor, limitada a 1 requisição por segundo (rajada de 10), e o
README dele pede que usos intensos rodem um fork próprio. **Para uso público (por exemplo, num fansite), não aponte
para `tibiatools.io`.** Use a API pública só para desenvolvimento.

1. Faça um fork de https://github.com/kik-tibia/tibiatools e mantenha-o público (condição da EUPL e da permissão
   do autor). Se modificar o código, publique as modificações sob a EUPL-1.2.
2. Gere o build (o projeto é Astro com `@astrojs/node` standalone):

   ```sh
   npm ci
   npm run build
   HOST=127.0.0.1 PORT=21001 node dist/server/entry.mjs
   ```

3. Aponte o servidor MCP para ele:

   ```sh
   TIBIATOOLS_API_URL=http://127.0.0.1:21001/api/v1
   ```

4. Mostre o crédito "Powered by TibiaTools (https://tibiatools.io), by Kikaro" na página do serviço e não use o nome
   "TibiaTools" como marca do seu produto.
5. Para atualizar os dados e o motor: `git pull` no fork e novo build.

## Servidor HTTP (fansite)

Além do `dist/stdio.js` (uso local), o build gera `dist/http.js`, um servidor MCP **Streamable HTTP sem estado**
(respostas JSON, sem SSE) para hospedar no fansite atrás do Apache/Nginx.

```sh
npm run build
TIBIATOOLS_API_URL=http://127.0.0.1:21001/api/v1 \
NODE_OPTIONS="--max-old-space-size=64 --max-semi-space-size=4" \
node dist/http.js
```

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORT` | — | Porta de escuta. Se faltar, usa a primeira variável `PORT_*` (convenção do KingHost, que expõe a porta do painel como `PORT_<nome-do-script>`); se nenhuma existir, `3000`. |
| `HOST` | `127.0.0.1` | Interface de escuta. Deixe em `127.0.0.1` atrás de proxy reverso. |
| `TRUST_PROXY` | desligado | `1` faz o limite por IP ler o cliente de `X-Forwarded-For`. Ligue **só** atrás de um proxy que você controla. |
| `TIBIA_MCP_STOP_FILE` | desligado | Caminho de um arquivo que, ao aparecer, encerra o servidor (verificado a cada 3 s). Para hospedagens em que o `kill` não alcança processos de outra sessão SSH, como a KingHost. |
| `TIBIATOOLS_API_URL` | `https://tibiatools.io/api/v1` | Em produção, aponte para o **seu fork** (seção acima). |

Rotas:

- `POST /mcp`: endpoint MCP. `GET`/`DELETE /mcp` respondem 405.
- `GET /healthz`: `200` com o fingerprint dos dados do jogo, quando carregados.

Proteções: corpo máximo de 3 MB (413), limite de 30 requisições por minuto por IP (429), corpo das requisições nunca é logado.

**Memória:** com os `NODE_OPTIONS` acima, o MCP ficou estável em ~90 MB e o fork do TibiaTools em ~105 MB
(medição de 2026-12-05, 6.000 chamadas). Cabe num plano de 256 MB, mas apertado; prefira 512 MB em produção.
Rode `npm ci` e o build no seu PC e envie só `dist/` + `node_modules` de produção (`npm ci --omit=dev`).

Para os jogadores usarem: adicionar `https://<seu-site>/mcp` como **custom connector** no Claude (ou em outro
cliente MCP que aceite servidores remotos).

No Tibia Cacau: deploy com `tools/deploy/deploy-mcp.ps1` (veja `tools/deploy/README.md`); a página para os
jogadores é `https://tibiacacau.com.br/ai-assistant`.

## Formulário interativo (MCP Apps)

O `/montar_build` (ou pedir "montar build") chama `tibia_open_build_form`, que abre um formulário dentro da conversa:
Início (link do TibiaTools opcional) → Personagem → Arma e proficiência → Wheel, gems e equipamento (link do planner do tibia.com; os
estágios das Revelations já vão para a rotação) → Rotação (presets ou ciclo próprio) → Criaturas por magia (com sugestões e a origem de cada valor) →
Hunt (Hunt Analyser, charms) → Revisar e calcular. O resultado aparece no formulário e um resumo, com a build usada, vai para
o chat para o assistente explicar e continuar.

- Funciona em apps com suporte a **MCP Apps**: Claude (web e desktop), ChatGPT, VS Code e Goose. O claude.ai e o ChatGPT
  exigem o servidor publicado em HTTPS (`https://<seu-site>/mcp`).
- No **Claude Code de terminal** não há janelas: a tool devolve o roteiro e o assistente faz as perguntas em texto.
- O HTML é gerado por `npm run build:ui` (roda sozinho antes de `build`, `test` e `typecheck`) a partir de
  `src/ui/build-form/`. A lógica testável fica em `form-model.ts`; a tela, em `main.ts`.
- Valores de criaturas **sugeridos** não são enviados como se fossem do jogador: o servidor reestima e mostra a origem correta.
