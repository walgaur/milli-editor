import { describe, expect, it } from 'vitest';
import { languageLogoUrl, logoViewBox } from './icons';

describe('logoViewBox', () => {
  it('centres the ink in a square that it fills to the given share', () => {
    expect(logoViewBox([0, 0, 128, 128], 1)).toBe('0 0 128 128');
    expect(logoViewBox([0, 0, 100, 100], 0.5)).toBe('-50 -50 200 200');
    // The longer side decides; the shorter one is centred.
    expect(logoViewBox([10, 0, 50, 100], 1)).toBe('-15 0 100 100');
  });
});

describe('languageLogoUrl', () => {
  it('re-frames each logo and has none for unknown languages', () => {
    const url = decodeURIComponent(languageLogoUrl('c') ?? '');
    expect(url).toContain('viewBox="-16 -16 160 160"');
    expect(languageLogoUrl('brainfuck')).toBeNull();
  });
});
