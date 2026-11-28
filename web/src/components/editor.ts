// The editor area body: the selected editor engine (loaded on demand), notice bar, and
// placeholders. Engine-specific code lives in src/engines/.
import type { EditorEngineId } from '../api/types';
import { type EditorEngine, loadEngine } from '../engines/engine';
import { type Tab, activeTab, store } from '../state/appState';
import { attachEngine, getSession, setDocumentLanguage } from '../state/documents';
import { highlightLanguageId } from '../state/languages';
import { toggleRun } from '../state/run';
import { EDITOR_ENGINES } from '../state/settingsDefaults';
import { keepMine, overwriteDisk, reloadFromDisk, saveActive } from '../state/tabs';
import { clearChildren, h, isMac } from '../util/dom';
import { icon } from '../util/icons';
import { basename } from '../util/paths';

const commands = {
  save: saveActive,
  run: () => {
    if (!store.get().run.running) toggleRun();
  },
};

function engineName(id: EditorEngineId): string {
  return EDITOR_ENGINES.find((e) => e.id === id)?.name ?? id;
}

export function mountEditor(parent: HTMLElement): void {
  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'editor-host' });
  const placeholder = h('div', { class: 'editor-placeholder' });
  parent.append(notice, h('div', { class: 'editor-body' }, [host, placeholder]));

  let engine: EditorEngine | null = null;
  let mount: HTMLElement | null = null;
  /** Shown instead of the editor while an engine loads or after it failed to load. */
  let engineStatus: string | null = null;
  let loadSeq = 0;

  async function switchEngine(id: EditorEngineId): Promise<void> {
    const seq = ++loadSeq;
    engineStatus = `Loading the ${engineName(id)} editor…`;
    showActive();
    try {
      const factory = await loadEngine(id);
      if (seq !== loadSeq) return; // a newer switch won
      const nextMount = h('div', { class: 'engine-mount' });
      host.append(nextMount);
      const next = factory({ host: nextMount, settings: store.get().settings.editor, commands });
      attachEngine(next); // moves open documents over and disposes the previous engine
      mount?.remove();
      mount = nextMount;
      engine = next;
      engineStatus = null;
    } catch (err) {
      if (seq !== loadSeq) return;
      engineStatus = `Couldn't load the ${engineName(id)} editor: ${err instanceof Error ? err.message : String(err)}`;
    }
    showActive();
  }

  function showActive(): void {
    const tab = activeTab();
    const session = engine && !engineStatus && tab?.status === 'ready' ? getSession(tab.path) : null;
    if (engine && session) {
      host.hidden = false;
      placeholder.hidden = true;
      engine.show(session);
      engine.focus();
    } else {
      engine?.show(null);
      host.hidden = true;
      placeholder.hidden = false;
      renderPlaceholder(placeholder, tab, engineStatus);
    }
  }

  // Engine selection (Settings → Editor engine).
  store.select(
    (s) => s.settings.editor.engine,
    (id) => void switchEngine(id),
  );

  // Show the active tab's document when the tab (or its readiness) changes.
  store.select(
    (s) => {
      const tab = activeTab();
      return `${s.activePath ?? ''}\u0000${tab?.status ?? ''}`;
    },
    () => showActive(),
  );

  // Settings → editor options and theme.
  store.select(
    (s) => s.settings.editor,
    (s) => engine?.updateSettings(s),
  );

  // Languages or overrides changed → refresh each open document's highlighting.
  store.select(
    (s) => [s.languages, s.overrides, s.workspace] as const,
    () => {
      for (const tab of store.get().tabs) {
        if (tab.status === 'ready') setDocumentLanguage(tab.path, highlightLanguageId(tab.path));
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

function renderPlaceholder(el: HTMLElement, tab: Tab | undefined, engineStatus: string | null): void {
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
  if (tab.status === 'ready') {
    el.append(h('div', { class: 'placeholder-message muted', text: engineStatus ?? '' }));
    return;
  }
  el.append(
    h('div', { class: 'placeholder-message' }, [
      h('strong', { text: basename(tab.path) }),
      h('p', { text: tab.message }),
    ]),
  );
}
