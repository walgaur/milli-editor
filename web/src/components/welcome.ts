// Startup question, shown in the editor area when milli has no folder to reopen: where
// should files be saved? Not blocking: the explorer works, and creating a file means
// "use temporary files".
import type { Workspace } from '../api/types';
import { showToast, store } from '../state/appState';
import { openFolder, shortPath, useTemporaryFiles } from '../state/workspace';
import { h } from '../util/dom';
import { logo } from '../util/logo';
import { folderIcon, icon } from '../util/icons';
import { absBasename } from '../util/paths';

export function renderWelcome(el: HTMLElement, ws: Workspace): void {
  const missing = ws.missing
    ? h('div', { class: 'welcome-missing', attrs: { role: 'status' } }, [
        icon('warning', 14),
        h('span', {}, [
          "Couldn't find ",
          h('code', { text: shortPath(ws.missing, ws), title: ws.missing }),
          ', the folder you used last time. It may have been moved, renamed or deleted.',
        ]),
      ])
    : null;

  const choices = h('div', { class: 'welcome-choices' }, [
    h('button', { class: 'welcome-choice primary', on: { click: () => store.set({ modal: 'openFolder' }) } }, [
      icon('openFolder', 20),
      h('span', { class: 'welcome-choice-text' }, [
        h('strong', { text: 'Choose a folder' }),
        h('small', { text: 'Your files are saved there and kept. Any folder works, a git repository too.' }),
      ]),
    ]),
    h('button', { class: 'welcome-choice', on: { click: () => void continueTemporary() } }, [
      icon('file', 20),
      h('span', { class: 'welcome-choice-text' }, [
        h('strong', { text: 'Continue without a folder' }),
        h('small', { text: 'Files are temporary: they survive page reloads, but are deleted when milli stops.' }),
      ]),
    ]),
  ]);

  const recent =
    ws.recent.length > 0
      ? h('div', { class: 'welcome-recent' }, [
          h('div', { class: 'welcome-recent-title', text: 'Recent folders' }),
          ...ws.recent.map((folder) =>
            h('button', { class: 'welcome-recent-item', title: folder, on: { click: () => void open(folder) } }, [
              folderIcon(),
              h('span', { class: 'welcome-recent-name', text: absBasename(folder, ws.sep) }),
              h('span', { class: 'welcome-recent-path', text: shortPath(folder, ws) }),
            ]),
          ),
        ])
      : null;

  el.append(
    h('div', { class: 'welcome' }, [
      logo('hero'),
      h('h2', { class: 'welcome-title', text: 'Where should Milli editor save your files?' }),
      missing,
      choices,
      recent,
    ]),
  );
}

async function continueTemporary(): Promise<void> {
  try {
    await useTemporaryFiles();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}

async function open(folder: string): Promise<void> {
  try {
    await openFolder(folder);
  } catch (err) {
    showToast(`Couldn't open the folder: ${err instanceof Error ? err.message : String(err)}`);
  }
}
