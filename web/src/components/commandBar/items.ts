// What the command bar offers: the settings (from the settings catalog), things to do (run,
// new scratch files, the terminal, Files, Show Changes) and the open folder's files.
import type { EditorEngineId, Settings } from '../../api/types';
import { PANELS, type PanelId } from '../../dock/panels';
import { colorThemeName } from '../../engines/themes';
import { hasPassword } from '../../state/access';
import { activeFile, activeRun, store } from '../../state/appState';
import { openFile } from '../../state/codeFiles';
import { canArrange, focusFront, maximizePane, placePanel, splitCurrent, togglePanel } from '../../state/dock';
import { installedFonts } from '../../state/fonts';
import { canShowChanges } from '../../state/git';
import { effectiveLanguage } from '../../state/languages';
import { toggleExplorer } from '../../state/layout';
import { mine, pickPreset, ready, toggleBar } from '../../state/presets';
import { runActive, toggleRun } from '../../state/run';
import { newScratch } from '../../state/scratch';
import { previewSettings, updateSettings } from '../../state/settings';
import { ACCENT_PRESETS, AUTO_SAVES, EDITOR_ENGINES, engineName, TERMINAL_THEMES } from '../../state/settingsDefaults';
import { tabSizeChoices } from '../../state/tabSize';
import { newTerminal, placeTerminals, showOrHideTerminals } from '../../state/terminal';
import { type Clock, parseLength, readClock, resetClock, startTimerOf, timer, toggleClock } from '../../state/timer';
import { formatClock } from '../../util/format';
import type { IconName } from '../../util/icons';
import { basename, dirname } from '../../util/paths';
import { showChanges } from '../changes';
import { colorThemeMenu } from '../colorThemes';
import { PLACES } from '../layouts';
import { toggleQuickOpen } from '../quickOpen';
import { openSettings, type SettingsTab } from '../settings';
import { type NumberSetting, quickLabel, SETTINGS, type SettingDef, type ToggleSetting } from '../settings/catalog';
import { tabLabel } from '../settings/tabs';
import { logOut } from '../signIn';

// ---------------------------------------------------------------- the settings offered

export interface Option {
  label: string;
  hint?: string;
  group?: string;
  checked: boolean;
  apply: () => void;
  /** Shows it live without saving (while it is the highlighted value). */
  preview?: () => void;
}

export interface Base {
  label: string;
  /** Settings tab it lives in (shown, and searchable). */
  tab: string;
  keywords?: string;
  /** Left out while it answers false. */
  when?: () => boolean;
}

export type Item =
  | (Base & { kind: 'toggle'; get: () => boolean; set: (on: boolean) => void })
  | (Base & { kind: 'choice'; value: () => string; options: () => Option[] | Promise<Option[]> })
  | (Base & { kind: 'number'; value: () => number; unit: string; min: number; max: number; set: (n: number) => void })
  | (Base & {
      kind: 'action';
      run: () => void;
      icon?: IconName;
      /** Shown only when searched for: one of many of its kind. */
      quiet?: boolean;
    });

const s = (): Settings => store.get().settings;

const CURSORS = [
  ['block', 'Block'],
  ['bar', 'Bar'],
  ['underline', 'Underline'],
] as const;

/** A catalog setting's name, section and search words, as the command bar shows them. */
function texts(def: SettingDef): Pick<Base, 'label' | 'tab' | 'keywords'> {
  return { label: quickLabel(def), tab: tabLabel(def.tab), keywords: def.keywords };
}

/** A font choice: the default (named `defaultLabel`) and the installed fonts of that kind. */
async function fontOptions(
  monospace: boolean,
  defaultLabel: string,
  get: (s: Settings) => string,
  set: (draft: Settings, family: string) => void,
): Promise<Option[]> {
  const current = get(s());
  const families = (await installedFonts()).filter((f) => f.monospace === monospace).map((f) => f.family);
  return ['', ...families].map((family) => ({
    label: family || defaultLabel,
    checked: family === current,
    apply: () => updateSettings((d) => set(d, family)),
    preview: () => previewSettings((d) => set(d, family)),
  }));
}

