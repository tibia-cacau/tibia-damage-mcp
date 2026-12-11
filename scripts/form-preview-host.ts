// Browser side of the form preview (scripts/form-preview.ts): plays the MCP Apps host (like Claude)
// for the build form. Tool calls go to the preview server, which runs the real MCP server.
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

const log = document.querySelector<HTMLOListElement>('#log');
const frame = document.querySelector<HTMLIFrameElement>('#form');

function addLog(kind: 'tool' | 'chat' | 'link' | 'error', title: string, detail?: string): void {
  if (!log) return;
  const item = document.createElement('li');
  item.className = kind;
  const time = new Date().toLocaleTimeString('pt-BR');
  item.innerHTML = '';
  const heading = document.createElement('strong');
  heading.textContent = `${time} · ${title}`;
  item.append(heading);
  if (detail) {
    const pre = document.createElement('pre');
    pre.textContent = detail;
    item.append(pre);
  }
  log.prepend(item);
}

async function post(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return response.json();
}

async function start(): Promise<void> {
  if (!frame?.contentWindow) return;
  const query = window.location.search;
  const [formHtml, initialResult] = await Promise.all([
    fetch(`/form.html${query}`).then((response) => response.text()),
    fetch(`/initial${query}`).then((response) => response.json()),
  ]);

  const bridge = new AppBridge(null, { name: 'tibia-form-preview', version: '0' }, { serverTools: {}, openLinks: {}, message: { text: {}, image: {} } });
  bridge.oncalltool = async (params) => {
    const startedAt = performance.now();
    const result = (await post('/call', params)) as { isError?: boolean };
    const elapsed = Math.round(performance.now() - startedAt);
    addLog(result.isError ? 'error' : 'tool', `${params.name} (${elapsed} ms)${result.isError ? ' — erro' : ''}`, JSON.stringify(params.arguments ?? {}, null, 2));
    return result as never;
  };
  bridge.onmessage = async (params) => {
    const text = params.content.map((block) => ('text' in block ? block.text : `[${block.type}]`)).join('\n');
    addLog('chat', 'mensagem enviada ao chat', text);
    return {};
  };
  bridge.onopenlink = async (params) => {
    addLog('link', 'abrir link', params.url);
    window.open(params.url, '_blank', 'noopener');
    return {};
  };
  bridge.oninitialized = () => {
    void bridge.sendToolResult(initialResult as never);
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
  frame.srcdoc = formHtml;
  if (new URLSearchParams(query).get('view') === 'hunt-report') setUpReportInput(bridge);
}

/** Hunt report: paste another Classificador table and send the new result to the View. */
function setUpReportInput(bridge: AppBridge): void {
  const box = document.querySelector<HTMLDivElement>('#report-input');
  const text = document.querySelector<HTMLTextAreaElement>('#report-text');
  const run = document.querySelector<HTMLButtonElement>('#report-run');
  if (!box || !text || !run) return;
  box.hidden = false;
  run.addEventListener('click', () => {
    void (async () => {
      const params = { name: 'tibia_hunt_report', arguments: { text: text.value } };
      const result = (await post('/call', params)) as { isError?: boolean };
      addLog(result.isError ? 'error' : 'tool', `tibia_hunt_report${result.isError ? ' — erro' : ''}`, `${text.value.length} caracteres`);
      await bridge.sendToolResult(result as never);
    })();
  });
}

start().catch((error: unknown) => addLog('error', 'falha ao iniciar o preview', String(error)));
