// Hunt report View (MCP Apps): renders the `tibia_hunt_report` result inside the chat.
// Layout and styles follow the report sample in relatorio-hunt-nescau.html; only the data the
// Classificador table carries is shown (no per-turn charts).
import { App, PostMessageTransport } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { HuntReport, HuntReportComponent } from '../../domain/hunt-report.js';
import {
  type BarRow,
  buildComposition,
  buildHitsBars,
  componentColor,
  formatCompact,
  MIN_LABELED_SHARE,
  niceStep,
} from './report-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const integer = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (value: number): string => `${oneDecimal.format(value)}%`;
const optional = (value: number | null, format: (value: number) => string): string => (value === null ? '—' : format(value));

const app = new App({ name: 'tibia-hunt-report', version: '0.1.0' });

// ---------- DOM helpers ----------

function byId<TElement extends HTMLElement>(id: string): TElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} missing`);
  return element as TElement;
}

function el<TTag extends keyof HTMLElementTagNameMap>(tag: TTag, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[TTag] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function svgEl(tag: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

function colorKey(color: string, className = 'key'): HTMLElement {
  const key = el(className === 'key' ? 'span' : 'i', { class: className });
  key.style.background = color;
  return key;
}

// ---------- Tooltip ----------

type TipRow = readonly [label: string, value: string, color?: string];
const tip = byId<HTMLDivElement>('tip');

function showTip(event: { readonly clientX: number; readonly clientY: number }, head: string, rows: readonly TipRow[]): void {
  tip.replaceChildren(el('div', { class: 'head' }, head));
  for (const [label, value, color] of rows) {
    const row = el('div', { class: 'row' });
    const name = el('span');
    if (color) name.append(colorKey(color, ''));
    name.append(document.createTextNode(label));
    row.append(name, el('b', {}, value));
    tip.append(row);
  }
  tip.style.display = 'block';
  tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, event.clientX + 14)}px`;
  tip.style.top = `${Math.max(8, event.clientY - tip.offsetHeight - 12)}px`;
}

function hideTip(): void {
  tip.style.display = 'none';
}

function bindTip(node: Element, head: string, rows: readonly TipRow[]): void {
  node.setAttribute('tabindex', '0');
  node.classList.add('mark');
  node.addEventListener('pointermove', (event) => showTip(event as PointerEvent, head, rows));
  node.addEventListener('focus', () => {
    const box = node.getBoundingClientRect();
    showTip({ clientX: box.left, clientY: box.top }, head, rows);
  });
  node.addEventListener('pointerleave', hideTip);
  node.addEventListener('blur', hideTip);
}

// ---------- Sections ----------

function renderHeader(report: HuntReport): void {
  byId('title').textContent = report.vocation ? `Relatório da hunt · ${report.vocation}` : 'Relatório da hunt';
  const parts = [
    report.window ? `${report.window.start}–${report.window.end}` : null,
    report.totalTurns === null ? null : `${integer.format(report.totalTurns)} turnos`,
    `${report.components.length} componentes na rotação`,
    'medido pelo Classificador (by Porfz)',
  ];
  byId('subtitle').textContent = parts.filter((part) => part !== null).join(' · ');
}

function renderTiles(report: HuntReport): void {
  const tiles: (readonly [label: string, value: string, note: string, isHero?: boolean])[] = [];
  if (report.effectivePerTurn !== null) {
    tiles.push(['Dano efetivo por turno', integer.format(Math.round(report.effectivePerTurn)), 'soma do efetivo / turno de cada componente', true]);
  }
  if (report.totalDamage !== null) tiles.push(['Dano total', formatCompact(report.totalDamage), integer.format(report.totalDamage)]);
  if (report.totalTurns !== null) {
    const excluded = report.excludedTurns;
    tiles.push(['Turnos', integer.format(report.totalTurns), excluded ? `${excluded.excluded} de ${excluded.total} excluídos por não alinhar os logs` : 'turnos alinhados nos dois logs']);
  }
  const top = topBy(report.components, (component) => component.share);
  if (top?.share != null) tiles.push(['Maior fatia do dano', percent(top.share), top.label]);
  const widest = topBy(report.components, (component) => component.hitsMean);
  if (widest) tiles.push(['Mais criaturas por cast', twoDecimals.format(widest.hitsMean), widest.label]);
  const critGain = weightedCritGain(report.components);
  if (critGain !== null) tiles.push(['Ganho médio do crítico', `+${percent(critGain)}`, 'por hit, ponderado pelo dano']);

  byId('tiles').replaceChildren(
    ...tiles.map(([label, value, note, isHero]) => {
      const tile = el('div', { class: isHero ? 'tile hero' : 'tile' });
      tile.append(el('div', { class: 'label' }, label), el('div', { class: 'value' }, value), el('div', { class: 'note' }, note));
      return tile;
    }),
  );
}

