import { describe, expect, it } from 'vitest';
import { formatOf, PAGE_LANGUAGES, pageLanguage } from './languages';

// That every language is in the table is checked by its type; this is what a type can't see.
describe.each(PAGE_LANGUAGES)('%s', (id) => {
  const lang = pageLanguage(id);

  it("has CodeMirror's language", async () => {
    if (lang?.codemirror) expect(await lang.codemirror()).toBeTruthy();
  });
});

it('names every grammar file there is, and no other', () => {
  const there = Object.keys(import.meta.glob('./engines/vscode/grammars/*')).map((p) => p.split('/').pop());
  const named = PAGE_LANGUAGES.flatMap((id) => Object.values(pageLanguage(id)?.monaco?.grammars ?? {}));
  expect([...new Set(named)].sort()).toEqual(there.sort());
});

it('knows a format by the end of the name, or by the whole of it', () => {
  expect(formatOf('a/b/package.json')).toBe('json');
  expect(formatOf('README.MD')).toBe('markdown');
  expect(formatOf('.github/ci.yml')).toBe('yaml');
  expect(formatOf('x/Cargo.lock')).toBe('toml');
  expect(formatOf('.clang-format')).toBe('yaml');
  for (const other of ['a.py', 'json', 'notes.txt', 'yarn.lock', 'Makefile']) expect(formatOf(other)).toBeUndefined();
});

it('knows nothing of other languages', () => {
  expect(pageLanguage('plaintext')).toBeNull();
  expect(pageLanguage('toString')).toBeNull();
});
