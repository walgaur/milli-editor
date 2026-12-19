// The terminal: a drop-down that slides over the editor (Ctrl+`), or a panel below it
// (Settings → Terminal → Mode). Tabs, each one terminal or a few split side by side or
// stacked. xterm.js loads the first time a terminal is shown.
import type { TerminalPane, TerminalSettings } from '../api/types';
import { cleanFamily, monospaceFontFamily } from '../engines/engine';
import { showToast, store } from '../state/appState';
import { focusEditor, goTo } from '../state/editorBridge';
import { editorColors, onEditorColors } from '../state/editorColors';
import { changeTerminalFontSize, withShortcut } from '../state/keybindings';
import { updateSettings } from '../state/settings';
import { shallowEqual } from '../state/store';
import { openFile } from '../state/tabs';
import {
  activeTabOf,
  closePane,
  closeTab,
  focusPane,
  hideTerminal,
  leaves,
  MAX_TAB_NAME,
  newTab,
  renameTab,
  sessionsOf,
  setActiveTab,
  setDropdownHeight,
  setInfo,
  setPanelHeight,
  setSplitSizes,
  setTerminalRoot,
  splitPane,
  terminalEnded,
  terminalHasFocus,
  terminalLost,
  terminalStore,
  toggleMaximize,
} from '../state/terminal';
import { terminalTheme } from '../terminal/themes';
import type { TerminalView, ViewOptions } from '../terminal/view';
import { h } from '../util/dom';
import { type IconName, icon } from '../util/icons';
import { makeResizable } from '../util/resize';
import { onWheelZoom } from '../util/wheelZoom';
import { showMenu } from './menu';

type ViewModule = typeof import('../terminal/view');

