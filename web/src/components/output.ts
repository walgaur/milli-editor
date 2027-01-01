// Output: what the program printed, given the whole of Input up front. It's the lower part of
// Input until it gets a place of its own.
import { h } from '../util/dom';
import { foldButton, syncFold } from './foldButton';
import type { PartView } from './part';
import { copyOutputButton, createRunView } from './runView';

export function createOutput(): PartView {
  const run = createRunView('input');
  const fold = foldButton('Output', 'outputCollapsed');
  const el = h('section', { class: 'io-section output-section' }, [
    h('div', { class: 'io-header' }, [fold, run.status, run.meta, copyOutputButton(run.outputText)]),
    run.body,
  ]);
  syncFold(el, fold, 'outputCollapsed');
  return { el, focus: run.focus };
}
