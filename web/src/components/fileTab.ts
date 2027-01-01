// A file's tab: its language, its name (a dot while it isn't saved), a close button, and the
// box that renames it in place. Its changes have one too, with ± in place of the language.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import type { TabKey } from '../dock/layout';
import { isTextTab } from '../dock/moves';
import { type CodeFile, runOf, showToast, store } from '../state/appState';
import { closeTabs, isUnsaved } from '../state/codeFiles';
import { focusFront, showTab } from '../state/dock';
import { effectiveLanguage } from '../state/languages';
import { nameAndFolder, renameEntry } from '../state/workspace';
import { h } from '../util/dom';
import { fileIcon, icon } from '../util/icons';
import type { Kept } from '../util/keyed';
import { marqueeName, marqueeOnHover } from '../util/marquee';
import { basename, dirname, validateName } from '../util/paths';
import { onPress } from '../util/press';
import { showMenu } from './menu';
import { editName } from './nameBox';
import { tabMenu } from './tabMenu';

export interface FileTab {
  file: CodeFile;
  /** It's in front in its pane. */
  front: boolean;
  /** It's the one Run runs. */
  current: boolean;
  /** Another open file has the same name: its folder shows. */
  showDir: boolean;
}

export function createFileTab(tab: TabKey): Kept<FileTab> {
  const text = isTextTab(tab);
  const close = h('button', { class: 'tab-close', title: 'Close', on: { click: () => void closeTabs([tab]) } });
  close.append(icon('closeSmall', 11));
  const name = marqueeName('', 'tab-name');
  const spinner = h('span', { class: 'tab-running', attrs: { 'aria-label': 'Running' } });
  const dir = h('span', { class: 'tab-dir' });
  let mark: HTMLElement = text ? fileIcon(undefined) : h('span', { class: 'file-icon' }, [icon('changes')]);
  let path = '';
  let language: string | undefined;
  let title = '';
  const el = h('div', { class: 'tab', dataset: { tab }, attrs: { role: 'tab' } }, [
    mark,
    spinner,
    name,
    dir,
    h('span', { class: 'tab-dot', attrs: { 'aria-hidden': 'true' } }),
    close,
  ]);
  onPress(el, () => showTab(tab));
  // (Its own press: not one on the tab too.)
  for (const type of ['pointerdown', 'click'] as const) close.addEventListener(type, (e) => e.stopPropagation());
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) void closeTabs([tab]);
  });
  marqueeOnHover(el, name);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showMenu(tabMenu(tab, text ? startRename : undefined), e.clientX, e.clientY);
  });

  /** Enter renames it, Esc or clicking away doesn't. */
  function startRename(): void {
    showTab(tab);
    const value = basename(path);
    const dot = value.lastIndexOf('.');
    editName(name, {
      value,
      label: 'New name',
      // The name without its extension is selected, as in Files.
      selected: dot > 0 ? dot : undefined,
      save: rename,
      done: (left) => !left && focusFront(),
    });
  }

  async function rename(to: string): Promise<string | undefined> {
    if (to === '') return undefined;
    let refused = validateName(to) ?? undefined;
    try {
      if (!refused) await renameEntry(path, to);
    } catch (err) {
      refused = api.isApiError(err, ErrorCode.Exists) ? `"${to}" already exists here.` : `Couldn't rename: ${api.errorMessage(err)}`;
    }
    if (refused) showToast(refused);
    return refused;
  }

  return {
    el,
    update({ file, front, current, showDir }) {
      if (file.path !== path) {
        path = file.path;
        (name.firstElementChild as HTMLElement).textContent = basename(path);
        dir.textContent = dirname(path);
        close.setAttribute('aria-label', `Close ${basename(path)}`);
      }
      const running = text && runOf(path).running;
      el.classList.toggle('front', front);
      el.classList.toggle('active', current);
      el.classList.toggle('unsaved', text && isUnsaved(file));
      el.classList.toggle('running', running);
      el.setAttribute('aria-selected', String(front));
      el.tabIndex = front ? 0 : -1;
      spinner.hidden = !running;
      dir.hidden = !showDir || !dir.textContent;
      const nowLanguage = effectiveLanguage(path)?.id;
      if (text && nowLanguage !== language) {
        language = nowLanguage;
        const next = fileIcon(language);
        mark.replaceWith(next);
        mark = next;
      }
      const nowTitle = text ? tooltip(path) + (running ? '\nRunning' : '') : `Changes of ${path} since the last commit`;
      if (nowTitle !== title) el.title = title = nowTitle; // (it's blank while its hint shows)
    },
  };
}

/** Where the file is saved; temporary files say they are deleted when milli stops. */
function tooltip(path: string): string {
  if (store.get().workspace?.temporary) return `${path}\nTemporary file: deleted when milli stops. Save to a folder to keep it.`;
  return nameAndFolder(path);
}
