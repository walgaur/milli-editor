// The drawing board itself: Excalidraw (React), loaded the first time the board shows so
// the rest of Milli stays without a framework. It reads the open folder's board
// (.milli/board.excalidraw) and saves it a moment after each change, only when it really
// changed (opening the board never rewrites the file, which may be in git). The light or
// dark theme is Excalidraw's own (its menu), kept in the file with the drawing.
import '@excalidraw/excalidraw/index.css';
import { Excalidraw, getSceneVersion, MainMenu, restoreElements, serializeAsJSON } from '@excalidraw/excalidraw';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawInitialDataState, UIOptions } from '@excalidraw/excalidraw/types';
import { createElement as e, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import * as api from '../api/client';
import { showToast } from '../state/appState';
import { withShortcut } from '../state/keybindings';
import { type IconName, icon } from '../util/icons';

// Excalidraw's fonts come from Milli itself (the page may not reach the internet, and its
// content security policy allows only its own fonts): copied there by vite.config.ts.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = import.meta.env.DEV
  ? '/node_modules/@excalidraw/excalidraw/dist/prod/'
  : '/excalidraw/';

/** How long after a change the board is saved. */
const SAVE_DELAY = 700;

/** The board's file, as the user sees it. */
const FILE = '.milli/board.excalidraw';

// Saved automatically into the folder, so there's no opening, saving or exporting a
// scene file; the rest of the menu stays as Excalidraw has it.
const UI_OPTIONS: Partial<UIOptions> = {
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: false,
    saveAsImage: true,
    clearCanvas: true,
    changeViewBackgroundColor: true,
    toggleTheme: true,
  },
};

export interface BoardViewOptions {
  /** Excalidraw's theme for a board that has none yet: Milli's Light or Dark. */
  defaultTheme(): 'light' | 'dark';
  hide(): void;
}

export interface BoardView {
  /** Reads the open folder's board and shows it, unless it's what is shown already. */
  load(): Promise<void>;
  /** Saves now what isn't saved yet. */
  flush(): Promise<void>;
  /** Whether the last save failed, and the drawing isn't saved since. */
  heldUp(): boolean;
  /** Measures where it is again (after it moved: slid in). */
  remeasure(): void;
  focus(): void;
}

interface Latest {
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
}

/**
 * The scene as saved: Excalidraw's own JSON, plus its theme (which it doesn't export). The
 * elements are saved as Excalidraw tidies them when it reads them, so reading the board and
 * saving it again gives the same file (opening it never rewrites it).
 */
function serialize({ elements, appState, files }: Latest): string {
  const tidy = restoreElements(elements, null) as typeof elements;
  const data = JSON.parse(serializeAsJSON(tidy, appState, files, 'local')) as { appState?: object };
  return JSON.stringify({ ...data, appState: { ...data.appState, theme: appState.theme } }, null, 2);
}

/** A cheap fingerprint of what's saved, to skip the changes that aren't (pointer moves, selection). */
function fingerprint({ elements, appState, files }: Latest): string {
  return [getSceneVersion(elements), elements.length, appState.theme, appState.viewBackgroundColor, Object.keys(files).length].join(':');
}

