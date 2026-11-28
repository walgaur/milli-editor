// Slim left bar: Explorer toggle at the top, Settings at the bottom.
import { store } from '../state/appState';
import { toggleExplorer } from '../state/layout';
import { h } from '../util/dom';
import { icon } from '../util/icons';

export function mountActivityBar(parent: HTMLElement): void {
  const explorerBtn = h('button', {
    class: 'activity-btn',
    title: 'Explorer',
    attrs: { 'aria-label': 'Toggle Explorer' },
    on: { click: toggleExplorer },
  });
  explorerBtn.append(icon('explorer', 20));

  const settingsBtn = h('button', {
    class: 'activity-btn',
    title: 'Settings',
    attrs: { 'aria-label': 'Settings' },
    on: { click: () => store.set({ modal: 'settings' }) },
  });
  settingsBtn.append(icon('settings', 20));

  parent.append(h('nav', { class: 'activitybar' }, [explorerBtn, h('div', { class: 'spacer' }), settingsBtn]));

  store.select(
    (s) => s.layout.explorerVisible,
    (visible) => {
      explorerBtn.classList.toggle('active', visible);
      explorerBtn.setAttribute('aria-pressed', String(visible));
    },
  );
  store.select(
    (s) => s.modal === 'settings',
    (open) => settingsBtn.classList.toggle('active', open),
  );
}
