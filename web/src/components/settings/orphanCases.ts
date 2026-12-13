// Settings → Running → "Test cases whose file is gone": a file renamed, moved or deleted
// outside Milli (in a terminal, with git) leaves its test cases behind, since Milli can't
// tell what happened. Each is listed with what to do: give them to a file, or delete them.
import * as api from '../../api/client';
import { ErrorCode, type OrphanFile } from '../../api/types';
import { reloadCases } from '../../state/testcases';
import { h } from '../../util/dom';
import { confirmDialog } from '../confirmDialog';
import { SETTINGS } from './catalog';

export function orphanCasesBlock(): HTMLElement {
  const def = SETTINGS.orphanCases;
  const list = h('div', { class: 'orphan-list' });
  const note = h('small', { text: def.hint });
  const block = h('div', { class: 'settings-block', dataset: { keywords: def.keywords } }, [
    h('div', { class: 'settings-label' }, [h('span', { text: def.label }), note]),
    list,
  ]);

  /** The open folder's files, for "Move to a file" (read once, when first needed). */
  let files: Promise<string[]> | null = null;
  const filesList = h('datalist', { attrs: { id: 'orphan-files' } });

  async function load(): Promise<void> {
    let orphans: OrphanFile[];
    try {
      orphans = (await api.getOrphanCases()).files;
    } catch (err) {
      list.replaceChildren(h('p', { class: 'orphan-empty', text: `Couldn't look: ${api.errorMessage(err)}` }));
      return;
    }
    if (orphans.length === 0) {
      list.replaceChildren(h('p', { class: 'orphan-empty', text: 'None: every file with test cases is where they expect it.' }));
      return;
    }
    list.replaceChildren(filesList, ...orphans.map(row));
  }

  function row(o: OrphanFile): HTMLElement {
    const what = o.unreadable ? `can't be read: ${o.unreadable}` : o.cases === 1 ? '1 test case' : `${o.cases} test cases`;
    const actions = h('div', { class: 'orphan-actions' });
    const el = h('div', { class: 'orphan-row' }, [
      h('div', { class: 'orphan-name' }, [h('span', { class: 'orphan-path', text: o.path }), h('small', { text: what })]),
      actions,
    ]);
    const button = (label: string, run: () => void, kind = ''): HTMLButtonElement =>
      h('button', { class: `btn btn-small ${kind}`.trim(), text: label, attrs: { type: 'button' }, on: { click: run } });

    const showActions = (): void => {
      const move = button('Move to a File…', askWhere);
      move.disabled = !!o.unreadable;
      actions.replaceChildren(
        move,
        button('Delete', () => void remove(), 'btn-danger'),
      );
    };

    const askWhere = (): void => {
      files ??= api.listFiles().then(
        (l) => l.files,
        () => [],
      );
      void files.then((fs) => filesList.replaceChildren(...fs.map((f) => h('option', { attrs: { value: f } }))));
      const input = h('input', {
        class: 'input orphan-target',
        attrs: {
          type: 'text',
          list: 'orphan-files',
          placeholder: 'File in this folder',
          'aria-label': `Move the test cases of ${o.path} to`,
          spellcheck: 'false',
        },
      });
      const error = h('small', { class: 'orphan-error', attrs: { role: 'alert' } });
      const go = button('Move', () => void moveTo(input.value.trim(), error), 'btn-primary');
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go.click();
      });
      actions.replaceChildren(input, go, button('Cancel', showActions), error);
      input.focus();
    };

    const moveTo = async (to: string, error: HTMLElement): Promise<void> => {
      if (!to) return;
      try {
        await api.attachTestCases(o.path, to);
      } catch (err) {
        error.textContent = api.isApiError(err, ErrorCode.NotFound) ? `There's no ${to} in this folder.` : api.errorMessage(err);
        return;
      }
      void reloadCases(to);
      await load();
    };

    const remove = async (): Promise<void> => {
      const choice = await confirmDialog<'delete' | 'cancel'>({
        title: `Delete the test cases of ${o.path}?`,
        message: o.unreadable
          ? 'Its test case file is deleted.'
          : `${what[0].toUpperCase()}${what.slice(1)} ${o.cases === 1 ? 'is' : 'are'} deleted.`,
        buttons: [
          { label: 'Delete', value: 'delete', kind: 'danger' },
          { label: 'Cancel', value: 'cancel' },
        ],
        cancelValue: 'cancel',
      });
      if (choice !== 'delete') return;
      try {
        await api.deleteTestCases(o.path);
      } catch (err) {
        actions.append(h('small', { class: 'orphan-error', text: api.errorMessage(err) }));
        return;
      }
      await load();
    };

    showActions();
    return el;
  }

  void load();
  return block;
}