export function createBoardView(el: HTMLElement, opts: BoardViewOptions): BoardView {
  const root = createRoot(el);
  let excalidraw: ExcalidrawImperativeAPI | null = null;
  /** Bumped to show a scene read from the file: Excalidraw starts over with it. */
  let generation = 0;
  let scene: ExcalidrawInitialDataState | null = null;
  /** The file as read or last saved, its version and folder; '' = there's no file. */
  let disk = { content: '', version: '', folder: '' };
  /** Set when the file couldn't be read: nothing is saved over it. */
  let unreadable = false;
  /** The look of a new board, so only a change to it (or a drawing) makes the file. */
  let freshLook = '';
  let lastPrint = '';
  /** The drawing as it is now, if it isn't saved yet. */
  let latest: Latest | null = null;
  let failed = false;
  /** A drawing the server found too large: sent again only once it changed. */
  let tooLarge: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> = Promise.resolve();

  function onChange(elements: readonly OrderedExcalidrawElement[], appState: AppState, files: BinaryFiles): void {
    const next = { elements, appState, files };
    const print = fingerprint(next);
    if (print === lastPrint) return;
    lastPrint = print;
    latest = next;
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY);
  }

  function save(): Promise<void> {
    clearTimeout(timer);
    saving = saving.then(async () => {
      const now = latest;
      latest = null;
      if (!now || unreadable || !disk.folder) return;
      if (disk.content === '') {
        const drawn = now.elements.some((x) => !x.isDeleted);
        if (!drawn && `${now.appState.theme}:${now.appState.viewBackgroundColor}` === freshLook) return;
      }
      const content = serialize(now);
      if (content === tooLarge) {
        latest ??= now;
        return;
      }
      failed = false;
      if (content === disk.content) return;
      try {
        const res = await api.saveBoard({ content, baseVersion: disk.version, folder: disk.folder });
        disk = { ...disk, content, version: res.version };
      } catch (err) {
        if (api.isApiError(err, 'conflict')) {
          // Changed outside Milli (a git pull), or another folder was opened meanwhile:
          // what's on disk now is shown.
          const folder = disk.folder;
          disk = { content: '', version: '', folder: '' };
          await read();
          showToast(
            disk.folder === folder
              ? `The board changed outside Milli; it now shows ${FILE} as it is on disk.`
              : "The board's last change wasn't saved: another folder was opened.",
          );
        } else {
          latest ??= now; // kept, and sent again with the next change, or once Milli answers again
          failed = true;
          if (api.isApiError(err) && err.status === 413) tooLarge = content;
          showToast(`Couldn't save the board: ${api.errorMessage(err)}`);
        }
      }
    });
    return saving;
  }

  /** Saves what's waiting, then reads the board. */
  async function load(): Promise<void> {
    await save();
    await read();
  }

  async function read(): Promise<void> {
    let board: Awaited<ReturnType<typeof api.getBoard>>;
    try {
      board = await api.getBoard();
    } catch (err) {
      showToast(`Couldn't read the board: ${api.errorMessage(err)}`);
      return;
    }
    if (excalidraw && board.folder === disk.folder && board.version === disk.version) return;
    let data: ExcalidrawInitialDataState = {};
    unreadable = false;
    if (board.content !== '') {
      try {
        data = JSON.parse(board.content) as ExcalidrawInitialDataState;
      } catch (err) {
        unreadable = true;
        showToast(`Couldn't read ${FILE} (${String(err)}); nothing is saved over it.`);
      }
    } else {
      data = { appState: { theme: opts.defaultTheme() } };
    }
    if (failed) showToast(`The board's last change wasn't saved: ${FILE} changed meanwhile.`);
    latest = null; // it was made on another version than the one shown now
    failed = false;
    disk = { content: board.content, version: board.version, folder: board.folder };
    scene = { ...data, scrollToContent: true };
    const look = scene.appState ?? {};
    freshLook = `${look.theme ?? 'light'}:${look.viewBackgroundColor ?? '#ffffff'}`;
    lastPrint = '';
    generation++;
    render();
  }

  /** Focuses Excalidraw (its keys work then), once React has drawn it: a few frames at most. */
  function focus(tries = 30): void {
    const container = el.querySelector<HTMLElement>('.excalidraw');
    if (container) container.focus({ preventScroll: true });
    else if (tries > 0) requestAnimationFrame(() => focus(tries - 1));
  }

  function button(name: IconName, label: string, onClick: () => void): ReactElement {
    return e('button', {
      type: 'button',
      className: 'milli-board-btn',
      title: label,
      'aria-label': label,
      onClick,
      dangerouslySetInnerHTML: { __html: icon(name, 16).outerHTML },
    });
  }

  function topRight(): ReactElement {
    return e('div', { className: 'milli-board-actions' }, button('chevronUp', withShortcut('Hide the board', 'toggleBoard'), opts.hide));
  }

  function render(): void {
    const items = MainMenu.DefaultItems;
    root.render(
      e(
        Excalidraw,
        {
          key: generation,
          initialData: scene,
          excalidrawAPI: (a: ExcalidrawImperativeAPI) => (excalidraw = a),
          onChange,
          UIOptions: UI_OPTIONS,
          aiEnabled: false,
          renderTopRightUI: (isMobile: boolean) => (isMobile ? null : topRight()),
        },
        e(
          MainMenu,
          null,
          e(items.SaveAsImage),
          e(items.SearchMenu),
          e(items.Help),
          e(items.ClearCanvas),
          e(MainMenu.Separator),
          e(items.ToggleTheme),
          e(items.ChangeCanvasBackground),
        ),
      ),
    );
  }

  return {
    load,
    flush: save,
    heldUp: () => failed,
    remeasure: () => excalidraw?.refresh(),
    focus,
  };
}
