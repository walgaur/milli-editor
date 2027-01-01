// Questions state asks the user. State doesn't build dialogs: the page registers how each
// question is asked (components/confirmDialog.ts, installPrompts) when it starts.

export type SaveChoice = 'save' | 'discard' | 'cancel';

export interface Prompts {
  /** Save / Don't Save / Cancel for a file with unsaved changes. */
  saveChanges(fileName: string): Promise<SaveChoice>;
  /** Replace files that already exist in a folder (their paths)? */
  replaceFiles(paths: string[]): Promise<boolean>;
  /** Switch folders although test cases, STDIN texts or the drawing couldn't be saved? */
  loseUnsaved(): Promise<boolean>;
}

// Until the page registers its dialogs, nothing is changed without asking.
let prompts: Prompts = {
  saveChanges: async () => 'cancel',
  replaceFiles: async () => false,
  loseUnsaved: async () => false,
};

export function setPrompts(p: Prompts): void {
  prompts = p;
}

export function askSaveChanges(fileName: string): Promise<SaveChoice> {
  return prompts.saveChanges(fileName);
}

export function askReplaceFiles(paths: string[]): Promise<boolean> {
  return prompts.replaceFiles(paths);
}

export function askLoseUnsaved(): Promise<boolean> {
  return prompts.loseUnsaved();
}
