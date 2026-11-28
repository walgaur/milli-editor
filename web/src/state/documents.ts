// Open documents: one Monaco text model per tab, plus saved-version tracking and view state.
import * as monaco from 'monaco-editor/editor/editor.api';
import { getTab, updateTab } from './appState';

interface Doc {
  path: string;
  model: monaco.editor.ITextModel;
  /** Alternative version id at the last load/save; equal to the current one means "clean". */
  savedVersionId: number;
  viewState: monaco.editor.ICodeEditorViewState | null;
  subscription: monaco.IDisposable;
}

const docs = new Map<string, Doc>();
let uriSeq = 0;

/** Hooks the editor uses to keep cursor/scroll stable when content is replaced from disk. */
export interface ReplaceHooks {
  before(path: string): void;
  after(path: string): void;
}

let replaceHooks: ReplaceHooks = { before: () => {}, after: () => {} };

export function setReplaceHooks(hooks: ReplaceHooks): void {
  replaceHooks = hooks;
}

function syncDirty(doc: Doc): void {
  const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersionId;
  const tab = getTab(doc.path);
  if (tab && tab.dirty !== dirty) updateTab(doc.path, { dirty });
}

export function createDocument(path: string, content: string, languageId: string): monaco.editor.ITextModel {
  disposeDocument(path);
  // URIs are opaque and unique so renames never collide with existing models.
  const uri = monaco.Uri.from({ scheme: 'milli', path: `/${++uriSeq}/${path}` });
  const model = monaco.editor.createModel(content, languageId, uri);
  const doc: Doc = {
    path,
    model,
    savedVersionId: model.getAlternativeVersionId(),
    viewState: null,
    subscription: model.onDidChangeContent(() => syncDirty(doc)),
  };
  docs.set(path, doc);
  return model;
}

export function getModel(path: string): monaco.editor.ITextModel | undefined {
  return docs.get(path)?.model;
}

export function getContent(path: string): string | undefined {
  return docs.get(path)?.model.getValue();
}

/** Current alternative version id (capture before an async save, pass to markSaved after). */
export function currentVersionId(path: string): number | undefined {
  return docs.get(path)?.model.getAlternativeVersionId();
}

/** Marks the given content version (default: current) as the one on disk. */
export function markSaved(path: string, versionId?: number): void {
  const doc = docs.get(path);
  if (!doc) return;
  doc.savedVersionId = versionId ?? doc.model.getAlternativeVersionId();
  syncDirty(doc);
}

/**
 * Replaces the whole content as an undoable edit (so the user can undo a reload)
 * and marks it as saved.
 */
export function replaceContent(path: string, content: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  if (doc.model.getValue() !== content) {
    replaceHooks.before(path);
    doc.model.pushStackElement();
    doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: content }], () => null);
    doc.model.pushStackElement();
    replaceHooks.after(path);
  }
  markSaved(path);
}

export function setDocumentLanguage(path: string, languageId: string): void {
  const doc = docs.get(path);
  if (doc && doc.model.getLanguageId() !== languageId) {
    monaco.editor.setModelLanguage(doc.model, languageId);
  }
}

export function saveViewState(path: string, state: monaco.editor.ICodeEditorViewState | null): void {
  const doc = docs.get(path);
  if (doc) doc.viewState = state;
}

export function getViewState(path: string): monaco.editor.ICodeEditorViewState | null {
  return docs.get(path)?.viewState ?? null;
}

/** Moves a document to a new path (after a rename on disk). */
export function renameDocument(from: string, to: string): void {
  const doc = docs.get(from);
  if (!doc) return;
  docs.delete(from);
  doc.path = to;
  docs.set(to, doc);
}

export function disposeDocument(path: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  doc.subscription.dispose();
  doc.model.dispose();
  docs.delete(path);
}
