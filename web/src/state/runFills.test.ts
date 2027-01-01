// What Run fills, for what's on screen and what the file has: the whole rule as a table.
import { expect, it } from 'vitest';
import type { PanelId } from '../dock/panels';
import { fillsFor } from './runFills';

/** "console", "input", "cases", "input+cases": what a run fills. */
function fills(visible: PanelId[], has: string, only: PanelId | null = null): string {
  const f = fillsFor(new Set(visible), { hasInput: has.includes('input'), hasCases: has.includes('cases') }, only);
  return (['console', 'input', 'cases'] as const).filter((k) => f[k]).join('+');
}

it.each<[PanelId[], string, string]>([
  // One panel on screen: that one, whatever the file has.
  [['console'], '', 'console'],
  [['console'], 'input cases', 'console'],
  [['input', 'output'], '', 'input'],
  [['input', 'output'], 'input cases', 'input'],
  [['tests', 'result'], '', 'cases'],
  [['tests', 'result'], 'input cases', 'cases'],
  // Input and Tests: both, except that an empty one is left out.
  [['input', 'tests'], 'input cases', 'input+cases'],
  [['input', 'tests'], 'cases', 'cases'],
  [['input', 'tests'], 'input', 'input'],
  [['input', 'tests'], '', 'input'],
  // The Console beside them takes the run only when they have nothing to run.
  [['console', 'input'], '', 'console'],
  [['console', 'input'], 'input', 'input'],
  [['console', 'tests'], '', 'console'],
  [['console', 'tests'], 'cases', 'cases'],
  [['console', 'input', 'tests'], '', 'console'],
  [['console', 'input', 'tests'], 'input', 'input'],
  [['console', 'input', 'tests'], 'cases', 'cases'],
  [['console', 'input', 'tests'], 'input cases', 'input+cases'],
  // The output alone counts as its panel.
  [['output'], 'input', 'input'],
  [['result'], 'cases', 'cases'],
  [['output', 'result'], 'input cases', 'input+cases'],
  // Nothing of that on screen: the cases if there are any, else the Console.
  [[], '', 'console'],
  [[], 'input', 'console'],
  [[], 'input cases', 'cases'],
  [['files', 'board'], '', 'console'],
  [['files', 'board'], 'cases', 'cases'],
])('from the code, with %j on screen and "%s" in the file: %s', (visible, has, expected) => {
  expect(fills(visible, has)).toBe(expected);
});

it.each<[PanelId, string, string]>([
  ['console', 'input cases', 'console'],
  ['input', 'input cases', 'input'],
  ['input', '', 'input'],
  ['output', 'input cases', 'input'],
  ['tests', 'input cases', 'cases'],
  ['result', 'cases', 'cases'],
  // No cases to run there, and panels with nothing to run: as from the code.
  ['tests', 'input', 'input'],
  ['tests', '', 'console'],
  ['files', 'input cases', 'input+cases'],
  ['board', 'cases', 'cases'],
])('with the keyboard in %s and "%s" in the file: %s', (only, has, expected) => {
  expect(fills(['files', 'console', 'input', 'output', 'tests', 'result', 'board'], has, only)).toBe(expected);
});
