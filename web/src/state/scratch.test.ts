import { describe, expect, it } from 'vitest';
import { scratchName, starterCode } from './scratch';

describe('scratchName', () => {
  it('takes the next free name', () => {
    expect(scratchName('python', '.py', new Set())).toBe('scratch.py');
    expect(scratchName('python', '.py', new Set(['scratch.py', 'scratch-2.py']))).toBe('scratch-3.py');
  });

  it('ignores case, like the file systems people copy folders to', () => {
    expect(scratchName('cpp', '.cpp', new Set(['scratch.cpp']))).toBe('scratch-2.cpp');
  });

  it('names Java files after a class', () => {
    expect(scratchName('java', '.java', new Set(['main.java']))).toBe('Main2.java');
  });
});

describe('starterCode', () => {
  it('gives Java the file name as its class', () => {
    expect(starterCode('java', 'Main2.java')).toContain('public class Main2 {');
  });

  it('is empty for a language without a starter', () => {
    expect(starterCode('rust', 'scratch.rs')).toBe('');
  });
});
