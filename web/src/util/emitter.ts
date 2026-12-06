// One small publish/subscribe helper, for state kept outside the app store (values that
// change too often for it, or that only one or two parts of the page care about).

export interface Emitter<T> {
  emit(value: T): void;
  /** Calls `listener` on every emit (not now: a module that replays its value says so). */
  on(listener: (value: T) => void): () => void;
}

export function createEmitter<T>(): Emitter<T> {
  const listeners = new Set<(value: T) => void>();
  return {
    emit(value) {
      for (const l of [...listeners]) l(value); // a copy: a listener may unsubscribe itself
    },
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
