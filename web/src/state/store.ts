// A tiny reactive store: immutable state snapshots, subscribe/notify, and selectors.

export type Listener = () => void;
export type Unsubscribe = () => void;

export class Store<S extends object> {
  private state: S;
  private readonly listeners = new Set<Listener>();

  constructor(initial: S) {
    this.state = initial;
  }

  get(): S {
    return this.state;
  }

  /** Shallow-merges a patch into the state and notifies subscribers. */
  set(patch: Partial<S>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  update(fn: (state: S) => Partial<S>): void {
    this.set(fn(this.state));
  }

  subscribe(listener: Listener): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Calls `onChange` with the selected value now and whenever it changes
   * (according to `equals`, default `Object.is`).
   */
  select<T>(
    selector: (state: S) => T,
    onChange: (value: T, previous: T | undefined) => void,
    equals: (a: T, b: T) => boolean = Object.is,
  ): Unsubscribe {
    let current = selector(this.state);
    onChange(current, undefined);
    return this.subscribe(() => {
      const next = selector(this.state);
      if (equals(current, next)) return;
      const previous = current;
      current = next;
      onChange(next, previous);
    });
  }
}

/** Equality for arrays/objects compared one level deep. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a) as (keyof T)[];
  const kb = Object.keys(b) as (keyof T)[];
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}
