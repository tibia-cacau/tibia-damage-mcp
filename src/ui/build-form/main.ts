/**
 * Build form View (MCP Apps). Runs inside the host's sandboxed iframe, talks to the server
 * only through `app.callServerTool`, and sends the result back to the chat.
 *
 * Bundled into a single HTML file by `scripts/build-ui.mjs`. DOM code lives here; the
 * testable logic lives in `form-model.ts`.
 */

import { App, PostMessageTransport } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { MetaSpell, VocationId } from '../../models/meta.models.js';
import {
  applyMeasuredParts,
  createEmptyFormState,
  createRotationEntry,
  isMageVocation,
  applyWheelStages,
  countShapedLevels,
  isPlayerValue,
  MAX_SHAPED_LEVELS,
  setProficiencyChoice,
  rotationFromRequest,
  toBuildInput,
  validateFormState,
  variantFor,
  type BuildFormState,
  type FormCreature,
  type FormPerk,
  type FormProficiency,
  type FormProficiencyChoice,
  type FormProficiencyLevel,
  type FormReference,
  type FormRotationEntry,
  type FormWheel,
  type ImbuementElement,
  type MeasuredPartView,
} from './form-model.js';
import type { BuildFormInitialData } from './initial-data.js';

// ---------------------------------------------------------------- types of tool outputs

interface SearchItem {
  readonly id: number;
  readonly name: string;
  readonly valueDescription?: string;
}
interface RotationPresetView {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly source: string;
}
interface BuiltEntryView {
  readonly spellId: number;
  readonly ratio: number;
}
interface EstimateView {
  readonly spellId: number;
  readonly part?: string;
  readonly creaturesHit: number;
  readonly source: string;
  readonly sourceDetail: string;
}
interface ParsedCreatureView {
  readonly creature: string;
  readonly creatureId: number | null;
  readonly killRatio: number;
}
interface CalculationView {
  readonly summary: { readonly damagePerTurn: number; readonly damagePerHit: number; readonly damageFromCharms: number };
  readonly rotation: readonly {
    readonly name: string;
    readonly part?: string;
    readonly creaturesHit: number;
    readonly source: string;
    readonly approxShareOfDpt?: number;
  }[];
  readonly shareLink?: string;
  readonly questions?: readonly { readonly text: string }[];
}
interface WarningView {
  readonly code: string;
  readonly message: string;
}
interface DecodedBuildView {
  readonly request: { readonly stats: Record<string, unknown>; readonly rotation?: readonly { readonly id: number; readonly targets?: number; readonly ratio?: number }[] };
  readonly readable: {
    readonly vocation: string;
    readonly weapon: FormReferenceOrNull;
    readonly ammo: FormReferenceOrNull;
    readonly shield: FormReferenceOrNull;
    readonly stances: readonly { readonly id: number; readonly name: string | null }[];
    readonly perks: readonly { readonly id: number; readonly name: string | null; readonly value: number }[];
    readonly creatureMix: readonly {
      readonly creatureId: number;
      readonly creatureName: string | null;
      readonly ratio: number;
      readonly charm: { readonly id: number; readonly name: string | null; readonly tier: number } | null;
    }[];
  };
}
type FormReferenceOrNull = { readonly id: number; readonly name: string | null } | null;

// ---------------------------------------------------------------- app state

const CREATURES_STEP_INDEX = 5;
const CLASSIFICADOR_URL = 'https://lucasporfz.github.io/classificador/';
const GRADE_LABELS = ['I', 'II', 'III', 'IV'] as const;
const SOURCE_LABELS: Readonly<Record<string, string>> = {
  user: 'você',
  measured: 'medido',
  default: 'média',
  'fallback-1': 'sem dados (1)',
};
const STEPS = ['Início', 'Personagem', 'Arma e proficiência', 'Wheel, gems e equipamento', 'Rotação', 'Criaturas por magia', 'Hunt', 'Revisar e calcular'] as const;
const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 8;

const app = new App({ name: 'tibia-build-form', version: '0.1.0' });
let initialData: BuildFormInitialData | null = null;
let state: BuildFormState = createEmptyFormState();
let stepIndex = 0;
/** Rotation signature whose empty fields were already filled with suggestions (avoids refetching). */
let suggestedFor: string | null = null;
let lastCalculation: { readonly result: CalculationView; readonly warnings: readonly WarningView[] } | null = null;
let busyMessage: string | null = null;
const presetsByVocation = new Map<string, Promise<readonly RotationPresetView[]>>();

function loadPresets(vocation: string): Promise<readonly RotationPresetView[]> {
  const cached = presetsByVocation.get(vocation);
  if (cached) return cached;
  const request = app
    .callServerTool({ name: 'tibia_build_rotation', arguments: { vocation } })
    .then((result) => readData<{ readonly presets: readonly RotationPresetView[] }>(result)?.presets ?? []);
  presetsByVocation.set(vocation, request);
  return request;
}
let errorMessage: string | null = null;

const root = document.getElementById('app') as HTMLElement;

// ---------------------------------------------------------------- helpers

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, children: readonly Child[] = []): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return element;
}

function setState(patch: Partial<BuildFormState>): void {
  state = { ...state, ...patch };
  lastCalculation = null;
}

function numberOrNull(text: string): number | null {
  if (text.trim() === '') return null;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function numberField(params: { readonly label: string; readonly value: number | null; readonly hint?: string; readonly step?: string; readonly onChange: (value: number | null) => void }): HTMLElement {
  const input = el('input', { type: 'number', inputmode: 'decimal', step: params.step ?? 'any', min: '0', value: params.value === null ? '' : String(params.value) });
  input.addEventListener('change', () => params.onChange(numberOrNull(input.value)));
  return el('label', { class: 'field' }, [el('span', {}, [params.label]), input, params.hint ? el('small', {}, [params.hint]) : null]);
}

function selectField<T extends string>(params: { readonly label: string; readonly value: T | null; readonly options: readonly (readonly [T | '', string])[]; readonly onChange: (value: T | null) => void }): HTMLElement {
  const select = el('select');
  for (const [value, text] of params.options) {
    const option = el('option', { value }, [text]);
    if (value === (params.value ?? '')) option.selected = true;
    select.append(option);
  }
  select.addEventListener('change', () => params.onChange(select.value === '' ? null : (select.value as T)));
  return el('label', { class: 'field' }, [el('span', {}, [params.label]), select]);
}

function readData<T>(result: CallToolResult): T | null {
  const content = result.structuredContent;
  return content && 'data' in content ? (content['data'] as T) : null;
}

function readWarnings(result: CallToolResult): WarningView[] {
  const warnings = result.structuredContent?.['warnings'];
  return Array.isArray(warnings) ? (warnings as WarningView[]) : [];
}

function errorText(result: CallToolResult): string {
  const first = result.content[0];
  return first && first.type === 'text' ? first.text.split('\n')[0] ?? 'Erro.' : 'Erro.';
}

async function callTool<T>(name: string, args: Record<string, unknown>): Promise<{ readonly data: T | null; readonly result: CallToolResult }> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(errorText(result));
  return { data: readData<T>(result), result };
}

async function runBusy(message: string, task: () => Promise<void>): Promise<void> {
  busyMessage = message;
  errorMessage = null;
  render();
  try {
    await task();
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
  } finally {
    busyMessage = null;
    render();
  }
}

