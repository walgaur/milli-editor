// The stopwatch and the timer. Each has its own time, and one of them runs at a time. They are
// kept on the server as "time counted so far" plus "started at", so they carry on across
// reloads, restarts and "Use here", and nothing ticks in the background: the time shown is
// worked out when drawn.
import * as api from '../api/client';
import type { Timer } from '../api/types';
import { formatClock } from '../util/format';
import { store } from './appState';

/** One of the two. */
export type Clock = Timer['shown'];

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** The timer's longest length: 99:59:59 (the server's limit is 100 hours). */
const LENGTH_MAX = 100 * HOUR - SECOND;

export const timer = (): Timer => store.get().timer;

const isRunning = (t: Timer, clock: Clock): boolean => t.startedAt > 0 && t.shown === clock;

/** Time counted so far. */
function counted(t: Timer, clock: Clock, now: number): number {
  return t[clock] + (isRunning(t, clock) ? Math.max(0, now - t.startedAt) : 0);
}

/** Running, or paused with some time on it. */
const hasTime = (t: Timer, clock: Clock): boolean => isRunning(t, clock) || t[clock] > 0;

/** One of the two as it's shown. */
export interface Reading {
  /** "4:12"; for a timer that's over, how far: "+0:32". */
  text: string;
  /** Running, or paused with some time on it. */
  started: boolean;
  running: boolean;
  /** Time counted. */
  counted: number;
  /** The timer's time is up. */
  over: boolean;
  /** The timer is in its last minute. */
  low: boolean;
  /** How much of the timer's length has gone, 0 to 1. */
  part: number;
}

export function readClock(t: Timer, clock: Clock, now = Date.now()): Reading {
  const ms = counted(t, clock, now);
  const started = hasTime(t, clock);
  const reading = { started, running: isRunning(t, clock), counted: ms };
  if (clock === 'stopwatch') return { ...reading, text: formatClock(ms), over: false, low: false, part: 0 };
  const left = t.length - ms;
  const over = started && left <= 0;
  return {
    ...reading,
    // Time left in whole seconds, rounded up: with the time gone it makes the length.
    text: over ? `${left <= -SECOND ? '+' : ''}${formatClock(-left)}` : formatClock(Math.ceil(left / SECOND) * SECOND),
    over,
    low: started && !over && left <= MINUTE,
    part: Math.min(1, ms / t.length),
  };
}

function set(next: Timer): void {
  store.set({ timer: next });
  api.patchState({ timer: next }).catch(() => {
    // Shown here either way; only carrying it over a reload needs the server.
  });
}

/** With nothing running: the running one's time is put away. */
function paused(t: Timer): Timer {
  return t.startedAt > 0 ? { ...t, [t.shown]: counted(t, t.shown, Date.now()), startedAt: 0 } : t;
}

/** Starts one, or goes on with it. The other is paused. */
export function startClock(clock: Clock): void {
  const t = timer();
  if (!isRunning(t, clock)) set({ ...paused(t), shown: clock, startedAt: Date.now() });
}

export function pauseTimer(): void {
  const t = timer();
  if (t.startedAt > 0) set(paused(t));
}

export function toggleClock(clock: Clock): void {
  if (isRunning(timer(), clock)) pauseTimer();
  else startClock(clock);
}

/** Clears one's time, and stops it. */
export function resetClock(clock: Clock): void {
  const t = timer();
  set({ ...t, [clock]: 0, startedAt: isRunning(t, clock) ? 0 : t.startedAt });
}

/** The half the panel shows, while it's open. */
let panelClock: Clock | null = null;
export function setPanelClock(clock: Clock | null): void {
  panelClock = clock;
}

/** The shortcut: starts or pauses the one you're looking at. */
export function toggleTimer(): void {
  toggleClock(panelClock ?? timer().shown);
}

/** The panel turned to one of the two: the top bar follows while neither has any time. */
export function look(clock: Clock): void {
  const t = timer();
  if (t.shown !== clock && !hasTime(t, 'stopwatch') && !hasTime(t, 'timer')) set({ ...t, shown: clock });
}

/** Sets the timer's length, also while it runs. */
export function setLength(ms: number): void {
  const t = timer();
  if (ms !== t.length) set({ ...t, length: Math.min(Math.max(ms, SECOND), LENGTH_MAX) });
}

/** "+5 min" on a timer that's over: from its length, or from now when that isn't enough. */
export function addFiveMinutes(): void {
  const t = timer();
  const gone = counted(t, 'timer', Date.now());
  const more = t.length + 5 * MINUTE;
  setLength(more > gone ? more : Math.ceil(gone / MINUTE) * MINUTE + 5 * MINUTE);
}

/** The timer from its start with a new length (the command bar's "timer 25"). */
export function startTimerOf(ms: number): void {
  set({ ...paused(timer()), shown: 'timer', timer: 0, length: ms, startedAt: Date.now() });
}

/**
 * A length as typed: "25" is minutes, "1:30" hours and minutes, "0:05:30" with seconds;
 * "1h 30", "25m" and "90s" work too. Null when it isn't one.
 */
export function parseLength(text: string): number | null {
  const typed = text.trim().toLowerCase();
  let ms = 0;
  let m = typed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) ms = Number(m[1]) * HOUR + Number(m[2]) * MINUTE + Number(m[3] ?? 0) * SECOND;
  else {
    m = typed.match(/^(\d+)\s*h[a-z]*\s*(?:(\d+)\s*m?[a-z]*)?$/);
    if (m) ms = Number(m[1]) * HOUR + Number(m[2] ?? 0) * MINUTE;
    else {
      m = typed.match(/^(\d+)\s*(s?)[a-z]*$/);
      if (m) ms = Number(m[1]) * (m[2] ? SECOND : MINUTE);
    }
  }
  return ms >= SECOND && ms <= LENGTH_MAX ? ms : null;
}

/** A length as it would be typed: minutes, or h:mm:ss when it has seconds. */
export function lengthText(ms: number): string {
  if (ms % MINUTE === 0) return String(ms / MINUTE);
  const two = (n: number): string => String(Math.floor(n)).padStart(2, '0');
  return `${Math.floor(ms / HOUR)}:${two((ms % HOUR) / MINUTE)}:${two((ms % MINUTE) / SECOND)}`;
}
