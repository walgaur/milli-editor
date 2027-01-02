// What a terminal's tab shows: its shell's screen (terminal/view.ts, which loads with xterm.js the
// first time a terminal is shown), and the find box over it. Also how all terminals look.
import type { TerminalSettings } from '../api/types';
import type { TerminalKey } from '../dock/layout';
import { cleanFamily, monospaceFontFamily } from '../engines/engine';
import { showToast, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { goTo } from '../state/editorBridge';
import { editorColors, onEditorColors } from '../state/editorColors';
import { changeTerminalFontSize } from '../state/fontSize';
import { withShortcut } from '../state/keybindings';
import { onSilentConnection } from '../state/pageEvents';
import { partFailed } from '../state/pageVersion';
import { shallowEqual } from '../state/store';
import { ensureChecked, setInfo, splitTerminal, terminalEnded, terminalLost, terminalOf } from '../state/terminal';
import { terminalTheme } from '../terminal/themes';
import type { TerminalView, ViewOptions } from '../terminal/view';
import { isDark } from '../util/color';
import { h } from '../util/dom';
import { type IconName, icon } from '../util/icons';
import { relPath } from '../util/paths';
import { onWheelZoom } from '../util/wheelZoom';
import type { PartView } from './part';

type ViewModule = typeof import('../terminal/view');

let module: ViewModule | null = null;
/** The screens there are. */
const views = new Set<TerminalView>();

// ---------------------------------------------------------------- how they look

function options(): ViewOptions {
  const { terminal: t, editor } = store.get().settings;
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

/**
 * Keeps the terminals' colours and font as they're set. A pane with a terminal in front has the
 * palette of its theme's kind, whatever Light/Dark is (theme.css).
 */
export function initTerminalLook(): void {
  const apply = (): void => {
    const o = options();
    const root = document.documentElement;
    const bg = o.theme.background ?? '';
    root.style.setProperty('--term-bg', bg);
    root.style.setProperty('--term-fg', o.theme.foreground ?? '');
    root.style.setProperty('--term-font', o.fontFamily);
    root.dataset.terminalTheme = isDark(bg) ? 'dark' : 'light';
    for (const v of views) v.setOptions(o);
  };
  store.select(
    (s) => [s.settings.terminal, s.settings.editor.theme] as const,
    () => requestAnimationFrame(apply),
    // By value: every settings change makes a new terminal object, even when it's unchanged.
    (a, b) => shallowEqual<TerminalSettings>(a[0], b[0]) && a[1] === b[1],
  );
  onEditorColors(apply);
  // A chosen font: measured again once the browser has it, so the cells get its size.
  store.select(
    (s) => s.settings.terminal.fontFamily,
    (family) => {
      if (!family) return;
      const again = (): void => {
        apply();
        for (const v of views) v.fit();
      };
      document.fonts.load(`14px "${cleanFamily(family)}"`).then(
        () => requestAnimationFrame(again),
        () => {},
      );
    },
  );
  onSilentConnection(() => {
    for (const v of views) v.reconnect();
  });
}

// ---------------------------------------------------------------- one terminal

export function createTerminal(tab: TerminalKey): PartView & { dispose(): void } {
  const note = h('div', { class: 'terminal-loading', text: 'Starting the terminal…' });
  const search = h('input', {
    class: 'terminal-search',
    attrs: { type: 'text', placeholder: 'Find', spellcheck: 'false', 'aria-label': 'Find in the terminal' },
  });
  search.hidden = true;
  const el = h('div', { class: 'terminal-part', attrs: { tabindex: '-1' } }, [note, search]);
  // Ctrl+wheel: the terminal's own font size (the editor's stays as it is).
  onWheelZoom(el, changeTerminalFontSize);

  const button = (name: IconName, title: string, onClick: () => void): HTMLButtonElement =>
    h('button', { class: 'icon-btn', title, attrs: { type: 'button', 'aria-label': title }, on: { click: onClick } }, [icon(name)]);
  const find = button('search', 'Find (Ctrl+Shift+F)', () => toggleSearch());
  const right = button('splitRight', 'Split right', () => void splitTerminal('right', tab));
  const buttons = h('div', { class: 'part-buttons' }, [
    find,
    right,
    button('splitDown', 'Split down', () => void splitTerminal('bottom', tab)),
  ]);
  const stop = store.select(
    (s) => s.settings.keybindings,
    () => (right.title = withShortcut('Split right', 'splitTerminal')),
  );

  // ---- its screen

  let view: TerminalView | null = null;
  let visible = false;
  let disposed = false;

  /** Loads and connects it, once it can be seen and its shell is known to run. */
  async function connect(): Promise<void> {
    if (!(await ensureChecked()) || !(await load())) return;
    const session = terminalOf(tab)?.session;
    if (!module || !session || !visible || view || disposed) return;
    const own = module.createTerminalView(session, options(), {
      onInfo: (title, cwd) => setInfo(session, title, cwd),
      onExit: (code) => {
        drop();
        if (code !== null) terminalEnded(session);
        // Not an exit: Milli restarted, and a new shell comes in its place (or only the connection was lost).
        else void terminalLost().then(() => (visible ? connect() : undefined));
      },
      onOpenPath: (path, line, column) => void openPath(path, line, column),
    });
    view = own;
    views.add(own);
    note.hidden = true;
    el.prepend(own.element);
    own.fit();
    if (document.activeElement === el) own.focus();
  }

  async function load(): Promise<boolean> {
    try {
      module ??= await import('../terminal/view');
    } catch (err) {
      const why = await partFailed('the terminal', err, () => void (visible && connect()));
      if (why) note.textContent = why;
    }
    return module !== null;
  }

  function drop(): void {
    if (!view) return;
    if (el.contains(document.activeElement)) el.focus();
    views.delete(view);
    view.dispose();
    view = null;
    note.hidden = false;
  }

  const size = new ResizeObserver(() => view?.fit());
  size.observe(el);

  // ---- finding

  function toggleSearch(show = search.hidden === true): void {
    search.hidden = !show;
    find.classList.toggle('on', show);
    if (show) search.select();
    else {
      view?.clearFind();
      view?.focus();
    }
  }
  const look = (previous = false): void => {
    const found = search.value === '' || view?.find(search.value, previous);
    search.classList.toggle('missing', found === false);
  };
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    if (e.key === 'Enter') look(e.shiftKey);
    else toggleSearch(false);
  });
  search.addEventListener('input', () => look());
  // Captured on the way down: the terminal itself would take Ctrl+Shift+F (as ^F for the shell).
  el.addEventListener(
    'keydown',
    (e) => {
      if (!e.ctrlKey || !e.shiftKey || e.code !== 'KeyF') return;
      e.preventDefault();
      e.stopPropagation();
      toggleSearch(true);
    },
    { capture: true },
  );

  /** A file path clicked in the output: opened in the editor (at its line) if it's in the open folder. */
  async function openPath(path: string, line: number, column: number): Promise<void> {
    const ws = store.get().workspace;
    if (!ws || path.startsWith('~')) return;
    const rel = relPath(ws, normalize(path.startsWith('/') ? path : `${terminalOf(tab)?.cwd || ws.root}/${path}`));
    if (!rel) {
      showToast('Only files in the open folder open in the editor.');
      return;
    }
    await openFile(rel);
    if (line > 0) requestAnimationFrame(() => goTo(line, column || 1));
  }

  return {
    el,
    buttons,
    focus() {
      if (view) view.focus();
      else el.focus(); // until there's a screen
    },
    shown(on) {
      visible = on;
      if (!on) return;
      if (view) view.fit();
      else void connect();
    },
    dispose() {
      disposed = true;
      stop();
      size.disconnect();
      drop();
      el.remove();
    },
  };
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
