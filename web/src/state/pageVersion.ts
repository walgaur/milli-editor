// After an upgrade Milli restarts as the new version, but a page already open still runs
// the old one: its requests may no longer fit the server, and the parts it loads when
// first needed (the board, an editor engine) are gone from it. A page knows which build it
// is by index.html's ETag (a hash of index.html, which names every bundle file): when the
// server serves another one, this page is out of date. It then saves what's waiting and
// reloads itself (a reload brings everything back), unless an edit isn't saved yet: then
// it offers the reload. A part that can't be loaded while the same build is served (Milli was
// stopped, the connection dropped) only says so, and loads once Milli answers again.
import * as api from '../api/client';
import { showToast } from './appState';
import { flushPending, wouldLoseWork } from './flush';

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
  // A part this page needs couldn't be loaded: gone with an update, maybe. Who needed it says the rest.
  window.addEventListener('vite:preloadError', () => void reloadIfUpdated());
  // Back to the page (a laptop woken, another tab left): Milli may have been updated meanwhile.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void catchUpIfUpdated();
  });
  const [page, about] = await Promise.all([servedPage(), api.getAbout().catch(() => null)]);
  loadedPage = page;
  loadedVersion = about?.version ?? '';
}

/** Milli came back after its event stream dropped (or the page is shown again): catches up. */
export async function catchUpIfUpdated(): Promise<void> {
  if (await reloadIfUpdated()) return;
  const again = [...failedParts.values()];
  failedParts.clear();
  for (const load of again) load();
}

/** Parts that couldn't be loaded, by name, with what loads each again. */
const failedParts = new Map<string, () => void>();

/**
 * A part of the page couldn't be loaded: remembers to load it again (`load`) once Milli
 * answers, and returns why, for the person ('' = the page is about to be replaced anyway).
 */
export async function partFailed(name: string, err: unknown, load: () => void): Promise<string> {
  failedParts.set(name, load);
  const now = await servedPage();
  if (now === null) return `Couldn't load ${name}: Milli can't be reached. It loads once Milli is back.`;
  if (loadedPage !== null && now !== loadedPage) return '';
  return `Couldn't load ${name}: ${api.errorMessage(err)}`;
}

/** If the server serves another page than this one, replaces this one (or offers to): true. */
async function reloadIfUpdated(): Promise<boolean> {
  if (handled) return true;
  const now = await servedPage();
  if (now === null || loadedPage === null || now === loadedPage) return false;
  await outOfDate();
  return true;
}

async function outOfDate(): Promise<void> {
  if (handled) return;
  handled = true;
  await flushPending();
  if (!wouldLoseWork()) {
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
