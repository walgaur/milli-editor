// Tells screen readers how a run ended, in a few words. (The output itself isn't read out: it
// can be endless, and it's there to go through.)
import { type RunState, store } from '../state/appState';
import { outputOf } from '../state/runOutput';
import { fileCases } from '../state/testcases';
import { h } from '../util/dom';
import { basename } from '../util/paths';
import { verdictOf } from './caseVerdicts';
import { runStatus, statusLabel } from './runView';

export function mountRunAnnouncer(parent: HTMLElement): void {
  // One element that stays: what appears with its text already in it often isn't read.
  const el = h('div', { class: 'visually-hidden run-announcer', attrs: { role: 'status' } });
  parent.append(el);
  let before = store.get().runs;
  store.select(
    (s) => s.runs,
    (runs) => {
      const old = before;
      before = runs;
      for (const [path, run] of Object.entries(runs)) {
        const was = old[path];
        if (run === was) continue;
        if (run.running)
          el.textContent = ''; // so that the same words are read again
        // (After this round: the cases' results are put in just after the run's end.)
        else if (was?.running || run.needsLanguage) setTimeout(() => (el.textContent = ending(path, run)));
      }
    },
  );
}

/** "Success", "2 of 3 passed", and the file's name when it isn't the open one. */
function ending(path: string, run: RunState): string {
  const own = runStatus((run.fills.input && outputOf(path, 'input').last) || run).text;
  const cases = run.fills.cases && !run.needsLanguage ? casesEnding(path) : '';
  // Input and the cases in one run: how each did (once, when neither got to run).
  const text = cases && cases !== own && run.fills.input ? `${own}, ${cases}` : cases || own;
  return path === store.get().activePath ? text : `${basename(path)}: ${text}`;
}

function casesEnding(path: string): string {
  const cases = fileCases(path);
  if (!cases) return '';
  if (cases.compile?.failure) return statusLabel(cases.compile.failure.status).label;
  const verdicts = cases.cases.map((c) => verdictOf(cases.outcomes.get(c.id)));
  if (verdicts.length === 1) return verdicts[0].label;
  return `${verdicts.filter((v) => v.kind === 'pass').length} of ${verdicts.length} passed`;
}
