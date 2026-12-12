// The screen that replaces the whole page when Milli is open in another tab of this
// browser (with "Use here"). Signing in is components/signIn.ts.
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
