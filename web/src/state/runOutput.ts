// What a file's runs printed in Input (its Output) and in the Console: kept here, outside the store, as
// chunks (a run's output can be large and arrives in many pieces), and streamed to the open
// view as it comes.
import type { OutputStream } from '../api/types';
import { createEmitter } from '../util/emitter';
import { isWithin, replacePrefix } from '../util/paths';
import type { RunState } from './appState';

export type OutputChunk = { stream: OutputStream | 'input'; data: string };

/** The panels that show a program's output as it comes (the cases keep their own: testcases.ts). */
export type OutputPanel = 'input' | 'console';

/** A file's output in one panel, and the last run shown there. */
export interface PanelOutput {
  chunks: OutputChunk[];
  /** The last run there once it ended (the file's current run may fill another panel, or still have cases to run). */
  last: RunState | null;
}

/** Live output for a file's panel: cleared at the start of a run, streamed, then how it ended. */
export type ConsoleChunk =
  | { kind: 'reset'; path: string; panel: OutputPanel }
  | { kind: 'output'; path: string; panel: OutputPanel; stream: OutputStream | 'input'; data: string }
  | { kind: 'ended'; path: string; panel: OutputPanel; run: RunState };

const consoleChunks = createEmitter<ConsoleChunk>();
const outputs = new Map<string, Record<OutputPanel, PanelOutput>>();

/** Subscribes to live console output (streamed chunks arrive here, not through the store). */
export function onConsole(listener: (chunk: ConsoleChunk) => void): () => void {
  return consoleChunks.on(listener);
}

/** A file's output in a panel (empty when it hasn't run there). */
export function outputOf(path: string, panel: OutputPanel): PanelOutput {
  let o = outputs.get(path);
  if (!o) {
    o = { input: { chunks: [], last: null }, console: { chunks: [], last: null } };
    outputs.set(path, o);
  }
  return o[panel];
}

export function emitConsole(chunk: ConsoleChunk): void {
  const out = outputOf(chunk.path, chunk.panel);
  if (chunk.kind === 'reset') {
    out.chunks = [];
    out.last = null;
  } else if (chunk.kind === 'ended') {
    out.last = chunk.run;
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
