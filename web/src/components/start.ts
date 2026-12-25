// The Start screen, shown when no file is open: pick a language and a ready-to-run file
// opens (scratch-first). Name it later, or never.
import type { Language } from '../api/types';
import { store } from '../state/appState';
import { newScratch } from '../state/scratch';
import { h, isMac } from '../util/dom';
import { icon, languageLogoUrl } from '../util/icons';

export function renderStart(el: HTMLElement): void {
  const ws = store.get().workspace;
  const mod = isMac() ? '⌘' : 'Ctrl';
  const cards = store.get().languages.map((lang) => languageCard(lang));
  const langs = h('div', { class: 'start-langs' }, cards);
  // Rows of up to five, as even as they go: six languages are 3 + 3, not 5 + 1.
  langs.style.setProperty('--cols', String(Math.ceil(cards.length / Math.ceil(cards.length / 5))));
  el.append(
    h('div', { class: 'start' }, [
      h('div', { class: 'start-head' }, [
        h('h1', { class: 'start-title', text: 'What do you want to try?' }),
        h('p', { class: 'start-sub', text: 'Pick a language: a new file opens, ready to run. Name it later, or never.' }),
      ]),
      cards.length ? langs : null,
      ws?.temporary
        ? h('p', { class: 'start-temporary' }, [
            icon('warning', 14),
            h('span', { text: 'Temporary files are deleted when Milli stops. ' }),
            h('button', { class: 'link-btn', text: 'Save to a folder…', on: { click: () => store.set({ modal: 'saveTemporary' }) } }),
          ])
        : null,
      h('div', { class: 'start-hints' }, [hint(`${mod} P`, 'open a file'), hint(`${mod} ↵`, 'run'), hint(`${mod} \``, 'terminal')]),
    ]),
  );
}

function languageCard(lang: Language): HTMLElement {
  const version = lang.versions.find((v) => v.id === lang.selected) ?? lang.versions[0];
  const logo = h('span', { class: 'start-logo', attrs: { 'aria-hidden': 'true' } });
  const url = languageLogoUrl(lang.id);
  if (url) logo.style.backgroundImage = `url("${url}")`;
  else logo.textContent = lang.name.slice(0, 2);
  return h(
    'button',
    {
      class: `start-lang${lang.available ? '' : ' missing'}`,
      title: lang.available ? `New ${lang.name} file` : `New ${lang.name} file (${lang.name} wasn't found on this computer)`,
      attrs: { type: 'button' },
      on: { click: () => void newScratch(lang.id) },
    },
    [logo, h('span', { class: 'start-name', text: lang.name }), h('small', { text: version ? version.label : 'not found' })],
  );
}

function hint(keys: string, what: string): HTMLElement {
  return h('span', { class: 'start-hint' }, [h('kbd', { text: keys }), what]);
}
