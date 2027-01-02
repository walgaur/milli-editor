import { describe, expect, it } from 'vitest';
import { PAGE_LANGUAGES, pageLanguage } from '../languages';
import { ICONS } from './icons';

interface Line {
  from: [number, number];
  to: [number, number];
}

/** The points a drawing goes through (a curve's handles too) and its straight lines. */
function read(body: string): { points: [number, number][]; lines: Line[] } {
  const points: [number, number][] = [];
  const lines: Line[] = [];
  const num = (tag: string, name: string): number => Number(new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]);
  for (const [tag] of body.matchAll(/<circle[^>]*>/g)) {
    const [x, y, r] = [num(tag, 'cx'), num(tag, 'cy'), num(tag, 'r')];
    points.push([x - r, y - r], [x + r, y + r]);
  }
  for (const [tag] of body.matchAll(/<rect[^>]*>/g)) {
    const [x, y] = [num(tag, 'x'), num(tag, 'y')];
    points.push([x, y], [x + num(tag, 'width'), y + num(tag, 'height')]);
    // A filled one ends where a pixel does, a drawn one in its middle, as its lines do.
    if (!tag.includes('fill=')) lines.push({ from: [x, y], to: [x, y + 1] }, { from: [x, y], to: [x + 1, y] });
  }
  for (const [tag, d] of body.matchAll(/<path[^>]* d="([^"]*)"[^>]*>/g)) {
    const isFilled = /fill="currentColor"|icon-soft|style="fill/.test(tag);
    let [x, y] = [0, 0];
    let start: [number, number] = [0, 0];
    for (const [, command, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
      const flat = command.toLowerCase() === 'a' ? rest.replace(/^((?:\s*[\d.]+[ ,]*){3})/, '$1') : rest;
      const n = (flat.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
      const relative = command === command.toLowerCase();
      const go = (to: [number, number], straight: boolean): void => {
        if (straight && !isFilled) lines.push({ from: [x, y], to });
        [x, y] = to;
        points.push(to);
      };
      const at = (i: number): [number, number] => (relative ? [x + n[i], y + n[i + 1]] : [n[i], n[i + 1]]);
      switch (command.toLowerCase()) {
        case 'm':
          [x, y] = at(0);
          start = [x, y];
          points.push(start);
          for (let i = 2; i < n.length; i += 2) go(at(i), true);
          break;
        case 'l':
          for (let i = 0; i < n.length; i += 2) go(at(i), true);
          break;
        case 'h':
          go([relative ? x + n[0] : n[0], y], true);
          break;
        case 'v':
          go([x, relative ? y + n[0] : n[0]], true);
          break;
        case 'c':
        case 's': {
          const step = command.toLowerCase() === 'c' ? 6 : 4;
          for (let i = 0; i < n.length; i += step) {
            for (let j = i; j < i + step - 2; j += 2) points.push(at(j));
            go(at(i + step - 2), false);
          }
          break;
        }
        case 'a':
          for (let i = 0; i < n.length; i += 7) go(at(i + 5), false);
          break;
        case 'z':
          go(start, true);
          break;
        default:
          throw new Error(`a path with ${command}`);
      }
      if (n.some(Number.isNaN)) throw new Error(`not read: ${d}`);
    }
  }
  return { points, lines };
}

describe.each(Object.entries(ICONS))('icon %s', (_name, body) => {
  const { points, lines } = read(body);

  it('stays inside its 15 px', () => {
    expect(points.length).toBeGreaterThan(0);
    for (const p of points.flat()) {
      expect(p).toBeGreaterThanOrEqual(1);
      expect(p).toBeLessThanOrEqual(14);
    }
  });

  it('has its straight lines in the middle of a pixel, where they are sharp', () => {
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.001;
    for (const { from, to } of lines) {
      if (near(from[0], to[0]) && !near(from[1], to[1])) expect(Math.abs(from[0] % 1)).toBeCloseTo(0.5);
      if (near(from[1], to[1]) && !near(from[0], to[0])) expect(Math.abs(from[1] % 1)).toBeCloseTo(0.5);
    }
  });
});

it.each(PAGE_LANGUAGES)('the mark of %s stays inside its 15 px and has a colour for light and dark', (id) => {
  const mark = pageLanguage(id)?.mark ?? '';
  const { points } = read(mark);
  expect(points.length).toBeGreaterThan(0);
  for (const p of points.flat()) {
    expect(p).toBeGreaterThanOrEqual(0.5);
    expect(p).toBeLessThanOrEqual(15);
  }
  expect(mark).toMatch(/light-dark\(#\w{6}, #\w{6}\)/);
});