function vocationSpells(): MetaSpell[] {
  const vocation = state.vocation;
  return vocation ? (initialData?.spells ?? []).filter((spell) => spell.vocations.includes(vocation)) : [];
}

function selectableSpells(): MetaSpell[] {
  return vocationSpells().filter((spell) => !spell.isExtra && spell.id !== 1);
}

// ---------------------------------------------------------------- search box (autocomplete)

function searchBox(params: {
  readonly label: string;
  readonly resource: string;
  readonly placeholder: string;
  readonly selected: FormReference | null;
  readonly useVocation?: boolean;
  readonly onSelect: (item: SearchItem | null) => void;
}): HTMLElement {
  const input = el('input', { type: 'search', placeholder: params.placeholder, value: params.selected?.name ?? '', autocomplete: 'off' });
  const list = el('ul', { class: 'suggestions', role: 'listbox' });
  let timer: ReturnType<typeof setTimeout> | undefined;

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const query = input.value.trim();
    if (query === '') {
      list.replaceChildren();
      params.onSelect(null);
      return;
    }
    timer = setTimeout(() => {
      const args: Record<string, unknown> = { resource: params.resource, query, limit: SEARCH_LIMIT };
      if (params.useVocation && state.vocation) args['vocation'] = state.vocation;
      void app
        .callServerTool({ name: 'tibia_search_game_data', arguments: args })
        .then((result) => {
          if (result.isError) {
            list.replaceChildren(searchProblem(`a busca falhou: ${toolErrorText(result)}`));
            return;
          }
          const items = readData<{ readonly items: readonly SearchItem[] }>(result)?.items ?? [];
          if (items.length === 0) {
            list.replaceChildren(searchProblem('nada encontrado'));
            return;
          }
          list.replaceChildren(
            ...items.map((item) => {
              const option = el('li', { role: 'option' }, [item.name]);
              option.addEventListener('mousedown', (event) => {
                event.preventDefault();
                input.value = item.name;
                list.replaceChildren();
                params.onSelect(item);
              });
              return option;
            }),
          );
        })
        // The app may refuse tool calls from the form (e.g. a permission it did not grant): say so.
        .catch((error: unknown) =>
          list.replaceChildren(searchProblem(`o app não deixou o formulário buscar (${error instanceof Error ? error.message : String(error)})`)),
        );
    }, SEARCH_DEBOUNCE_MS);
  });
  input.addEventListener('blur', () => setTimeout(() => list.replaceChildren(), 150));

  return el('label', { class: 'field search' }, [el('span', {}, [params.label]), input, list]);
}

/** Non-selectable line in the suggestions list explaining why there are no options. */
function searchProblem(text: string): HTMLElement {
  return el('li', { class: 'problem', 'aria-disabled': 'true' }, [text]);
}

function toolErrorText(result: CallToolResult): string {
  const block = result.content.find((item) => item.type === 'text');
  return block && block.type === 'text' ? block.text.slice(0, 200) : 'erro desconhecido';
}

// ---------------------------------------------------------------- perk list (proficiency, wheel, gems, equipment)

function perkEditor(params: { readonly title: string; readonly hint: string; readonly group: string }): HTMLElement {
  const groupPerks = state.perks.filter((perk) => perkGroup(perk) === params.group);
  let pending: SearchItem | null = null;
  const valueInput = el('input', { type: 'number', inputmode: 'decimal', step: 'any', placeholder: 'valor' });
  const addButton = el('button', { type: 'button', class: 'secondary' }, ['Adicionar']);
  addButton.addEventListener('click', () => {
    const value = numberOrNull(valueInput.value);
    if (!pending || value === null) return;
    const perk: FormPerk = { id: pending.id, name: pending.name, value, group: params.group };
    setState({ perks: [...state.perks, perk] });
    render();
  });

  const rows = groupPerks.map((perk) => {
    const remove = el('button', { type: 'button', class: 'link' }, ['remover']);
    remove.addEventListener('click', () => {
      setState({ perks: state.perks.filter((item) => item !== perk) });
      render();
    });
    return el('li', {}, [`${perk.name} = ${perk.value} `, remove]);
  });

  return el('fieldset', {}, [
    el('legend', {}, [params.title]),
    el('p', { class: 'hint' }, [params.hint]),
    el('ul', { class: 'chips' }, rows),
    el('div', { class: 'row' }, [
      searchBox({ label: 'Perk', resource: 'perks', placeholder: 'ex.: sword fighting as extra damage for spells', selected: null, useVocation: true, onSelect: (item) => (pending = item) }),
      el('label', { class: 'field small' }, [el('span', {}, ['Valor']), valueInput]),
      addButton,
    ]),
  ]);
}

function perkGroup(perk: FormPerk): string {
  return perk.group ?? 'outros';
}

// ---------------------------------------------------------------- steps

function stepStart(): HTMLElement {
  const linkInput = el('input', { type: 'url', placeholder: 'https://tibiatools.io/tools/calculator?s=...' });
  const load = el('button', { type: 'button' }, ['Carregar do link']);
  load.addEventListener('click', () => void loadShareLink(linkInput.value));
  const fresh = el('button', { type: 'button', class: 'secondary' }, ['Começar do zero']);
  fresh.addEventListener('click', () => {
    stepIndex = 1;
    render();
  });

  return el('section', {}, [
    el('p', {}, ['Preencha as etapas para calcular o dano do seu personagem com o motor do TibiaTools. Use os valores FINAIS da ficha do personagem (com buffs e equipamento).']),
    el('label', { class: 'field' }, [el('span', {}, ['Já tem um link da calculadora do TibiaTools? (opcional)']), linkInput]),
    el('div', { class: 'row' }, [load, fresh]),
  ]);
}

async function loadShareLink(url: string): Promise<void> {
  if (url.trim() === '') return;
  await runBusy('Lendo o link…', async () => {
    const { data } = await callTool<{ readonly isDefaultEmptyState: boolean; readonly buildA: DecodedBuildView }>('tibia_decode_share_link', { url });
    if (!data) throw new Error('Link sem dados.');
    if (data.isDefaultEmptyState) throw new Error('Esse link é a calculadora vazia: preencha a build no site e copie o link de novo, ou comece do zero.');
    applyDecodedBuild(data.buildA);
    stepIndex = 1;
  });
}

function reference(value: FormReferenceOrNull): FormReference | null {
  return value ? { id: value.id, name: value.name ?? `#${value.id}` } : null;
}

function applyDecodedBuild(build: DecodedBuildView): void {
  const stats = build.request.stats;
  const read = (key: string): number | null => (typeof stats[key] === 'number' ? (stats[key] as number) : null);
  const vocation = (typeof stats['vocation'] === 'string' ? stats['vocation'] : build.readable.vocation).toLowerCase() as VocationId;
  state = {
    ...createEmptyFormState(),
    vocation,
    level: read('level'),
    skill: read('skill'),
    magicLevel: read('magicLevel'),
    baseMagicLevel: read('baseMagicLevel'),
    critChance: read('critChance') ?? state.critChance,
    critDamage: read('critDamage') ?? state.critDamage,
    fatalChance: read('fatalChance'),
    transcendenceChance: read('transcendenceChance'),
    hitPoints: read('hitPoints'),
    manaPoints: read('manaPoints'),
    stances: build.readable.stances.map((stance) => ({ id: stance.id, name: stance.name ?? `#${stance.id}` })),
    weapon: reference(build.readable.weapon),
    ammo: reference(build.readable.ammo),
    shield: reference(build.readable.shield),
    perks: build.readable.perks.map((perk) => ({ id: perk.id, name: perk.name ?? `#${perk.id}`, value: perk.value, group: 'link' })),
    rotation: [],
    creatureMix: build.readable.creatureMix.map((creature) => ({
      id: creature.creatureId,
      name: creature.creatureName ?? `#${creature.creatureId}`,
      killRatio: creature.ratio,
      charmId: creature.charm?.id ?? null,
      charmTier: (creature.charm?.tier ?? null) as 1 | 2 | 3 | null,
    })),
  };
  const aa = build.request.rotation?.find((row) => row.id === 1);
  state = {
    ...state,
    autoAttackCreaturesHit: aa?.targets ?? null,
    rotation: rotationFromRequest({ request: { stats: { vocation }, rotation: build.request.rotation }, spells: vocationSpells() }),
  };
  lastCalculation = null;
}

