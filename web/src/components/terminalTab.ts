// A terminal's tab: its name (the one given to it, or what runs in it) and a close button.
// A double-click renames it in place, as its menu does.
import type { TerminalKey } from '../dock/layout';
import { focusFront, showTab } from '../state/dock';
import { closeTerminal, MAX_NAME, renameTerminal, terminalOf } from '../state/terminal';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import type { Kept } from '../util/keyed';
import { onPress } from '../util/press';
import { showMenu } from './menu';
import { editName } from './nameBox';
import { tabMenu } from './tabMenu';

/** What a terminal is called. */
export function terminalName(tab: TerminalKey): string {
  const t = terminalOf(tab);
  return t?.name || t?.title || 'Terminal';
}

export function createTerminalTab(tab: TerminalKey): Kept<{ front: boolean }> {
  const name = h('span', { class: 'panel-name' });
  const close = h('button', { class: 'tab-close', title: 'Close', attrs: { type: 'button', 'aria-label': 'Close this terminal' } }, [
    icon('closeSmall', 11),
  ]);
  const el = h('div', { class: 'panel-tab terminal-tab', dataset: { tab }, attrs: { role: 'tab' } }, [icon('terminal'), name, close]);
  close.addEventListener('click', () => closeTerminal(tab));
  for (const type of ['pointerdown', 'click'] as const) close.addEventListener(type, (e) => e.stopPropagation());
  close.addEventListener('mousedown', (e) => e.preventDefault()); // the keyboard stays where it is
  const rename = (): void => {
    if (!name.isConnected) return; // being renamed already
    editName(name, {
      value: terminalName(tab),
      label: 'Terminal name',
      maxLength: MAX_NAME,
      saveOnLeave: true,
      save: (to) => void renameTerminal(tab, to),
      done: (left) => !left && focusFront(),
    });
  };
  onPress(el, () => showTab(tab));
  el.addEventListener('dblclick', rename);
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) closeTerminal(tab);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(tabMenu(tab, rename), e.clientX, e.clientY);
  });
  let title = '';
  return {
    el,
    update({ front }) {
      name.textContent = terminalName(tab);
      const cwd = terminalOf(tab)?.cwd ?? '';
      if (cwd !== title) el.title = title = cwd; // (it's blank while its hint shows)
      el.classList.toggle('front', front);
      el.setAttribute('aria-selected', String(front));
      el.tabIndex = front ? 0 : -1;
    },
  };
}
