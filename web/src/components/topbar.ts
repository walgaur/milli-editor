// Top bar: logo, timer, language dropdown, Run/Stop. (Save state and the theme live in the status bar.)
import type { Language } from '../api/types';
import { type AppState, activeRun, activeTab, store } from '../state/appState';
import { detectLanguage, overrideFor } from '../state/languages';
import { setLanguageOverride } from '../state/overrides';
import { toggleRun } from '../state/run';
import { clearChildren, h, isMac } from '../util/dom';
import { icon } from '../util/icons';
import { logo } from '../util/logo';
import { basename } from '../util/paths';
import { timerButton } from './timer';

const AUTO_VALUE = '__auto__';

export function mountTopbar(parent: HTMLElement): void {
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

  languageSelect.addEventListener('change', () => {
    const path = store.get().activePath;
    if (!path) return;
    const value = languageSelect.value;
    setLanguageOverride(path, value === AUTO_VALUE ? null : value);
  });

  parent.append(
    h('header', { class: 'topbar' }, [
      logo('bar'),
      h('div', { class: 'spacer' }),
      timerButton(),
      h('div', { class: 'language-picker' }, [languageSelect, overrideMarker]),
      runBtn,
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
    // Run/Stop is about the active file; other files may be running too.
    const run = activeRun(s);
    languageSelect.classList.toggle('attention', run.needsLanguage);

    const running = run.running;
    runBtn.disabled = !running && !ready;
    runBtn.classList.toggle('running', running);
    runLabel.textContent = running ? 'Stop' : 'Run';
    runBtn.title = running ? `Stop ${tab ? basename(tab.path) : 'the program'}` : `Run the active file (${runShortcut})`;
    if (runIcon.dataset.icon !== String(running)) {
      runIcon.dataset.icon = String(running);
      clearChildren(runIcon);
      runIcon.append(icon(running ? 'stop' : 'play', 14));
    }
  }

  store.select(
    (s) => activeRun(s).needsLanguage,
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
    const label = lang.available ? lang.name : `${lang.name} — not found`;
    select.append(h('option', { text: label, attrs: { value: lang.id } }));
  }
  select.value = effective?.id ?? '';
}
