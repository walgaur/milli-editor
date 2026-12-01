// Status bar: live CPU and memory use of the machine milli runs on, the size of the open
// folder, plus the running program's CPU and memory (against the memory limit) while a run
// is going. Click for a
// panel with details. Settings → General → System usage turns it off.
import type { RunUsage, SystemStats } from '../api/types';
import { store } from '../state/appState';
import { updateSettings } from '../state/settings';
import { type SystemState, onSystem } from '../state/system';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { displayPath } from '../util/paths';
import { openSettings } from './settingsModal';

type Level = 'ok' | 'warn' | 'high';

function level(percent: number): Level {
  return percent >= 95 ? 'high' : percent >= 80 ? 'warn' : 'ok';
}

const SVG = 'http://www.w3.org/2000/svg';

/** A tiny line chart of 0–100 values. */
function sparkline(values: number[], width: number, height: number, slots: number): SVGSVGElement {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('class', 'sys-spark');
  el.setAttribute('width', String(width));
  el.setAttribute('height', String(height));
  el.setAttribute('viewBox', `0 0 ${width} ${height}`);
  el.setAttribute('aria-hidden', 'true');
  if (values.length > 0) {
    const step = width / Math.max(1, slots - 1);
    const x0 = width - (values.length - 1) * step;
    const pts = values.map((v, i) => `${(x0 + i * step).toFixed(1)},${(height - 1 - (Math.min(100, Math.max(0, v)) / 100) * (height - 2)).toFixed(1)}`);
    const area = document.createElementNS(SVG, 'polygon');
    area.setAttribute('points', `${x0.toFixed(1)},${height} ${pts.join(' ')} ${width},${height}`);
    area.setAttribute('class', 'sys-spark-area');
    const line = document.createElementNS(SVG, 'polyline');
    line.setAttribute('points', pts.join(' '));
    line.setAttribute('class', 'sys-spark-line');
    el.append(area, line);
  }
  return el;
}

function meter(percent: number, cls = ''): HTMLElement {
  const fill = h('span', { class: 'sys-meter-fill' });
  fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  return h('span', { class: `sys-meter ${cls}`, dataset: { level: level(percent) }, attrs: { 'aria-hidden': 'true' } }, [fill]);
}

export function formatBytes(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  if (kb >= 1) return kb >= 10 ? `${Math.round(kb)} KB` : `${kb.toFixed(1)} KB`;
  return `${bytes} B`;
}

/** "6.1/16 GB": both in the total's unit. */
function usedOfTotal(used: number, total: number): string {
  const gb = (n: number): string => {
    const v = n / 1024 ** 3;
    return v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '');
  };
  return `${gb(used)}/${gb(total)} GB`;
}

/** The folder's size; "≥" when it was too big to measure fully. */
function folderSize(f: NonNullable<SystemStats['folder']>): string {
  return `${f.partial ? '≥ ' : ''}${formatBytes(f.bytes)}`;
}

function folderPlace(path: string): string {
  const ws = store.get().workspace;
  if (ws?.temporary && ws.root === path) return 'Temporary files';
  return ws ? displayPath(path, ws.home, ws.sep) : path;
}

