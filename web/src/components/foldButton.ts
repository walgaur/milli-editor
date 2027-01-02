// The heading of one of Input's two parts (a chevron and its name), which folds it away.
import { store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { slideRest } from '../util/motion';

type Fold = 'stdinCollapsed' | 'outputCollapsed';

export function foldButton(title: string, key: Fold): HTMLButtonElement {
  return h(
    'button',
    {
      class: 'io-toggle',
      title: `Collapse or expand ${title}`,
      attrs: { type: 'button' },
      on: {
        click: (e) =>
          slideRest((e.currentTarget as Element).closest('.io-section')?.parentElement ?? null, () =>
            resizeLayout({ [key]: !store.get().layout[key] }),
          ),
      },
    },
    [h('span', { class: 'io-chevron' }, [icon('chevronDown', 11)]), h('span', { class: 'io-title', text: title })],
  );
}

/** Keeps a part folded, or not, as set. */
export function syncFold(el: HTMLElement, button: HTMLElement, key: Fold): void {
  store.select(
    (s) => s.layout[key],
    (folded) => {
      el.classList.toggle('folded', folded);
      button.setAttribute('aria-expanded', String(!folded));
    },
  );
}