function toggleOf(def: ToggleSetting): Item {
  return toggle(
    quickLabel(def),
    tabLabel(def.tab),
    def.keywords,
    () => def.get(s()),
    (on) => updateSettings((d) => def.set(d, on)),
  );
}

function numberOf(def: NumberSetting): { unit: string; min: number; max: number; value: () => number; set: (n: number) => void } {
  return { unit: def.unit, min: def.min, max: def.max, value: () => def.get(s()), set: (n) => updateSettings((d) => def.set(d, n)) };
}

function toggle(label: string, tab: string, keywords: string, get: () => boolean, set: (on: boolean) => void): Item {
  return { kind: 'toggle', label, tab, keywords, get, set };
}

export const ITEMS: Item[] = [
  {
    kind: 'choice',
    ...texts(SETTINGS.theme),
    value: () => (s().editor.theme === 'dark' ? 'Dark' : 'Light'),
    options: () =>
      (['light', 'dark'] as const).map((t) => ({
        label: t === 'dark' ? 'Dark' : 'Light',
        checked: s().editor.theme === t,
        apply: () => updateSettings((d) => (d.editor.theme = t)),
        preview: () => previewSettings((d) => (d.editor.theme = t)),
      })),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.accent),
    value: () => ACCENT_PRESETS.find((p) => p.color === s().editor.accent)?.name ?? s().editor.accent,
    options: () =>
      ACCENT_PRESETS.map((p) => ({
        label: p.name,
        checked: p.color === s().editor.accent,
        apply: () => updateSettings((d) => (d.editor.accent = p.color)),
        preview: () => previewSettings((d) => (d.editor.accent = p.color)),
      })),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.appFont),
    value: () => s().editor.uiFont || 'Inter',
    options: () =>
      fontOptions(
        false,
        'Inter (built in)',
        (x) => x.editor.uiFont,
        (d, f) => (d.editor.uiFont = f),
      ),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.appFontSize),
    ...numberOf(SETTINGS.appFontSize),
  },
  toggleOf(SETTINGS.animations),
  {
    kind: 'choice',
    ...texts(SETTINGS.colorTheme),
    value: () => colorThemeName(s().editor),
    options: () => {
      // The status bar's menu entries: its headings (Dark, Light) become groups here.
      const options: Option[] = [];
      let group: string | undefined;
      for (const m of colorThemeMenu(s().editor.engine)) {
        if (m === null) continue;
        if ('heading' in m) {
          group = m.heading;
          continue;
        }
        options.push({ label: m.label, hint: m.hint, group, checked: !!m.checked, apply: m.run, preview: m.preview });
      }
      return options;
    },
  },
  {
    kind: 'number',
    ...texts(SETTINGS.fontSize),
    ...numberOf(SETTINGS.fontSize),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.editorFont),
    value: () => s().editor.fontFamily || 'System monospace',
    options: () =>
      fontOptions(
        true,
        'System monospace (default)',
        (x) => x.editor.fontFamily,
        (d, f) => (d.editor.fontFamily = f),
      ),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.terminalFontSize),
    ...numberOf(SETTINGS.terminalFontSize),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.terminalFont),
    value: () => s().terminal.fontFamily || 'System monospace',
    options: () =>
      fontOptions(
        true,
        'System monospace (default)',
        (x) => x.terminal.fontFamily,
        (d, f) => (d.terminal.fontFamily = f),
      ),
  },
  toggleOf(SETTINGS.terminal),
  {
    kind: 'choice',
    ...texts(SETTINGS.terminalColorTheme),
    value: () => TERMINAL_THEMES.find((t) => t.id === s().terminal.colorTheme)?.name ?? '',
    options: () =>
      TERMINAL_THEMES.map((t) => ({
        label: t.name,
        checked: s().terminal.colorTheme === t.id,
        apply: () => updateSettings((d) => (d.terminal.colorTheme = t.id)),
        preview: () => previewSettings((d) => (d.terminal.colorTheme = t.id)),
      })),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.terminalCursor),
    value: () => CURSORS.find(([id]) => id === s().terminal.cursorStyle)?.[1] ?? '',
    options: () =>
      CURSORS.map(([id, label]) => ({
        label,
        checked: s().terminal.cursorStyle === id,
        apply: () => updateSettings((d) => (d.terminal.cursorStyle = id)),
      })),
  },
  toggleOf(SETTINGS.terminalCursorBlink),
  toggleOf(SETTINGS.copyOnSelect),
  {
    kind: 'number',
    ...texts(SETTINGS.scrollback),
    ...numberOf(SETTINGS.scrollback),
  },
  toggleOf(SETTINGS.terminalRemote),
  {
    kind: 'choice',
    ...texts(SETTINGS.engine),
    value: () => engineName(s().editor.engine),
    options: () =>
      EDITOR_ENGINES.map((e) => ({
        label: e.name,
        hint: e.hint,
        checked: s().editor.engine === e.id,
        apply: () => updateSettings((d) => (d.editor.engine = e.id as EditorEngineId)),
      })),
  },
  {
    kind: 'choice',
    ...texts(SETTINGS.tabSize),
    value: () => String(activeFile()?.indentation.size ?? s().editor.tabSize),
    options: () => tabSizeChoices().map(({ label, checked, pick }) => ({ label, checked, apply: pick })),
  },
  toggleOf(SETTINGS.wordWrap),
  toggleOf(SETTINGS.minimap),
  toggleOf(SETTINGS.smoothCaret),
  {
    kind: 'choice',
    ...texts(SETTINGS.autoSave),
    value: () => AUTO_SAVES.find((a) => a.id === s().editor.autoSave)?.name ?? '',
    options: () =>
      AUTO_SAVES.map((a) => ({
        label: a.name,
        hint: a.hint,
        checked: s().editor.autoSave === a.id,
        apply: () => updateSettings((d) => (d.editor.autoSave = a.id)),
      })),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.autoSaveDelay),
    ...numberOf(SETTINGS.autoSaveDelay),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.timeLimit),
    ...numberOf(SETTINGS.timeLimit),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.memoryLimit),
    ...numberOf(SETTINGS.memoryLimit),
  },
  {
    kind: 'number',
    ...texts(SETTINGS.outputLimit),
    ...numberOf(SETTINGS.outputLimit),
  },
  toggleOf(SETTINGS.systemUsage),
  toggleOf(SETTINGS.gitChanges),
  {
    kind: 'number',
    ...texts(SETTINGS.signOutAfter),
    ...numberOf(SETTINGS.signOutAfter),
    when: hasPassword, // as in Settings
  },
  // Its items are ticks in Settings.
  {
    kind: 'action',
    ...texts(SETTINGS.statusBar),
    label: `${quickLabel(SETTINGS.statusBar)}…`,
    run: () => openSettings(SETTINGS.statusBar.tab),
  },
  ...(
    [
      ['Open Settings', 'appearance', 'preferences all'],
      ['Open Settings: Languages', 'languages', 'compiler flags install'],
      ['Open Settings: Keyboard shortcuts', 'keyboard', 'keybindings keys'],
    ] as [string, SettingsTab, string][]
  ).map(([label, tab, keywords]): Item => ({ kind: 'action', label, tab: 'Settings', keywords, run: () => openSettings(tab) })),
];

