// How a file is indented, worked out from its text.

export interface Indentation {
  /** With tabs; otherwise with spaces. */
  tabs: boolean;
  /** Columns per level (and how wide a tab shows). */
  size: number;
}

/** Lines looked at: enough to tell, and quick in a huge file. */
const MAX_LINES = 10_000;
/** The steps looked for. Of two as common, the first: 4 more is often a long line going on. */
const SIZES = [2, 4, 8, 3];

/**
 * Works out a text's indentation: tabs or spaces, whichever more lines start with, and for
 * spaces the step lines are most often indented further by. null: nothing is indented; size
 * null: it can't be told (a tab can be shown in any width).
 */
export function detectIndentation(text: string): { tabs: boolean; size: number | null } | null {
  let tabs = 0;
  let spaces = 0;
  let before = 0;
  const steps = new Map<number, number>();
  for (const line of text.split('\n', MAX_LINES)) {
    const code = line.search(/\S/);
    if (code < 0) continue; // blank
    if (line.startsWith('\t')) {
      tabs++;
      before = 0;
      continue;
    }
    // One space is a comment's " * ", not a level.
    const indent = code > 1 && !line.slice(0, code).includes('\t') ? code : 0;
    if (indent > 0) spaces++;
    const step = indent - before;
    if (SIZES.includes(step)) steps.set(step, (steps.get(step) ?? 0) + 1);
    before = indent;
  }
  if (tabs === 0 && spaces === 0) return null;
  if (tabs > spaces) return { tabs: true, size: null };
  let size: number | null = null;
  for (const s of SIZES) if ((steps.get(s) ?? 0) > (size === null ? 0 : (steps.get(size) ?? 0))) size = s;
  return { tabs: false, size };
}
