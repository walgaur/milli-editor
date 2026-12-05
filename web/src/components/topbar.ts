// Top bar: logo, timer, language dropdown with the version it runs with, Run/Stop. (Save state and the theme live in the status bar.)
import type { Language } from '../api/types';
import { type AppState, activeRun, activeTab, store } from '../state/appState';
import { detectLanguage, isPinned, overrideFor, pickVersion, refreshLanguages } from '../state/languages';
import { setLanguageOverride } from '../state/overrides';
import { toggleRun } from '../state/run';
import { clearChildren, h, isMac } from '../util/dom';
import { icon } from '../util/icons';
import { logo } from '../util/logo';
import { basename } from '../util/paths';
import { type MenuItem, togglePopupMenu } from './popupMenu';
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
  // The version the language runs with: the latest found, or the one picked here.
  const versionLabel = h('span', { class: 'version-label' });
  const versionBtn = h(
    'button',
    {
      class: 'version-btn',
      attrs: { type: 'button', 'aria-haspopup': 'menu' },
      on: { click: () => openVersions() },
    },
    [versionLabel, icon('chevronDown', 10)],
  );
  let refreshing = false;
  const refreshBtn = h(
    'button',
    {
      class: 'icon-btn version-refresh',
      title: 'Look for installed versions again',
      attrs: { type: 'button', 'aria-label': 'Look for installed versions again' },
      on: {
        click: () => {
          if (refreshing) return;
          refreshing = true;
          refreshBtn.classList.add('spinning');
          void refreshLanguages(true).finally(() => {
            refreshing = false;
            refreshBtn.classList.remove('spinning');
          });
        },
      },
    },
    [icon('reset', 13)],
  );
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
      h('div', { class: 'language-picker' }, [languageSelect, overrideMarker, versionBtn, refreshBtn]),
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
    renderVersion(effective && s.languages.find((l) => l.id === effective.id), ready);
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

  function renderVersion(lang: Language | undefined, ready: boolean): void {
    const version = lang?.versions.find((v) => v.id === lang.selected);
    versionBtn.hidden = !lang || !version;
    refreshBtn.hidden = !lang;
    if (!lang || !version) return;
    const pinned = isPinned(lang);
    versionLabel.textContent = version.label;
    versionBtn.disabled = !ready;
    versionBtn.classList.toggle('pinned', pinned);
    versionBtn.title = `${lang.name} ${version.label}${pinned ? ' (picked)' : ' (latest)'}: ${version.program}`;
  }

  function openVersions(): void {
    const tab = activeTab();
    const effective = tab ? (overrideFor(tab.path) ?? detectLanguage(tab.path)) : undefined;
    const lang = effective && store.get().languages.find((l) => l.id === effective.id);
    if (!lang || lang.versions.length === 0) return;
    const pinned = isPinned(lang);
    const latest = lang.versions[0];
    const items: MenuItem[] = [
      {
        label: `Latest (${latest.label})`,
        hint: 'Moves on when a newer one is installed',
        checked: !pinned,
        onSelect: () => pickVersion(lang, null),
      },
      ...lang.versions.map((v) => ({
        label: v.label,
        hint: v.added ? `${v.program} · added` : v.program,
        checked: pinned && v.id === lang.selected,
        onSelect: () => pickVersion(lang, v.id),
      })),
    ];
    togglePopupMenu(versionBtn, `${lang.name} version`, items, 'below');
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