function renderComposition(report: HuntReport): void {
  const slices = buildComposition(report);
  byId('composition').hidden = slices.length === 0;
  const bar = byId('segbar');
  const legend = byId('seglegend');
  bar.setAttribute('aria-label', `Composição do dano: ${slices.map((slice) => `${slice.label} ${percent(slice.share)}`).join(', ')}`);
  bar.replaceChildren();
  legend.replaceChildren();
  for (const slice of slices) {
    const segment = el('div');
    segment.style.flex = `${slice.share} 1 0`;
    segment.style.background = slice.color;
    if (slice.share >= MIN_LABELED_SHARE) segment.textContent = percent(slice.share);
    bindTip(segment, slice.label, [
      ['fatia do dano', percent(slice.share), slice.color],
      ...(slice.total === null ? [] : [['dano', integer.format(slice.total)] as const]),
    ]);
    bar.append(segment);
    const item = el('span');
    item.append(colorKey(slice.color, ''), document.createTextNode(`${slice.label} · ${percent(slice.share)}`));
    legend.append(item);
  }
}

function renderTable(report: HuntReport): void {
  const hasGravSan = report.hasGravSanAdjustedColumn;
  byId('tablesub').textContent =
    report.totalTurns === null
      ? 'Ordenada como no Classificador (por dano total).'
      : `Turno = 1 cast de ataque (${integer.format(report.totalTurns)} na sessão). Ordenada como no Classificador (por dano total).`;
  const headings = [
    'Componente',
    'Turnos (uptime)',
    'Hits méd',
    ...(hasGravSan ? ['Ajustados (grav san)'] : []),
    'Sem crítico / hit',
    'Com crítico / hit',
    'Ganho do crítico',
    'Efetivo / turno',
    'Dano total',
    '% do dano',
  ];
  const head = el('thead');
  const headRow = el('tr');
  for (const heading of headings) headRow.append(el('th', { scope: 'col' }, heading));
  head.append(headRow);

  const body = el('tbody');
  report.components.forEach((component, index) => {
    const row = el('tr');
    const name = el('td');
    name.append(colorKey(componentColor(index)), document.createTextNode(component.label));
    row.append(name);
    appendCells(row, [
      component.uptime === null ? String(component.turns) : `${component.turns} (${percent(component.uptime)})`,
      twoDecimals.format(component.hitsMean),
      ...(hasGravSan ? [optional(component.gravSanAdjustedHits, (value) => twoDecimals.format(value))] : []),
      optional(component.perHitNoCrit, (value) => integer.format(value)),
      optional(component.perHitWithCrit, (value) => integer.format(value)),
      optional(component.critGain, (value) => `+${percent(value)}`),
      optional(component.effectivePerTurn, (value) => oneDecimal.format(value)),
      optional(component.totalDamage, (value) => integer.format(value)),
      optional(component.share, percent),
    ]);
    body.append(row);
    for (const part of component.parts) {
      const partRow = el('tr', { class: 'child' });
      partRow.append(el('td', {}, `└ ${part.label}`));
      appendCells(partRow, [
        '',
        twoDecimals.format(part.hitsMean),
        ...(hasGravSan ? [''] : []),
        '—',
        optional(part.perHitWithCrit, (value) => integer.format(value)),
        '—',
        optional(part.effectivePerTurn, (value) => oneDecimal.format(value)),
        optional(part.totalDamage, (value) => integer.format(value)),
        optional(part.share, percent),
      ]);
      body.append(partRow);
    }
  });

  if (report.otherDamage !== null && report.totalDamage !== null) {
    const otherRow = el('tr');
    otherRow.append(el('td', {}, 'Fora da rotação (reflect etc.)'));
    appendCells(otherRow, [...Array<string>(headings.length - 3).fill(''), integer.format(report.otherDamage), percent((report.otherDamage / report.totalDamage) * 100)]);
    body.append(otherRow);
  }

  if (report.totalDamage !== null || report.totalTurns !== null) {
    const totalRow = el('tr', { class: 'total' });
    totalRow.append(el('th', { scope: 'row' }, 'Total da sessão'));
    appendCells(totalRow, [
      report.totalTurns === null ? '' : `${integer.format(report.totalTurns)} turnos`,
      ...Array<string>(headings.length - 5).fill(''),
      optional(report.effectivePerTurn, (value) => oneDecimal.format(value)),
      optional(report.totalDamage, (value) => integer.format(value)),
      report.totalDamage === null ? '' : '100%',
    ]);
    body.append(totalRow);
  }

  byId('rotation').replaceChildren(head, body);
}

