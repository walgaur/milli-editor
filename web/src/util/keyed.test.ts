import { expect, it } from 'vitest';
import { keyedList } from './keyed';

/** As much of an element as a list needs (these tests run without a browser). */
class El {
  children: El[] = [];
  parent: El | null = null;
  text = '';
  constructor(
    readonly name: string,
    private readonly moves: string[] = [],
  ) {}
  get firstElementChild(): El | null {
    return this.children[0] ?? null;
  }
  get nextElementSibling(): El | null {
    const all = this.parent?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  insertBefore(el: El, before: El | null): void {
    el.remove();
    this.moves.push(el.name);
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, el);
    el.parent = this;
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

function setup() {
  /** What was put into the page, in order. */
  const moves: string[] = [];
  const removed: string[] = [];
  const parent = new El('list', moves);
  const show = keyedList<{ id: string; text?: string }>(
    parent as unknown as Element,
    (item) => item.id,
    (item) => {
      const el = new El(item.id);
      return {
        el: el as unknown as HTMLElement,
        update: (now) => {
          el.text = now.text ?? '';
        },
        removed: () => removed.push(item.id),
      };
    },
  );
  const set = (ids: string): void => show([...ids].map((id) => ({ id })));
  const names = (): string => parent.children.map((c) => c.name).join('');
  return { moves, removed, parent, show, set, names };
}

it('keeps the elements of what stays, and changes only them', () => {
  const { moves, parent, show, set } = setup();
  set('ab');
  const [a, b] = parent.children;
  moves.length = 0;
  show([{ id: 'a', text: 'new' }, { id: 'b' }]);
  expect(parent.children).toEqual([a, b]);
  expect(parent.children[0]).toBe(a);
  expect(a.text).toBe('new');
  expect(moves).toEqual([]);
});

it('adds and removes without touching the others', () => {
  const { moves, removed, set, names } = setup();
  set('abc');
  moves.length = 0;
  set('axc');
  expect(names()).toBe('axc');
  expect(moves).toEqual(['x']);
  expect(removed).toEqual(['b']);
  set('');
  expect(names()).toBe('');
  expect(removed.sort()).toEqual(['a', 'b', 'c', 'x']);
});

it('puts them in order', () => {
  const { moves, set, names } = setup();
  set('abcd');
  moves.length = 0;
  set('dabc');
  expect(names()).toBe('dabc');
  expect(moves).toEqual(['d']);
  set('cbad');
  expect(names()).toBe('cbad');
});

it('makes a new element for one that comes back', () => {
  const { parent, set } = setup();
  set('a');
  const [a] = parent.children;
  set('');
  set('a');
  expect(parent.children[0]).not.toBe(a);
});
