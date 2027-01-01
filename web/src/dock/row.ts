// The row on top of a pane: its tabs (files and panels), "+" where code is, the buttons of the
// panel in front, and Fold and Maximize. Folded in a row, it's all there is of the pane, upright.
import { createFileTab, type FileTab } from '../components/fileTab';
import { showMenu } from '../components/menu';
import { newFileButton } from '../components/newFile';
import { tabMenu } from '../components/tabMenu';
import { createTerminalTab, terminalName } from '../components/terminalTab';
import { testsDot } from '../components/testsDot';
import { fileById, store } from '../state/appState';
import { enterPane, focusFront, foldPane, hideTab, hideTerminals, maximizePane, putBackWindow, showTab } from '../state/dock';
import { withShortcut } from '../state/keybindings';
import { effectiveLanguage } from '../state/languages';
import { newTerminal } from '../state/terminal';
import { arrowKeys, h, scrollIntoRow, wheelScrollsSideways } from '../util/dom';
import { fileIcon, icon } from '../util/icons';
import { type Kept, keyedList } from '../util/keyed';
import { basename } from '../util/paths';
import { onPress } from '../util/press';
import { textWidth } from '../util/textWidth';
import type { PaneId, TabKey } from './layout';
import { fileOf, isFileTab, isTerminal } from './moves';
import { PANELS, type PanelId } from './panels';

export interface RowState {
  tabs: TabKey[];
  front: TabKey | '';
  code: boolean;
  /** The keyboard is in this pane. */
  focused: boolean;
  /** The tab whose file Run runs. */
  current: TabKey | '';
  folded: '' | 'across' | 'upright';
  foldable: boolean;
  maximized: boolean;
  /** It's at the top right of the drop-down. */
  corner: boolean;
  floating: boolean;
  width: number;
  /** What the panel in front has for the end of the row. */
  buttons: HTMLElement | null;
  /** The file a run panel is about, while more than one can be seen. */
  about: string;
  /** The names that more than one open file has. */
  twice: ReadonlySet<string>;
}

export interface Row {
  el: HTMLElement;
  update(state: RowState): void;
}

/** One tab, as its element needs to know it. */
interface Item {
  key: TabKey;
  /** Null for a panel's. */
  file: FileTab | null;
  front: boolean;
}

export function createRow(pane: PaneId): Row {
  const list = h('div', { class: 'tab-list', attrs: { role: 'tablist' } });
  wheelScrollsSideways(list);
  arrowKeys(list);
  list.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !(e.target as Element).matches('[role=tab]')) return;
    e.preventDefault();
    focusFront(); // into what the tab shows
  });
  const add = newFileButton();
  const addTerminal = h('button', { class: 'icon-btn tab-add', attrs: { type: 'button' } }, [icon('plus')]);
  addTerminal.addEventListener('click', () => void newTerminal('', isTerminal(front) ? front : undefined));
  const about = h('span', { class: 'row-file' });
  const buttons = h('div', { class: 'pane-buttons' });
  const label = (b: HTMLButtonElement, text: string, title = text): void => {
    b.title = title;
    b.setAttribute('aria-label', text);
  };
  const tool = (run: () => void): HTMLButtonElement => h('button', { class: 'icon-btn', attrs: { type: 'button' }, on: { click: run } });
  const fold = tool(() => foldPane(pane));
  fold.append(icon('fold'));
  const maximize = tool(() => maximizePane(pane));
  const hide = tool(hideTerminals);
  hide.append(icon('chevronUp'));
  const back = tool(() => putBackWindow(pane));
  back.append(icon('putBack'));
  label(back, 'Put back');
  // (Files, terminals and the board have a × of their own.)
  const close = tool(() => front !== '' && hideTab(front));
  close.append(icon('close'));
  label(close, 'Close');
  const tools = h('div', { class: 'pane-tools' }, [fold, maximize, back, hide, close]);
  const el = h('div', { class: 'pane-row' }, [list, add, addTerminal, h('span', { class: 'pane-gap' }), about, buttons, tools]);
  el.addEventListener('dblclick', (e) => {
    if (e.target !== el && !(e.target as Element).matches('.tab-list, .pane-gap')) return;
    if (folded) foldPane(pane);
    else maximizePane(pane);
  });
  // A press on the row beside its tabs: the keyboard goes to what's in front.
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || (e.target as Element).closest('button, input, [role=tab]')) return;
    e.preventDefault();
    enterPane(pane);
  });

  const show = keyedList<Item>(list, (t) => t.key, createTab);
  let folded = false;
  let front: TabKey | '' = '';
  let maximized: boolean | null = null;
  let inView = '';

  return {
    el,
    update(s) {
      folded = s.folded !== '';
      front = s.front;
      const alone = s.tabs.length === 1 && !isFileTab(s.tabs[0]) && !isTerminal(s.tabs[0]) && !folded;
      el.classList.toggle('alone', alone);
      list.setAttribute('aria-label', s.code ? 'Open files' : 'Panels');
      list.setAttribute('aria-orientation', s.folded === 'upright' ? 'vertical' : 'horizontal');
      addTerminal.hidden = !isTerminal(front) || folded;
      label(addTerminal, 'New terminal', withShortcut('New terminal', 'newTerminal'));
      add.hidden = !s.code || folded || !addTerminal.hidden;
      hide.hidden = !s.corner;
      label(hide, 'Hide', withShortcut('Hide', 'toggleTerminal'));
      back.hidden = !s.floating;
      close.hidden = !s.floating || front === '' || front === ':board' || isFileTab(front) || isTerminal(front);
      const more = Number(s.corner) + Number(s.floating) + Number(!close.hidden);
      const own = ((s.buttons?.childElementCount ?? 0) + more) * ROOM.button;
      const room = s.width - ROOM.edges - ROOM.tools - (add.hidden && addTerminal.hidden ? 0 : ROOM.add) - own;
      // In a very narrow pane, the panel's own buttons come first.
      tools.hidden = folded ? !s.foldable : s.buttons !== null && room < ROOM.heading;
      fold.hidden = !s.foldable || s.maximized;
      label(fold, folded ? 'Open' : 'Fold');
      maximize.hidden = folded;
      if (maximized !== s.maximized) {
        maximized = s.maximized;
        maximize.replaceChildren(icon(maximized ? 'restore' : 'maximize'));
      }
      label(maximize, maximized ? 'Restore' : 'Maximize', withShortcut(maximized ? 'Restore' : 'Maximize', 'maximizePane'));
      if (s.buttons !== buttons.firstElementChild) buttons.replaceChildren(...(s.buttons ? [s.buttons] : []));
      buttons.hidden = folded;

      const items = s.tabs.map((key): Item => {
        const isFront = key === front;
        const file = isFileTab(key) ? fileById(fileOf(key)) : undefined;
        return {
          key,
          front: isFront,
          file: file ? { file, front: isFront, current: key === s.current, showDir: s.twice.has(basename(file.path)) } : null,
        };
      });
      show(items);
      const named = s.about !== '' && !folded;
      const name = named ? basename(s.about) : '';
      const whole = textWidth(name) + ROOM.mark;
      // The first thing to go is this name; its language's mark stays.
      const short = stepFor(items, room - whole) > 0;
      about.hidden = !named || room < ROOM.heading;
      const key = `${s.about}|${short}|${named && effectiveLanguage(s.about)?.id}`;
      if (!about.hidden && about.dataset.key !== key) {
        about.dataset.key = key;
        about.title = name;
        about.replaceChildren(fileIcon(effectiveLanguage(s.about)?.id), ...(short ? [] : [h('span', { text: name })]));
      }
      const left = about.hidden ? room : room - (short ? ROOM.mark : whole);
      list.dataset.fit = s.folded === 'upright' || alone ? '0' : String(stepFor(items, left));

      // The tab in front is kept in view, when there are more than fit.
      const now = `${s.front}\n${s.tabs.length}\n${s.width}`;
      const tab = list.querySelector<HTMLElement>('.front');
      if (tab && now !== inView && !folded) queueMicrotask(() => scrollIntoRow(list, tab));
      inView = now;
    },
  };
}

