// A small promise-based modal dialog with custom buttons (confirmations, save prompts).
import { type SaveChoice, setPrompts } from '../state/prompts';
import { h, trapFocus } from '../util/dom';

export interface DialogButton<V extends string> {
  label: string;
  value: V;
  kind?: 'primary' | 'danger' | 'default';
}

export interface DialogOptions<V extends string> {
  title: string;
  message?: string;
  buttons: DialogButton<V>[];
  /** Value resolved on Escape or backdrop click. */
  cancelValue: V;
}

/** Shows a modal dialog and resolves with the chosen button's value. */
export function confirmDialog<V extends string>(opts: DialogOptions<V>): Promise<V> {
  return new Promise((resolve) => {
    const finish = (value: V): void => {
      document.removeEventListener('keydown', onKey, true);
      backdrop.classList.add('closing');
      setTimeout(() => backdrop.remove(), 120);
      releaseFocus();
      resolve(value);
    };

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(opts.cancelValue);
      }
    };

    const buttons = opts.buttons.map((b) =>
      h('button', {
        class: `btn ${b.kind === 'primary' ? 'btn-primary' : b.kind === 'danger' ? 'btn-danger' : ''}`,
        text: b.label,
        on: { click: () => finish(b.value) },
      }),
    );

    const dialog = h('div', { class: 'modal dialog', attrs: { role: 'alertdialog', 'aria-modal': 'true' } }, [
      h('h2', { class: 'dialog-title', text: opts.title }),
      opts.message ? h('p', { class: 'dialog-message', text: opts.message }) : null,
      h('div', { class: 'dialog-actions' }, buttons),
    ]);
    const backdrop = h('div', { class: 'modal-backdrop' }, [dialog]);
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) finish(opts.cancelValue);
    });

    document.addEventListener('keydown', onKey, true);
    document.body.append(backdrop);
    const releaseFocus = trapFocus(dialog);
    const primary = opts.buttons.findIndex((b) => b.kind === 'primary' || b.kind === 'danger');
    (buttons[primary === -1 ? 0 : primary] ?? buttons[0])?.focus();
  });
}

/** The standard "Save / Don't Save / Cancel" prompt for unsaved files. */
function confirmUnsaved(fileName: string): Promise<SaveChoice> {
  return confirmDialog<SaveChoice>({
    title: `Do you want to save the changes you made to ${fileName}?`,
    message: "Your changes will be lost if you don't save them.",
    buttons: [
      { label: 'Save', value: 'save', kind: 'primary' },
      { label: "Don't Save", value: 'discard' },
      { label: 'Cancel', value: 'cancel' },
    ],
    cancelValue: 'cancel',
  });
}

/** "Replace these files?" when moving temporary files into a folder that has some of them. */
async function confirmReplace(paths: string[]): Promise<boolean> {
  const shown = paths.slice(0, 8).join('\n');
  const more = paths.length > 8 ? `\n…and ${paths.length - 8} more` : '';
  const choice = await confirmDialog<'replace' | 'cancel'>({
    title: `Replace ${paths.length === 1 ? 'a file' : `${paths.length} files`} in this folder?`,
    message: `These already exist in the folder:\n${shown}${more}\n\nReplacing them overwrites them with your temporary files.`,
    buttons: [
      { label: 'Replace', value: 'replace', kind: 'danger' },
      { label: 'Cancel', value: 'cancel' },
    ],
    cancelValue: 'cancel',
  });
  return choice === 'replace';
}

/** Lets state ask its questions with these dialogs (once, as the page starts). */
export function installPrompts(): void {
  setPrompts({ saveChanges: confirmUnsaved, replaceFiles: confirmReplace });
}
