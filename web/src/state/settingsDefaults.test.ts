import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FONT_SIZE,
  defaultSettings,
  EDITOR_ENGINES,
  folderProblem,
  MEMORY_LIMIT_MAX_MB,
  normalizeSettings,
  TERMINAL_THEMES,
  toolPathProblem,
} from './settingsDefaults';
import { NORMALIZE_EXAMPLES, PATH_CHECKS, RULES } from './settingsRules.gen';

describe("the server's rules", () => {
  it('give the same verdicts on paths as the server', () => {
    for (const { input, ok } of PATH_CHECKS.toolPath) expect([input, toolPathProblem(input) === '']).toEqual([input, ok]);
    for (const { input, ok } of PATH_CHECKS.folder) expect([input, folderProblem(input) === '']).toEqual([input, ok]);
  });

  it('put settings right the way the server does', () => {
    for (const [i, { input, output }] of NORMALIZE_EXAMPLES.entries()) expect([i, normalizeSettings(input)]).toEqual([i, output]);
  });

  it('list the same engines and terminal themes as the page shows', () => {
    expect(EDITOR_ENGINES.map((e) => e.id).sort()).toEqual([...RULES.engines].sort());
    expect(TERMINAL_THEMES.map((t) => t.id).sort()).toEqual([...RULES.terminalThemes].sort());
  });

  it('clamp numbers into range, like the server', () => {
    const s = normalizeSettings({ limits: { memoryLimitMB: 5_000_000, timeLimitSec: 99_999, outputLimitMB: 0 }, editor: { fontSize: 99 } });
    expect(s.limits).toEqual({
      memoryLimitMB: MEMORY_LIMIT_MAX_MB,
      timeLimitSec: RULES.timeLimitSec.max,
      outputLimitMB: RULES.outputLimitMB.min,
    });
    expect(s.editor.fontSize).toBe(RULES.fontSize.max);
  });

  it('drop invalid entries and keep the file version', () => {
    const s = normalizeSettings({
      version: 'abc',
      keybindings: { run: 'x'.repeat(70), save: 'Mod+S', 'bad id': 'K' },
      editor: { statusBarHidden: ['engine', 'engine', 'Bad'], accent: '#ABCDEF' },
      languages: { python: { flags: '-u', paths: [' /a ', '/a', 'rel/x'], skip: ['~/uv/', '*'] } },
    });
    expect(s.version).toBe('abc');
    expect(s.keybindings).toEqual({ save: 'Mod+S' });
    expect(s.editor.statusBarHidden).toEqual(['engine']);
    expect(s.editor.accent).toBe('#abcdef');
    expect(s.languages.python).toEqual({ flags: '-u', paths: ['/a'], skip: ['~/uv'] });
  });
});

describe('terminal font size', () => {
  it('is its own, 14 by default, and clamped into range', () => {
    expect(defaultSettings().terminal.fontSize).toBe(DEFAULT_FONT_SIZE);
    const s = defaultSettings();
    s.editor.fontSize = 20;
    s.terminal.fontSize = 12;
    expect(normalizeSettings(s).terminal.fontSize).toBe(12);
    s.terminal.fontSize = 99;
    expect(normalizeSettings(s).terminal.fontSize).toBe(RULES.fontSize.max);
  });
});
