// The stopwatch and the timer: what each has counted, what's shown, and what a typed length means.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeServer } from '../testing/fakeServer';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { DEFAULT_TIMER, store } = await import('./appState');
const {
  addFiveMinutes,
  look,
  parseLength,
  lengthText,
  pauseTimer,
  readClock,
  resetClock,
  setLength,
  setPanelClock,
  startClock,
  toggleTimer,
} = await import('./timer');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const text = (clock: 'stopwatch' | 'timer') => readClock(store.get().timer, clock).text;
const wait = (ms: number) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  store.set({ timer: { ...DEFAULT_TIMER } });
  setPanelClock(null);
  return () => vi.useRealTimers();
});

describe('counting', () => {
  it('the stopwatch counts up, the timer down from its length', () => {
    expect([text('stopwatch'), text('timer')]).toEqual(['0:00', '30:00']);
    startClock('stopwatch');
    wait(65 * SECOND);
    expect(text('stopwatch')).toBe('1:05');
    startClock('timer');
    wait(1.5 * SECOND);
    expect(text('timer')).toBe('29:59'); // 29:58.5 left
  });

  it('a paused one stands still, and goes on from there', () => {
    startClock('stopwatch');
    wait(10 * SECOND);
    pauseTimer();
    wait(MINUTE);
    expect(text('stopwatch')).toBe('0:10');
    expect(readClock(store.get().timer, 'stopwatch')).toMatchObject({ started: true, running: false });
    toggleTimer();
    wait(5 * SECOND);
    expect(text('stopwatch')).toBe('0:15');
  });

  it('the timer warns in its last minute, and counts on once over', () => {
    setLength(2 * MINUTE);
    startClock('timer');
    wait(MINUTE - 1);
    expect(readClock(store.get().timer, 'timer')).toMatchObject({ text: '1:01', low: false, over: false });
    wait(1);
    expect(readClock(store.get().timer, 'timer')).toMatchObject({ text: '1:00', low: true, part: 0.5 });
    wait(MINUTE);
    expect(readClock(store.get().timer, 'timer')).toMatchObject({ text: '0:00', low: false, over: true, part: 1 });
    wait(32 * SECOND);
    expect(text('timer')).toBe('+0:32');
  });

  it("a clock set back doesn't count backwards", () => {
    startClock('stopwatch');
    vi.setSystemTime(Date.now() - MINUTE);
    expect(text('stopwatch')).toBe('0:00');
  });
});

describe('the two of them', () => {
  it('starting one pauses the other, which keeps its time', () => {
    startClock('stopwatch');
    wait(20 * SECOND);
    startClock('timer');
    wait(30 * SECOND);
    expect([text('stopwatch'), text('timer')]).toEqual(['0:20', '29:30']);
    expect(store.get().timer.shown).toBe('timer');
    startClock('stopwatch');
    wait(SECOND);
    expect([text('stopwatch'), text('timer')]).toEqual(['0:21', '29:30']);
  });

  it('starting the one that runs changes nothing', () => {
    startClock('timer');
    wait(5 * SECOND);
    startClock('timer');
    expect(text('timer')).toBe('29:55');
    expect(store.get().timer.timer).toBe(0); // one stretch, not two
  });

  it('reset clears only its own time', () => {
    startClock('stopwatch');
    wait(20 * SECOND);
    startClock('timer');
    wait(30 * SECOND);
    resetClock('stopwatch');
    expect([text('stopwatch'), text('timer')]).toEqual(['0:00', '29:30']);
    wait(SECOND); // the timer runs on
    expect(text('timer')).toBe('29:29');
    resetClock('timer');
    wait(SECOND);
    expect(text('timer')).toBe('30:00');
    expect(store.get().timer).toMatchObject({ shown: 'timer', startedAt: 0 });
  });

  it('a look at the other changes the one shown only while neither has any time', () => {
    look('timer');
    expect(store.get().timer.shown).toBe('timer');
    startClock('timer');
    look('stopwatch');
    expect(store.get().timer.shown).toBe('timer');
    pauseTimer();
    wait(SECOND);
    resetClock('timer');
    look('stopwatch');
    expect(store.get().timer.shown).toBe('stopwatch');
  });

  it("the shortcut is for the panel's half while it's open", () => {
    startClock('stopwatch');
    wait(SECOND);
    setPanelClock('timer');
    toggleTimer();
    expect(store.get().timer).toMatchObject({ shown: 'timer', stopwatch: SECOND });
    toggleTimer();
    expect(store.get().timer.startedAt).toBe(0);
    setPanelClock(null);
    toggleTimer(); // closed: the one in the bar
    expect(store.get().timer.shown).toBe('timer');
  });
});

describe('the length', () => {
  it('changes while the timer runs', () => {
    startClock('timer');
    wait(10 * MINUTE);
    setLength(45 * MINUTE);
    expect(text('timer')).toBe('35:00');
    setLength(5 * MINUTE); // less than what's counted: over
    expect(readClock(store.get().timer, 'timer')).toMatchObject({ text: '+5:00', over: true, running: true });
  });

  it('"+5 min" gives five more, always ahead of the time counted', () => {
    setLength(MINUTE);
    startClock('timer');
    wait(MINUTE + 10 * SECOND);
    addFiveMinutes();
    expect(text('timer')).toBe('4:50');
    wait(20 * MINUTE); // 21:10 counted, of 6
    addFiveMinutes();
    expect(store.get().timer.length).toBe(27 * MINUTE);
    expect(text('timer')).toBe('5:50');
  });

  it.each([
    ['25', 25 * MINUTE],
    ['25m', 25 * MINUTE],
    ['25 min', 25 * MINUTE],
    ['90s', 90 * SECOND],
    ['1:30', 90 * MINUTE],
    ['0:05:30', 5 * MINUTE + 30 * SECOND],
    ['1h', 60 * MINUTE],
    ['1h30', 90 * MINUTE],
    ['1H 30m', 90 * MINUTE],
    [' 5 ', 5 * MINUTE],
    ['99:59:59', 359_999 * SECOND],
  ])('"%s" is a length', (typed, ms) => {
    expect(parseLength(typed)).toBe(ms);
  });

  it.each(['', ' ', '0', '0:00', '1:5', ':30', '1:30:5', '9999', '100h', '-5', '1.5', 'h', 'soon'])('"%s" is none', (typed) => {
    expect(parseLength(typed)).toBeNull();
  });

  it.each([25, 90, 5.5, 1.5, 0.05, 600])('%s minutes, written out, mean the same when read', (min) => {
    expect(parseLength(lengthText(min * MINUTE))).toBe(min * MINUTE);
  });
});
