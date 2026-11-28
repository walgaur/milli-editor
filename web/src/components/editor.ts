// The editor area body: one Monaco instance (one model per tab), notice bar, and placeholders.
import * as monaco from 'monaco-editor/editor/editor.api';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
// Only the editor features milli needs (no suggest, hover, parameter hints, code actions, ...).
import 'monaco-editor/features/bracketMatching/register';
import 'monaco-editor/features/caretOperations/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/comment/register';
import 'monaco-editor/features/contextmenu/register';
import 'monaco-editor/features/cursorUndo/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/folding/register';
import 'monaco-editor/features/gotoLine/register';
import 'monaco-editor/features/indentation/register';
import 'monaco-editor/features/linesOperations/register';
import 'monaco-editor/features/multicursor/register';
import 'monaco-editor/features/smartSelect/register';
import 'monaco-editor/features/wordOperations/register';
// Syntax highlighting: C and C++ (one contribution), Python. Plaintext is built in.
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/python/register';

import type { EditorSettings } from '../api/types';
import { type Tab, activeTab, store } from '../state/appState';
import { getModel, getViewState, saveViewState, setDocumentLanguage, setReplaceHooks } from '../state/documents';
import { monacoLanguageId } from '../state/languages';
import { toggleRun } from '../state/run';
import { keepMine, overwriteDisk, reloadFromDisk, saveActive } from '../state/tabs';
import { clearChildren, h, isMac } from '../util/dom';
import { basename } from '../util/paths';
import { icon } from '../util/icons';

function setupMonacoEnvironment(): void {
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  monaco.editor.defineTheme('milli-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#1e1f23',
      'editorGutter.background': '#1e1f23',
      'editor.lineHighlightBackground': '#25272c',
      'editorLineNumber.foreground': '#555b64',
      'editorLineNumber.activeForeground': '#b4bac3',
    },
  });
  monaco.editor.defineTheme('milli-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editor.lineHighlightBackground': '#f3f5f8',
      'editorLineNumber.foreground': '#a3a9b1',
      'editorLineNumber.activeForeground': '#3b424b',
    },
  });
}

function monacoTheme(editor: EditorSettings): string {
  if (editor.colorTheme === 'high-contrast') return editor.theme === 'dark' ? 'hc-black' : 'hc-light';
  return editor.theme === 'dark' ? 'milli-dark' : 'milli-light';
}

function editorOptions(s: EditorSettings): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    fontSize: s.fontSize,
    wordWrap: s.wordWrap ? 'on' : 'off',
    tabSize: s.tabSize,
  };
}

export function mountEditor(parent: HTMLElement): void {
  setupMonacoEnvironment();

  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'monaco-host' });
  const placeholder = h('div', { class: 'editor-placeholder' });
  parent.append(notice, h('div', { class: 'editor-body' }, [host, placeholder]));

  const settings = store.get().settings.editor;
  const editor = monaco.editor.create(host, {
    model: null,
    theme: monacoTheme(settings),
    ...editorOptions(settings),
    // Highlighting only: no completion, hints, hovers or lightbulbs.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    parameterHints: { enabled: false },
    hover: { enabled: 'off' },
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    inlineSuggest: { enabled: false },
    codeLens: false,
    links: false,
    minimap: { enabled: false },
    automaticLayout: true,
    fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, 'Liberation Mono', monospace",
    scrollBeyondLastLine: false,
    renderLineHighlight: 'all',
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    padding: { top: 8 },
  });

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveActive);
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
    if (!store.get().run.running) toggleRun();
  });

  // Keep cursor/scroll stable when the active document is reloaded from disk.
  let replacingViewState: monaco.editor.ICodeEditorViewState | null = null;
  setReplaceHooks({
    before: (path) => {
      replacingViewState = path === shownPath ? editor.saveViewState() : null;
    },
    after: (path) => {
      if (path === shownPath && replacingViewState) editor.restoreViewState(replacingViewState);
      replacingViewState = null;
    },
  });

  // Swap models when the active tab (or its readiness) changes.
  let shownPath: string | null = null;
  store.select(
    (s) => {
      const tab = activeTab();
      return `${s.activePath ?? ''}\u0000${tab?.status ?? ''}`;
    },
    () => showActive(),
  );

  function showActive(): void {
    const tab = activeTab();
    const model = tab && tab.status === 'ready' ? getModel(tab.path) : undefined;

    if (shownPath !== null && editor.getModel()) {
      saveViewState(shownPath, editor.saveViewState());
    }

    if (tab && model) {
      if (editor.getModel() !== model) {
        editor.setModel(model);
        const viewState = getViewState(tab.path);
        if (viewState) editor.restoreViewState(viewState);
      }
      shownPath = tab.path;
      host.hidden = false;
      placeholder.hidden = true;
      editor.focus();
    } else {
      editor.setModel(null);
      shownPath = null;
      host.hidden = true;
      placeholder.hidden = false;
      renderPlaceholder(placeholder, tab);
    }
  }

  // Settings → editor options and theme.
  store.select(
    (s) => s.settings.editor,
    (s) => {
      editor.updateOptions(editorOptions(s));
      monaco.editor.setTheme(monacoTheme(s));
    },
  );

  // Languages or overrides changed → refresh each open model's highlighting.
  store.select(
    (s) => [s.languages, s.overrides, s.workspace] as const,
    () => {
      for (const tab of store.get().tabs) {
        if (tab.status === 'ready') setDocumentLanguage(tab.path, monacoLanguageId(tab.path));
      }
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );

  // Notice bar for conflicts / external changes / deletion of the active file.
  store.select(
    (s) => {
      const tab = activeTab();
      return tab ? `${tab.path}|${tab.notice ?? ''}|${tab.deletedOnDisk}|${s.activePath}` : '';
    },
    () => renderNotice(notice, activeTab()),
  );
}

