// The Settings window's Languages pane: the languages on the left, the chosen one's version,
// added paths, skipped folders and flags on the right.
import type { Language, Settings } from '../../api/types';
import { store } from '../../state/appState';
import { effectiveLanguage, pickVersion, refreshLanguages } from '../../state/languages';
import { updateSettings } from '../../state/settings';
import { folderProblem, MAX_TOOL_PATHS, toolPathProblem } from '../../state/settingsDefaults';
import { clearChildren, h } from '../../util/dom';
import { icon } from '../../util/icons';
import type { Controls, Syncers } from './controls';

export class LanguagesPane {
  readonly nav = h('div', {
    class: 'language-nav',
    attrs: { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Languages' },
  });
  readonly list = h('div', { class: 'settings-languages' });
  private languageId = '';
  /** The set of languages the rows were built for ("\0": none yet, so an empty list renders "Loading…"). */
  private key = '\0';
  /** The rows' syncers: replaced when the rows are rebuilt, not piled up. */
  private syncers: Syncers = [];

  constructor(private readonly controls: Controls) {}

  /**
   * Rebuilds the rows only when the set of languages changes (their found/not-found status
   * updates in place, so typing a path isn't interrupted). Returns true when it rebuilt them.
   */
  sync(): boolean {
    const languages = store.get().languages;
    const key = languages.map((l) => l.id).join('|');
    const rebuild = key !== this.key;
    if (rebuild) {
      this.key = key;
      this.syncers = [];
      this.render(languages);
    }
    for (const fn of this.syncers) fn();
    return rebuild;
  }

  private render(languages: Language[]): void {
    clearChildren(this.nav);
    clearChildren(this.list);
    if (languages.length === 0) {
      this.list.append(h('p', { class: 'muted', text: 'Loading languages…' }));
      return;
    }
    if (!languages.some((l) => l.id === this.languageId)) {
      // Open on the active file's language.
      const path = store.get().activePath;
      this.languageId = (path && effectiveLanguage(path)?.id) || languages[0].id;
    }
    for (const lang of languages) {
      this.nav.append(this.languageNavItem(lang));
      this.list.append(this.languageRow(lang));
    }
    this.showLanguage(this.languageId);
  }

  private showLanguage(id: string): void {
    this.languageId = id;
    for (const b of this.nav.querySelectorAll<HTMLButtonElement>('.language-nav-item')) {
      const on = b.dataset.id === id;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const row of this.list.querySelectorAll<HTMLElement>('.language-row')) row.classList.toggle('current', row.dataset.id === id);
  }

  private languageNavItem(lang: Language): HTMLElement {
    const b = h(
      'button',
      {
        class: 'language-nav-item',
        dataset: { id: lang.id },
        attrs: { type: 'button', role: 'tab', 'aria-controls': `language-${lang.id}` },
        on: {
          click: () => this.showLanguage(lang.id),
          keydown: (e) => {
            const items = [...this.nav.querySelectorAll<HTMLButtonElement>('.language-nav-item')];
            let i = items.indexOf(b);
            if (e.key === 'ArrowDown') i = (i + 1) % items.length;
            else if (e.key === 'ArrowUp') i = (i - 1 + items.length) % items.length;
            else if (e.key === 'Home') i = 0;
            else if (e.key === 'End') i = items.length - 1;
            else return;
            e.preventDefault();
            items[i].focus();
            this.showLanguage(items[i].dataset.id ?? '');
          },
        },
      },
      [h('span', { class: 'language-nav-name', text: lang.name })],
    );
    return b;
  }

  private languageRow(lang: Language): HTMLElement {
    const current = (): Language => store.get().languages.find((l) => l.id === lang.id) ?? lang;
    const settingsOf = (s: Settings) => s.languages[lang.id] ?? { flags: lang.defaultFlags };

    // --- Version: Latest or a picked one (the same choice as the top bar) ---
    const status = h('p', { class: 'language-status' });
    const versionSelect = h('select', { class: 'input language-version-select', attrs: { 'aria-label': `${lang.name} version` } });
    versionSelect.addEventListener('change', () => pickVersion(current(), versionSelect.value || null));
    const refresh = h(
      'button',
      {
        class: 'icon-btn version-refresh',
        title: 'Look for installed versions again',
        attrs: { type: 'button', 'aria-label': 'Look for installed versions again' },
        on: {
          click: () => {
            if (refresh.classList.contains('spinning')) return;
            refresh.classList.add('spinning');
            void refreshLanguages(true).finally(() => refresh.classList.remove('spinning'));
          },
        },
      },
      [icon('reset', 14)],
    );

    // --- Found: everything listed, the user's paths included ---
    const found = h('div', { class: 'language-found' });

    // --- Your paths: programs added by hand ---
    const added = h('div', { class: 'language-added' });
    const pathInput = h('input', {
      class: 'input',
      attrs: {
        type: 'text',
        spellcheck: 'false',
        placeholder: `~/…/bin/${lang.defaultProgram}`,
        'aria-label': `Add a ${lang.name} program`,
      },
    });
    const pathError = h('small', { class: 'language-path-error' });
    const addPath = (): void => {
      const p = pathInput.value.trim();
      const problem = addPathProblem(p, settingsOf(store.get().settings).paths ?? []);
      pathError.textContent = problem;
      if (problem) return;
      updateSettings((d) => {
        const ls = (d.languages[lang.id] ??= { flags: lang.defaultFlags });
        ls.paths = [...(ls.paths ?? []), p];
      });
      pathInput.value = '';
      void refreshLanguages();
    };
    pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addPath();
      }
    });
    pathInput.addEventListener('input', () => (pathError.textContent = ''));
    const addBtn = h('button', { class: 'btn btn-small', text: 'Add', attrs: { type: 'button' }, on: { click: addPath } });
    const removePath = (p: string): void => {
      const version = current().versions.find((v) => v.addedAs === p);
      updateSettings((d) => {
        const ls = d.languages[lang.id];
        if (!ls) return;
        ls.paths = (ls.paths ?? []).filter((x) => x !== p);
        if (ls.program && (ls.program === p || ls.program === version?.id)) delete ls.program; // it was picked: back to Latest
      });
      void refreshLanguages();
    };

    // --- Skip folders: places not to look in ---
    const skipList = h('div', { class: 'language-added' });
    const skipInput = h('input', {
      class: 'input',
      attrs: {
        type: 'text',
        spellcheck: 'false',
        placeholder: '~/.local/share/uv or */uv/*',
        'aria-label': `A folder or pattern to skip for ${lang.name}`,
      },
    });
    const skipError = h('small', { class: 'language-path-error' });
    const addSkip = (): void => {
      const p = skipInput.value.trim().replace(/(.)\/+$/, '$1');
      const problem = addFolderProblem(p, settingsOf(store.get().settings).skip ?? []);
      skipError.textContent = problem;
      if (problem) return;
      updateSettings((d) => {
        const ls = (d.languages[lang.id] ??= { flags: lang.defaultFlags });
        ls.skip = [...(ls.skip ?? []), p];
      });
      skipInput.value = '';
      void refreshLanguages();
    };
    skipInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addSkip();
      }
    });
    skipInput.addEventListener('input', () => (skipError.textContent = ''));
    const skipBtn = h('button', { class: 'btn btn-small', text: 'Skip', attrs: { type: 'button' }, on: { click: addSkip } });
    const removeSkip = (p: string): void => {
      updateSettings((d) => {
        const ls = d.languages[lang.id];
        if (ls) ls.skip = (ls.skip ?? []).filter((x) => x !== p);
      });
      void refreshLanguages();
    };

    // --- Flags ---
    const flags = h('input', {
      class: 'input flags-input',
      attrs: { type: 'text', spellcheck: 'false', placeholder: 'no flags', 'aria-label': `${lang.name} flags` },
    });
    flags.addEventListener('input', () =>
      updateSettings((d) => {
        d.languages[lang.id] = { ...settingsOf(d), flags: flags.value };
      }),
    );
    const resetFlags = this.controls.iconButton('reset', 'Reset to default flags', () => {
      updateSettings((d) => {
        d.languages[lang.id] = { ...settingsOf(d), flags: lang.defaultFlags };
      });
      flags.value = lang.defaultFlags;
    });

    let listKey = '';
    this.syncers.push(() => {
      const st = settingsOf(store.get().settings);
      if (document.activeElement !== flags) flags.value = st.flags;
      resetFlags.disabled = st.flags === lang.defaultFlags;

      const l = current();
      const pinned = !!st.program;
      const key = JSON.stringify([l.versions, l.selected, l.addedPaths, l.skipped, st.paths, st.skip, pinned]);
      if (key === listKey) return;
      listKey = key;

      const used = l.versions.find((v) => v.id === l.selected);
      status.textContent = used
        ? `Runs with ${lang.name} ${used.label} (${pinned ? 'picked' : 'the latest'}): ${used.program}`
        : `Nothing found. Install ${l.defaultProgram}, or add its path below.`;
      status.classList.toggle('missing', !used);

      clearChildren(versionSelect);
      versionSelect.disabled = l.versions.length === 0;
      if (l.versions.length === 0) versionSelect.append(h('option', { text: 'None found', attrs: { value: '' } }));
      else versionSelect.append(h('option', { text: `Latest (${l.versions[0].label})`, attrs: { value: '' } }));
      for (const v of l.versions) versionSelect.append(h('option', { text: `${v.label} — ${v.program}`, attrs: { value: v.id } }));
      versionSelect.value = pinned && used ? used.id : '';

      clearChildren(found);
      if (l.versions.length === 0)
        found.append(
          h('p', {
            class: 'muted',
            text: `None on this machine (looked for ${l.defaultProgram} and similar names on PATH and in the usual install folders).`,
          }),
        );
      for (const v of l.versions) {
        found.append(
          h('div', { class: `language-found-row${v.id === l.selected ? ' used' : ''}`, title: v.line }, [
            h('span', { class: 'language-found-label', text: v.label }),
            h('span', { class: 'language-found-path', text: v.program, title: v.program }),
            v.added ? h('span', { class: 'language-tag', text: 'added' }) : null,
            v.id === l.selected ? h('span', { class: 'language-tag used', text: 'runs' }) : null,
          ]),
        );
      }

      clearChildren(added);
      for (const p of st.paths ?? []) {
        const problem = l.addedPaths.find((a) => a.path === p)?.problem;
        const version = l.versions.find((v) => v.addedAs === p);
        const known = l.addedPaths.some((a) => a.path === p);
        const state = problem
          ? h('span', { class: 'language-added-state bad', text: problem })
          : version
            ? h('span', { class: 'language-added-state ok', text: version.label })
            : h('span', { class: 'language-added-state', text: known ? 'same program as another path' : 'checking…' });
        const remove = this.controls.iconButton('close', `Remove ${p}`, () => removePath(p));
        added.append(
          h('div', { class: 'language-added-row' }, [h('span', { class: 'language-added-path', text: p, title: p }), state, remove]),
        );
      }

      clearChildren(skipList);
      for (const p of st.skip ?? []) {
        const f = l.skipped.find((x) => x.path === p);
        const text = !f ? 'checking…' : f.hidden === 0 ? 'hides nothing' : `hides ${f.hidden}`;
        const remove = this.controls.iconButton('close', `Look in ${p} again`, () => removeSkip(p));
        skipList.append(
          h('div', { class: 'language-added-row' }, [
            h('span', { class: 'language-added-path', text: p, title: p }),
            h('span', {
              class: `language-added-state${f && f.hidden === 0 ? ' warn' : ''}`,
              text,
              title: f && f.hidden === 0 ? 'Nothing found there: check the folder' : '',
            }),
            remove,
          ]),
        );
      }
    });

    const section = (label: string, ...content: (HTMLElement | null)[]): HTMLElement =>
      h('div', { class: 'language-section' }, [
        h('span', { class: 'language-section-label', text: label }),
        h('div', { class: 'language-section-body' }, content),
      ]);

    return h(
      'div',
      {
        class: 'language-row',
        dataset: { id: lang.id, keywords: 'version compiler interpreter program path flags latest' },
        attrs: { id: `language-${lang.id}`, role: 'tabpanel' },
      },
      [
        h('div', { class: 'language-head' }, [h('h4', { class: 'language-name', text: lang.name }), status]),
        section('Version', h('div', { class: 'language-inline' }, [versionSelect, refresh])),
        section('Found', found),
        section(
          'Your paths',
          added,
          h('div', { class: 'language-inline' }, [pathInput, addBtn]),
          pathError,
          h('small', {
            class: 'language-hint',
            text: `One program each: a full path (~/venvs/ml/bin/${lang.defaultProgram}) or a name on your PATH. It's listed with the ones found, and replaces a found one with the same version.`,
          }),
        ),
        section(
          'Skip folders',
          skipList,
          h('div', { class: 'language-inline' }, [skipInput, skipBtn]),
          skipError,
          h('small', {
            class: 'language-hint',
            text: 'A folder, or a pattern: * matches part of a name, ** any folders. Without a leading / or ~/ it matches anywhere: uv or */uv/* skips every uv folder. Versions in them (or linking into them) aren’t listed. Your paths always are.',
          }),
        ),
        section('Flags', h('div', { class: 'language-inline' }, [flags, resetFlags])),
      ],
    );
  }
}

/** A rule's problem as a sentence: "must be a single line" → "Must be a single line." */
function sentence(problem: string): string {
  return `${problem.charAt(0).toUpperCase()}${problem.slice(1)}.`;
}

/** Why a path can't be added ("" if it can): the server's rules, plus no duplicates. */
function addPathProblem(p: string, existing: string[]): string {
  if (p === '') return 'Type a path first.';
  const problem = toolPathProblem(p);
  if (problem) return sentence(problem);
  if (existing.includes(p)) return 'Already added.';
  if (existing.length >= MAX_TOOL_PATHS) return `At most ${MAX_TOOL_PATHS} paths.`;
  return '';
}

/** Why a folder can't be skipped ("" if it can): the server's rules, plus no duplicates. */
function addFolderProblem(p: string, existing: string[]): string {
  if (p === '') return 'Type a folder or pattern first.';
  const problem = folderProblem(p);
  if (problem) return sentence(problem);
  if (existing.includes(p)) return 'Already skipped.';
  if (existing.length >= MAX_TOOL_PATHS) return `At most ${MAX_TOOL_PATHS} folders.`;
  return '';
}
