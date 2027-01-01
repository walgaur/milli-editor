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

  // ---- renaming in place: the name becomes a box (Enter renames, Esc or clicking away doesn't)

  function startRename(): void {
    showTab(tab);
    const box = h('input', {
      class: 'tab-name-input tab-rename-input',
      attrs: { type: 'text', spellcheck: 'false', 'aria-label': 'New name' },
    });
    box.value = basename(path);
    let busy = false;
    let ended = false;
    /** Back to the name; the keyboard goes to the file, unless it went elsewhere already. */
    const end = (left = false): void => {
      if (ended) return;
      ended = true; // (taking the box away is a blur too)
      box.replaceWith(name);
      if (!left) focusFront();
    };
    const fail = (message: string): void => {
      box.classList.add('invalid');
      box.title = message;
      showToast(message);
    };
    const rename = async (): Promise<void> => {
      if (busy) return;
      const to = box.value.trim();
      if (to === '' || to === basename(path)) {
        end();
        return;
      }
      const invalid = validateName(to);
      if (invalid) {
        fail(invalid);
        return;
      }
      busy = true;
      try {
        await renameEntry(path, to);
        end();
      } catch (err) {
        fail(api.isApiError(err, ErrorCode.Exists) ? `"${to}" already exists here.` : `Couldn't rename: ${api.errorMessage(err)}`);
        box.focus();
      } finally {
        busy = false;
      }
    };
    box.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing a name runs no shortcuts
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      if (e.key === 'Enter') void rename();
      else end();
    });
    box.addEventListener('input', () => {
      box.classList.remove('invalid');
      box.title = '';
    });
    // Its clicks are its own, and its menu too (paste).
    for (const type of ['pointerdown', 'mousedown', 'click', 'contextmenu'] as const)
      box.addEventListener(type, (e) => e.stopPropagation());
    box.addEventListener('blur', () => {
      if (!busy) end(true);
    });
    name.replaceWith(box);
    box.focus();
    // The name without its extension is selected, as in Files.
    const dot = box.value.lastIndexOf('.');
    box.setSelectionRange(0, dot > 0 ? dot : box.value.length);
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
