// What a panel that's a part of another is taken by, as it has no tab: Output's heading, and the
// verdict of a case's result. Dragged, it gets a place of its own (dock/drag.ts); a right-click
// offers the places.
import type { PanelKey } from '../dock/layout';
import { paneOf } from '../dock/moves';
import { store } from '../state/appState';
import { showMenu } from './menu';
import { tabMenu } from './tabMenu';

export function takesOut(el: HTMLElement, panel: PanelKey): void {
  el.dataset.drags = panel;
  el.addEventListener('contextmenu', (e) => {
    if (paneOf(store.get().dock, panel)) return; // it has a tab
    e.preventDefault();
    showMenu(tabMenu(panel), e.clientX, e.clientY);
  });
}
