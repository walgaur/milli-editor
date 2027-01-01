import { describe, expect, it } from 'vitest';
import { scratchName, starterCode } from './scratch';

const java = 'public class {name} {\n    // {name}\n}\n';

describe('scratchName', () => {
  it('takes the next free name', () => {
    expect(scratchName('print("Hello")\n', '.py', new Set())).toBe('scratch.py');
    expect(scratchName('print("Hello")\n', '.py', new Set(['scratch.py', 'scratch-2.py']))).toBe('scratch-3.py');
  });

  it('ignores case, like the file systems people copy folders to', () => {
    expect(scratchName('', '.cpp', new Set(['scratch.cpp']))).toBe('scratch-2.cpp');
  });

  it('gives a file named after its class a name a class can have', () => {
    expect(scratchName(java, '.java', new Set(['main.java']))).toBe('Main2.java');
  });
});

describe('starterCode', () => {
  it('puts the file name in', () => {
    expect(starterCode(java, 'Main2.java', 4)).toBe('public class Main2 {\n    // Main2\n}\n');
  });

  it('is indented by the tab size', () => {
    expect(starterCode('a {\n    b {\n        c    d\n\te', 'x', 2)).toBe('a {\n  b {\n    c    d\n\te');
  });
});
