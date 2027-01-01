// The dot on Tests' tab: how the current file's cases did on their last run (red: one failed).
import { activeFile, store } from '../state/appState';
import { fileCases, onCasesChange } from '../state/testcases';
import { h } from '../util/dom';
import { summaryTone } from './caseVerdicts';

let dot: HTMLElement | null = null;

/** There's one, as there's one tab: it's put where the tab is. */
export function testsDot(): HTMLElement {
  if (dot) return dot;
  const el = h('span', { class: 'panel-dot', attrs: { 'aria-hidden': 'true' } });
  dot = el;
  const update = (): void => {
    const file = activeFile();
    const cases = file?.status === 'ready' ? fileCases(file.path) : undefined;
    const tone = cases?.status === 'ready' ? summaryTone(cases) : '';
    el.className = `panel-dot ${tone}`;
    el.hidden = tone === '';
  };
  onCasesChange((c) => {
    if (c.kind === 'cases') update();
  });
  store.select((s) => s.activePath, update);
  return el;
}
