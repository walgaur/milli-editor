// Files on a phone: a drawer over the left edge, opened for a moment from the top bar. On a wider
// window Files is a panel in the dock like the others.
import { onFilesDrawer, setFilesDrawer } from '../state/layout';
import { h } from '../util/dom';
import { panelPart } from './panels';
import { adopt } from './part';

export function mountFilesDrawer(parent: HTMLElement): void {
  const head = h('div', { class: 'pane-row alone' }, [
    h('span', { class: 'panel-tab front', text: 'Files' }),
    h('span', { class: 'pane-gap' }),
  ]);
  const body = h('div', { class: 'pane-body' });
  const drawer = h('aside', { class: 'files-drawer card', attrs: { 'aria-label': 'Files' } }, [head, body]);
  drawer.hidden = true;
  parent.append(drawer);

  // A tap outside the drawer (or its button) closes it.
  const closeOutside = (e: PointerEvent): void => {
    const t = e.target as Element | null;
    if (t?.closest('.files-drawer, .top-btn[aria-label="Files"], .context-menu')) return;
    setFilesDrawer(false);
  };
  onFilesDrawer((open) => {
    document.removeEventListener('pointerdown', closeOutside, true);
    drawer.hidden = !open;
    if (!open) return;
    document.addEventListener('pointerdown', closeOutside, true);
    const files = panelPart('files');
    adopt(body, files.el);
    files.el.hidden = false;
    if (files.buttons) head.append(files.buttons);
  });
}
