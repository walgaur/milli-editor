// The terminal's tab row: one tab per terminal tab (its name, or what the shell calls it,
// and how many panes it has), with renaming in place (double-click, or the tab's menu).
import { closeTab, MAX_TAB_NAME, renameTab, sessionsOf, setActiveTab, terminalStore } from '../state/terminal';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { showMenu } from './menu';

export interface TerminalTabs {
  el: HTMLElement;
  /** Draws the tabs again (only if something shown changed). */
  render(): void;
  /** A tab's name is being typed (focus stays there). */
  renaming(): boolean;
}

export function createTerminalTabs(): TerminalTabs {
  const tabsEl = h('div', { class: 'terminal-tabs', attrs: { role: 'tablist', 'aria-label': 'Terminals' } });
  let tabsKey = '';
  /**
   * A terminal in the tab being renamed (its name is a text box until Enter, Escape or a click
   * away). Not the tab's place: a tab before it can close while the name is typed.
   */
  let renaming: string | null = null;

  /** Where the tab being renamed is now (-1: none, or it closed). */
  function renamingIndex(): number {
    const id = renaming;
    return id === null ? -1 : terminalStore.get().layout.tabs.findIndex((t) => sessionsOf(t).includes(id));
  }

  function startRename(index: number): void {
    renaming = terminalStore.get().layout.tabs[index]?.focused ?? null;
    tabsKey = '';
    renderTabs();
  }

  function renameBox(current: string): HTMLElement {
    const input = h('input', {
      class: 'terminal-tab-input',
      attrs: { type: 'text', value: current, maxlength: String(MAX_TAB_NAME), spellcheck: 'false', 'aria-label': 'Tab name' },
    });
    let done = false;
    /** Enter and Escape go back to the shell; a click elsewhere leaves focus where it went. */
    const finish = (save: boolean, backToShell: boolean): void => {
      if (done) return;
      done = true;
      const index = renamingIndex();
      renaming = null;
      tabsKey = '';
      if (save && index >= 0) renameTab(index, input.value);
      renderTabs();
      if (backToShell && index >= 0) setActiveTab(index);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing a name, not shortcuts
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true, true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false, true);
      }
    });
    input.addEventListener('blur', () => finish(true, false));
    for (const type of ['click', 'dblclick', 'pointerdown'] as const) input.addEventListener(type, (e) => e.stopPropagation());
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return input;
  }

  function renderTabs(): void {
    const { layout, info } = terminalStore.get();
    const renamingAt = renamingIndex();
    if (renamingAt < 0) renaming = null; // its tab closed
    const labels = layout.tabs.map((t) => {
      const n = sessionsOf(t).length;
      return `${t.name || info[t.focused]?.title || 'Terminal'}${n > 1 ? ` (${n})` : ''}`;
    });
    const key = `${layout.active}|${renamingAt}|${labels.join('|')}`;
    if (key === tabsKey) return;
    // A name being typed isn't swept away by the shell changing its title.
    if (renamingAt >= 0 && tabsEl.querySelector('.terminal-tab-input')) return;
    tabsKey = key;
    tabsEl.replaceChildren(
      ...layout.tabs.map((t, i) => {
        const active = i === layout.active;
        const close = h('span', {
          class: 'terminal-tab-close',
          title: 'Close',
          attrs: { role: 'button', 'aria-label': 'Close this tab' },
          on: {
            click: (e) => {
              e.stopPropagation();
              closeTab(i);
            },
          },
        });
        close.append(icon('closeSmall', 11));
        // While its name is typed the tab is a plain element: a text box can't sit in a button.
        const editing = i === renamingAt;
        return h(
          editing ? 'div' : 'button',
          {
            class: `terminal-tab${active ? ' active' : ''}${editing ? ' renaming' : ''}`,
            title: editing ? '' : (info[t.focused]?.cwd ?? ''),
            attrs: editing
              ? { role: 'tab', 'aria-selected': String(active) }
              : { type: 'button', role: 'tab', 'aria-selected': String(active) },
            on: {
              click: () => setActiveTab(i),
              dblclick: () => startRename(i),
              auxclick: (e) => {
                if (e.button === 1) closeTab(i);
              },
              contextmenu: (e) => {
                e.preventDefault();
                showMenu(
                  [
                    { label: 'Rename…', run: () => startRename(i) },
                    ...(t.name ? [{ label: 'Use the automatic name', run: () => renameTab(i, '') }] : []),
                    null,
                    { label: 'Close', run: () => closeTab(i), danger: true },
                  ],
                  e.clientX,
                  e.clientY,
                );
              },
            },
          },
          [
            icon('terminal', 13),
            editing ? renameBox(t.name || info[t.focused]?.title || '') : h('span', { class: 'terminal-tab-name', text: labels[i] }),
            close,
          ],
        );
      }),
    );
  }

  return { el: tabsEl, render: renderTabs, renaming: () => renaming !== null };
}
