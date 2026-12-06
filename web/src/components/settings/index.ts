// Settings: opening the window (at a section), and mounting it. The window itself: view.ts.
import { store } from '../../state/appState';
import { refreshLanguages } from '../../state/languages';
import { rememberedTab, type SettingsTab } from './tabs';
import { SettingsView } from './view';

export type { SettingsTab };

let requestedTab: SettingsTab | null = null;

/** Opens Settings, optionally at a given tab (a tab given while open: shown there). */
export function openSettings(tab?: SettingsTab): void {
  if (!tab && store.get().modal === 'settings') {
    // Already open (the shortcut again): close it, rather than rebuild it and lose the search.
    store.set({ modal: null });
    return;
  }
  requestedTab = tab ?? null;
  void refreshLanguages(); // a compiler may have been installed since the page loaded
  if (store.get().modal === 'settings') store.set({ modal: null });
  store.set({ modal: 'settings' });
}

export function mountSettingsModal(): void {
  let view: SettingsView | null = null;

  store.select(
    (s) => s.modal === 'settings',
    (open) => {
      if (open && !view) {
        view = new SettingsView(() => store.set({ modal: null }), requestedTab ?? rememberedTab());
        requestedTab = null;
      }
      if (!open && view) {
        view.destroy();
        view = null;
      }
    },
  );
  store.subscribe(() => view?.sync());
}

/** Builds the modal once and keeps its controls in sync without clobbering focused inputs. */
