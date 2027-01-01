import { describe, expect, it } from 'vitest';
import { detectIndentation } from './indentation';

const spaces = (size: number | null) => ({ tabs: false, size });

describe('detectIndentation', () => {
  it('finds the step of a file indented with spaces', () => {
    expect(detectIndentation('def f():\n  if x:\n    return 1\n  return 2\n')).toEqual(spaces(2));
    expect(detectIndentation('int main() {\n    for (;;) {\n        f();\n    }\n}\n')).toEqual(spaces(4));
    expect(detectIndentation('a {\n        b {\n                c\n')).toEqual(spaces(8));
    expect(detectIndentation('a {\n   b {\n      c\n')).toEqual(spaces(3));
  });

  it('finds tabs, also with some lines aligned by spaces', () => {
    expect(detectIndentation('def f():\n\tif x:\n\t\treturn 1\n\treturn g(1,\n            2)\n')).toEqual({ tabs: true, size: null });
  });

  it('isn’t misled by comments, aligned arguments, blank lines or jumps back', () => {
    expect(detectIndentation('if x:\n  f(a,\n      b)\n')).toEqual(spaces(2));
    const text =
      '/*\n * a\n * b\n */\nint f() {\n  if (x) {\n    while (y) {\n      g(a,\n        b);\n\n   \n    }\n  }\n}\nint h() {\n  i();\n}\n';
    expect(detectIndentation(text)).toEqual(spaces(2));
  });

  it('says nothing about a file without indentation', () => {
    expect(detectIndentation('')).toBeNull();
    expect(detectIndentation('x = 1\n\ny = 2\n')).toBeNull();
    expect(detectIndentation('/*\n * a\n */\n')).toBeNull();
    expect(detectIndentation('x = [1,\n     2]\n')).toEqual(spaces(null));
  });
});
