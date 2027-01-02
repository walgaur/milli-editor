// The top row: on the left the logo, the Files toggle and the folder; in the middle the
// island (the file, the version it runs with, Run); on the right the timer, the terminal,
// the board, Layout, Settings and Log out. The island is the one place to look for "what runs, and how".
import type { ActionId } from '../actions';
import type { Language } from '../api/types';
import { type Dock, seenTabs, seesTerminal } from '../dock/moves';
import { formatOf, languageName } from '../languages';
import { actionOf, nameNow, runAction } from '../state/actionRegistry';
import { type AppState, activeFile, activeRun, store } from '../state/appState';
import { compactShortcut, withShortcut } from '../state/keybindings';
import {
  detectLanguage,
  effectiveFormat,
  effectiveLanguage,
  fileKind,
  isPinned,
  overrideFor,
  pickVersion,
  refreshLanguages,
} from '../state/languages';
import { setLanguageOverride } from '../state/overrides';
import { toggleRun } from '../state/run';
import { clearChildren, h } from '../util/dom';
import { fileIcon, type IconName, icon } from '../util/icons';
import { logo } from '../util/logo';
import { swapped } from '../util/motion';
import { basename } from '../util/paths';
import { hiddenBar } from './hiddenBar';
import { layoutMenu } from './layouts';
import { closeMenu, type MenuEntry, menuOpenFor, showMenu, togglePicker } from './menu';
import { timerChip } from './timer';
import { workspaceSwitcher } from './workspaceHeader';

/** An action in a menu. */
const actionEntry = (id: ActionId, label: string): MenuEntry => ({ label: withShortcut(label, id), run: () => runAction(id) });

/** Stop takes Run's place only when a program has run this long: a fast one doesn't make it flicker. */
const STOP_AFTER_MS = 140;

