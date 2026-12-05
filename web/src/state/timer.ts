// The top bar's stopwatch and countdown. There is one timer, kept on the server as "time
// counted so far" plus "started at", so it carries on across reloads, restarts and "Use
// here", and nothing ticks in the background: the time shown is worked out when drawn.
import * as api from '../api/client';
import type { Timer } from '../api/types';
import { store } from './appState';

/** Longest countdown: 99:59:59 (the server's limit is 100 hours). */
export const COUNTDOWN_MAX_MS = (99 * 3600 + 59 * 60 + 59) * 1000;

export const timer = (): Timer => store.get().timer;
export const isRunning = (t: Timer): boolean => t.startedAt > 0;
/** Not started, or reset. */
export const isIdle = (t: Timer): boolean => !isRunning(t) && t.elapsed === 0;

/** Time counted so far. */
export function counted(t: Timer, now = Date.now()): number {
  return t.elapsed + (isRunning(t) ? Math.max(0, now - t.startedAt) : 0);
}

/** What the timer shows: the stopwatch's time, or the countdown's time left (negative once over). */
export function shown(t: Timer, now = Date.now()): number {
  return t.mode === 'countdown' ? t.duration - counted(t, now) : counted(t, now);
}

/** The timer's time as text. */
export function timerText(t: Timer, now = Date.now()): string {
  return formatTime(shown(t, now), t.mode === 'countdown');
}

/**
 * "4:05", "1:02:09", or "−0:12" once a countdown is over. A countdown's time left rounds up,
 * so it shows 30:00 at the start and 0:00 exactly when it ends.
 */
export function formatTime(ms: number, roundUp = false): string {
  const total = roundUp && ms > 0 ? Math.ceil(ms / 1000) : Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  const time = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  return ms < 0 && total > 0 ? `−${time}` : time;
}

/** Hours, minutes and seconds of a length. */
export function splitTime(ms: number): [number, number, number] {
  const total = Math.round(ms / 1000);
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
}

function set(next: Timer): void {
  store.set({ timer: next });
  api.patchState({ timer: next }).catch(() => {
    // Shown here either way; only carrying it over a reload needs the server.
  });
}

/** A countdown needs a length to start. */
export function canStart(t: Timer): boolean {
  return !isRunning(t) && (t.mode === 'stopwatch' || t.duration > 0);
}

export function startTimer(): void {
  const t = timer();
  if (canStart(t)) set({ ...t, startedAt: Date.now() });
}

export function pauseTimer(): void {
  const t = timer();
  if (isRunning(t)) set({ ...t, elapsed: counted(t), startedAt: 0 });
}

/** The shortcut: start, or pause while it runs. */
export function toggleTimer(): void {
  if (isRunning(timer())) pauseTimer();
  else startTimer();
}

export function resetTimer(): void {
  set({ ...timer(), elapsed: 0, startedAt: 0 });
}

/** Switches between stopwatch and countdown (only while it's reset). */
export function setTimerMode(mode: Timer['mode']): void {
  const t = timer();
  if (isIdle(t) && t.mode !== mode) set({ ...t, mode });
}

/** Sets the countdown's length (only while it's reset). */
export function setCountdownLength(ms: number): void {
  const t = timer();
  if (!isIdle(t)) return;
  const duration = Math.min(Math.max(Math.round(ms / 1000) * 1000, 0), COUNTDOWN_MAX_MS);
  if (duration !== t.duration || t.mode !== 'countdown') set({ ...t, mode: 'countdown', duration });
}
