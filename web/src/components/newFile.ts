// "+" after a pane's files: a box for the name of a new file in the open folder.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import { store } from '../state/appState';
import { focusFront } from '../state/dock';
import { createFile } from '../state/workspace';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { validateName } from '../util/paths';

export function newFileButton(): HTMLElement {
  const add = h('button', { class: 'icon-btn tab-add', title: 'New file', attrs: { type: 'button', 'aria-label': 'New file' } }, [
    icon('plus'),
  ]);
  const input = h('input', {
    class: 'tab-name-input',
    attrs: { type: 'text', placeholder: 'name.ext', spellcheck: 'false', 'aria-label': 'New file name' },
  });
  const box = h('div', { class: 'tab-input-wrap' }, [input]);
  box.hidden = true;
  let busy = false;

  const fail = (message: string | null): void => {
    input.classList.toggle('invalid', message !== null);
    input.title = message ?? '';
    box.dataset.error = message ?? '';
  };
  const open = (on: boolean): void => {
    box.hidden = !on;
    add.hidden = on;
    fail(null);
  };
  async function create(): Promise<void> {
    if (busy) return;
    const name = input.value.trim();
    if (name === '') {
      open(false);
      return;
    }
    const invalid = validateName(name);
    if (invalid) {
      fail(invalid);
      return;
    }
    busy = true;
    try {
      await createFile('', name);
      open(false);
    } catch (err) {
      fail(api.isApiError(err, ErrorCode.Exists) ? `"${name}" already exists.` : `Couldn't create file: ${api.errorMessage(err)}`);
      input.focus();
    } finally {
      busy = false;
    }
  }

  add.addEventListener('click', () => {
    if (!store.get().workspace) return;
    input.value = '';
    open(true);
    input.focus(); // (the pane it's in is then the one the file opens in)
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void create();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      open(false);
      focusFront();
    }
  });
  input.addEventListener('input', () => fail(null));
  input.addEventListener('blur', () => {
    if (!busy) open(false); // clicking away cancels it
  });
  return h('div', { class: 'tab-new' }, [box, add]);
}
