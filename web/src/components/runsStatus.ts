// Status bar: the programs running on this milli server, from every browser tab ("▶ 3
// running"). Click for the list: file, where it is, which tab started it, how long it has
// been running, its CPU and memory, and a Stop button.
import * as api from '../api/client';
import { MAX_RUNS_PER_TAB, type RunInfo } from '../api/types';
import { getTab, runOf, showToast, store } from '../state/appState';
import { stopRun } from '../state/run';
import { elapsedMs, onRuns, type RunsState } from '../state/runsFeed';
import { activateTab } from '../state/tabs';
import { h } from '../util/dom';
import { formatBytes } from '../util/format';
import { icon } from '../util/icons';
import { basename, dirname, displayPath } from '../util/paths';
import { level, meter } from './systemStatus';

/** "0:42", "12:05", "1:02:03". */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh > 0 ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

function mine(run: RunInfo): boolean {
  return run.client === api.CLIENT_ID;
}

/** Where the file is: "~/dsa/graphs", "Temporary files". */
function location(run: RunInfo): string {
  const ws = store.get().workspace;
  const folder = ws?.temporary && ws.root === run.folder ? 'Temporary files' : ws ? displayPath(run.folder, ws.home, ws.sep) : run.folder;
  const dir = dirname(run.path);
  return dir ? `${folder}/${dir}` : folder;
}

function phaseText(run: RunInfo): string {
  if (run.phase === 'compiling') return 'Compiling';
  const what = run.cases > 0 ? `Test cases (${run.cases})` : run.interactive ? 'Console' : 'Running';
  return run.phase === 'running' ? what : 'Starting';
}

export function runsStatus(): HTMLElement {
  const label = h('span', { class: 'runs-label' });
  const time = h('span', { class: 'runs-time' });
  const button = h(
    'button',
    {
      class: 'status-item status-runs',
      attrs: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      on: { click: () => togglePanel() },
    },
    [h('span', { class: 'runs-icon' }, [icon('play', 9)]), label, time],
  );
  button.hidden = true;

  let last: RunsState = { runs: [], clockOffset: 0 };
  let panel: HTMLElement | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;

  function togglePanel(): void {
    if (panel) closePanel();
    else openPanel();
  }

  function openPanel(): void {
    panel = h('div', { class: 'sys-panel runs-panel', attrs: { role: 'dialog', 'aria-label': 'Running programs' } });
    document.body.append(panel);
    button.setAttribute('aria-expanded', 'true');
    renderPanel();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }

  function closePanel(): void {
    panel?.remove();
    panel = null;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  }

  function onOutside(e: PointerEvent): void {
    if (panel && !panel.contains(e.target as Node) && !button.contains(e.target as Node)) closePanel();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePanel();
      button.focus();
    }
  }

  function placePanel(): void {
    if (!panel) return;
    const r = button.getBoundingClientRect();
    panel.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    panel.style.bottom = `${window.innerHeight - r.top + 6}px`;
  }

  async function stop(run: RunInfo): Promise<void> {
    if (mine(run) && run.path && runOf(run.path).running) {
      stopRun(run.path);
      return;
    }
    try {
      await api.stopRunById(run.id);
    } catch (err) {
      if (!api.isApiError(err, 'run_not_found')) showToast(`Couldn't stop ${run.file}: ${api.errorMessage(err)}`);
    }
  }

  function renderPanel(): void {
    if (!panel) return;
    const runs = last.runs;
    const here = runs.filter(mine).length;
    panel.replaceChildren(
      h('div', { class: 'sys-panel-head' }, [
        h('strong', { text: 'Running programs' }),
        h('span', { class: 'sys-panel-sub', text: `${here} of ${MAX_RUNS_PER_TAB} in this tab · ${runs.length} in all tabs` }),
      ]),
    );
    if (runs.length === 0) {
      panel.append(h('div', { class: 'sys-panel-empty', text: 'Nothing is running.' }));
    }
    for (const run of runs) {
      const own = mine(run);
      const open = own && run.path !== '' && getTab(run.path) !== undefined;
      const usage =
        run.phase === 'running' || run.memoryBytes > 0
          ? `CPU ${Math.round(run.cpuPercent)}% · ${formatBytes(run.memoryBytes)}${run.memoryLimitBytes > 0 ? ` / ${formatBytes(run.memoryLimitBytes)}` : ''}`
          : '';
      const pct = run.memoryLimitBytes > 0 ? (run.memoryBytes / run.memoryLimitBytes) * 100 : 0;
      const name = h(open ? 'button' : 'span', {
        class: `runs-file${open ? ' link' : ''}`,
        text: run.file || basename(run.path),
        title: open ? `Show ${run.path}` : run.path || run.file,
        on: open
          ? {
              click: () => {
                closePanel();
                activateTab(run.path);
              },
            }
          : {},
      });
      panel.append(
        h('div', { class: 'runs-row', dataset: { level: level(pct) } }, [
          h('div', { class: 'runs-row-main' }, [
            h('span', { class: 'runs-spinner', attrs: { 'aria-hidden': 'true' } }),
            name,
            h('span', { class: `runs-badge${own ? ' own' : ''}`, text: own ? 'this tab' : 'another tab' }),
            h('span', { class: 'runs-elapsed', dataset: { started: String(run.startedAt) }, text: formatDuration(elapsedMs(run, last)) }),
            h('button', {
              class: 'btn btn-small runs-stop',
              attrs: { type: 'button', 'aria-label': `Stop ${run.file}` },
              text: 'Stop',
              on: { click: () => void stop(run) },
            }),
          ]),
          h('div', { class: 'runs-row-detail' }, [
            h('span', { class: 'runs-where', text: location(run), title: run.folder }),
            h('span', { class: 'runs-phase', text: phaseText(run) }),
            usage ? h('span', { class: 'runs-usage', text: usage }) : null,
            run.memoryLimitBytes > 0 && run.phase === 'running' ? meter(pct) : null,
          ]),
        ]),
      );
    }
    placePanel();
  }

  function renderButton(): void {
    const runs = last.runs;
    button.hidden = runs.length === 0;
    if (runs.length === 0) return;
    const here = runs.filter(mine).length;
    if (runs.length === 1) {
      label.textContent = runs[0].file;
      time.textContent = formatDuration(elapsedMs(runs[0], last));
      time.hidden = false;
    } else {
      label.textContent = `${runs.length} running`;
      time.hidden = true;
    }
    button.title =
      runs.map((r) => `${r.file} · ${formatDuration(elapsedMs(r, last))}${mine(r) ? '' : ' (another tab)'}`).join('\n') +
      `\n${here} of ${MAX_RUNS_PER_TAB} in this tab · click for details`;
  }

  /** Run times tick every second while something runs. */
  function tick(): void {
    renderButton();
    if (panel) {
      for (const el of panel.querySelectorAll<HTMLElement>('.runs-elapsed')) {
        el.textContent = formatDuration(Math.max(0, Date.now() + last.clockOffset - Number(el.dataset.started)));
      }
    }
  }

  onRuns((s) => {
    last = { runs: [...s.runs], clockOffset: s.clockOffset };
    renderButton();
    renderPanel();
    if (s.runs.length > 0 && ticker === undefined) ticker = setInterval(tick, 1000);
    if (s.runs.length === 0 && ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
    }
  });
  window.addEventListener('resize', () => placePanel());

  return button;
}
