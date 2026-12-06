// Scratch files: pick a language and a ready-to-run file opens at the top of the folder,
// named scratch.py, scratch-2.py, … (Java: Main.java, Main2.java, … since the class must
// match). Rename it later, or never.
import * as api from '../api/client';
import { showToast } from './appState';
import { findLanguage } from './languages';
import { createFile } from './workspace';

/** A little code to start from: it runs as it is, and the cursor's place is obvious. */
const STARTERS: Record<string, (name: string) => string> = {
  c: () => '#include <stdio.h>\n\nint main(void) {\n    printf("Hello\\n");\n    return 0;\n}\n',
  cpp: () => '#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    cout << "Hello\\n";\n    return 0;\n}\n',
  python: () => 'print("Hello")\n',
  javascript: () => 'console.log("Hello");\n',
  java: (name) => `public class ${name} {\n    public static void main(String[] args) {\n        System.out.println("Hello");\n    }\n}\n`,
};

/** The next free scratch name in the folder's top level, for a language's extension. */
export function scratchName(langId: string, ext: string, taken: Set<string>): string {
  if (langId === 'java') {
    for (let i = 1; ; i++) {
      const name = `Main${i === 1 ? '' : i}${ext}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
  }
  for (let i = 1; ; i++) {
    const name = `scratch${i === 1 ? '' : `-${i}`}${ext}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** The starter code for a file name (Java's class takes the file's name). */
export function starterCode(langId: string, fileName: string): string {
  return STARTERS[langId]?.(fileName.replace(/\.[^.]+$/, '')) ?? '';
}

/** Creates a scratch file for a language, with its starter, and opens it. */
export async function newScratch(langId: string): Promise<void> {
  const lang = findLanguage(langId);
  const ext = lang?.extensions[0];
  if (!lang || !ext) return;
  try {
    const top = await api.getTree('');
    const taken = new Set(top.entries.map((e) => e.name.toLowerCase()));
    const name = scratchName(langId, ext, taken);
    await createFile('', name, starterCode(langId, name));
  } catch (err) {
    showToast(`Couldn't create the file: ${api.errorMessage(err)}`);
  }
}