/** Things to do: run, new scratch files, the terminal, the board, Files, the stopwatch and timer, Show Changes. */
export function actionItems(): Item[] {
  const action = (icon: IconName, label: string, keywords: string, run: () => void, quiet = false): Item => ({
    kind: 'action',
    icon,
    label,
    tab: '',
    keywords,
    run,
    quiet,
  });
  const path = store.get().activePath;
  const items: Item[] = [];
  if (path) {
    const running = activeRun().running;
    items.push(action(running ? 'stop' : 'play', `${running ? 'Stop' : 'Run'} ${basename(path)}`, 'run execute compile start', toggleRun));
    if (!running && effectiveLanguage(path)?.kind === 'compiled')
      items.push(
        action('play', `Compile and run ${basename(path)}`, 'rebuild build again fresh recompile', () => void runActive({ rebuild: true })),
      );
  }
  for (const lang of store.get().languages) {
    items.push(action('newFile', `New ${lang.name} file`, `scratch create ${lang.extensions.join(' ')}`, () => void newScratch(lang.id)));
  }
  items.push(
    action('search', 'Go to a file…', 'open find search quick', toggleQuickOpen),
    action('terminal', 'Show or hide the terminal', 'shell console', showOrHideTerminals),
    action('terminal', 'New terminal', 'shell tab', () => void newTerminal()),
    action('board', 'Show or hide the board', 'draw drawing sketch whiteboard excalidraw pen diagram', () => togglePanel(':board')),
    action('explorer', 'Show or hide Files', 'explorer tree sidebar', toggleExplorer),
    ...layoutItems(action),
    ...(['stopwatch', 'timer'] as Clock[]).flatMap((clock) => {
      const { running, started } = readClock(timer(), clock);
      const drawing = clock === 'timer' ? 'hourglass' : 'stopwatch';
      const keywords = clock === 'timer' ? 'countdown time clock length' : 'time clock';
      return [
        action(drawing, `${running ? 'Pause' : started ? 'Resume' : 'Start'} the ${clock}`, keywords, () => toggleClock(clock)),
        ...(started ? [action('reset', `Reset the ${clock}`, keywords, () => resetClock(clock))] : []),
      ];
    }),
    action('file', 'About Milli', 'version build author license website report problem bug issues', () => openSettings('general')),
    action('tests', SETTINGS.orphanCases.label, SETTINGS.orphanCases.keywords, () => openSettings('running')),
    action('terminal', `${quickLabel(SETTINGS.shell)}…`, SETTINGS.shell.keywords, () => openSettings('terminal')),
  );
  items.push(action('logout', 'Log out', 'sign out signout logout leave', () => void logOut()));
  if (path && canShowChanges(path))
    items.push(action('changes', `Show Changes of ${basename(path)}`, 'git diff compare commit', () => void showChanges(path)));
  return items;
}

