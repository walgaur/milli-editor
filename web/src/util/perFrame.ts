// Collects values and handles them together once per screen frame, for things that come in
// far more often than they can be drawn (a program's output).

export interface PerFrame<T> {
  push(value: T): void;
  /** Handles what's waiting now (a hidden browser tab gets no frames). */
  flush(): void;
  /** Drops what's waiting. */
  clear(): void;
}

export function perFrame<T>(handle: (values: T[]) => void): PerFrame<T> {
  let waiting: T[] = [];
  let frame = 0; // 0: none asked for

  const clear = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    waiting = [];
  };
  const flush = (): void => {
    const values = waiting;
    clear();
    if (values.length) handle(values);
  };
  return {
    push(value) {
      waiting.push(value);
      if (!frame) frame = requestAnimationFrame(flush);
    },
    flush,
    clear,
  };
}
