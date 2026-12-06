// Shows Zen mode (state/zen.ts): page classes the CSS uses to hide Files, the run panel and
// the status bar. A run while in Zen brings the run panel back until Zen is left or entered
// again.
import { store } from '../state/appState';
import { onZen } from '../state/zen';

export function mountZen(): void {
  onZen((on) => {
    document.body.classList.toggle('zen', on);
    document.body.classList.remove('zen-run');
  });
  store.select(
    (s) => s.runs[s.activePath ?? '']?.running ?? false,
    (running) => {
      if (running && document.body.classList.contains('zen')) document.body.classList.add('zen-run');
    },
  );
}
