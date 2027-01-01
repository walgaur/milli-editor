// Makes each panel's content, once, the first time it's asked for. A new panel is a line here
// and one in dock/panels.ts.
import type { PanelId } from '../dock/panels';
import { createBoard } from './boardPanel';
import { createResult } from './caseResult';
import { createConsole } from './console';
import { createFiles } from './explorer';
import { createInput } from './input';
import { createOutput } from './output';
import type { PartView } from './part';
import { createTests } from './testCasesView';

/** A panel missing here is a type error. Input and Tests are given the part they hold. */
const CREATE: Record<PanelId, () => PartView> = {
  files: createFiles,
  console: createConsole,
  input: () => createInput(panelPart('output')),
  output: createOutput,
  tests: () => createTests(panelPart('result')),
  result: createResult,
  board: createBoard,
};

const parts = new Map<PanelId, PartView>();

export function panelPart(id: PanelId): PartView {
  let part = parts.get(id);
  if (!part) {
    part = CREATE[id]();
    parts.set(id, part);
  }
  return part;
}

/** A panel's content if it was made already. */
export function madePart(id: PanelId): PartView | undefined {
  return parts.get(id);
}