function stepCharacter(): HTMLElement {
  const vocations = (initialData?.vocations ?? []).map((vocation) => [vocation.id, vocation.name] as const);
  const stances = (initialData?.stances ?? []).filter((stance) => stance.selectable && stance.vocation === state.vocation);
  const isMage = isMageVocation(state.vocation);

  return el('section', {}, [
    selectField<VocationId>({
      label: 'Vocação',
      value: state.vocation,
      options: [['', 'Escolha…'], ...vocations],
      onChange: (vocation) => {
        setState({ vocation, stances: [], rotation: [], autoAttackCreaturesHit: null });
        render();
      },
    }),
    el('div', { class: 'grid' }, [
      numberField({ label: 'Level', value: state.level, step: '1', onChange: (level) => setState({ level }) }),
      isMage
        ? numberField({ label: 'Magic level final', value: state.magicLevel, step: '1', hint: 'Como aparece na ficha, com buffs.', onChange: (magicLevel) => setState({ magicLevel }) })
        : numberField({ label: 'Skill da arma final', value: state.skill, step: '1', hint: 'Como aparece na ficha (já com utito, Sharpshooter, equipamento).', onChange: (skill) => setState({ skill }) }),
      !isMage ? numberField({ label: 'Magic level (opcional)', value: state.magicLevel, step: '1', onChange: (magicLevel) => setState({ magicLevel }) }) : null,
      numberField({ label: 'Crit chance (%)', value: state.critChance, hint: 'Mínimo 5% (todo personagem tem).', onChange: (value) => setState({ critChance: value ?? 5 }) }),
      numberField({ label: 'Crit damage extra (%)', value: state.critDamage, hint: 'Mínimo 10%.', onChange: (value) => setState({ critDamage: value ?? 10 }) }),
      numberField({ label: 'Fatal (%)', value: state.fatalChance, hint: 'Da janela de skills (já inclui botas com tier).', onChange: (fatalChance) => setState({ fatalChance }) }),
      numberField({ label: 'Transcendence (%)', value: state.transcendenceChance, onChange: (transcendenceChance) => setState({ transcendenceChance }) }),
      numberField({ label: 'Base magic level (opcional)', value: state.baseMagicLevel, step: '1', hint: 'Só para Runic Mastery.', onChange: (baseMagicLevel) => setState({ baseMagicLevel }) }),
      numberField({ label: 'Hit points (opcional)', value: state.hitPoints, step: '1', hint: 'Necessário para o charm Overpower.', onChange: (hitPoints) => setState({ hitPoints }) }),
      numberField({ label: 'Mana points (opcional)', value: state.manaPoints, step: '1', hint: 'Necessário para o charm Overflux.', onChange: (manaPoints) => setState({ manaPoints }) }),
    ]),
    stances.length > 0
      ? selectField<string>({
          label: 'Stance',
          value: state.stances[0] ? String(state.stances[0].id) : null,
          options: [['', 'Nenhuma'], ...stances.map((stance) => [String(stance.id), stance.name] as const)],
          onChange: (value) => {
            const stance = stances.find((item) => String(item.id) === value);
            setState({ stances: stance ? [{ id: stance.id, name: stance.name }] : [] });
          },
        })
      : null,
  ]);
}

// ---------------------------------------------------------------- weapon proficiency

/** Weapon id whose tree is being fetched (avoids duplicate calls while rendering). */
let loadingProficiencyFor: number | null = null;

/** Fetches the proficiency tree when the chosen weapon has none loaded yet. */
function ensureProficiencyLoaded(): void {
  const weapon = state.weapon;
  if (!weapon || state.proficiency?.weaponId === weapon.id || loadingProficiencyFor === weapon.id) return;
  loadingProficiencyFor = weapon.id;
  void callTool<{ readonly table: string | null; readonly levels: readonly FormProficiencyLevel[] }>('tibia_weapon_proficiency', { weapon: weapon.id })
    .then(({ data }) => {
      if (state.weapon?.id !== weapon.id) return;
      setState({ proficiency: { weaponId: weapon.id, table: data?.table ?? null, levels: data?.levels ?? [], choices: {} } });
    })
    .catch(() => {
      if (state.weapon?.id === weapon.id) setState({ proficiency: { weaponId: weapon.id, table: null, levels: [], choices: {} } });
    })
    .finally(() => {
      loadingProficiencyFor = null;
      render();
    });
}

function updateProficiencyChoice(level: number, choice: FormProficiencyChoice): void {
  if (!state.proficiency) return;
  setState({ proficiency: setProficiencyChoice({ proficiency: state.proficiency, level, choice }) });
  render();
}

/** Perk + value inputs of a shaped (Perk Shaping) level. */
function shapedPerkEditor(level: number, choice: FormProficiencyChoice): HTMLElement {
  let pending: SearchItem | null = choice.shaped ? { id: choice.shaped.id, name: choice.shaped.name } : null;
  const valueInput = el('input', { type: 'number', inputmode: 'decimal', step: 'any', placeholder: 'valor', value: choice.shaped ? String(choice.shaped.value) : '' });
  const apply = el('button', { type: 'button', class: 'secondary' }, ['OK']);
  apply.addEventListener('click', () => {
    const value = numberOrNull(valueInput.value);
    if (!pending || value === null) return;
    updateProficiencyChoice(level, { ...choice, shaped: { id: pending.id, name: pending.name, value } });
  });
  return el('div', { class: 'row shaped' }, [
    searchBox({ label: 'Perk personalizado', resource: 'perks', placeholder: 'ex.: critical hit chance', selected: pending, useVocation: true, onSelect: (item) => (pending = item) }),
    el('label', { class: 'field small' }, [el('span', {}, ['Valor (refino)']), valueInput]),
    apply,
    choice.shaped ? el('small', { class: 'ok' }, [`${choice.shaped.name} = ${choice.shaped.value}`]) : null,
  ]);
}