function runPercent(r: RunUsage): number {
  return r.memoryLimitBytes > 0 ? (r.memoryBytes / r.memoryLimitBytes) * 100 : 0;
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function systemStatus(): HTMLElement {
  const cpuValue = h('span', { class: 'sys-value' });
  const cpuSpark = h('span', { class: 'sys-spark-wrap' });
  const cpu = h('span', { class: 'sys-seg sys-cpu' }, [h('span', { class: 'sys-label', text: 'CPU' }), cpuValue, cpuSpark]);
  const memValue = h('span', { class: 'sys-value' });
  const memMeter = h('span', { class: 'sys-meter-wrap' });
  const mem = h('span', { class: 'sys-seg sys-mem' }, [h('span', { class: 'sys-label', text: 'MEM' }), memValue, memMeter]);
  const diskValue = h('span', { class: 'sys-value' });
  const disk = h('span', { class: 'sys-seg sys-disk' }, [h('span', { class: 'sys-label', text: 'DISK' }), diskValue]);
  const button = h(
    'button',
    {
      class: 'status-item status-system',
      attrs: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      on: { click: () => togglePanel() },
    },
    [cpu, mem, disk],
  );

  // While a program runs: its memory against the limit (and CPU in the title).
  const runValue = h('span', { class: 'sys-value' });
  const runMeter = h('span', { class: 'sys-meter-wrap' });
  const run = h(
    'button',
    {
      class: 'status-item status-run-usage',
      attrs: { type: 'button', 'aria-haspopup': 'dialog' },
      on: { click: () => togglePanel() },
    },
    [h('span', { class: 'sys-run-icon' }, [icon('play', 9)]), runValue, runMeter],
  );
  run.hidden = true;

  const el = h('div', { class: 'status-system-group' }, [run, button]);

  // --- Details panel ---
  let panel: HTMLElement | null = null;
  let last: SystemState | null = null;

  function togglePanel(): void {
    if (panel) closePanel();
    else openPanel();
  }

  function openPanel(): void {
    panel = h('div', { class: 'sys-panel', attrs: { role: 'dialog', 'aria-label': 'System usage' } });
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
    if (panel && !panel.contains(e.target as Node) && !el.contains(e.target as Node)) closePanel();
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
    const r = (run.hidden ? button : run).getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - button.getBoundingClientRect().right);
    panel.style.right = `${right}px`;
    panel.style.bottom = `${window.innerHeight - r.top + 6}px`;
  }

  function renderPanel(): void {
    if (!panel) return;
    const st = last?.latest;
    panel.replaceChildren();
    panel.append(
      h('div', { class: 'sys-panel-head' }, [
        h('strong', { text: 'System' }),
        h('span', { class: 'sys-panel-sub', text: 'the machine running milli' }),
      ]),
    );
    if (!st) {
      panel.append(h('div', { class: 'sys-panel-empty', text: last?.unavailable ? 'System usage is unavailable.' : 'Measuring…' }));
    } else {
      panel.append(...panelRows(st, last?.cpuHistory ?? []));
    }
    panel.append(
      h('div', { class: 'sys-panel-foot' }, [
        h('button', {
          class: 'link-btn',
          text: 'Settings…',
          attrs: { type: 'button' },
          on: {
            click: () => {
              closePanel();
              openSettings('general');
            },
          },
        }),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'link-btn',
          text: 'Hide from the status bar',
          title: 'Turn it back on in Settings → General',
          attrs: { type: 'button' },
          on: {
            click: () => {
              closePanel();
              updateSettings((d) => (d.editor.showSystemUsage = false));
            },
          },
        }),
      ]),
    );
    placePanel();
  }

  function panelRows(st: SystemStats, history: number[]): HTMLElement[] {
    const rows: HTMLElement[] = [];
    const row = (label: string, main: string, visual: Element, detail: string, lvl: Level): HTMLElement =>
      h('div', { class: 'sys-row', dataset: { level: lvl } }, [
        h('span', { class: 'sys-row-label', text: label }),
        h('span', { class: 'sys-row-main', text: main }),
        h('span', { class: 'sys-row-visual' }, [visual]),
        h('span', { class: 'sys-row-detail', text: detail }),
      ]);
    const load = st.cpu.load1 !== null ? ` · load ${st.cpu.load1.toFixed(2)}` : '';
    rows.push(row('CPU', `${Math.round(st.cpu.percent)}%`, sparkline(history, 120, 22, 30), `${st.cpu.cores} cores${load} · last minute`, level(st.cpu.percent)));
    rows.push(
      row(
        'Memory',
        `${formatBytes(st.memory.used)} of ${formatBytes(st.memory.total)} (${Math.round(st.memory.percent)}%)`,
        meter(st.memory.percent),
        `${formatBytes(st.memory.available)} available`,
        level(st.memory.percent),
      ),
    );
    if (st.folder) {
      const f = st.folder;
      const files = `${f.partial ? 'at least ' : ''}${f.files.toLocaleString()} file${f.files === 1 ? '' : 's'}`;
      rows.push(
        row(
          'Folder',
          `${folderSize(f)} in ${files}`,
          h('span'),
          f.partial ? `${folderPlace(f.path)} · too big to measure fully` : folderPlace(f.path),
          'ok',
        ),
      );
    }
    rows.push(h('div', { class: 'sys-panel-section', text: 'Running now' }));
    if (st.runs.length === 0) {
      rows.push(h('div', { class: 'sys-panel-empty', text: 'Nothing is running. Run a file to see its CPU and memory here.' }));
    }
    for (const r of st.runs) {
      const limit = r.memoryLimitBytes > 0 ? ` / ${formatBytes(r.memoryLimitBytes)} limit` : '';
      rows.push(
        row(
          r.file,
          `CPU ${Math.round(r.cpuPercent)}% · ${formatBytes(r.memoryBytes)}${limit}`,
          r.memoryLimitBytes > 0 ? meter(runPercent(r)) : h('span'),
          `${r.phase === 'compiling' ? 'Compiling' : 'Running'} for ${formatElapsed(r.elapsedMs)}`,
          level(runPercent(r)),
        ),
      );
    }
    return rows;
  }

  // --- Live updates ---
  onSystem((s) => {
    last = s;
    const st = s.latest;
    button.classList.toggle('unavailable', s.unavailable && !st);
    if (!st) {
      cpuValue.textContent = s.unavailable ? '—' : '…';
      memValue.textContent = '…';
      diskValue.textContent = '…';
      run.hidden = true;
      button.title = s.unavailable ? 'System usage is unavailable' : 'Measuring system usage…';
    } else {
      cpuValue.textContent = `${Math.round(st.cpu.percent)}%`;
      cpu.dataset.level = level(st.cpu.percent);
      cpuSpark.replaceChildren(sparkline(s.cpuHistory, 36, 12, 30));
      memValue.textContent = usedOfTotal(st.memory.used, st.memory.total);
      mem.dataset.level = level(st.memory.percent);
      memMeter.replaceChildren(meter(st.memory.percent));
      diskValue.textContent = st.folder ? folderSize(st.folder) : '…';
      button.title =
        `CPU ${Math.round(st.cpu.percent)}% · memory ${formatBytes(st.memory.used)} of ${formatBytes(st.memory.total)}` +
        (st.folder ? ` · ${folderPlace(st.folder.path)} takes ${folderSize(st.folder)}` : '') +
        '\nClick for details';

      // The running program (not the compiler) is what's interesting while a run goes.
      const r = st.runs.find((x) => x.phase === 'running') ?? st.runs[0];
      run.hidden = !r;
      if (r) {
        runValue.textContent = r.phase === 'compiling' ? `Compiling ${r.file}` : `${r.file} ${formatBytes(r.memoryBytes)}`;
        run.dataset.level = level(runPercent(r));
        runMeter.replaceChildren(r.memoryLimitBytes > 0 && r.phase === 'running' ? meter(runPercent(r)) : h('span'));
        run.title =
          `${r.file}: CPU ${Math.round(r.cpuPercent)}%, memory ${formatBytes(r.memoryBytes)}` +
          (r.memoryLimitBytes > 0 ? ` of the ${formatBytes(r.memoryLimitBytes)} limit` : '');
      }
    }
    renderPanel();
  });

  store.select(
    (s) => s.settings.editor.showSystemUsage,
    (on) => {
      el.hidden = !on;
      if (!on) closePanel();
    },
  );
  window.addEventListener('resize', () => placePanel());

  return el;
}
