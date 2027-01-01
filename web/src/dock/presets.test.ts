// The ready-made layouts and someone's own: what goes where when one is used.
import { describe, expect, it } from 'vitest';
import { dockText as text } from '../testing/dockText';
import type { TabKey } from './layout';
import { type Desk, type Dock, fileOf, hideTerminals, isFileTab, maximize, open, openChanges, paneOf, place, split } from './moves';
import { arrange, freeName, isSame, type Preset, presetOf, readPresets, readyMade } from './presets';
import { DEFAULT_LAYOUT, loadLayout } from './saved';

const SCREEN: Desk = { box: { x: 0, y: 0, w: 2544, h: 1358 }, row: 36 };
const ALL = readyMade(2560);
const named = (name: string): Preset => ALL.find((p) => p.name === name) as Preset;
const start = (...files: TabKey[]): Dock => loadLayout(DEFAULT_LAYOUT, files.length ? [{ tabs: files, front: 0 }] : []);
const use = (d: Dock, name: string): Dock => arrange(d, SCREEN, named(name));
const withTerminals = (d: Dock): Dock => place(place(d, SCREEN, ':term1', 'drop'), SCREEN, ':term2', 'bottom');

describe('the ready-made layouts', () => {
  it('put files, panels and terminals where they say', () => {
    const d = withTerminals(start('f1', 'f2', 'f3'));
    const now = Object.fromEntries(ALL.map((p) => [p.name, text(arrange(d, SCREEN, p))]));
    expect(now).toEqual({
      Default: 'row(:files* | f1* f2 f3 | :console :input* :tests)',
      Below: 'row(:files* | col(f1* f2 f3 | row(:input* | :tests* :console)))',
      'Cases left': 'row(:tests* :input | col(f1* f2 f3 | :result* :console))',
      'Two files': 'col(row(f1* f3 | f2*) | row(:input* | :tests* :console))',
      Board: 'row(col(f1* f2 f3 | :tests* :console :input) | :board*)',
      Everything: 'row(:files* | col(row(f1* f3 | f2*) | row(:input* | :console* | :term1* :term2)) | col(:board* | :tests*))',
    });
  });

  const pairs = ALL.flatMap((a) => ALL.map((b): [string, string] => [a.name, b.name]));
  it.each(pairs)('%s, then %s: the same as from the start', (a, b) => {
    const d = withTerminals(start('f1', 'f2'));
    const next = use(use(d, a), b);
    expect(text(next)).toBe(text(use(d, b)));
    expect(ALL.filter((p) => isSame(p, presetOf(next))).map((p) => p.name)).toEqual([b]);
  });

  it('keep the file that could be seen beside the current one, and the current one current', () => {
    const d = split(start('f1', 'f2', 'f3'), SCREEN, 'f3', 'right').dock;
    const next = use(open(d, SCREEN, 'f1'), 'Two files');
    expect(text(next)).toBe('col(row(f1* f2 | f3*) | row(:input* | :tests* :console))');
    expect(next.current).toBe('f1');
  });

  it('show one file twice where there is no other', () => {
    expect(text(use(start('f1'), 'Two files'))).toMatch(/^col\(row\(f1\* \| f1~2\*\)/);
    expect(text(use(start(), 'Two files'))).toBe('col(empty | row(:input* | :tests* :console))');
  });

  it("leave one view of each file, with a file's changes", () => {
    const d = openChanges(split(start('f1', 'f2'), SCREEN, 'f1', 'right', true).dock, SCREEN, 'f2');
    const next = use(d, 'Default');
    const files = next.panes[next.code].tabs.filter(isFileTab);
    expect(
      files
        .filter((k) => !k.endsWith('^'))
        .map(fileOf)
        .sort(),
    ).toEqual(['f1', 'f2']);
    expect(files).toContain('f2^');
  });

  it('keep terminals in the drop-down when they have no place for them', () => {
    const next = use(withTerminals(start('f1')), 'Default');
    expect(text(next, next.drop.tree)).toBe(':term1* :term2');
    expect([next.drop.open, next.terminals]).toEqual([false, 'drop']);
    expect(use(withTerminals(start('f1')), 'Everything').terminals).toBe('bottom');
  });

  it('bring back what a maximized pane hid', () => {
    const d = start('f1');
    expect(use(maximize(d, SCREEN, d.code), 'Board').max).toBe('');
  });

  it('need the width they need', () => {
    expect(readyMade(1440).map((p) => p.name)).not.toContain('Everything');
    expect(ALL).toHaveLength(6);
  });
});

describe("someone's own", () => {
  const own = (d: Dock): Preset => ({ name: 'Mine', ...presetOf(d) });

  it('comes back with its windows, parts and terminals', () => {
    let d = withTerminals(start('f1', 'f2'));
    for (const [tab, where] of [
      [':output', 'bottom'],
      [':console', 'float'],
      [':board', 'left'],
    ] as const)
      d = place(d, SCREEN, tab, where);
    const mine = JSON.parse(JSON.stringify(own(d))) as Preset;
    const back = arrange(use(d, 'Default'), SCREEN, mine);
    expect(isSame(presetOf(back), mine)).toBe(true);
    expect(back.floating.map(({ x, y, w, h }) => [x, y, w, h])).toEqual(d.floating.map(({ x, y, w, h }) => [x, y, w, h]));
    expect(paneOf(back, ':term1')).toBe(paneOf(back, ':term2')); // one place for all of them
  });

  it('leaves out what is hidden, and the drop-down', () => {
    const d = hideTerminals(withTerminals(start('f1')), SCREEN);
    expect(isSame(own(d), named('Default'))).toBe(true);
  });

  it('gets a name of its own', () => {
    expect(freeName([])).toBe('Mine');
    expect(freeName([own(start()), { ...own(start()), name: 'Mine 3' }])).toBe('Mine 2');
  });

  it('is left out when it can’t be made out', () => {
    const good = own(start('f1'));
    expect(
      readPresets([good, null, 3, { name: 'x' }, { name: 4, tree: good.tree }, { name: 'y', tree: { dir: 'row', kids: [] } }]),
    ).toEqual([good]);
    expect(readPresets('no')).toEqual([]);
  });
});
