import type { RunResult } from '../api/types';

/** "812 KB", "4.2 MB", "124 MB", "1.2 GB". */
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

/** "41 ms", "1.25 s". */
export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** A run's peak memory ("4.2 MB", or "≤ 3.1 MB" when it was too small to measure exactly); null if unknown. */
export function formatPeak(r: Pick<RunResult, 'peakMemoryBytes' | 'peakMemoryAtMost'>): string | null {
  if (r.peakMemoryBytes == null) return null;
  return `${r.peakMemoryAtMost ? '≤ ' : ''}${formatBytes(r.peakMemoryBytes)}`;
}

/** A clock time: "4:05", "1:02:09" ("−0:05" past zero; `roundUp`: a countdown's whole seconds). */
export function formatClock(ms: number, roundUp = false): string {
  const total = roundUp && ms > 0 ? Math.ceil(ms / 1000) : Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  const time = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  return ms < 0 && total > 0 ? `−${time}` : time;
}
