// The facts about each panel: its name, its icon, where it usually is, and which panel it's a
// part of until it's pulled out. What a panel shows is made in components/panels.ts.

interface Panel {
  title: string;
  /** What it's for, where the name alone doesn't say. */
  hint?: string;
  icon: 'explorer' | 'prompt' | 'stdin' | 'stdout' | 'tests' | 'result' | 'board';
  /** The side it goes to when it never had a place. */
  usual: 'left' | 'right';
  /** The panel that holds it until it gets a place of its own. */
  partOf?: 'input' | 'tests';
}

export const PANELS = {
  files: { title: 'Files', icon: 'explorer', usual: 'left' },
  console: { title: 'Console', hint: 'type input while the program runs', icon: 'prompt', usual: 'right' },
  input: { title: 'Input', hint: 'give all the input up front', icon: 'stdin', usual: 'right' },
  output: { title: 'Output', icon: 'stdout', usual: 'right', partOf: 'input' },
  tests: { title: 'Tests', hint: 'several inputs, each with its own result', icon: 'tests', usual: 'right' },
  result: { title: 'Result', icon: 'result', usual: 'right', partOf: 'tests' },
  board: { title: 'Board', icon: 'board', usual: 'right' },
} as const satisfies Record<string, Panel>;

export type PanelId = keyof typeof PANELS;
