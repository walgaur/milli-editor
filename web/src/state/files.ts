// What happens to a file or folder that the modules keeping something per file follow: it
// moved (renamed), its tab closed, or it was deleted. Each of them subscribes here, so the
// code that renames or deletes doesn't have to know them all (and none can be left out).
// Listeners run in the order they subscribed; none may depend on another having run.

type Paths = [path: string];
type Move = [from: string, to: string];

function emitter<A extends unknown[]>(): { on(fn: (...args: A) => void): void; emit(...args: A): void } {
  const listeners: ((...args: A) => void)[] = [];
  return {
    on: (fn) => void listeners.push(fn),
    emit: (...args) => {
      for (const fn of listeners) fn(...args);
    },
  };
}

const moved = emitter<Move>();
const closed = emitter<Paths>();
const deleted = emitter<Paths>();

/** A file or folder was renamed from `from` to `to` (on disk already). */
export const fileMoved = moved.emit;
export const onFileMoved = moved.on;

/** A file's tab closed (also when it was deleted): what was kept for it while open goes. */
export const fileClosed = closed.emit;
export const onFileClosed = closed.on;

/** A file or folder was deleted (on disk already): what's kept for it goes too. */
export const fileDeleted = deleted.emit;
export const onFileDeleted = deleted.on;