export function mountTopbar(parent: HTMLElement): void {
  const iconBtn = (name: IconName, label: string, onClick: () => void): HTMLButtonElement => {
    const b = h('button', {
      class: 'icon-btn top-btn',
      title: label,
      attrs: { type: 'button', 'aria-label': label },
      on: { click: onClick },
    });
    b.append(icon(name));
    return b;
  };
  /** A button for an action; its hint has the shortcut as it's set (Settings → Keyboard). */
  const actionBtn = (name: IconName, label: string, id: ActionId): HTMLButtonElement => {
    const b = iconBtn(name, label, () => runAction(id));
    store.select(
      (s) => s.settings.keybindings,
      () => (b.title = withShortcut(label, id)),
    );
    return b;
  };

  // --- Left ---
  const filesBtn = actionBtn('explorer', 'Files', 'toggleFiles');
  const left = h('div', { class: 'top-left' }, [logo('bar'), filesBtn, h('span', { class: 'top-sep' }), workspaceSwitcher()]);

  // --- The island ---
  const fileIconSlot = h('span', { class: 'island-icon' });
  const fileName = h('span', { class: 'island-name' });
  const fileBtn = h(
    'button',
    { class: 'island-seg island-file', attrs: { type: 'button', 'aria-haspopup': 'menu' }, on: { click: () => openLanguages() } },
    [fileIconSlot, fileName],
  );
  const versionLabel = h('span', { class: 'version-label' });
  const versionBtn = h(
    'button',
    { class: 'island-seg version-btn', attrs: { type: 'button', 'aria-haspopup': 'menu' }, on: { click: () => openVersions() } },
    [versionLabel, icon('chevronDown', 11)],
  );
  /** For a file that isn't run: what it is, in the place of the version. */
  const formatName = h('span', { class: 'island-format' });
  const runIcon = h('span', { class: 'run-icon' });
  const runLabel = h('span', { class: 'run-label', text: 'Run' });
  const runKey = h('span', { class: 'run-key' });
  // (A second press while it still says Run, a double-click say, doesn't stop what the first one started.)
  const press = (): void => {
    if (activeRun().running === runBtn.classList.contains('running')) toggleRun();
  };
  const runBtn = h('button', { class: 'btn-run', attrs: { type: 'button' }, on: { click: press } }, [runIcon, runLabel, runKey]);
  // For compiled languages: Run starts the program built before when the file didn't change.
  const runMore = h(
    'button',
    {
      class: 'run-more',
      title: 'More ways to run',
      attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'More ways to run' },
      on: { click: () => openRunMenu() },
    },
    [icon('chevronDown', 11)],
  );
  const runSplit = h('div', { class: 'run-split' }, [runBtn, runMore]);
  const island = h('div', { class: 'island' }, [fileBtn, versionBtn, formatName, runSplit]);

  // --- Right ---
  const termBtn = actionBtn('terminal', 'Terminal', 'toggleTerminal');
  const boardBtn = actionBtn('board', 'Board', 'toggleBoard');
  const layoutBtn = iconBtn('layout', 'Layout', () => openLayouts());
  const openLayouts = layoutMenu(layoutBtn);
  // As Ctrl+, does: it checks for compilers installed since.
  const settingsBtn = actionBtn('settings', 'Settings', 'openSettings');
  const timer = timerChip(() => parent.classList.contains('bar-hidden'));
  const right = h('div', { class: 'top-right' }, [timer.el, termBtn, boardBtn, layoutBtn, settingsBtn]);
  // One click to log out (on a computer that isn’t yours, say).
  right.append(actionBtn('logout', 'Log out', 'logOut'));
  store.select(
    (s) => s.settings.keybindings,
    () => {
      runKey.textContent = compactShortcut('run');
      runKey.hidden = runKey.textContent === '';
    },
  );

  const bar = h('header', { class: 'topbar' }, [left, island, right]);
  parent.append(bar);
  const bringOut = hiddenBar(parent, bar, timer.settle);
  bar.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu([actionEntry('toggleBar', nameNow(actionOf('toggleBar')))], e.clientX, e.clientY);
  });

  // Pressed while what it shows can be seen.
  const shows = (button: HTMLElement, test: (d: Dock) => boolean): void => {
    store.select(
      (s) => test(s.dock),
      (on) => {
        button.classList.toggle('on', on);
        button.setAttribute('aria-pressed', String(on));
      },
    );
  };
  shows(filesBtn, (d) => seenTabs(d).includes(':files'));
  shows(termBtn, seesTerminal);
  shows(boardBtn, (d) => seenTabs(d).includes(':board'));
  store.select(
    (s) => s.modal === 'settings',
    (on) => settingsBtn.classList.toggle('on', on),
  );

  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  // Drawn again only when something it shows changed (not on every store change: STDIN
  // typing, panel dragging and run output change the store many times a second).
  store.select(
    (s) => {
      const file = activeFile();
      const run = activeRun(s);
      return [file?.path, file?.status, s.languages, s.overrides, s.settings.languages, run.running, run.needsLanguage] as const;
    },
    () => render(store.get()),
    (a, b) => a.every((v, i) => v === b[i]),
  );

  // A declaration, not a const: the select above draws at once, before this line runs.
  function effectiveOf(path: string | undefined): Language | undefined {
    return path ? effectiveLanguage(path) : undefined;
  }

  /** Whether Stop is in Run's place by now. */
  function stopShown(path: string, startedAt: number): boolean {
    clearTimeout(stopTimer);
    const left = startedAt + STOP_AFTER_MS - performance.now();
    if (left <= 0) return true;
    stopTimer = setTimeout(() => store.get().activePath === path && render(store.get()), left);
    return false;
  }

  function render(s: AppState): void {
    const file = activeFile();
    const ready = file?.status === 'ready';
    const lang = effectiveOf(file?.path);
    const override = file ? overrideFor(file.path) : undefined;

    const format = file && effectiveFormat(file.path);

    const key = `${file?.path ?? ''}|${lang?.id ?? ''}|${override ? 1 : 0}`;
    if (fileBtn.dataset.key !== key) {
      fileBtn.dataset.key = key;
      clearChildren(fileIconSlot);
      if (file) fileIconSlot.append(fileIcon(fileKind(file.path)));
      fileName.textContent = file ? basename(file.path) : 'Nothing open';
      swapped(fileName);
      fileBtn.classList.toggle('dim', !file);
      fileBtn.classList.toggle('overridden', !!override);
      formatName.textContent = format ? languageName(format) : '';
      fileBtn.title =
        !file || format
          ? ''
          : lang
            ? `${lang.name}${override ? ' (chosen for this file)' : ''}. Click to change the language.`
            : 'No language for this file. Click to choose one.';
    }
    fileBtn.disabled = !ready || !!format;

    renderVersion(lang, ready);
    const run = activeRun(s);
    fileBtn.classList.toggle('attention', run.needsLanguage);

    // Run/Stop is about the active file; another file may be the one running.
    const running = run.running && stopShown(file?.path ?? '', run.startedAt);
    runBtn.disabled = !running && !ready;
    runSplit.hidden = !!format && !running;
    runMore.hidden = running || lang?.kind !== 'compiled';
    runMore.disabled = !ready;
    runBtn.classList.toggle('running', running);
    runBtn.setAttribute('aria-busy', String(run.running)); // from the start, though it may still say Run
    runLabel.textContent = running ? 'Stop' : 'Run';
    runBtn.title = running ? `Stop ${file ? basename(file.path) : 'the program'}` : withShortcut('Run the active file', 'run');
    if (runIcon.dataset.icon !== String(running)) {
      runIcon.dataset.icon = String(running);
      clearChildren(runIcon);
      runIcon.append(icon(running ? 'stop' : 'play'));
      swapped(runIcon);
      swapped(runLabel);
    }
  }

  function renderVersion(lang: Language | undefined, ready: boolean): void {
    const version = lang?.versions.find((v) => v.id === lang.selected);
    versionBtn.hidden = !lang || !version;
    if (!lang || !version) return;
    const pinned = isPinned(lang);
    versionLabel.textContent = version.label;
    versionBtn.disabled = !ready;
    versionBtn.classList.toggle('pinned', pinned);
    versionBtn.title = `${lang.name} ${version.label}${pinned ? ' (picked)' : ' (latest)'}: ${version.program}`;
  }

  function openLanguages(): void {
    const file = activeFile();
    if (!file) return;
    const path = file.path;
    const override = overrideFor(path);
    const detected = detectLanguage(path);
    const format = formatOf(path);
    const items: MenuEntry[] = [];
    if (override || !detected) {
      items.push({
        label: `Auto (${detected?.name ?? (format ? languageName(format) : 'none')})`,
        hint: 'From the file name',
        checked: !override,
        run: () => setLanguageOverride(path, null),
      });
    }
    const current = override ?? detected;
    for (const lang of store.get().languages) {
      items.push({
        label: lang.name,
        hint: lang.available ? undefined : 'not found',
        checked: !!override && current?.id === lang.id,
        run: () => setLanguageOverride(path, lang.id === detected?.id ? null : lang.id),
      });
    }
    togglePicker(fileBtn, `Language of ${basename(path)}`, items, 'below');
  }

  function openRunMenu(): void {
    if (menuOpenFor(runMore)) {
      closeMenu();
      return;
    }
    const r = runMore.getBoundingClientRect();
    showMenu([actionEntry('compileRun', 'Compile and run')], r.left, r.bottom + 6, runMore);
  }

  function openVersions(): void {
    const lang = effectiveOf(activeFile()?.path);
    if (!lang || lang.versions.length === 0) return;
    const pinned = isPinned(lang);
    const latest = lang.versions[0];
    const items: MenuEntry[] = [
      {
        label: `Latest (${latest.label})`,
        hint: 'Moves on when a newer one is installed',
        checked: !pinned,
        run: () => pickVersion(lang, null),
      },
      ...lang.versions.map((v) => ({
        label: v.label,
        hint: v.added ? `${v.program} · added` : v.program,
        checked: pinned && v.id === lang.selected,
        run: () => pickVersion(lang, v.id),
      })),
      null,
      { label: 'Look for installed versions again', run: () => void refreshLanguages(true) },
    ];
    togglePicker(versionBtn, `${lang.name} version`, items, 'below');
  }

  // A run that needs a language opens the language menu.
  store.select(
    (s) => activeRun(s).needsLanguage,
    (needs) => {
      if (needs && fileBtn.getAttribute('aria-expanded') !== 'true') {
        bringOut(); // it may be hidden
        openLanguages();
      }
    },
  );
}
