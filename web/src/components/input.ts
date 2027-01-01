// Input: everything the program will read, given up front, with Output below it. Each file has
// its own text (state/stdin.ts).
import { MAX_TEST_BYTES } from '../api/types';
import { store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { onStdinTaken, setStdin, stdinOf } from '../state/stdin';
import { h } from '../util/dom';
import { clamp, makeResizable } from '../util/resize';
import { kilobytes, overTestLimit } from '../util/size';
import { foldButton, syncFold } from './foldButton';
import type { PartView } from './part';

const MIN_STDIN_HEIGHT = 60;
const MIN_OUTPUT_HEIGHT = 100;

export function createInput(output: PartView): PartView {
  const box = h('textarea', {
    class: 'stdin-input',
    attrs: { placeholder: 'Input for the program (optional)', spellcheck: 'false', 'aria-label': 'Standard input' },
  });
  const fold = foldButton('Input', 'stdinCollapsed');
  // Over the size limit: the box turns red and its size shows (it isn't kept or run until shorter).
  const size = h('span', { class: 'over-limit-size', attrs: { role: 'status' } });
  const stdin = h('section', { class: 'io-section stdin-section' }, [h('div', { class: 'io-header' }, [fold, size]), box]);
  const divider = h('div', { class: 'resize-handle resize-y', attrs: { 'aria-hidden': 'true' } });
  const el = h('div', { class: 'io-view' }, [stdin, divider, output.el]);

  const markSize = (): void => {
    const over = overTestLimit(box.value);
    box.classList.toggle('over-limit', over);
    size.textContent = over ? `${kilobytes(new TextEncoder().encode(box.value).length)} / ${kilobytes(MAX_TEST_BYTES)}` : '';
  };
  box.addEventListener('input', () => {
    const path = store.get().activePath;
    if (path !== null) setStdin(path, box.value);
    markSize();
  });
  const show = (path: string | null): void => {
    box.value = stdinOf(path);
    box.disabled = path === null;
    markSize();
  };
  store.select((s) => s.activePath, show);
  onStdinTaken(() => show(store.get().activePath));

  // The height it was dragged to, and the divider, only while both parts are open.
  syncFold(stdin, fold, 'stdinCollapsed');
  store.select(
    (s) => (s.layout.stdinCollapsed || s.layout.outputCollapsed ? 0 : s.layout.stdinHeight),
    (height) => {
      divider.hidden = height === 0;
      if (height > 0) stdin.style.setProperty('--stdin-h', `${height}px`);
      else stdin.style.removeProperty('--stdin-h');
    },
  );
  let from = 0;
  makeResizable(divider, {
    axis: 'y',
    onStart: () => (from = store.get().layout.stdinHeight),
    onDrag: (delta) => {
      const max = Math.max(MIN_STDIN_HEIGHT, el.clientHeight - MIN_OUTPUT_HEIGHT);
      resizeLayout({ stdinHeight: clamp(from + delta, MIN_STDIN_HEIGHT, max) });
    },
  });

  return { el, focus: () => box.focus({ preventScroll: true }), shown: (visible) => output.shown?.(visible) };
}
