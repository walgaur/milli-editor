// Line editing (move, copy, delete) for plain textareas such as STDIN and test cases, so the
// editor's line shortcuts work there too.

export type LineActionId = 'moveLineUp' | 'moveLineDown' | 'copyLineUp' | 'copyLineDown' | 'deleteLine';

const LINE_ACTIONS = new Set<string>(['moveLineUp', 'moveLineDown', 'copyLineUp', 'copyLineDown', 'deleteLine']);

export function isLineAction(id: string): id is LineActionId {
  return LINE_ACTIONS.has(id);
}

export interface LineEdit {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Applies a line action to text with a selection, like VS Code: it works on every line the
 * selection touches (a selection ending at the very start of a line leaves that line out).
 * Returns null when nothing changes (moving the first line up, for example).
 */
export function lineEdit(value: string, start: number, end: number, id: LineActionId): LineEdit | null {
  const lines = value.split('\n');
  const lineAt = (offset: number) => value.slice(0, offset).split('\n').length - 1;
  const lineStart = (i: number) => lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);

  const first = lineAt(start);
  let last = lineAt(end);
  if (end > start && last > first && end === lineStart(last)) last--;
  const block = lines.slice(first, last + 1);
  const blockLen = block.join('\n').length + 1; // with its newline

  switch (id) {
    case 'moveLineUp': {
      if (first === 0) return null;
      const above = lines[first - 1];
      lines.splice(first - 1, block.length + 1, ...block, above);
      return { value: lines.join('\n'), selectionStart: start - above.length - 1, selectionEnd: end - above.length - 1 };
    }
    case 'moveLineDown': {
      if (last === lines.length - 1) return null;
      const below = lines[last + 1];
      lines.splice(first, block.length + 1, below, ...block);
      return { value: lines.join('\n'), selectionStart: start + below.length + 1, selectionEnd: end + below.length + 1 };
    }
    case 'copyLineUp':
    case 'copyLineDown': {
      lines.splice(last + 1, 0, ...block);
      // Up: the selection stays on the upper copy; down: it moves to the lower one.
      const shift = id === 'copyLineDown' ? blockLen : 0;
      return { value: lines.join('\n'), selectionStart: start + shift, selectionEnd: end + shift };
    }
    case 'deleteLine': {
      const column = start - lineStart(first);
      lines.splice(first, block.length);
      if (lines.length === 0) lines.push('');
      const line = Math.min(first, lines.length - 1);
      const caret = lineStart(line) + Math.min(column, lines[line].length);
      return { value: lines.join('\n'), selectionStart: caret, selectionEnd: caret };
    }
  }
}

/**
 * Runs a line action in a textarea. The change goes in as a native text edit, so Ctrl+Z undoes
 * it and the usual input event fires (the box saves as if typed).
 */
export function textareaLineAction(ta: HTMLTextAreaElement, id: LineActionId): void {
  const before = ta.value;
  const edit = lineEdit(before, ta.selectionStart, ta.selectionEnd, id);
  if (!edit) return;
  // Replace only the part that changed: the common start and end stay untouched.
  let from = 0;
  while (from < before.length && from < edit.value.length && before[from] === edit.value[from]) from++;
  let tail = 0;
  while (
    tail < before.length - from &&
    tail < edit.value.length - from &&
    before[before.length - 1 - tail] === edit.value[edit.value.length - 1 - tail]
  ) {
    tail++;
  }
  ta.focus();
  ta.setSelectionRange(from, before.length - tail);
  const inserted = edit.value.slice(from, edit.value.length - tail);
  // execCommand keeps the undo history; it's deprecated but the only way to do that.
  const ok = inserted === '' ? document.execCommand('delete') : document.execCommand('insertText', false, inserted);
  if (!ok || ta.value !== edit.value) {
    ta.value = edit.value;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}
