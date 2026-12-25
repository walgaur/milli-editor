// After an upgrade Milli restarts as the new version, but a page already open still runs
// the old one: its requests may no longer fit the server, and the parts it loads when
// first needed (the board, an editor engine) are gone from it. A page knows which build it
// is by index.html's ETag (a hash of index.html, which names every bundle file): when the
// server serves another one, this page is out of date. It then saves what's waiting and
// reloads itself (a reload brings everything back), unless an edit isn't saved yet: then
// it offers the reload.
import * as api from '../api/client';
import { showToast } from './appState';
import { flushPending } from './flush';
import { hasUnsavedTabs } from './tabs';

/** index.html's ETag when this page was loaded, and the version then. */
let loadedPage: string | null = null;
let loadedVersion = '';
let handled = false;

/** The ETag of the page the server serves now (null when it can't be asked). */
async function servedPage(): Promise<string | null> {
  try {
    const r = await fetch('/', { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
    return r.ok ? r.headers.get('ETag') : null;
  } catch {
    return null;
  }
}

/** Remembers which build this page is (call once, as it starts). */
export async function rememberPage(): Promise<void> {
  window.addEventListener('vite:preloadError', (e) => {
    e.preventDefault(); // a part this page needs is gone: it's out of date
    void outOfDate();
  });
  // Back to the page (a laptop woken, another tab left): Milli may have been updated meanwhile.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void catchUpIfUpdated();
  });
  const [page, about] = await Promise.all([servedPage(), api.getAbout().catch(() => null)]);
  loadedPage = page;
  loadedVersion = about?.version ?? '';
}

/** Milli came back after its event stream dropped (or the page is shown again): if it serves another page now, catch up. */
export async function catchUpIfUpdated(): Promise<void> {
  if (handled || loadedPage === null) return;
  const now = await servedPage();
  if (now !== null && now !== loadedPage) await outOfDate();
}

async function outOfDate(): Promise<void> {
  if (handled) return;
  handled = true;
  if (!hasUnsavedTabs()) {
    await flushPending();
    location.reload();
    return;
  }
  const version = (await api.getAbout().catch(() => null))?.version ?? '';
  const to = version && version !== loadedVersion ? ` to ${version}` : '';
  showToast(`Milli was updated${to}. Save your changes, then reload the page to use the new version.`, 'info', {
    label: 'Reload',
    run: () => location.reload(),
  });
}
