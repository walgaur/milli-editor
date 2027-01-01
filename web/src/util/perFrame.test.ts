import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { perFrame } from './perFrame';

let frames = new Map<number, () => void>();
let nextId = 1;
/** The browser draws: everything asked for before it runs. */
function drawFrame(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const f of due) f();
}

beforeEach(() => {
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    frames.set(nextId, f);
    return nextId++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());

test('handles everything pushed in a frame together, in order', () => {
  const handled: number[][] = [];
  const p = perFrame<number>((v) => handled.push(v));
  for (const n of [1, 2, 3]) p.push(n);
  expect(handled).toEqual([]);
  expect(frames.size).toBe(1);
  drawFrame();
  p.push(4);
  drawFrame();
  drawFrame();
  expect(handled).toEqual([[1, 2, 3], [4]]);
});

test('flush handles at once, and only once', () => {
  const handled: number[][] = [];
  const p = perFrame<number>((v) => handled.push(v));
  p.push(1);
  p.flush();
  p.flush();
  drawFrame();
  expect(handled).toEqual([[1]]);
});

test('clear drops what waits; later values still come', () => {
  const handled: number[][] = [];
  const p = perFrame<number>((v) => handled.push(v));
  p.push(1);
  p.clear();
  drawFrame();
  p.push(2);
  drawFrame();
  expect(handled).toEqual([[2]]);
});
