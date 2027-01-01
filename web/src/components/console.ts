// The Console: what the program prints as it comes, and a line to type its input in while it runs.
import { h } from '../util/dom';
import type { PartView } from './part';
import { copyOutputButton, createRunView } from './runView';

export function createConsole(): PartView {
  const run = createRunView('console');
  const el = h('section', { class: 'io-section console-section' }, [
    h('div', { class: 'io-header' }, [run.status, run.meta, copyOutputButton(run.outputText)]),
    run.body,
  ]);
  return { el, focus: run.focus };
}
