// Language resolution for files: extension detection and per-file overrides.
import * as api from '../api/client';
import type { Language } from '../api/types';
import { type FormatId, formatOf } from '../languages';
import { extname } from '../util/paths';
import { absolutePath, showToast, store } from './appState';
import { settingsSaved, updateSettings } from './settings';

export function findLanguage(id: string | undefined): Language | undefined {
  if (!id) return undefined;
  return store.get().languages.find((l) => l.id === id);
}

/** Language detected from the file extension, if any. */
export function detectLanguage(relPath: string): Language | undefined {
  const ext = extname(relPath);
  if (!ext) return undefined;
  return store.get().languages.find((l) => l.extensions.some((e) => e.toLowerCase() === ext));
}

/** The per-file override, if one is set. */
export function overrideFor(relPath: string): Language | undefined {
  const key = absolutePath(relPath);
  return key ? findLanguage(store.get().overrides[key]) : undefined;
}

/** Override if set, otherwise the detected language. */
export function effectiveLanguage(relPath: string): Language | undefined {
  return overrideFor(relPath) ?? detectLanguage(relPath);
}

/** The format of a file that's written but not run (JSON, Markdown…), unless it was given a language. */
export function effectiveFormat(relPath: string): FormatId | undefined {
  return effectiveLanguage(relPath) ? undefined : formatOf(relPath);
}

/** What kind of text a file is: its language's id or its format's. Nothing for plain text. */
export function fileKind(relPath: string): string | undefined {
  return effectiveLanguage(relPath)?.id ?? formatOf(relPath);
}

/** What the editor colours a file as: an id every engine understands. */
export function highlightLanguageId(relPath: string): string {
  return fileKind(relPath) ?? 'plaintext';
}

/** Counts refreshLanguages calls, so an answer that arrives after a newer ask is dropped. */
let asked = 0;

/**
 * Asks the server again which compilers/interpreters it finds (after a setting changed).
 * `rescan` makes it look on disk again instead of reusing its last look (the ↻ button).
 */
export async function refreshLanguages(rescan = false): Promise<void> {
  const ask = ++asked;
  await settingsSaved();
  try {
    const languages = await api.getLanguages(rescan);
    // Only the latest ask's answer counts: an older one would bring back an earlier pick.
    if (ask === asked) applyLanguages(languages);
  } catch {
    // Keep the old list; the next change or reload tries again.
  }
}

/** Takes a language list from the server. A picked version that's gone: back to Latest, said once. */
export function applyLanguages(languages: Language[]): void {
  store.set({ languages });
  const gone = languages.filter((l) => l.pinMissing && store.get().settings.languages[l.id]?.program);
  if (gone.length === 0) return;
  updateSettings((d) => {
    for (const l of gone) {
      const ls = d.languages[l.id];
      if (ls) delete ls.program;
    }
  });
  for (const l of gone) {
    const latest = l.versions[0];
    showToast(
      latest
        ? `The ${l.name} version you picked isn't there any more: using ${latest.label}, the latest.`
        : `The ${l.name} version you picked isn't there any more.`,
      'info',
    );
  }
  void refreshLanguages();
}

/** Picks the version a language runs with (null = Latest). Shown at once; the server confirms. */
export function pickVersion(lang: Language, versionId: string | null): void {
  updateSettings((d) => {
    const ls = (d.languages[lang.id] ??= { flags: lang.defaultFlags });
    if (versionId === null) delete ls.program;
    else ls.program = versionId;
  });
  const id = versionId ?? lang.versions[0]?.id ?? '';
  store.update((s) => ({ languages: s.languages.map((l) => (l.id === lang.id ? { ...l, selected: id } : l)) }));
  void refreshLanguages();
}

/** Whether a version was picked for the language (else it follows Latest). */
export function isPinned(lang: Language): boolean {
  return !!store.get().settings.languages[lang.id]?.program;
}