function createTab({ key, file }: Item): Kept<Item> {
  if (file) {
    const tab = createFileTab(key);
    return { ...tab, update: (t) => t.file && tab.update?.(t.file) };
  }
  if (isTerminal(key)) return createTerminalTab(key);
  const id = key.slice(1) as PanelId;
  const panel: { title: string; icon: (typeof PANELS)[PanelId]['icon']; hint?: string } = PANELS[id];
  const { title, hint } = panel;
  const el = h(
    'div',
    { class: 'panel-tab', title: hint ? `${title}: ${hint}` : title, dataset: { panel: id, tab: key }, attrs: { role: 'tab' } },
    [icon(panel.icon), h('span', { class: 'panel-name', text: title }), id === 'tests' && testsDot()],
  );
  onPress(el, () => showTab(key));
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(tabMenu(key), e.clientX, e.clientY);
  });
  return {
    el,
    update({ front }) {
      el.classList.toggle('front', front);
      el.setAttribute('aria-selected', String(front));
      el.tabIndex = front ? 0 : -1;
    },
  };
}

// ---------------------------------------------------------------- what a row has room for

const ROOM = { mark: 30, edges: 12, add: 32, button: 29, tools: 58, heading: 40 };
/** The gap after a tab, and the most a file's tab takes (row.css). */
const BETWEEN = 2;
const WIDEST = 220;

/**
 * How a row that runs out of room gives way, step by step: files lose their spare room, panels
 * their icons, files all but the start of their names; then the panels that aren't in front
 * lose their names, and the files theirs. The tab in front always stays readable.
 */
function stepFor(items: readonly Item[], room: number): number {
  const width = (t: Item, step: number): number => {
    if (!t.file) {
      const word = isTerminal(t.key)
        ? Math.min(150, textWidth(terminalName(t.key))) + 18
        : textWidth(PANELS[t.key.slice(1) as PanelId].title) + (t.key === ':tests' ? 13 : 0);
      if (step >= 4 && !t.front) return 34;
      return (step >= 2 ? 20 : 42) + word;
    }
    const word = textWidth(basename(t.file.file.path));
    if (t.front || step === 0) return Math.min(WIDEST, 60 + word);
    if (step < 3) return Math.min(WIDEST, 42 + word);
    return step < 5 ? Math.min(72, 42 + word) : 36;
  };
  let step = 0;
  while (step < 5 && items.reduce((sum, t) => sum + width(t, step) + BETWEEN, 0) > room) step++;
  return step;
}

/** What the tabs say of their files and terminals: their rows are drawn again when it changes. */
export function tabsKey(): string {
  const { files, runs, workspace, terminals } = store.get();
  const where = workspace ? `${workspace.root}|${workspace.temporary}` : '';
  const names = terminals.map((t) => `${t.id}|${t.name || t.title}|${t.cwd}`).join();
  return `${where}\n${names}\n${files.map((f) => `${f.id}|${f.path}|${f.status}|${f.dirty || f.deletedOnDisk}|${runs[f.path]?.running ?? false}`).join('\n')}`;
}