function proficiencyLevelView(level: FormProficiencyLevel, proficiency: FormProficiency): HTMLElement {
  const choice: FormProficiencyChoice = proficiency.choices[level.level] ?? { optionIndex: null, isShaped: false, shaped: null };
  const groupName = `prof-level-${level.level}`;
  const radio = (optionIndex: number | null, label: Child[], title?: string): HTMLElement => {
    const input = el('input', { type: 'radio', name: groupName });
    input.checked = !choice.isShaped && choice.optionIndex === optionIndex;
    input.disabled = choice.isShaped;
    input.addEventListener('change', () => updateProficiencyChoice(level.level, { ...choice, optionIndex }));
    return el('label', { class: 'prof-option', ...(title ? { title } : {}) }, [input, ...label]);
  };

  const shapedCount = countShapedLevels(proficiency);
  const shapedToggle = el('input', { type: 'checkbox' });
  shapedToggle.checked = choice.isShaped;
  shapedToggle.disabled = !choice.isShaped && shapedCount >= MAX_SHAPED_LEVELS;
  shapedToggle.addEventListener('change', () => updateProficiencyChoice(level.level, { ...choice, isShaped: shapedToggle.checked }));

  return el('div', { class: 'prof-level' }, [
    el('div', { class: 'prof-head' }, [
      el('strong', {}, [`Nível ${level.level}`]),
      el('label', { class: 'prof-shaped', title: 'Perk Shaping: o perk deste nível foi trocado por outro (até 2 níveis)' }, [shapedToggle, ' personalizado']),
    ]),
    choice.isShaped
      ? shapedPerkEditor(level.level, choice)
      : el('div', { class: 'prof-options' }, [
          radio(null, ['nenhuma']),
          ...level.options.map((option) =>
            radio(option.index, [option.text, option.perk ? null : el('small', { class: 'hint' }, [` (${option.info ?? 'não entra no cálculo'})`])], option.perk ? `${option.perk.name} = ${option.perk.value}` : undefined),
          ),
        ]),
  ]);
}

function proficiencyEditor(): HTMLElement | null {
  if (!state.weapon) return null;
  ensureProficiencyLoaded();
  const proficiency = state.proficiency;
  if (!proficiency || proficiency.weaponId !== state.weapon.id) {
    return el('p', { class: 'hint' }, ['Carregando a proficiência da arma…']);
  }
  if (proficiency.levels.length === 0) {
    return el('p', { class: 'hint' }, ['A TibiaWiki ainda não tem a árvore de proficiência desta arma: adicione os perks escolhidos no campo abaixo.']);
  }
  const linkPerks = state.perks.filter((perk) => perk.group === 'link');
  return el('fieldset', {}, [
    el('legend', {}, [`Proficiência — ${state.weapon.name}`]),
    el('p', { class: 'hint' }, [
      `Em cada nível, marque a opção ativa no jogo (só uma por nível). As opções em cinza não mudam o dano. Se você trocou o perk de um nível com Perk Shaping (até ${MAX_SHAPED_LEVELS} níveis), marque "personalizado" e informe o perk e o valor do refino.`,
    ]),
    linkPerks.length > 0
      ? el('p', { class: 'hint' }, ['O link do TibiaTools já trouxe perks (lista "link"). Se eles são desta proficiência, remova-os ao marcar aqui, para não contar duas vezes.'])
      : null,
    ...proficiency.levels.map((level) => proficiencyLevelView(level, proficiency)),
    el('p', { class: 'hint' }, [`Árvore: "${proficiency.table ?? ''}" (TibiaWiki, CC BY-SA).`]),
  ]);
}

function stepWeapon(): HTMLElement {
  const elements: readonly ImbuementElement[] = ['death', 'earth', 'energy', 'fire', 'ice'];
  return el('section', {}, [
    searchBox({ label: 'Arma', resource: 'weapons', placeholder: 'ex.: Sanguine Razor', selected: state.weapon, useVocation: true, onSelect: (item) => {
        setState({ weapon: item ? { id: item.id, name: item.name } : null, proficiency: null });
        render();
      },
    }),
    proficiencyEditor(),
    state.vocation === 'paladin'
      ? searchBox({ label: 'Munição', resource: 'ammo', placeholder: 'ex.: Diamond Arrow', selected: state.ammo, onSelect: (item) => setState({ ammo: item ? { id: item.id, name: item.name } : null }) })
      : null,
    searchBox({ label: 'Escudo ou spellbook (opcional)', resource: 'shields', placeholder: 'só com arma de uma mão', selected: state.shield, onSelect: (item) => setState({ shield: item ? { id: item.id, name: item.name } : null }) }),
    el('div', { class: 'grid' }, [
      selectField<ImbuementElement>({ label: 'Imbuement de dano', value: state.imbuementElement, options: [['', 'Nenhum'], ...elements.map((element) => [element, element] as const)], onChange: (imbuementElement) => setState({ imbuementElement }) }),
      selectField<'1' | '2' | '3'>({
        label: 'Tier do imbuement',
        value: state.imbuementTier ? (String(state.imbuementTier) as '1' | '2' | '3') : null,
        options: [['', '—'], ['1', 'Basic (I)'], ['2', 'Intricate (II)'], ['3', 'Powerful (III)']],
        onChange: (tier) => setState({ imbuementTier: tier ? (Number(tier) as 1 | 2 | 3) : null }),
      }),
    ]),
    perkEditor({
      title: 'Outros perks de proficiência (manual)',
      group: 'proficiência',
      hint: 'Só para armas sem árvore acima, ou um perk que não está na lista. Ex.: "% sword fighting as extra damage for spells" = 10, "+ attack" = 1, "Earth pierce (weapon)" = 5. Se o +skill/+crit já aparece na ficha, não adicione de novo.',
    }),
  ]);
}

/** Output of `tibia_import_wheel` the form reads. */
interface ImportedWheelView {
  readonly vocation: VocationId;
  readonly spentPoints: number;
  readonly revelations: readonly { readonly name: string; readonly stage: number }[];
  readonly damageHealing: { readonly revelations: number; readonly vessels: number; readonly total: number };
  readonly convictions: readonly { readonly name: string; readonly effect: string }[];
  readonly gems: readonly { readonly supremeModId: number; readonly mod: string; readonly grade: string }[];
  readonly perks: readonly { readonly perkId: number; readonly name: string; readonly value: number }[];
  readonly stages: Readonly<Record<string, number>>;
  readonly creaturesHitHints: readonly { readonly optionName: string; readonly text: string }[];
  readonly cooldownHints: readonly { readonly optionName: string; readonly text: string }[];
  readonly notes: readonly { readonly optionName: string; readonly text: string }[];
}

async function importWheel(params: { readonly link: string; readonly grades?: readonly { readonly supremeModId: number; readonly grade: number }[] }): Promise<void> {
  if (params.link.trim() === '') return;
  await runBusy('Lendo a roda…', async () => {
    const { data } = await callTool<ImportedWheelView>('tibia_import_wheel', { link: params.link, gemGrades: params.grades });
    if (!data) throw new Error('A roda não retornou dados.');
    const wheel: FormWheel = {
      link: params.link,
      vocation: data.vocation,
      spentPoints: data.spentPoints,
      revelations: data.revelations,
      damageHealing: data.damageHealing.total,
      convictions: data.convictions,
      gems: data.gems.map((gem) => ({ supremeModId: gem.supremeModId, mod: gem.mod, grade: GRADE_LABELS.indexOf(gem.grade as (typeof GRADE_LABELS)[number]) + 1 || 4 })),
      perks: data.perks,
      stagesByScope: data.stages,
      hints: [...data.creaturesHitHints, ...data.cooldownHints, ...data.notes].map((hint) => `${hint.optionName}: ${hint.text}`),
    };
    const vocation = state.vocation ?? data.vocation;
    setState({ wheel, vocation, rotation: applyWheelStages({ rotation: state.rotation, stagesByScope: wheel.stagesByScope, spells: spellsFor(vocation) }) });
    if (state.vocation !== data.vocation) errorMessage = `Atenção: a roda é de ${data.vocation}, mas a vocação do formulário é ${state.vocation}.`;
  });
}

