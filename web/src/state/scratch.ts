// Scratch files: pick a language and a ready-to-run file opens at the top of the folder,
// named scratch.py, scratch-2.py, … (Java: Main.java, Main2.java, … after the class in it),
// with a little code that runs as it is. Rename it later, or never.
import * as api from '../api/client';
import { showToast, store } from './appState';
import { findLanguage } from './languages';
import { createFile } from './workspace';

/**
 * The next free scratch name in the folder's top level. A language whose starter code has a
 * class named after the file ({name}) gets a name that can be one.
 */
export function scratchName(starter: string, ext: string, taken: Set<string>): string {
  const named = starter.includes('{name}');
  for (let i = 1; ; i++) {
    const name = `${named ? 'Main' : 'scratch'}${i === 1 ? '' : named ? i : `-${i}`}${ext}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** A language's starter code for a file name, indented by `tabSize` (it comes with 4 spaces). */
export function starterCode(starter: string, fileName: string, tabSize: number): string {
  return starter
    .replaceAll('{name}', fileName.replace(/\.[^.]+$/, ''))
    .replace(/^( {4})+/gm, (indent) => ' '.repeat((indent.length / 4) * tabSize));
}

/** Creates a scratch file for a language, with its starter, and opens it. */
export async function newScratch(langId: string): Promise<void> {
  const lang = findLanguage(langId);
  const ext = lang?.extensions[0];
  if (!lang || !ext) return;
  try {
    const top = await api.getTree('');
    const taken = new Set(top.entries.map((e) => e.name.toLowerCase()));
    const name = scratchName(lang.starter, ext, taken);
    await createFile('', name, starterCode(lang.starter, name, store.get().settings.editor.tabSize));
  } catch (err) {
    showToast(`Couldn't create the file: ${api.errorMessage(err)}`);
  }
}
