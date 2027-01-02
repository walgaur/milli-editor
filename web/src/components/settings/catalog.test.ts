import { describe, expect, it } from 'vitest';
import { FIELDS } from '../../state/settingsRules.gen';
import { ITEMS } from '../commandBar/items';
import { quickLabel, SETTINGS, type SettingDef } from './catalog';
import { resetText } from './reset';

const defs = Object.values(SETTINGS as Record<string, SettingDef>);

describe('the settings catalog', () => {
  it('has exactly one entry for every setting, so each has a place in Settings and is reset with its tab', () => {
    for (const { path } of FIELDS) {
      const entries = defs.filter((d) => 'setting' in d && d.setting === path);
      expect([path, entries.length]).toEqual([path, 1]);
    }
  });

  it('has every setting in the command bar', () => {
    const offered = ITEMS.map((i) => i.label);
    const elsewhere = [
      quickLabel(SETTINGS.languages), // "Open Settings: Languages"
      quickLabel(SETTINGS.shortcuts), // "Open Settings: Keyboard shortcuts"
      quickLabel(SETTINGS.shell), // among the actions
    ];
    const missing = defs
      .filter((d) => d.kind !== 'other' || d.setting)
      .map(quickLabel)
      .filter((label) => !offered.includes(label) && !offered.includes(`${label}…`) && !elsewhere.includes(label));
    expect(missing).toEqual([]);
  });

  it('takes ranges from the server’s rules', () => {
    expect([SETTINGS.autoSaveDelay.min, SETTINGS.autoSaveDelay.max]).toEqual([
      FIELDS.find((f) => f.path === 'editor.autoSaveDelay')?.min,
      FIELDS.find((f) => f.path === 'editor.autoSaveDelay')?.max,
    ]);
  });

  it('says what each tab’s Reset changes, from the entries on it', () => {
    expect(resetText('appearance')).toBe('Theme, accent colour, app font, app font size and animations');
    expect(resetText('layout')).toBe('Where the panes are, and the top bar (the layouts you saved stay)');
    expect(resetText('running')).toBe('Time limit, memory limit and output limit');
    expect(resetText('general')).toBe('System usage, the status bar’s items, git changes and the sign-out time');
  });
});
