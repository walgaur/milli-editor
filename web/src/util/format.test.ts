import { describe, expect, it } from 'vitest';
import { formatBytes, formatMs, formatPeak } from './format';

describe('formatBytes', () => {
  it.each([
    [512, '512 B'],
    [1536, '1.5 KB'],
    [812 * 1024, '812 KB'],
    [4.2 * 1024 ** 2, '4.2 MB'],
    [124 * 1024 ** 2, '124 MB'],
    [1.25 * 1024 ** 3, '1.3 GB'],
    [150 * 1024 ** 3, '150 GB'],
  ])('%d bytes → %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe('formatMs', () => {
  it('uses ms below a second and seconds above', () => {
    expect(formatMs(41)).toBe('41 ms');
    expect(formatMs(1250)).toBe('1.25 s');
  });
});

describe('formatPeak', () => {
  it('marks a measurement that is only an upper bound', () => {
    expect(formatPeak({ peakMemoryBytes: 3.1 * 1024 ** 2, peakMemoryAtMost: true })).toBe('≤ 3.1 MB');
    expect(formatPeak({ peakMemoryBytes: 3.1 * 1024 ** 2, peakMemoryAtMost: false })).toBe('3.1 MB');
  });

  it('is null when nothing was measured', () => {
    expect(formatPeak({ peakMemoryBytes: null, peakMemoryAtMost: false })).toBeNull();
  });
});
