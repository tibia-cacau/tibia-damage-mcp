// Local preview of the MCP Apps Views in a normal browser, without Claude.
//
//   npm run preview:form          → http://127.0.0.1:5199                    (build form)
//                                   http://127.0.0.1:5199/?view=hunt-report  (hunt report)
//
// - The real MCP server runs in this process (same tools, same engine: TIBIATOOLS_API_URL, default
//   the public tibiatools.io API, fine for light development use).
// - The form is rebuilt from src/ui/build-form on every page load: edit main.ts / form-model.ts /
//   index.html and press F5. `tsx watch` restarts this process when server code (src/) changes.
// - The page shows the tool calls the form makes and the message it would send to the chat.
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { build } from 'esbuild';
import { ApiMetaRepository } from '../src/cache/meta-repository.js';
import { loadConfig } from '../src/config.js';
import { ApiDamageEngine } from '../src/engine/api-damage-engine.js';
import { createServer } from '../src/server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env['PREVIEW_PORT'] ?? 5199);
const HOST = '127.0.0.1';
const SCRIPT_PLACEHOLDER = '/*__BUILD_FORM_SCRIPT__*/';
const MAX_BODY_BYTES = 3 * 1024 * 1024;

interface PreviewView {
  readonly template: string;
  readonly entry: string;
  /** Tool call whose result the View receives when it opens. */
  readonly initialCall: () => { readonly name: string; readonly arguments: Record<string, unknown> };
}

const VIEWS: Readonly<Record<string, PreviewView>> = {
  'build-form': {
    template: 'src/ui/build-form/index.html',
    entry: 'src/ui/build-form/main.ts',
    initialCall: () => ({ name: 'tibia_open_build_form', arguments: {} }),
  },
  'hunt-report': {
    template: 'src/ui/hunt-report/index.html',
    entry: 'src/ui/hunt-report/main.ts',
    // Sample table from the tests; the page lets you paste another one.
    initialCall: () => ({ name: 'tibia_hunt_report', arguments: { text: readFileSync(join(ROOT, 'test/fixtures/classificador/knight-pt.tsv.txt'), 'utf8') } }),
  },
};
const DEFAULT_VIEW = 'build-form';

function resolveView(name: string | null): PreviewView {
  return VIEWS[name ?? DEFAULT_VIEW] ?? (VIEWS[DEFAULT_VIEW] as PreviewView);
}

const config = loadConfig();
const server = createServer({ engine: new ApiDamageEngine({ config }), meta: new ApiMetaRepository({ config }), config });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: 'form-preview', version: '0' });
await client.connect(clientTransport);

async function bundle(entry: string, minify: boolean): Promise<string> {
  const result = await build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify,
    sourcemap: minify ? false : 'inline',
    write: false,
    legalComments: 'none',
  });
  return result.outputFiles[0]?.text.replaceAll('</script', '<\\/script') ?? '';
}

/** Same steps as scripts/build-ui.mjs, but not minified and with source maps (readable in DevTools). */
async function buildViewHtml(view: PreviewView): Promise<string> {
  const template = readFileSync(join(ROOT, view.template), 'utf8');
  const script = await bundle(view.entry, false);
  return template.replace(SCRIPT_PLACEHOLDER, () => script);
}

async function hostPage(): Promise<string> {
  const script = await bundle('scripts/form-preview-host.ts', false);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Preview — MCP Apps (tibia-damage-mcp)</title>
<style>
  body { margin: 0; font: 14px system-ui, sans-serif; background: #f3f1ec; color: #222; display: flex; height: 100vh; }
  #form { flex: 0 0 900px; height: 100%; border: 0; border-right: 1px solid #ccc; background: #fff; }
  aside { flex: 1; overflow: auto; padding: 12px 16px; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  p { margin: 0 0 12px; color: #555; }
  ol { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
  li { background: #fff; border: 1px solid #ddd; border-left: 4px solid #999; border-radius: 6px; padding: 6px 10px; }
  li.tool { border-left-color: #3e5c3a; } li.chat { border-left-color: #d9a441; } li.error { border-left-color: #c41e3a; }
  pre { white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; font-size: 12px; max-height: 320px; overflow: auto; }
</style>
</head>
<body>
<iframe id="form" title="Formulário de build"></iframe>
<aside>
  <h1>Preview</h1>
  <p><a href="/">Formulário de build</a> · <a href="/?view=hunt-report">Relatório da hunt</a></p>
  <p>F5 recarrega a tela com o código atual de <code>src/ui</code>. Abaixo: as ferramentas que ela chamou e a mensagem que mandaria ao chat.</p>
  <div id="report-input" hidden>
    <p>Cole outra tabela do Classificador e gere de novo:</p>
    <textarea id="report-text" rows="8" style="width:100%;font:12px monospace"></textarea>
    <button id="report-run" type="button">Gerar relatório</button>
  </div>
  <ol id="log"></ol>
</aside>
<script type="module">${script}</script>
</body>
</html>`;
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function send(response: ServerResponse, status: number, contentType: string, body: string): void {
  response.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' });
  response.end(body);
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', `http://${HOST}`);
  const path = url.pathname;
  const view = resolveView(url.searchParams.get('view'));
  if (request.method === 'GET' && path === '/') return send(response, 200, 'text/html; charset=utf-8', await hostPage());
  if (request.method === 'GET' && path === '/form.html') return send(response, 200, 'text/html; charset=utf-8', await buildViewHtml(view));
  if (request.method === 'GET' && path === '/initial') {
    const result = await client.callTool(view.initialCall());
    return send(response, 200, 'application/json', JSON.stringify(result));
  }
  if (request.method === 'POST' && path === '/call') {
    const params = (await readBody(request)) as { readonly name?: unknown; readonly arguments?: Record<string, unknown> };
    if (typeof params.name !== 'string') return send(response, 400, 'application/json', JSON.stringify({ error: 'name missing' }));
    const result = await client.callTool({ name: params.name, arguments: params.arguments ?? {} });
    return send(response, 200, 'application/json', JSON.stringify(result));
  }
  send(response, 404, 'text/plain; charset=utf-8', 'Não encontrado');
}

createHttpServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    process.stderr.write(`preview error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    if (!response.headersSent) send(response, 500, 'text/plain; charset=utf-8', `Erro no preview: ${String(error)}`);
  });
}).listen(PORT, HOST, () => {
  process.stdout.write(`Preview: http://${HOST}:${PORT}  ·  relatório: http://${HOST}:${PORT}/?view=hunt-report  (motor: ${config.tibiatoolsApiUrl})\n`);
});