function spellsFor(vocation: VocationId): MetaSpell[] {
  return (initialData?.spells ?? []).filter((spell) => spell.vocations.includes(vocation));
}

function wheelImporter(): HTMLElement {
  const link = el('input', { type: 'url', placeholder: 'https://www.tibia.com/community/?subtopic=wheelofdestinyplanner&code=…', value: state.wheel?.link ?? '' });
  const importButton = el('button', { type: 'button' }, [state.wheel ? 'Importar de novo' : 'Importar roda']);
  importButton.addEventListener('click', () => void importWheel({ link: link.value }));
  return el('fieldset', {}, [
    el('legend', {}, ['Sua Wheel of Destiny']),
    el('p', { class: 'hint' }, ["Monte a roda no planner oficial do tibia.com (Community → Wheel of Destiny Planner), copie o link e cole aqui (ou só o código). Os perks entram no cálculo e os estágios das Revelations (Spiritual Outburst, Executioner's Throw, beams, bursts) já vão preenchidos na rotação, no próximo passo."]),
    el('div', { class: 'row' }, [el('label', { class: 'field' }, [el('span', {}, ['Link ou código da roda']), link]), importButton]),
  ]);
}

function wheelSummaryView(wheel: FormWheel): HTMLElement {
  const remove = el('button', { type: 'button', class: 'link' }, ['remover roda']);
  remove.addEventListener('click', () => {
    setState({ wheel: null });
    render();
  });
  const gemRows = wheel.gems.map((gem, index) => {
    const grade = el('select', {}, GRADE_LABELS.map((label, gradeIndex) => el('option', { value: String(gradeIndex + 1) }, [`grau ${label}`])));
    grade.value = String(gem.grade);
    grade.addEventListener('change', () => {
      const grades = wheel.gems.map((item, itemIndex) => ({ supremeModId: item.supremeModId, grade: itemIndex === index ? Number(grade.value) : item.grade }));
      void importWheel({ link: wheel.link, grades });
    });
    return el('tr', {}, [el('td', {}, [gem.mod]), el('td', {}, [grade])]);
  });
  const active = wheel.revelations.filter((revelation) => revelation.stage > 0);
  return el('div', { class: 'result' }, [
    el('p', {}, [el('strong', { class: 'ok' }, ['✓ Roda importada']), ` — ${wheel.vocation}, ${wheel.spentPoints} pontos. `, remove]),
    el('p', {}, [`Revelations: ${active.length > 0 ? active.map((revelation) => `${revelation.name} (estágio ${revelation.stage})`).join(', ') : 'nenhuma ativa'}.`]),
    el('p', {}, [`Damage and Healing: +${wheel.damageHealing} (Revelations e gem vessels; entra como bônus flat no cálculo).`]),
    wheel.convictions.length > 0 ? el('ul', { class: 'chips' }, wheel.convictions.map((conviction) => el('li', { title: conviction.effect }, [conviction.name]))) : null,
    gemRows.length > 0
      ? el('div', {}, [el('p', { class: 'hint' }, ['Gems com mod supremo: o link do tibia.com não guarda o grau; o padrão é IV. Ajuste se o seu for menor.']), el('table', {}, [el('tbody', {}, gemRows)])])
      : null,
    el('h3', {}, ['Perks aplicados no cálculo']),
    wheel.perks.length > 0
      ? el('table', {}, [el('tbody', {}, wheel.perks.map((perk) => el('tr', {}, [el('td', {}, [perk.name]), el('td', {}, [String(perk.value)])])))])
      : el('p', { class: 'hint' }, ['Nenhum perk de dano nesta roda.']),
    Object.keys(wheel.stagesByScope).length > 0 ? el('p', { class: 'hint' }, ['Os estágios das Revelations entram sozinhos nas magias da rotação.']) : null,
    wheel.hints.length > 0 ? el('ul', { class: 'warnings' }, wheel.hints.map((hint) => el('li', {}, [hint]))) : null,
  ]);
}

function stepWheel(): HTMLElement {
  return el('section', {}, [
    wheelImporter(),
    state.wheel ? wheelSummaryView(state.wheel) : null,
    perkEditor({
      title: 'Outros perks (opcional)',
      group: 'wheel',
      hint: 'Perks que não vêm da roda nem da proficiência (ex.: de equipamento). Some o mesmo perk de fontes diferentes; a roda já é somada sozinha.',
    }),
  ]);
}

function stepRotation(): HTMLElement {
  const presetSelect = el('select', {}, [el('option', { value: '' }, ['Carregando presets…'])]);
  void loadPresets(state.vocation ?? 'knight')
    .then((presets) => {
      presetSelect.replaceChildren(
        el('option', { value: '' }, [presets.length > 0 ? 'Escolha um preset…' : 'Sem presets para esta vocação']),
        ...presets.map((preset) => el('option', { value: preset.id }, [`${preset.name} (${preset.source})`])),
      );
    })
    .catch(() => presetSelect.replaceChildren(el('option', { value: '' }, ['Presets indisponíveis'])));
  const applyPreset = el('button', { type: 'button', class: 'secondary' }, ['Usar preset']);
  applyPreset.addEventListener('click', () => void usePreset(presetSelect.value));

  const spellSelect = el('select', {}, [el('option', { value: '' }, ['Adicionar magia ao ciclo…']), ...selectableSpells().map((spell) => el('option', { value: String(spell.id) }, [spell.name]))]);
  spellSelect.addEventListener('change', () => {
    const spell = selectableSpells().find((item) => String(item.id) === spellSelect.value);
    if (!spell) return;
    const existing = state.rotation.find((entry) => entry.spellId === spell.id);
    const rotation = existing
      ? state.rotation.map((entry) => (entry === existing ? { ...entry, ratio: entry.ratio + 1 } : entry))
      : [...state.rotation, createRotationEntry({ base: spell, spells: vocationSpells(), ratio: 1 })];
    setState({ rotation: state.wheel ? applyWheelStages({ rotation, stagesByScope: state.wheel.stagesByScope, spells: vocationSpells() }) : rotation });
    render();
  });

  const rows = state.rotation.map((entry) => rotationRow(entry));
  return el('section', {}, [
    el('p', { class: 'hint' }, ['Monte UM ciclo da sua rotação: ratio = quantas vezes cada magia aparece no ciclo (só a proporção importa). Ex. monk: GFoB → TFB → Chain → TFB → Takedown = TFB ×2, as outras ×1. O auto-attack entra sozinho.']),
    el('p', { class: 'hint' }, [state.wheel ? "O estágio da Wheel de cada magia (Spiritual Outburst, Executioner's Throw, beams, bursts) vem da roda importada." : 'Sem roda importada: escolha o estágio da Wheel de cada magia à mão, ou volte ao passo da Wheel e cole o link do planner do tibia.com.']),
    el('div', { class: 'row' }, [el('label', { class: 'field' }, [el('span', {}, ['Rotações comuns']), presetSelect]), applyPreset]),
    el('div', { class: 'row' }, [el('label', { class: 'field' }, [el('span', {}, ['Ou monte você mesmo']), spellSelect])]),
    rows.length > 0 ? el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', {}, ['Magia']), el('th', {}, ['Ratio']), el('th', {}, ['Estágio da Wheel']), el('th', {}, [''])])]), el('tbody', {}, rows)]) : el('p', { class: 'hint' }, ['Nenhuma magia no ciclo ainda.']),
  ]);
}