function appendCells(row: HTMLTableRowElement, cells: readonly string[]): void {
  for (const cell of cells) row.append(el('td', {}, cell));
}

// ---------- Charts (horizontal bars, one row per component) ----------

const CHART = { width: 360, labelWidth: 130, valueWidth: 58, rowHeight: 26, barHeight: 14, top: 4, axisHeight: 18 } as const;

interface BarChartOptions {
  readonly ariaLabel: string;
  readonly maxValue?: number;
  readonly tick: (value: number) => string;
  /** Two thinner bars per row (segments[0] above segments[1]) instead of one stacked bar. */
  readonly isGrouped?: boolean;
  readonly tipValue: (value: number) => string;
}

function barChart(host: HTMLElement, rows: readonly BarRow[], options: BarChartOptions): void {
  const plotWidth = CHART.width - CHART.labelWidth - CHART.valueWidth;
  const plotHeight = rows.length * CHART.rowHeight;
  const height = CHART.top + plotHeight + CHART.axisHeight;
  const largest = Math.max(
    ...rows.map((row) => (options.isGrouped ? Math.max(...row.segments.map((segment) => segment.value)) : row.segments.reduce((sum, segment) => sum + segment.value, 0))),
    0,
  );
  const step = niceStep((options.maxValue ?? largest) / 4);
  const axisMax = options.maxValue ?? Math.max(step, Math.ceil(largest / step) * step);
  const scale = (value: number): number => (plotWidth * value) / axisMax;
  const svg = svgEl('svg', { viewBox: `0 0 ${CHART.width} ${height}`, role: 'img', 'aria-label': options.ariaLabel });

  for (let value = 0; value <= axisMax + 1e-9; value += step) {
    const x = CHART.labelWidth + scale(value);
    svg.append(svgEl('line', { x1: x, x2: x, y1: CHART.top, y2: CHART.top + plotHeight, stroke: value === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }));
    svg.append(svgEl('text', { x, y: height - 4, 'text-anchor': 'middle' }, options.tick(value)));
  }

  rows.forEach((row, index) => {
    const rowTop = CHART.top + index * CHART.rowHeight;
    const center = rowTop + CHART.rowHeight / 2;
    svg.append(svgEl('text', { class: 'name', x: CHART.labelWidth - 8, y: center + 4, 'text-anchor': 'end' }, truncate(row.label, 20)));
    const group = svgEl('g');
    group.append(svgEl('rect', { x: 0, y: rowTop, width: CHART.width, height: CHART.rowHeight, fill: 'transparent' }));
    if (options.isGrouped) {
      const thin = CHART.barHeight / 2;
      row.segments.forEach((segment, segmentIndex) => {
        group.append(barRect({ x: CHART.labelWidth, y: center - thin + segmentIndex * (thin + 1) - 0.5, width: scale(segment.value), height: thin, color: row.color, opacity: segment.opacity }));
      });
    } else {
      let x = CHART.labelWidth;
      for (const segment of row.segments) {
        const width = scale(segment.value);
        group.append(barRect({ x, y: center - CHART.barHeight / 2, width: Math.max(0, width - 1), height: CHART.barHeight, color: row.color, opacity: segment.opacity }));
        x += width;
      }
    }
    group.append(svgEl('text', { x: CHART.width - CHART.valueWidth + 6, y: center + 4 }, row.valueLabel));
    const tipRows: TipRow[] = row.segments.map((segment) => [segment.label, options.tipValue(segment.value), row.color]);
    bindTip(group, row.label, tipRows);
    svg.append(group);
  });

  host.replaceChildren(svg);
}

function barRect(params: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly color: string; readonly opacity: number }): SVGElement {
  return svgEl('rect', {
    x: params.x,
    y: params.y,
    width: Math.max(0, params.width),
    height: params.height,
    rx: Math.min(3, params.height / 2),
    fill: params.color,
    'fill-opacity': params.opacity,
  });
}