type Action = (icon: IconName, label: string, keywords: string, run: () => void, quiet?: boolean) => Item;

/** The top bar, and where panes can be put: each panel's places and each layout only when searched for. */
function layoutItems(action: Action): Item[] {
  const bar = store.get().barHidden ? 'Show the top bar' : 'Hide the top bar';
  if (!canArrange()) return [];
  return [
    ...(activeFile() ? [action('splitRight', 'Split right', 'same file beside editor pane two', splitCurrent)] : []),
    action('maximize', 'Maximize or restore the pane', 'full screen zoom bigger', () => maximizePane()),
    action('plTop', bar, 'header full screen space', toggleBar),
    action('layout', `${quickLabel(SETTINGS.layouts)}…`, SETTINGS.layouts.keywords, () => openSettings('layout')),
    ...[...ready(), ...mine()].map((p) =>
      action('layout', `Layout: ${p.name}`, 'panes arrange arrangement', () => void pickPreset(p), true),
    ),
    ...PLACES.flatMap(({ place, label, icon }) => {
      const put = (name: string, run: () => void): Item =>
        action(icon, `${name}: ${label.toLowerCase()}`, 'move place panel pane', run, true);
      return [
        ...(place === 'drop' ? [] : Object.entries(PANELS).map(([id, p]) => put(p.title, () => placePanel(`:${id as PanelId}`, place)))),
        ...(s().terminal.enabled ? [put('Terminal', () => void placeTerminals(place).then(focusFront))] : []),
      ];
    }),
  ];
}

/** "timer 25", "timer 1:30": starts the timer with that length. Null for anything else. */
export function timerItem(query: string): Item | null {
  const ms = parseLength(/^(?:timer|countdown)\s+(.*)$/i.exec(query)?.[1] ?? '');
  return ms
    ? { kind: 'action', label: `Timer: ${formatClock(ms)}`, tab: 'starts now', keywords: query, run: () => startTimerOf(ms) }
    : null;
}

/** Files of the open folder, as items that open them (only while searching). */
export function fileItem(p: string): Item {
  return { kind: 'action', label: basename(p), tab: dirname(p), keywords: p, run: () => void openFile(p) };
}

/** At most this many files are listed while searching. */
export const MAX_FILES = 6;