function rotationRow(entry: FormRotationEntry): HTMLElement {
  const ratio = el('input', { type: 'number', min: '0', step: 'any', value: String(entry.ratio), class: 'tiny' });
  ratio.addEventListener('change', () => {
    setState({ rotation: state.rotation.map((item) => (item === entry ? { ...item, ratio: numberOrNull(ratio.value) ?? 0 } : item)) });
  });
  const stage = entry.stageOptions.length > 0 ? el('select', {}, [el('option', { value: '0' }, ['sem bônus']), ...entry.stageOptions.map((option) => el('option', { value: String(option) }, [`estágio ${option}`]))]) : null;
  if (stage) {
    stage.value = String(entry.stage);
    stage.addEventListener('change', () => {
      const base = vocationSpells().find((spell) => spell.id === entry.spellId);
      if (!base) return;
      const updated = createRotationEntry({ base, spells: vocationSpells(), ratio: entry.ratio, stage: Number(stage.value), previousParts: entry.parts.filter(isPlayerValue) });
      setState({ rotation: state.rotation.map((item) => (item === entry ? updated : item)) });
      render();
    });
  }
  const remove = el('button', { type: 'button', class: 'link' }, ['remover']);
  remove.addEventListener('click', () => {
    setState({ rotation: state.rotation.filter((item) => item !== entry) });
    render();
  });
  return el('tr', {}, [el('td', {}, [entry.name]), el('td', {}, [ratio]), el('td', {}, stage ? [stage, stageOrigin(entry)] : ['—']), el('td', {}, [remove])]);
}

/** "da roda" when the stage is the imported wheel's; a nudge to import it when there is none. */
function stageOrigin(entry: FormRotationEntry): HTMLElement | null {
  if (!state.wheel) return el('small', { class: 'hint' }, [' importe a roda no passo anterior']);
  const scope = vocationSpells().find((spell) => spell.id === entry.spellId)?.scope;
  const wheelStage = scope ? (state.wheel.stagesByScope[scope] ?? 0) : 0;
  return entry.stage === wheelStage ? el('small', { class: 'ok' }, [' da roda']) : el('small', { class: 'error' }, [` a roda diz estágio ${wheelStage}`]);
}

async function usePreset(presetId: string): Promise<void> {
  if (presetId === '' || !state.vocation) return;
  await runBusy('Montando a rotação…', async () => {
    const { data } = await callTool<{ readonly entries: readonly BuiltEntryView[] }>('tibia_build_rotation', { vocation: state.vocation, presetId });
    const spells = vocationSpells();
    const rotation = (data?.entries ?? []).flatMap((entry) => {
      const base = spells.find((spell) => spell.id === entry.spellId);
      return base ? [createRotationEntry({ base, spells, ratio: entry.ratio })] : [];
    });
    setState({ rotation: state.wheel ? applyWheelStages({ rotation, stagesByScope: state.wheel.stagesByScope, spells }) : rotation });
  });
}

function rotationSignature(): string {
  return JSON.stringify([state.vocation, state.huntType, state.partyMode, state.rotation.map((entry) => [entry.spellId, entry.stage])]);
}

function hasEmptyParts(): boolean {
  return state.rotation.some((entry) => entry.parts.some((part) => part.creaturesHit === null));
}

/** Short origin shown next to each value; the full detail goes in the tooltip. */
function describeSource(source: string | undefined, detail: string | undefined): string {
  if (!source) return 'vazio = estimar';
  if (source === 'default' && detail?.includes('TibiaPal')) {
    return detail.includes('dividido') ? 'média TibiaPal (total dividido entre as partes)' : 'média TibiaPal';
  }
  if (source === 'measured' || source === 'user') return `${SOURCE_LABELS[source]}${detail ? ` — ${detail}` : ''}`;
  return SOURCE_LABELS[source] ?? source;
}

function stepCreatures(): HTMLElement {
  const suggest = el('button', { type: 'button', class: 'secondary' }, ['Preencher vazios com as médias']);
  suggest.addEventListener('click', () => void suggestCreaturesHit());
  const rows = state.rotation.flatMap((entry) =>
    entry.parts.map((part) => {
      const input = el('input', { type: 'number', min: '0', step: 'any', class: 'tiny', value: part.creaturesHit === null ? '' : String(part.creaturesHit) });
      input.addEventListener('change', () => {
        const value = numberOrNull(input.value);
        const parts = entry.parts.map((item) => (item === part ? (value === null ? { label: part.label, creaturesHit: null } : { label: part.label, creaturesHit: value, source: 'user', sourceDetail: 'informado no formulário' }) : item));
        setState({ rotation: state.rotation.map((item) => (item === entry ? { ...entry, parts } : item)) });
        render();
      });
      const label = entry.parts.length > 1 ? `${entry.name} — ${part.label}` : entry.name;
      return el('tr', {}, [el('td', {}, [label]), el('td', {}, [input]), el('td', { class: 'hint', title: part.sourceDetail ?? '' }, [describeSource(part.source, part.sourceDetail)])]);
    }),
  );
  const isPaladin = state.vocation === 'paladin';

  return el('section', {}, [
    el('p', { class: 'hint' }, ['Média de criaturas atingidas POR CAST (aceita decimais). Os campos começam com as médias do TibiaPal (Kusnier, a partir do estudo do Porfz); troque pelo seu número se souber. Partes de bônus atingem grupos diferentes: no Executioner\'s Throw, "Red HP" são os alvos com HP vermelho e "No bonus" os demais (total = soma). Perks de área da Wheel aumentam esses números (Front Sweep ampliado ~4 contra ~2,5). Em boss sem adds, use 1.']),
    isPaladin ? numberField({ label: 'Auto-attack: criaturas por tiro', value: state.autoAttackCreaturesHit, hint: 'Munição de área atinge várias: o TibiaPal usa 6 para diamond arrow e 5,3 para storm arrow.', onChange: (autoAttackCreaturesHit) => setState({ autoAttackCreaturesHit }) }) : null,
    rows.length > 0 ? el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', {}, ['Magia / parte']), el('th', {}, ['Criaturas por cast']), el('th', {}, ['Origem'])])]), el('tbody', {}, rows)]) : el('p', { class: 'hint' }, ['Monte a rotação primeiro.']),
    rows.length > 0 && hasEmptyParts() ? suggest : null,
    rows.length > 0 ? classificadorImporter() : null,
  ]);
}

function classificadorImporter(): HTMLElement {
  const text = el('textarea', { rows: '4', placeholder: 'Cole aqui a tabela de resultado do Classificador (copie a tabela, sem os logs).' });
  const importButton = el('button', { type: 'button', class: 'secondary' }, ['Usar minha medição']);
  importButton.addEventListener('click', () => void importClassificador(text.value));
  const openSite = el('button', { type: 'button', class: 'link' }, ['Abrir o Classificador']);
  openSite.addEventListener('click', () => void app.openLink({ url: CLASSIFICADOR_URL }));

  return el('fieldset', {}, [
    el('legend', {}, ['Medir com o Classificador do Porfz (mais preciso)']),
    el('p', { class: 'hint' }, ['No Classificador, cole o Server Log e o Local Chat de uma hunt sua, classifique e copie a tabela de resultado. A coluna "hits méd" é a sua média real de criaturas por cast; ela substitui as médias sugeridas (o que você digitou é mantido).']),
    el('div', { class: 'row' }, [openSite]),
    text,
    el('div', { class: 'row' }, [importButton]),
  ]);
}

