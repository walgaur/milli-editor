// What a file's runs printed, per panel tab (I/O or Console): kept here, outside the store, as
// chunks (a run's output can be large and arrives in many pieces), and streamed to the open
// view as it comes.
import type { IOMode, OutputStream } from '../api/types';
import { createEmitter } from '../util/emitter';
import { isWithin, replacePrefix } from '../util/paths';
import type { RunState } from './appState';

export type OutputChunk = { stream: OutputStream | 'input'; data: string };

/** A file's output in one panel tab (I/O or Console), and the last run shown there. */
export interface ModeOutput {
  chunks: OutputChunk[];
  /** The last run in this mode once it ended (the file's current run may be in the other mode). */
  last: RunState | null;
}

/** Live output for a file's panel tab: cleared at the start of a run, then streamed. */
export type ConsoleChunk =
  | { kind: 'reset'; path: string; mode: IOMode }
  | { kind: 'output'; path: string; mode: IOMode; stream: OutputStream | 'input'; data: string };

const consoleChunks = createEmitter<ConsoleChunk>();
const outputs = new Map<string, Record<IOMode, ModeOutput>>();

/** Subscribes to live console output (streamed chunks arrive here, not through the store). */
export function onConsole(listener: (chunk: ConsoleChunk) => void): () => void {
  return consoleChunks.on(listener);
}

/** A file's output in a panel tab (empty when it hasn't run there). */
export function outputOf(path: string, mode: IOMode): ModeOutput {
  let o = outputs.get(path);
  if (!o) {
    o = { io: { chunks: [], last: null }, console: { chunks: [], last: null } };
    outputs.set(path, o);
  }
  return o[mode];
}

export function emitConsole(chunk: ConsoleChunk): void {
  const out = outputOf(chunk.path, chunk.mode);
  if (chunk.kind === 'reset') {
    out.chunks = [];
    out.last = null;
  } else {
    const last = out.chunks[out.chunks.length - 1];
    if (last && last.stream === chunk.stream) last.data += chunk.data;
    else out.chunks.push({ stream: chunk.stream, data: chunk.data });
  }
  consoleChunks.emit(chunk);
}

/** A file or folder closed or deleted: its output goes. */
export function forgetOutput(path: string): void {
  for (const p of [...outputs.keys()]) if (isWithin(p, path)) outputs.delete(p);
}

/** A file or folder was renamed: its output follows. */
export function renameOutput(from: string, to: string): void {
  for (const [p, o] of [...outputs.entries()]) {
    if (!isWithin(p, from)) continue;
    outputs.delete(p);
    outputs.set(replacePrefix(p, from, to), o);
  }
}
