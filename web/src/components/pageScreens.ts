// The two screens that replace the whole page: Milli is open somewhere else (with "Use
// here"), and the page was opened without its sign-in link.
import { useHere } from '../state/oneEditor';
import { h } from '../util/dom';
import { logo } from '../util/logo';

/** "Open in another tab or browser", with a "Use here" button (`note`: what happened here). */
export function showOpenElsewhere(note = ''): void {
  const button = h('button', {
    class: 'btn btn-primary',
    text: 'Use here',
    attrs: { type: 'button' },
    on: { click: useHere },
  });
  document.body.replaceChildren(
    h('div', { class: 'unauthorized' }, [
      h('div', { class: 'unauthorized-card open-elsewhere' }, [
        logo('hero'),
        h('p', { text: 'Milli is open in another tab or browser.' }),
        note ? h('p', { class: 'open-elsewhere-note', text: note }) : null,
        button,
      ]),
    ]),
  );
  button.focus();
}

/** The page was opened without the token: say how to open it. */
export function showUnauthorized(): void {
  document.body.replaceChildren(
    h('div', { class: 'unauthorized' }, [
      h('div', { class: 'unauthorized-card' }, [
        logo('hero'),
        h('p', {}, ['Open Milli using the link printed in your terminal (', h('code', { text: 'milli url' }), ').']),
      ]),
    ]),
  );
}
