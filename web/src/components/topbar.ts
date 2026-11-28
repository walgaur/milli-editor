// Top bar: logo, save indicator, language dropdown, Run/Stop, theme toggle.
import type { Language } from '../api/types';
import { type AppState, type Tab, activeTab, store } from '../state/appState';
import { detectLanguage, overrideFor } from '../state/languages';
import { setLanguageOverride } from '../state/overrides';
import { toggleRun } from '../state/run';
import { updateSettings } from '../state/settings';
import { clearChildren, h, isMac } from '../util/dom';
import { icon } from '../util/icons';

const AUTO_VALUE = '__auto__';

export function mountTopbar(parent: HTMLElement): void {
  const saveIndicator = h('span', { class: 'save-indicator', attrs: { 'aria-live': 'polite' } });
  const languageSelect = h('select', {
    class: 'language-select',
    title: 'Language',
    attrs: { 'aria-label': 'Language' },
  });
  const overrideMarker = h('span', {
    class: 'override-marker',
    text: 'override',
    title: 'Language chosen manually for this file. Pick "Auto" to reset.',
  });
  const runLabel = h('span', { text: 'Run' });
  const runIcon = h('span', { class: 'run-icon' });
  const runBtn = h('button', { class: 'btn btn-run', on: { click: toggleRun } }, [runIcon, runLabel]);
  const themeBtn = h('button', {
    class: 'icon-btn theme-toggle',
    on: {
      click: () =>
        updateSettings((d) => {
          d.editor.theme = d.editor.theme === 'dark' ? 'light' : 'dark';
        }),
    },
  });

  languageSelect.addEventListener('change', () => {
    const path = store.get().activePath;
    if (!path) return;
    const value = languageSelect.value;
    setLanguageOverride(path, value === AUTO_VALUE ? null : value);
  });

  parent.append(
    h('header', { class: 'topbar' }, [
      h('div', { class: 'logo', text: 'milli' }),
      h('div', { class: 'spacer' }),
      saveIndicator,
      h('div', { class: 'language-picker' }, [languageSelect, overrideMarker]),
      runBtn,
      themeBtn,
    ]),
  );

  const runShortcut = isMac() ? '⌘↵' : 'Ctrl+Enter';

  // Language dropdown + Run button depend on the active tab, languages and overrides.
  store.subscribe(() => renderLanguage(store.get()));
  renderLanguage(store.get());

  function renderLanguage(s: AppState): void {
    const tab = activeTab();
    const ready = tab?.status === 'ready';
    const override = tab ? overrideFor(tab.path) : undefined;
    const detected = tab ? detectLanguage(tab.path) : undefined;
    const effective = override ?? detected;

    const key = [
      tab?.path ?? '',
      ready,
      override?.id ?? '',
      detected?.id ?? '',
      s.languages.map((l) => `${l.id}:${l.available}`).join(','),
    ].join('|');
    if (languageSelect.dataset.key !== key) {
      languageSelect.dataset.key = key;
      fillLanguageOptions(languageSelect, s.languages, effective, override !== undefined, detected);
      languageSelect.disabled = !ready;
      overrideMarker.hidden = !override;
    }
    languageSelect.classList.toggle('attention', s.run.needsLanguage && s.run.path === tab?.path);

    const running = s.run.running;
    runBtn.disabled = !running && !ready;
    runBtn.classList.toggle('running', running);
    runLabel.textContent = running ? 'Stop' : 'Run';
    runBtn.title = running ? 'Stop the program' : `Run the active file (${runShortcut})`;
    if (runIcon.dataset.icon !== String(running)) {
      runIcon.dataset.icon = String(running);
      clearChildren(runIcon);
      runIcon.append(icon(running ? 'stop' : 'play', 14));
    }

    renderSaveIndicator(tab);
  }

  function renderSaveIndicator(tab: Tab | undefined): void {
    let text = '';
    let cls = '';
    if (tab && tab.status === 'ready') {
      if (tab.saving) text = 'Saving…';
      else if (tab.deletedOnDisk) [text, cls] = ['Deleted on disk', 'unsaved'];
      else if (tab.dirty) [text, cls] = ['Unsaved changes', 'unsaved'];
      else [text, cls] = ['Saved', 'saved'];
    }
    saveIndicator.textContent = text;
    saveIndicator.className = `save-indicator ${cls}`;
    saveIndicator.hidden = text === '';
  }

  store.select(
    (s) => s.settings.editor.theme,
    (theme) => {
      clearChildren(themeBtn);
      themeBtn.append(icon(theme === 'dark' ? 'sun' : 'moon', 16));
      const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      themeBtn.title = label;
      themeBtn.setAttribute('aria-label', label);
    },
  );

  store.select(
    (s) => s.run.needsLanguage,
    (needs) => {
      if (needs) languageSelect.focus();
    },
  );
}

function fillLanguageOptions(
  select: HTMLSelectElement,
  languages: Language[],
  effective: Language | undefined,
  overridden: boolean,
  detected: Language | undefined,
): void {
  clearChildren(select);
  if (!effective) {
    const placeholder = h('option', { text: 'Select language', attrs: { value: '' } });
    placeholder.disabled = true;
    select.append(placeholder);
  }
  if (overridden) {
    select.append(h('option', { text: `Auto (${detected ? detected.name : 'none'})`, attrs: { value: AUTO_VALUE } }));
  }
  for (const lang of languages) {
    const label = lang.available ? lang.name : `${lang.name} — not installed`;
    select.append(h('option', { text: label, attrs: { value: lang.id } }));
  }
  select.value = effective?.id ?? '';
}