async function importClassificador(text: string): Promise<void> {
  if (text.trim() === '' || !state.vocation) return;
  await runBusy('Lendo a medição do Classificador…', async () => {
    const { data } = await callTool<{ readonly rotation: readonly MeasuredPartView[]; readonly autoAttack?: { readonly creaturesHit: number } }>('tibia_measure_creatures_hit', {
      source: 'classificador_text',
      text,
      vocation: state.vocation,
      huntType: state.huntType,
    });
    const { rotation, matched } = applyMeasuredParts({ rotation: state.rotation, measured: data?.rotation ?? [] });
    const autoAttack = state.vocation === 'paladin' && data?.autoAttack ? data.autoAttack.creaturesHit : state.autoAttackCreaturesHit;
    setState({ rotation, autoAttackCreaturesHit: autoAttack });
    if (matched === 0) throw new Error('A medição não tem nenhuma magia da sua rotação. Confira a vocação e se copiou a tabela inteira.');
  });
}

async function suggestCreaturesHit(): Promise<void> {
  if (!state.vocation || state.rotation.length === 0) return;
  suggestedFor = rotationSignature();
  await runBusy('Buscando as médias…', async () => {
    const spells = vocationSpells();
    const ids = state.rotation.map((entry) => {
      const base = spells.find((spell) => spell.id === entry.spellId);
      return base ? variantFor({ base, stage: entry.stage, spells }).id : entry.spellId;
    });
    const { data } = await callTool<{ readonly estimates: readonly EstimateView[] }>('tibia_estimate_creatures_hit', {
      vocation: state.vocation,
      spells: ids,
      huntType: state.huntType,
      partyMode: state.partyMode,
    });
    const estimates = data?.estimates ?? [];
    const rotation = state.rotation.map((entry) => ({
      ...entry,
      parts: entry.parts.map((part) => {
        if (part.creaturesHit !== null) return part;
        const match = estimates.find((estimate) => (estimate.part ?? 'Principal') === part.label && spellMatches(estimate.spellId, entry));
        return match ? { label: part.label, creaturesHit: match.creaturesHit, source: match.source, sourceDetail: match.sourceDetail } : part;
      }),
    }));
    setState({ rotation });
  });
}

/** Fills empty creatures-hit fields once per rotation when the player opens that step. */
function autoSuggestOnEnter(): void {
  if (stepIndex === CREATURES_STEP_INDEX && hasEmptyParts() && suggestedFor !== rotationSignature()) void suggestCreaturesHit();
}

function spellMatches(spellId: number, entry: FormRotationEntry): boolean {
  const spell = (initialData?.spells ?? []).find((item) => item.id === spellId);
  const base = (initialData?.spells ?? []).find((item) => item.id === entry.spellId);
  return spellId === entry.spellId || (spell !== undefined && base !== undefined && spell.scope === base.scope);
}

function stepHunt(): HTMLElement {
  const analyser = el('textarea', { rows: '4', placeholder: 'Cole aqui o Hunting Session Analyser (opcional)' });
  const parse = el('button', { type: 'button', class: 'secondary' }, ['Ler Hunt Analyser']);
  parse.addEventListener('click', () => void parseHuntAnalyser(analyser.value));
  let pending: SearchItem | null = null;
  const add = el('button', { type: 'button', class: 'secondary' }, ['Adicionar criatura']);
  add.addEventListener('click', () => {
    if (!pending) return;
    const creature: FormCreature = { id: pending.id, name: pending.name, killRatio: 1, charmId: null, charmTier: null };
    setState({ creatureMix: [...state.creatureMix, creature] });
    render();
  });
  const charms = initialData?.charms ?? [];
  const rows = state.creatureMix.map((creature) => {
    const ratio = el('input', { type: 'number', min: '0', step: 'any', class: 'tiny', value: String(creature.killRatio) });
    ratio.addEventListener('change', () => updateCreature(creature, { killRatio: numberOrNull(ratio.value) ?? 0 }));
    const charm = el('select', {}, [el('option', { value: '' }, ['sem charm']), ...charms.map((item) => el('option', { value: String(item.id) }, [item.name]))]);
    charm.value = creature.charmId === null ? '' : String(creature.charmId);
    charm.addEventListener('change', () => updateCreature(creature, { charmId: charm.value === '' ? null : Number(charm.value), charmTier: charm.value === '' ? null : (creature.charmTier ?? 3) }));
    const tier = el('select', {}, [el('option', { value: '1' }, ['I']), el('option', { value: '2' }, ['II']), el('option', { value: '3' }, ['III'])]);
    tier.value = String(creature.charmTier ?? 3);
    tier.addEventListener('change', () => updateCreature(creature, { charmTier: Number(tier.value) as 1 | 2 | 3 }));
    const remove = el('button', { type: 'button', class: 'link' }, ['remover']);
    remove.addEventListener('click', () => {
      setState({ creatureMix: state.creatureMix.filter((item) => item !== creature) });
      render();
    });
    return el('tr', {}, [el('td', {}, [creature.name]), el('td', {}, [ratio]), el('td', {}, [charm, creature.charmId === null ? null : tier]), el('td', {}, [remove])]);
  });

  return el('section', {}, [
    el('div', { class: 'grid' }, [
      selectField<'area' | 'boss' | 'mixed'>({ label: 'Tipo de hunt', value: state.huntType, options: [['area', 'Área'], ['boss', 'Boss'], ['mixed', 'Misto']], onChange: (value) => setState({ huntType: value ?? 'area' }) }),
      selectField<'solo' | 'party'>({ label: 'Solo ou party', value: state.partyMode, options: [['solo', 'Solo'], ['party', 'Party']], onChange: (value) => setState({ partyMode: value ?? 'solo' }) }),
    ]),
    el('p', { class: 'hint' }, ['As criaturas da hunt definem resistências, armadura e charms (não o número de alvos). Ratio = quantas de cada você mata (dá para colar o Hunt Analyser).']),
    analyser,
    parse,
    el('div', { class: 'row' }, [searchBox({ label: 'Criatura', resource: 'creatures', placeholder: 'ex.: Crypt Fiend', selected: null, onSelect: (item) => (pending = item) }), add]),
    rows.length > 0 ? el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', {}, ['Criatura']), el('th', {}, ['Ratio']), el('th', {}, ['Charm']), el('th', {}, [''])])]), el('tbody', {}, rows)]) : el('p', { class: 'hint' }, ['Sem criaturas: o cálculo ignora resistências.']),
  ]);
}

function updateCreature(creature: FormCreature, patch: Partial<FormCreature>): void {
  setState({ creatureMix: state.creatureMix.map((item) => (item === creature ? { ...item, ...patch } : item)) });
  render();
}

async function parseHuntAnalyser(text: string): Promise<void> {
  if (text.trim() === '') return;
  await runBusy('Lendo o Hunt Analyser…', async () => {
    const { data } = await callTool<{ readonly creatureMix: readonly ParsedCreatureView[]; readonly unmatched: readonly string[] }>('tibia_parse_hunt_analyser', { text });
    const creatureMix: FormCreature[] = (data?.creatureMix ?? []).flatMap((creature) =>
      creature.creatureId === null ? [] : [{ id: creature.creatureId, name: creature.creature, killRatio: creature.killRatio, charmId: null, charmTier: null }],
    );
    setState({ creatureMix });
    if ((data?.unmatched.length ?? 0) > 0) errorMessage = `Não reconheci: ${data?.unmatched.join(', ')}`;
  });
}

