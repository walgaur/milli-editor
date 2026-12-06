// Open documents, independent of the editor engine. Each document has its on-disk content
// (for the dirty check) and, once an engine is loaded, an engine session holding the live
// text, undo history and view state. Switching engines moves every document's text across.
import type { EditorEngine, EditorSession } from '../engines/engine';
import { getTab, updateTab } from './appState';

interface Doc {
  path: string;
  languageId: string;
  /** Content as last loaded from or saved to disk. */
  savedContent: string;
  /** Live text while no engine session exists (before the engine loads, or mid-switch). */
  text: string;
  session: EditorSession | null;
  /** Pending deferred "is it back to the saved text?" comparison. */
  cleanCheck: ReturnType<typeof setTimeout> | undefined;
}

/** Typing pause after which the full saved-vs-current comparison runs. */
const CLEAN_CHECK_DELAY_MS = 150;

const docs = new Map<string, Doc>();
let engine: EditorEngine | null = null;
const editListeners = new Set<(path: string) => void>();

/** Subscribes to edits of any document (e.g. to redraw the minimap). Keep listeners cheap. */
export function onDocumentEdit(listener: (path: string) => void): () => void {
  editListeners.add(listener);
  return () => editListeners.delete(listener);
}

function contentOf(doc: Doc): string {
  return doc.session ? doc.session.getValue() : doc.text;
}

function syncDirty(doc: Doc): void {
  const dirty = contentOf(doc) !== doc.savedContent;
  const tab = getTab(doc.path);
  if (tab && tab.dirty !== dirty) updateTab(doc.path, { dirty });
}

/**
 * Called on every edit, so it must stay cheap. An edit to a clean document marks it dirty at
 * once (no text read; a close or folder switch can never slip through unprompted). Whether
 * the edits led back to the saved text (e.g. after undo) needs a full comparison, which runs
 * once typing pauses instead of on every keystroke.
 */
function onEdit(doc: Doc): void {
  for (const listener of editListeners) listener(doc.path);
  const tab = getTab(doc.path);
  if (tab && !tab.dirty) updateTab(doc.path, { dirty: true });
  clearTimeout(doc.cleanCheck);
  doc.cleanCheck = setTimeout(() => {
    doc.cleanCheck = undefined;
    if (docs.get(doc.path) === doc) syncDirty(doc);
  }, CLEAN_CHECK_DELAY_MS);
}

function openSession(doc: Doc): void {
  if (engine) doc.session = engine.createSession(doc.text, doc.languageId, () => onEdit(doc));
}

function closeSession(doc: Doc): void {
  if (!doc.session) return;
  doc.text = doc.session.getValue();
  doc.session.dispose();
  doc.session = null;
}

/**
 * Replaces the editor engine (null detaches it). Open documents keep their text and dirty
 * state; undo history belongs to the old engine and is lost. (The editor puts the shown
 * document's cursor and scroll back; the other documents start at the top.)
 */
export function attachEngine(next: EditorEngine | null): void {
  for (const doc of docs.values()) closeSession(doc);
  engine?.dispose();
  engine = next;
  for (const doc of docs.values()) openSession(doc);
}

export function createDocument(path: string, content: string, languageId: string): void {
  disposeDocument(path);
  const doc: Doc = { path, languageId, savedContent: content, text: content, session: null, cleanCheck: undefined };
  docs.set(path, doc);
  openSession(doc);
}

/** The engine session for a document, if the engine has loaded. */
export function getSession(path: string): EditorSession | null {
  return docs.get(path)?.session ?? null;
}

export function getContent(path: string): string | undefined {
  const doc = docs.get(path);
  return doc ? contentOf(doc) : undefined;
}

/** Marks the given content (default: the current content) as what is on disk. */
export function markSaved(path: string, content?: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  doc.savedContent = content ?? contentOf(doc);
  syncDirty(doc);
}

/** Replaces the whole content as an undoable edit (a reload can be undone) and marks it saved. */
export function replaceContent(path: string, content: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  if (contentOf(doc) !== content) {
    if (doc.session) doc.session.replaceAll(content);
    else doc.text = content;
  }
  markSaved(path, content);
}

/** Sets the live text as an unsaved edit; what's on disk stays the saved content. */
export function setEditedContent(path: string, content: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  if (contentOf(doc) !== content) {
    if (doc.session) doc.session.replaceAll(content);
    else doc.text = content;
  }
  syncDirty(doc);
}

export function setDocumentLanguage(path: string, languageId: string): void {
  const doc = docs.get(path);
  if (!doc || doc.languageId === languageId) return;
  doc.languageId = languageId;
  doc.session?.setLanguage(languageId);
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
  clearTimeout(doc.cleanCheck);
  doc.session?.dispose();
  docs.delete(path);
}