export function mountTerminal(main: HTMLElement, center: HTMLElement): void {
  const tabsEl = h('div', { class: 'terminal-tabs', attrs: { role: 'tablist', 'aria-label': 'Terminals' } });
  const searchInput = h('input', {
    class: 'terminal-search-input',
    attrs: { type: 'text', placeholder: 'Find', spellcheck: 'false', 'aria-label': 'Find in the terminal' },
  });
  const searchBox = h('div', { class: 'terminal-search' }, [searchInput]);
  searchBox.hidden = true;
  const button = (name: IconName, title: string, onClick: () => void): HTMLButtonElement => {
    const b = h('button', { class: 'terminal-btn', title, attrs: { type: 'button', 'aria-label': title }, on: { click: onClick } });
    b.append(icon(name, 14));
    return b;
  };
  const searchBtn = button('search', 'Find (Ctrl+Shift+F)', () => toggleSearch());
  const newBtn = button('plus', 'New terminal', () => void newTab());
  const splitRightBtn = button('splitRight', 'Split right', () => void splitPane('row'));
  const splitDownBtn = button('splitDown', 'Split down', () => void splitPane('column'));
  const modeBtn = button('dockBottom', '', () => {
    const next = store.get().settings.terminal.mode === 'dropdown' ? 'panel' : 'dropdown';
    updateSettings((d) => (d.terminal.mode = next));
  });
  const maxBtn = button('maximize', 'Maximize', () => toggleMaximize());
  const hideBtn = button('chevronUp', 'Hide', () => hide());
  // Shortcuts as set (Settings → Keyboard), ⌘ on a Mac.
  store.select(
    (s) => s.settings.keybindings,
    () => {
      newBtn.title = withShortcut('New terminal', 'newTerminal');
      splitRightBtn.title = withShortcut('Split right', 'splitTerminal');
      hideBtn.title = withShortcut('Hide', 'toggleTerminal');
    },
  );
  const header = h('div', { class: 'terminal-header' }, [
    tabsEl,
    searchBox,
    h('div', { class: 'terminal-actions' }, [
      searchBtn,
      newBtn,
      splitRightBtn,
      splitDownBtn,
      h('span', { class: 'terminal-sep' }),
      modeBtn,
      maxBtn,
      hideBtn,
    ]),
  ]);
  const body = h('div', { class: 'terminal-body' });
  // Ctrl+wheel: the terminal's own font size (the editor's stays as it is).
  onWheelZoom(body, changeTerminalFontSize);
  const handle = h('div', { class: 'terminal-resize', attrs: { role: 'separator', 'aria-label': 'Resize the terminal' } });
  const root = h('section', { class: 'terminal card', attrs: { 'aria-label': 'Terminal' } }, [header, body, handle]);
  setTerminalRoot(root);

  // ---------------------------------------------------------------- views

  let views: ViewModule | null = null;
  let loading: Promise<void> | null = null;
  const shown = new Map<string, TerminalView>();

  function load(): void {
    loading ??= import('../terminal/view')
      .then((m) => {
        views = m;
        renderBody();
      })
      .catch((err: unknown) => showToast(`Couldn't load the terminal: ${String(err)}`));
  }

  function settings(): TerminalSettings {
    return store.get().settings.terminal;
  }

  function options(): ViewOptions {
    const t = settings();
    const editor = store.get().settings.editor;
    return {
      // The terminal's own font and size: changing the editor's never changes them.
      fontFamily: monospaceFontFamily(t.fontFamily),
      fontSize: t.fontSize,
      theme: terminalTheme(t.colorTheme, editorColors(), editor.theme === 'dark'),
      cursorStyle: t.cursorStyle,
      cursorBlink: t.cursorBlink,
      scrollback: t.scrollback,
      copyOnSelect: t.copyOnSelect,
    };
  }

  function viewFor(id: string): TerminalView | null {
    if (!views) {
      load();
      return null;
    }
    let v = shown.get(id);
    if (!v) {
      v = views.createTerminalView(id, options(), {
        onInfo: (title, cwd) => setInfo(id, title, cwd),
        onExit: (code) => {
          shown.get(id)?.dispose();
          shown.delete(id);
          // null: not an exit, the terminal is gone (Milli restarted): a new one comes in its place.
          if (code === null) terminalLost();
          else terminalEnded(id);
        },
        onFocus: () => focusPane(id),
        onOpenPath: (path, line, column) => void openPath(id, path, line, column),
      });
      shown.set(id, v);
    }
    return v;
  }

  /** Views of terminals no longer in any tab are dropped. */
  function dropGone(): void {
    const all = new Set(terminalStore.get().layout.tabs.flatMap(sessionsOf));
    for (const [id, v] of shown) {
      if (!all.has(id)) {
        v.dispose();
        shown.delete(id);
      }
    }
  }

  function fitAll(): void {
    const tab = activeTabOf();
    if (!tab) return;
    for (const id of sessionsOf(tab)) shown.get(id)?.fit();
  }

  // ---------------------------------------------------------------- layout

  let bodyKey = '';

  /** Builds the active tab's panes (keeping each terminal's view: they're moved, not rebuilt). */
  function renderBody(): void {
    const { layout } = terminalStore.get();
    const tab = activeTabOf(layout);
    // Only the shape matters (panes, splits, sizes): not the folders, which change on every cd.
    const key = tab ? JSON.stringify(tab.root, (k, v: unknown) => (k === 'cwd' ? undefined : v)) + (views ? '+' : '') : '';
    dropGone();
    if (key === bodyKey) return;
    bodyKey = key;
    // The terminal that has focus keeps it while the panes are rebuilt.
    const focused = body.contains(document.activeElement)
      ? (document.activeElement?.closest<HTMLElement>('.terminal-pane')?.dataset.session ?? '')
      : '';
    // Detach first so views can move to their new place.
    for (const v of shown.values()) v.element.remove();
    body.replaceChildren();
    if (!tab) return;
    if (!views) {
      load();
      body.append(h('div', { class: 'terminal-loading', text: 'Starting the terminal…' }));
      return;
    }
    body.append(renderPane(tab.root, true, []));
    if (focused) shown.get(focused)?.focus();
    requestAnimationFrame(fitAll);
  }

  /** `path` is the pane's place in the tab: the child index at each level. */
  function renderPane(p: TerminalPane, single: boolean, path: number[]): HTMLElement {
    if (!p.split) {
      const id = p.session ?? '';
      const pane = h('div', { class: 'terminal-pane', dataset: { session: id } });
      pane.addEventListener('pointerdown', () => focusPane(id));
      const v = viewFor(id);
      if (v) pane.append(v.element);
      if (!single) {
        const close = h('button', {
          class: 'terminal-pane-close',
          title: 'Close this terminal',
          attrs: { type: 'button', 'aria-label': 'Close this terminal' },
          on: { click: () => closePane(id) },
        });
        close.append(icon('close', 12));
        pane.append(close);
      }
      return pane;
    }
    const split = h('div', { class: `terminal-split ${p.split}` });
    const children = p.children ?? [];
    const sizes = p.sizes ?? children.map(() => 1 / children.length);
    const cells: HTMLElement[] = [];
    children.forEach((c, i) => {
      if (i > 0) split.append(divider(p, path, i, cells, split));
      const cell = renderPane(c, false, [...path, i]);
      cell.style.flex = `${sizes[i]} 1 0`;
      cells.push(cell);
      split.append(cell);
    });
    return split;
  }

  /** The line between panes i-1 and i: dragging it moves space between those two. */
  function divider(p: TerminalPane, path: number[], i: number, cells: HTMLElement[], split: HTMLElement): HTMLElement {
    const row = p.split === 'row';
    const d = h('div', { class: `terminal-divider ${p.split}`, attrs: { role: 'separator' } });
    let start: number[] = [];
    let live: number[] = []; // sizes while dragging; saved on release
    let total = 1;
    makeResizable(d, {
      axis: row ? 'x' : 'y',
      onStart: () => {
        start = [...(p.sizes ?? cells.map(() => 1 / cells.length))];
        live = start;
        total = row ? split.clientWidth : split.clientHeight;
      },
      onDrag: (delta) => {
        const move = delta / Math.max(total, 1);
        const pair = start[i - 1] + start[i];
        const a = Math.min(Math.max(start[i - 1] + move, 0.08), pair - 0.08);
        const sizes = [...start];
        sizes[i - 1] = a;
        sizes[i] = pair - a;
        cells.forEach((c, k) => (c.style.flex = `${sizes[k]} 1 0`));
        live = sizes;
        fitAll();
      },
      onEnd: () => setSplitSizes(path, live),
    });
    return d;
  }

  let tabsKey = '';
  /**
   * A terminal in the tab being renamed (its name is a text box until Enter, Escape or a click
   * away). Not the tab's place: a tab before it can close while the name is typed.
   */
  let renaming: string | null = null;

  /** Where the tab being renamed is now (-1: none, or it closed). */
  function renamingIndex(): number {
    const id = renaming;
    return id === null ? -1 : terminalStore.get().layout.tabs.findIndex((t) => sessionsOf(t).includes(id));
  }

  function startRename(index: number): void {
    renaming = terminalStore.get().layout.tabs[index]?.focused ?? null;
    tabsKey = '';
    renderTabs();
  }

  function renameBox(current: string): HTMLElement {
    const input = h('input', {
      class: 'terminal-tab-input',
      attrs: { type: 'text', value: current, maxlength: String(MAX_TAB_NAME), spellcheck: 'false', 'aria-label': 'Tab name' },
    });
    let done = false;
    /** Enter and Escape go back to the shell; a click elsewhere leaves focus where it went. */
    const finish = (save: boolean, backToShell: boolean): void => {
      if (done) return;
      done = true;
      const index = renamingIndex();
      renaming = null;
      tabsKey = '';
      if (save && index >= 0) renameTab(index, input.value);
      renderTabs();
      if (backToShell && index >= 0) setActiveTab(index);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing a name, not shortcuts
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false, true);
      }
    });
    input.addEventListener('blur', () => finish(true, false));
    for (const type of ['click', 'dblclick', 'pointerdown'] as const) input.addEventListener(type, (e) => e.stopPropagation());
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return input;
  }

  function renderTabs(): void {
    const { layout, info } = terminalStore.get();
    const renamingAt = renamingIndex();
    if (renamingAt < 0) renaming = null; // its tab closed
    const labels = layout.tabs.map((t) => {
      const n = sessionsOf(t).length;
      return `${t.name || info[t.focused]?.title || 'Terminal'}${n > 1 ? ` (${n})` : ''}`;
    });
    const key = `${layout.active}|${renamingAt}|${labels.join('|')}`;
    if (key === tabsKey) return;
    // A name being typed isn't swept away by the shell changing its title.
    if (renamingAt >= 0 && tabsEl.querySelector('.terminal-tab-input')) return;
    tabsKey = key;
    tabsEl.replaceChildren(
      ...layout.tabs.map((t, i) => {
        const active = i === layout.active;
        const close = h('span', {
          class: 'terminal-tab-close',
          title: 'Close',
          attrs: { role: 'button', 'aria-label': 'Close this tab' },
          on: {
            click: (e) => {
              e.stopPropagation();
              closeTab(i);
            },
          },
        });
        close.append(icon('close', 12));
        // While its name is typed the tab is a plain element: a text box can't sit in a button.
        const editing = i === renamingAt;
        return h(
          editing ? 'div' : 'button',
          {
            class: `terminal-tab${active ? ' active' : ''}${editing ? ' renaming' : ''}`,
            title: editing ? '' : (info[t.focused]?.cwd ?? ''),
            attrs: editing
              ? { role: 'tab', 'aria-selected': String(active) }
              : { type: 'button', role: 'tab', 'aria-selected': String(active) },
            on: {
              click: () => setActiveTab(i),
              dblclick: () => startRename(i),
              auxclick: (e) => {
                if (e.button === 1) closeTab(i);
              },
              contextmenu: (e) => {
                e.preventDefault();
                showMenu(
                  [
                    { label: 'Rename…', run: () => startRename(i) },
                    ...(t.name ? [{ label: 'Use the automatic name', run: () => renameTab(i, '') }] : []),
                    null,
                    { label: 'Close', run: () => closeTab(i), danger: true },
                  ],
                  e.clientX,
                  e.clientY,
                );
              },
            },
          },
          [
            icon('terminal', 13),
            editing ? renameBox(t.name || info[t.focused]?.title || '') : h('span', { class: 'terminal-tab-name', text: labels[i] }),
            close,
          ],
        );
      }),
    );
  }

  // ---------------------------------------------------------------- placement

  /** Drop-down: over the desk (the cards); panel: its own card below the editor's. */
  function place(): void {
    const mode = settings().mode;
    const { layout } = terminalStore.get();
    root.classList.toggle('mode-dropdown', mode === 'dropdown');
    root.classList.toggle('mode-panel', mode === 'panel');
    const parent = mode === 'dropdown' ? main : center;
    if (root.parentElement !== parent) parent.append(root);
    root.classList.toggle('open', layout.open && layout.tabs.length > 0);
    root.classList.toggle('maximized', layout.maximized);
    center.classList.toggle('terminal-maximized', mode === 'panel' && layout.open && layout.maximized);
    if (mode === 'dropdown') root.style.height = layout.maximized ? '100%' : `${layout.dropdownHeight}%`;
    else root.style.height = layout.maximized ? '' : `${layout.panelHeight}px`;
    root.hidden = mode === 'panel' && !(layout.open && layout.tabs.length > 0);
    modeBtn.replaceChildren(icon(mode === 'dropdown' ? 'dockBottom' : 'dropdown', 14));
    modeBtn.title = mode === 'dropdown' ? 'Dock below the editor' : 'Make it a drop-down';
    maxBtn.replaceChildren(icon(layout.maximized ? 'restore' : 'maximize', 14));
    maxBtn.title = layout.maximized ? 'Restore' : 'Maximize';
    hideBtn.replaceChildren(icon(mode === 'dropdown' ? 'chevronUp' : 'chevronDown', 14));
    const full = (activeTabOf(layout) ? leaves(activeTabOf(layout)!.root).length : 0) >= 4;
    splitRightBtn.disabled = full;
    splitDownBtn.disabled = full;
    requestAnimationFrame(fitAll);
  }

  let startHeight = 0;
  makeResizable(handle, {
    axis: 'y',
    onStart: () => (startHeight = root.getBoundingClientRect().height),
    onDrag: (delta) => {
      if (settings().mode === 'dropdown') {
        setDropdownHeight(((startHeight + delta) / Math.max(main.clientHeight, 1)) * 100);
      } else {
        setPanelHeight(Math.min(startHeight - delta, center.clientHeight - 120));
      }
    },
  });

  function hide(): void {
    const had = terminalHasFocus();
    hideTerminal();
    if (had) focusEditor();
  }

  // ---------------------------------------------------------------- search

  function focusedView(): TerminalView | undefined {
    const tab = activeTabOf();
    return tab ? shown.get(tab.focused) : undefined;
  }

  function toggleSearch(show: boolean = searchBox.hidden === true): void {
    searchBox.hidden = !show;
    searchBtn.classList.toggle('active', show);
    if (show) {
      searchInput.focus();
      searchInput.select();
    } else {
      focusedView()?.clearFind();
      focusedView()?.focus();
    }
  }

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const found = focusedView()?.find(searchInput.value, e.shiftKey);
      searchInput.classList.toggle('missing', found === false && searchInput.value !== '');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      toggleSearch(false);
    }
  });
  searchInput.addEventListener('input', () => {
    const found = searchInput.value ? focusedView()?.find(searchInput.value) : undefined;
    searchInput.classList.toggle('missing', found === false);
  });
  // Captured on the way down: the terminal itself would take Ctrl+Shift+F (as ^F for the shell).
  root.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        e.stopPropagation();
        toggleSearch(true);
      }
    },
    { capture: true },
  );

  // ---------------------------------------------------------------- paths

  /** A file path clicked in the output: opened in the editor (at its line) if it's in the open folder. */
  async function openPath(session: string, path: string, line: number, column: number): Promise<void> {
    const ws = store.get().workspace;
    if (!ws) return;
    const cwd = terminalStore.get().info[session]?.cwd || ws.root;
    if (path.startsWith('~')) return;
    const abs = normalize(path.startsWith('/') ? path : `${cwd}/${path}`);
    const rootDir = ws.root.replace(/\/+$/, '');
    if (!abs.startsWith(`${rootDir}/`)) {
      showToast('Only files in the open folder open in the editor.');
      return;
    }
    await openFile(abs.slice(rootDir.length + 1));
    if (line > 0) requestAnimationFrame(() => goTo(line, column || 1));
  }

  // ---------------------------------------------------------------- wiring

  terminalStore.select(
    (s) => s.layout,
    () => {
      place();
      renderTabs();
      renderBody();
    },
  );
  terminalStore.select(
    (s) => s.info,
    () => renderTabs(),
  );
  store.select(
    (s) => s.settings.terminal.mode,
    () => place(),
  );
  // Options: terminal settings, the editor's font and colours.
  const applyOptions = (): void => {
    const o = options();
    // Padding and the space below the last row show the terminal's own background.
    root.style.setProperty('--term-bg', o.theme.background ?? '');
    root.style.setProperty('--term-font', o.fontFamily);
    for (const v of shown.values()) v.setOptions(o);
  };
  store.select(
    (s) => [s.settings.terminal, s.settings.editor.theme] as const,
    () => requestAnimationFrame(applyOptions),
    // By value: every settings change makes a new terminal object, even when it's unchanged.
    (a, b) => shallowEqual(a[0], b[0]) && a[1] === b[1],
  );
  onEditorColors(() => applyOptions());
  // A chosen font: apply again once the browser has it, so the cell size is measured with it.
  store.select(
    (s) => s.settings.terminal.fontFamily,
    (family) => {
      if (family)
        void document.fonts.load(`14px "${cleanFamily(family)}"`).then(
          () =>
            requestAnimationFrame(() => {
              applyOptions();
              fitAll(); // same options, but the cells are measured with the real font now
            }),
          () => {},
        );
    },
  );
  terminalStore.select(
    (s) => s.focusRequest,
    (n) => {
      if (n === 0) return;
      const focus = (): void => {
        // A name being typed keeps focus: a double-click's clicks ask for the shell first,
        // and on a slow frame that request can land after the rename box opened.
        if (renaming !== null) return;
        const v = focusedView();
        if (v) v.focus();
        else if (!views) void loading?.then(() => requestAnimationFrame(focus));
      };
      requestAnimationFrame(focus);
    },
  );
  // The editor takes focus back when the terminal hides while it had it.
  terminalStore.select(
    (s) => s.layout.open,
    (open, was) => {
      if (was && !open && root.contains(document.activeElement)) focusEditor();
    },
  );
  new ResizeObserver(() => fitAll()).observe(body);
}

/** Resolves "." and ".." in an absolute path. */
function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}
