import { describe, expect, it } from 'vitest';
import { joinContent, splitContent } from './lineEndings';

describe('splitContent', () => {
  it('tells which line ending a file uses', () => {
    expect(splitContent('a\nb\n')).toEqual({ text: 'a\nb\n', ending: 'LF', mark: false });
    expect(splitContent('a\r\nb\r\n')).toEqual({ text: 'a\nb\n', ending: 'CRLF', mark: false });
    expect(splitContent('one line')).toEqual({ text: 'one line', ending: null, mark: false });
  });

  it('takes the one used most', () => {
    expect(splitContent('a\r\nb\r\nc\n').ending).toBe('CRLF');
    expect(splitContent('a\r\nb\nc\n').ending).toBe('LF');
    expect(splitContent('a\r\nb\n').ending).toBe('LF');
  });
});

it('gives back what it took apart', () => {
  for (const content of ['', 'x', 'a\nb', 'a\r\n\r\nb\r\n', '\uFEFFa\r\nb', '\uFEFFa\n']) {
    const { text, ending, mark } = splitContent(content);
    expect(text).not.toMatch(/[\r\uFEFF]/);
    expect(joinContent(text, ending ?? 'LF', mark)).toBe(content);
  }
});