function renderNotice(el: HTMLElement, tab: Tab | undefined): void {
  clearChildren(el);
  if (!tab || tab.status !== 'ready') {
    el.hidden = true;
    return;
  }
  const button = (label: string, action: () => void, primary = false): HTMLButtonElement =>
    h('button', { class: `btn btn-small${primary ? ' btn-primary' : ''}`, text: label, on: { click: action } });

  let message: string;
  let actions: HTMLButtonElement[];
  if (tab.notice === 'conflict') {
    message = 'File changed on disk since it was opened. Saving would overwrite those changes.';
    actions = [button('Overwrite', () => overwriteDisk(tab.path), true), button('Load from disk', () => void reloadFromDisk(tab.path))];
  } else if (tab.notice === 'external') {
    message = 'File changed on disk, and you have unsaved changes.';
    actions = [button('Keep mine', () => void keepMine(tab.path), true), button('Load from disk', () => void reloadFromDisk(tab.path))];
  } else if (tab.deletedOnDisk) {
    message = 'File was deleted on disk. Save to recreate it.';
    actions = [button('Save', saveActive, true)];
  } else {
    el.hidden = true;
    return;
  }
  el.append(icon('warning', 14), h('span', { class: 'notice-text', text: message }), h('div', { class: 'notice-actions' }, actions));
  el.hidden = false;
}

function renderPlaceholder(el: HTMLElement, tab: Tab | undefined): void {
  clearChildren(el);
  if (!tab) {
    const mod = isMac() ? '⌘' : 'Ctrl';
    el.append(
      h('div', { class: 'empty-state' }, [
        h('div', { class: 'empty-logo', text: 'milli' }),
        h('p', { text: 'Open a file from the Explorer, or press + to create one.' }),
        h('dl', { class: 'shortcuts' }, [
          h('dt', { text: 'Run' }),
          h('dd', {}, [h('kbd', { text: `${mod}+Enter` })]),
          h('dt', { text: 'Save' }),
          h('dd', {}, [h('kbd', { text: `${mod}+S` })]),
          h('dt', { text: 'Find' }),
          h('dd', {}, [h('kbd', { text: `${mod}+F` })]),
        ]),
      ]),
    );
    return;
  }
  if (tab.status === 'loading') {
    el.append(h('div', { class: 'placeholder-message muted', text: `Loading ${basename(tab.path)}…` }));
    return;
  }
  el.append(
    h('div', { class: 'placeholder-message' }, [
      h('strong', { text: basename(tab.path) }),
      h('p', { text: tab.message }),
    ]),
  );
}
