// The screen that replaces the whole page when Milli is open in another tab of this
// browser (with "Use here"). Signing in is components/signIn.ts.
import { handOver, useHere } from '../state/oneEditor';
import { h } from '../util/dom';
import { logo } from '../util/logo';

/**
 * "Open in another tab or browser", with a "Use here" button. `note`: unsaved changes that
 * couldn't be moved there; "Try again" moves them.
 */
export function showOpenElsewhere(note = ''): void {
  const again = note
    ? h('button', {
        class: 'btn btn-primary',
        text: 'Try again',
        attrs: { type: 'button' },
        on: {
          click: () => {
            if (again) again.disabled = true;
            void handOver().then(showOpenElsewhere);
          },
        },
      })
    : null;
  const button = h('button', {
    class: again ? 'btn' : 'btn btn-primary',
    text: 'Use here',
    attrs: { type: 'button' },
    on: { click: useHere },
  });
  document.body.replaceChildren(
    h('div', { class: 'page-screen' }, [
      h('div', { class: 'page-screen-card open-elsewhere' }, [
        logo('hero'),
        h('p', { text: 'Milli is open in another tab or browser.' }),
        note ? h('p', { class: 'open-elsewhere-note', text: note }) : null,
        h('div', { class: 'open-elsewhere-actions' }, [again, button]),
      ]),
    ]),
  );
  (again ?? button).focus();
}
