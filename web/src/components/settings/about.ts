// Settings → General → About Milli: this copy's version and how it was built, who made it,
// its license, and where to find it and report a problem (GET /about; `milli about` says
// the same in a terminal).
import * as api from '../../api/client';
import type { About } from '../../api/types';
import { copyText } from '../../state/workspace';
import { h } from '../../util/dom';

export function aboutBlock(): HTMLElement {
  const note = h('small', { text: 'This copy of Milli, and where it comes from.' });
  const list = h('dl', { class: 'about-list' });
  void api.getAbout().then(
    (about) => fill(note, list, about),
    (err: unknown) => {
      note.textContent = `Couldn't ask Milli: ${api.errorMessage(err)}`;
    },
  );
  return h(
    'div',
    { class: 'settings-block', dataset: { keywords: 'about version build author license website report problem bug issues' } },
    [h('div', { class: 'settings-label' }, [h('span', { text: 'About Milli' }), note]), list],
  );
}

function fill(note: HTMLElement, list: HTMLElement, a: About): void {
  note.textContent = a.description;
  const row = (term: string, value: string | Node): HTMLElement[] => [h('dt', { text: term }), h('dd', {}, [value])];
  const link = (url: string): HTMLElement =>
    h('a', { class: 'link-btn', text: url.replace(/^https:\/\//, ''), attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } });
  // "Fedora COPR · commit 1a2b3c4 · 2026-12-09"
  const build = [a.builtBy, a.commit && `commit ${a.commit}`, a.date].filter(Boolean).join(' · ');
  list.replaceChildren(
    ...row('Version', a.version),
    ...row('Build', build),
    ...row('Author', a.author),
    ...row('License', a.license),
    ...row('Website', link(a.homepage)),
    ...row('Report a problem', h('span', { class: 'about-report' }, [link(a.issues), diagnosticsButton()])),
  );
}

/**
 * Copies what a bug report needs (the build, the system, the languages found, the latest
 * warnings and errors) for pasting into an issue: nothing is sent anywhere.
 */
function diagnosticsButton(): HTMLElement {
  const btn = h('button', { class: 'btn btn-small', text: 'Copy diagnostics', attrs: { type: 'button' } });
  btn.addEventListener('click', () => {
    btn.disabled = true;
    void api
      .getDiagnostics()
      .then(
        (d) => copyText(d.text, 'Diagnostics'),
        (err: unknown) => copyText(`Milli couldn't gather diagnostics: ${api.errorMessage(err)}\n`, 'Diagnostics'),
      )
      .finally(() => {
        btn.disabled = false;
      });
  });
  return btn;
}
