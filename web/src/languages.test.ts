import { describe, expect, it } from 'vitest';
import { LANGUAGE_IDS, pageLanguage } from './languages';
import { languageLogoUrl } from './util/icons';

// That every language is in the table is checked by its type; this is what a type can't see.
describe.each(LANGUAGE_IDS)('%s', (id) => {
  const lang = pageLanguage(id);

  it('has a logo with a box to frame', () => {
    expect(decodeURIComponent(languageLogoUrl(id) ?? '')).toMatch(/<svg[^>]*viewBox="-?[\d.]+ /);
  });

  it("has CodeMirror's language", async () => {
    if (lang?.codemirror) expect(await lang.codemirror()).toBeTruthy();
  });
});

it('names every grammar file there is, and no other', () => {
  const there = Object.keys(import.meta.glob('./engines/vscode/grammars/*')).map((p) => p.split('/').pop());
  const named = LANGUAGE_IDS.flatMap((id) => Object.values(pageLanguage(id)?.monaco?.grammars ?? {}));
  expect([...new Set(named)].sort()).toEqual(there.sort());
});

it('knows nothing of other languages', () => {
  expect(pageLanguage('plaintext')).toBeNull();
  expect(pageLanguage('toString')).toBeNull();
});