function stepReview(): HTMLElement {
  const problems = validateFormState(state);
  const calculate = el('button', { type: 'button' }, ['Calcular dano']);
  calculate.disabled = problems.length > 0;
  calculate.addEventListener('click', () => void calculateDamage());

  return el('section', {}, [
    problems.length > 0 ? el('ul', { class: 'problems' }, problems.map((problem) => el('li', {}, [problem]))) : el('p', {}, ['Tudo pronto. Campos de criaturas vazios serão estimados (e a origem será mostrada).']),
    calculate,
    lastCalculation ? resultView(lastCalculation.result, lastCalculation.warnings) : null,
  ]);
}

async function calculateDamage(): Promise<void> {
  await runBusy('Calculando com o motor do TibiaTools…', async () => {
    const build = toBuildInput(state);
    const { data, result } = await callTool<CalculationView>('tibia_calculate_damage', { build, huntType: state.huntType, partyMode: state.partyMode, creaturesHitDefaults: 'estimate' });
    if (!data) throw new Error('O cálculo não retornou dados.');
    lastCalculation = { result: data, warnings: readWarnings(result) };
    await sendResultToChat({ build, result: data, warnings: lastCalculation.warnings });
  });
}

function formatNumber(value: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
}

function resultView(result: CalculationView, warnings: readonly WarningView[]): HTMLElement {
  const open = el('button', { type: 'button', class: 'secondary' }, ['Abrir no TibiaTools']);
  open.addEventListener('click', () => {
    if (result.shareLink) void app.openLink({ url: result.shareLink });
  });
  const rows = result.rotation.map((row) =>
    el('tr', {}, [
      el('td', {}, [row.part ? `${row.name} — ${row.part}` : row.name]),
      el('td', {}, [String(row.creaturesHit)]),
      el('td', {}, [row.source]),
      el('td', {}, [row.approxShareOfDpt === undefined ? '—' : `${Math.round(row.approxShareOfDpt * 100)}%`]),
    ]),
  );
  return el('div', { class: 'result' }, [
    el('div', { class: 'kpis' }, [
      el('div', {}, [el('strong', {}, [formatNumber(result.summary.damagePerTurn)]), el('span', {}, ['dano por turno'])]),
      el('div', {}, [el('strong', {}, [formatNumber(result.summary.damagePerHit)]), el('span', {}, ['dano por hit'])]),
      el('div', {}, [el('strong', {}, [formatNumber(result.summary.damageFromCharms)]), el('span', {}, ['charms por turno'])]),
    ]),
    el('table', {}, [el('thead', {}, [el('tr', {}, [el('th', {}, ['Linha']), el('th', {}, ['Criaturas']), el('th', {}, ['Origem']), el('th', {}, ['Fatia do DPT'])])]), el('tbody', {}, rows)]),
    warnings.length > 0 ? el('ul', { class: 'warnings' }, warnings.map((warning) => el('li', {}, [warning.message]))) : null,
    (result.questions ?? []).length > 0 ? el('ul', { class: 'questions' }, (result.questions ?? []).map((question) => el('li', {}, [question.text]))) : null,
    result.shareLink ? open : null,
    el('p', { class: 'credit' }, ['Powered by TibiaTools (https://tibiatools.io), by Kikaro. O resumo foi enviado ao chat.']),
  ]);
}

async function sendResultToChat(params: { readonly build: unknown; readonly result: CalculationView; readonly warnings: readonly WarningView[] }): Promise<void> {
  const lines = [
    'Preenchi o formulário de build. Resultado do tibia_calculate_damage:',
    `- Dano por turno: ${formatNumber(params.result.summary.damagePerTurn)}; por hit: ${formatNumber(params.result.summary.damagePerHit)}; charms: ${formatNumber(params.result.summary.damageFromCharms)}/turno.`,
    params.result.shareLink ? `- Link: ${params.result.shareLink}` : '',
    params.warnings.length > 0 ? `- Avisos: ${params.warnings.map((warning) => warning.code).join(', ')}` : '',
    state.wheel ? `- Wheel of Destiny importada (${state.wheel.link}): ${state.wheel.perks.map((perk) => `${perk.name} ${perk.value}`).join('; ') || 'sem perks de dano'}.` : '- Sem Wheel of Destiny importada: pergunte o link do planner do tibia.com.',
    state.wheel && state.wheel.hints.length > 0 ? `- Avisos da roda: ${state.wheel.hints.join(' | ')}` : '',
    'Explique o resultado, de onde vieram os números de criaturas e o que eu poderia melhorar.',
    `Build usada (para recalcular): ${JSON.stringify(params.build)}`,
  ].filter((line) => line !== '');
  const content: ContentBlock[] = [{ type: 'text', text: lines.join('\n') }];
  await app.sendMessage({ role: 'user', content });
}

// ---------------------------------------------------------------- shell

const STEP_RENDERERS: readonly (() => HTMLElement)[] = [stepStart, stepCharacter, stepWeapon, stepWheel, stepRotation, stepCreatures, stepHunt, stepReview];

function navigation(): HTMLElement {
  const back = el('button', { type: 'button', class: 'secondary' }, ['Voltar']);
  back.disabled = stepIndex === 0;
  back.addEventListener('click', () => goToStep(Math.max(0, stepIndex - 1)));
  const next = el('button', { type: 'button' }, ['Próximo']);
  next.disabled = stepIndex === STEPS.length - 1 || (stepIndex >= 1 && state.vocation === null);
  next.addEventListener('click', () => goToStep(Math.min(STEPS.length - 1, stepIndex + 1)));
  return el('nav', {}, [back, el('span', {}, [`${stepIndex + 1} / ${STEPS.length}`]), next]);
}

function stepper(): HTMLElement {
  return el(
    'ol',
    { class: 'stepper' },
    STEPS.map((title, index) => {
      const item = el('li', { class: index === stepIndex ? 'current' : '' }, [title]);
      item.addEventListener('click', () => {
        if (index > 0 && state.vocation === null) return;
        goToStep(index);
      });
      return item;
    }),
  );
}

function goToStep(index: number): void {
  stepIndex = index;
  render();
  autoSuggestOnEnter();
}

function render(): void {
  if (!initialData) {
    root.replaceChildren(el('p', {}, ['Carregando…']));
    return;
  }
  const children: readonly (HTMLElement | null)[] = [
    el('header', {}, [el('h1', {}, ['Montar build — Tibia']), stepper()]),
    el('h2', {}, [STEPS[stepIndex] ?? '']),
    busyMessage ? el('p', { class: 'busy' }, [busyMessage]) : null,
    errorMessage ? el('p', { class: 'error' }, [errorMessage]) : null,
    STEP_RENDERERS[stepIndex]?.() ?? null,
    navigation(),
  ];
  root.replaceChildren(...children.filter((child): child is HTMLElement => child !== null));
}

app.ontoolresult = (result) => {
  const data = readData<BuildFormInitialData>(result);
  if (!data) return;
  initialData = data;
  render();
  if (data.shareLink) void loadShareLink(data.shareLink);
};

render();
void app.connect(new PostMessageTransport(window.parent, window.parent));