function truncate(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

function renderCharts(report: HuntReport): void {
  barChart(byId('hitschart'), buildHitsBars(report.components, (value) => twoDecimals.format(value)), {
    ariaLabel: 'Criaturas atingidas por cast, por componente',
    tick: (value) => integer.format(value),
    tipValue: (value) => twoDecimals.format(value),
  });

  const damageRows: BarRow[] = report.components.flatMap((component, index) =>
    component.perHitNoCrit === null || component.perHitWithCrit === null
      ? []
      : [
          {
            label: component.label,
            color: componentColor(index),
            segments: [
              { label: 'sem crítico', value: component.perHitNoCrit, opacity: 0.45 },
              { label: 'com crítico', value: component.perHitWithCrit, opacity: 1 },
            ],
            valueLabel: component.critGain === null ? '' : `+${percent(component.critGain)}`,
          },
        ],
  );
  byId('damagebox').hidden = damageRows.length === 0;
  barChart(byId('damagechart'), damageRows, {
    ariaLabel: 'Dano médio por hit sem e com crítico, por componente',
    isGrouped: true,
    tick: (value) => (value >= 1000 ? `${oneDecimal.format(value / 1000)} mil` : integer.format(value)),
    tipValue: (value) => integer.format(value),
  });

  const uptimeRows: BarRow[] = report.components.flatMap((component, index) =>
    component.uptime === null
      ? []
      : [{ label: component.label, color: componentColor(index), segments: [{ label: 'uptime', value: component.uptime, opacity: 1 }], valueLabel: percent(component.uptime) }],
  );
  barChart(byId('uptimechart'), uptimeRows, {
    ariaLabel: 'Uptime por componente (% dos turnos)',
    maxValue: 100,
    tick: (value) => `${integer.format(value)}%`,
    tipValue: percent,
  });
}

function topBy(components: readonly HuntReportComponent[], value: (component: HuntReportComponent) => number | null): HuntReportComponent | null {
  let best: HuntReportComponent | null = null;
  for (const component of components) {
    const current = value(component);
    const bestValue = best === null ? null : value(best);
    if (current !== null && (bestValue === null || current > bestValue)) best = component;
  }
  return best;
}

/** Crit gain averaged over the components, weighted by their total damage. */
function weightedCritGain(components: readonly HuntReportComponent[]): number | null {
  let weighted = 0;
  let weight = 0;
  for (const component of components) {
    if (component.critGain === null || component.totalDamage === null) continue;
    weighted += component.critGain * component.totalDamage;
    weight += component.totalDamage;
  }
  return weight > 0 ? weighted / weight : null;
}

// ---------- App wiring ----------

function render(report: HuntReport): void {
  renderHeader(report);
  renderTiles(report);
  renderComposition(report);
  renderTable(report);
  renderCharts(report);
  byId('waiting').hidden = true;
  byId('report').hidden = false;
}

function showError(message: string): void {
  const waiting = byId('waiting');
  waiting.textContent = message;
  waiting.hidden = false;
  byId('report').hidden = true;
}

function readReport(result: CallToolResult): HuntReport | null {
  const content = result.structuredContent;
  const data = content && typeof content === 'object' && 'data' in content ? content['data'] : null;
  return data && typeof data === 'object' && 'components' in data ? (data as HuntReport) : null;
}

function errorText(result: CallToolResult): string {
  const text = result.content.find((block) => block.type === 'text');
  if (!text || text.type !== 'text') return 'Não consegui gerar o relatório.';
  try {
    const parsed: unknown = JSON.parse(text.text);
    return parsed && typeof parsed === 'object' && 'error' in parsed ? String(parsed.error) : text.text;
  } catch {
    return text.text;
  }
}

function applyHostTheme(theme: 'light' | 'dark' | undefined): void {
  if (theme) document.documentElement.dataset['theme'] = theme;
}

byId('theme').addEventListener('click', () => {
  const root = document.documentElement;
  const isDark = root.dataset['theme'] ? root.dataset['theme'] === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset['theme'] = isDark ? 'light' : 'dark';
});

for (const id of ['classificador-link', 'tibiatools-link']) {
  const link = byId<HTMLAnchorElement>(id);
  link.addEventListener('click', (event) => {
    event.preventDefault();
    void app.openLink({ url: link.href });
  });
}

app.ontoolresult = (result) => {
  if (result.isError) {
    showError(errorText(result));
    return;
  }
  const report = readReport(result);
  if (report) render(report);
  else showError('O resultado não trouxe o relatório.');
};

app.onhostcontextchanged = (context) => applyHostTheme(context.theme);

void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => applyHostTheme(app.getHostContext()?.theme));
