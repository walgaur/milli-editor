// Open documents, independent of the editor engine. Each document has its on-disk content
// (for the dirty check) and, once an engine is loaded, an engine session holding the live text
// and undo history, and a place in it (cursor, scroll) for each tab that shows it. Switching
// engines moves every document's text across.
// How a file is indented is decided here too: as its text is, else as its language and the
// setting say, with the size picked for it over both.
// The engines' text has "\n" only; the file's own line endings are kept here (lineEndings.ts).
import type { EditorEngine, EditorPlace, EditorSession } from '../engines/engine';
import { pageLanguage } from '../languages';
import { createEmitter } from '../util/emitter';
import { detectIndentation, type Indentation } from '../util/indentation';
import { joinContent, type LineEnding, splitContent } from '../util/lineEndings';
import { fileAt, store, updateFile } from './appState';
import { pickedTabSize, setPickedTabSize } from './pickedTabSizes';

interface Doc {
  path: string;
  languageId: string;
  /** Content as last loaded from or saved to disk, and its text and line ending. */
  savedContent: string;
  savedText: string;
  savedEnding: LineEnding;
  /** How its lines end when it's saved, and whether it starts with a byte order mark. */
  ending: LineEnding;
  mark: boolean;
  /** How the text it was loaded with is indented. */
  found: ReturnType<typeof detectIndentation>;
  /** Live text while no engine session exists (before the engine loads, or mid-switch). */
  text: string;
  session: EditorSession | null;
  /** Where each tab that has shown it is in it. They go with the session. */
  places: Map<string, EditorPlace>;
  /** Pending deferred "is it back to the saved text?" comparison. */
  cleanCheck: ReturnType<typeof setTimeout> | undefined;
}

/** Typing pause after which the full saved-vs-current comparison runs. */
const CLEAN_CHECK_DELAY_MS = 150;

const docs = new Map<string, Doc>();
let engine: EditorEngine | null = null;
const edits = createEmitter<string>();

/** Subscribes to edits of any document (e.g. to redraw the minimap). Keep listeners cheap. */
export function onDocumentEdit(listener: (path: string) => void): () => void {
  return edits.on(listener);
}

function textOf(doc: Doc): string {
  return doc.session ? doc.session.getValue() : doc.text;
}

function isEdited(doc: Doc, text: string): boolean {
  return text !== doc.savedText || (doc.ending !== doc.savedEnding && text.includes('\n'));
}

/** What saving writes. Unedited, that's exactly what is on disk (also with mixed line endings). */
function contentOf(doc: Doc): string {
  const text = textOf(doc);
  return isEdited(doc, text) ? joinContent(text, doc.ending, doc.mark) : doc.savedContent;
}

/** Notes what is on disk now. */
function setSaved(doc: Doc, content: string): void {
  const { text, ending } = splitContent(content);
  doc.savedContent = content;
  doc.savedText = text;
  doc.savedEnding = ending ?? doc.ending;
}

function setText(doc: Doc, text: string): void {
  if (textOf(doc) === text) return;
  if (doc.session) doc.session.replaceAll(text);
  else doc.text = text;
}

/** Shows in the tab whether the document is edited, and its line ending. */
function syncFile(doc: Doc): void {
  const dirty = isEdited(doc, textOf(doc));
  const file = fileAt(doc.path);
  if (file && (file.dirty !== dirty || file.lineEnding !== doc.ending)) updateFile(doc.path, { dirty, lineEnding: doc.ending });
}

function indentationOf(doc: Doc): Indentation {
  return {
    tabs: doc.found?.tabs ?? pageLanguage(doc.languageId)?.tabs ?? false,
    size: pickedTabSize(doc.path) ?? doc.found?.size ?? store.get().settings.editor.tabSize,
  };
}

/** Gives the editor and the tab the document's indentation. */
function syncIndentation(doc: Doc): void {
  const indentation = indentationOf(doc);
  doc.session?.setIndentation(indentation);
  const shown = fileAt(doc.path)?.indentation;
  if (shown && (shown.tabs !== indentation.tabs || shown.size !== indentation.size)) updateFile(doc.path, { indentation });
}

/** The tab size setting changed: files whose own isn't known follow it. */
export function tabSizeChanged(): void {
  for (const doc of docs.values()) syncIndentation(doc);
}

/** Sets an open file's tab size. Its text stays as it is: this is about what's typed next. */
export function setTabSize(path: string, size: number): void {
  const doc = docs.get(path);
  if (!doc) return;
  setPickedTabSize(path, size);
  syncIndentation(doc);
}

/**
 * Called on every edit, so it must stay cheap. An edit to a clean document marks it dirty at
 * once (no text read; a close or folder switch can never slip through unprompted). Whether
 * the edits led back to the saved text (e.g. after undo) needs a full comparison, which runs
 * once typing pauses instead of on every keystroke.
 */
function onEdit(doc: Doc): void {
  edits.emit(doc.path);
  const file = fileAt(doc.path);
  if (file && !file.dirty) updateFile(doc.path, { dirty: true });
  clearTimeout(doc.cleanCheck);
  doc.cleanCheck = setTimeout(() => {
    doc.cleanCheck = undefined;
    if (docs.get(doc.path) === doc) syncFile(doc);
  }, CLEAN_CHECK_DELAY_MS);
}

function openSession(doc: Doc): void {
  if (engine) doc.session = engine.createSession(doc.text, doc.languageId, indentationOf(doc), () => onEdit(doc));
}

function closeSession(doc: Doc): void {
  if (!doc.session) return;
  doc.text = doc.session.getValue();
  doc.session.dispose();
  doc.session = null;
  doc.places.clear();
}

/**
 * Replaces the editor engine (null detaches it). Open documents keep their text and dirty
 * state; undo history belongs to the old engine and is lost. (Each pane puts the cursor and
 * scroll of what it shows back; the other documents start at the top.) Nothing may be shown
 * in the old engine's views any more.
 */
export function attachEngine(next: EditorEngine | null): void {
  for (const doc of docs.values()) closeSession(doc);
  engine?.dispose();
  engine = next;
  for (const doc of docs.values()) openSession(doc);
}

export function createDocument(path: string, content: string, languageId: string): void {
  disposeDocument(path);
  const { text, ending, mark } = splitContent(content);
  const own = ending ?? 'LF';
  const doc: Doc = {
    path,
    languageId,
    savedContent: content,
    savedText: text,
    savedEnding: own,
    ending: own,
    mark,
    found: detectIndentation(text),
    text,
    session: null,
    places: new Map(),
    cleanCheck: undefined,
  };
  docs.set(path, doc);
  openSession(doc);
  syncFile(doc);
  syncIndentation(doc);
}

/** A tab's place in the document it shows, made the first time it's asked for; null until an engine has loaded. */
export function getPlace(path: string, tab: string): EditorPlace | null {
  const doc = docs.get(path);
  if (!doc?.session) return null;
  let place = doc.places.get(tab);
  if (!place) {
    place = doc.session.place();
    doc.places.set(tab, place);
  }
  return place;
}

/** A second view of a file starts where the first one is. */
export function copyPlace(path: string, from: string, to: string): void {
  const doc = docs.get(path);
  const place = doc?.places.get(from);
  if (doc?.session && place) doc.places.set(to, doc.session.place(place));
}

/** A tab closed (no view shows its place any more). */
export function dropPlace(path: string, tab: string): void {
  const places = docs.get(path)?.places;
  places?.get(tab)?.dispose();
  places?.delete(tab);
}

export function getContent(path: string): string | undefined {
  const doc = docs.get(path);
  return doc ? contentOf(doc) : undefined;
}

/** Marks the given content (default: the current content) as what is on disk. */
export function markSaved(path: string, content?: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  setSaved(doc, content ?? contentOf(doc));
  syncFile(doc);
}

/** Replaces the whole content with what's on disk, as an undoable edit (a reload can be undone). */
export function replaceContent(path: string, content: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  const { text, ending, mark } = splitContent(content);
  doc.ending = ending ?? doc.ending;
  doc.mark = mark;
  setText(doc, text);
  setSaved(doc, content);
  syncFile(doc);
  doc.found = detectIndentation(text) ?? doc.found;
  syncIndentation(doc);
}

/** Sets the live text as an unsaved edit; what's on disk stays the saved content. */
export function setEditedContent(path: string, content: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  const { text, ending, mark } = splitContent(content);
  doc.ending = ending ?? doc.ending;
  doc.mark ||= mark;
  setText(doc, text);
  syncFile(doc);
  doc.found = detectIndentation(text) ?? doc.found;
  syncIndentation(doc);
}

/** Changes how the file's lines end, as an unsaved edit. */
export function setLineEnding(path: string, ending: LineEnding): void {
  const doc = docs.get(path);
  if (!doc || doc.ending === ending) return;
  doc.ending = ending;
  syncFile(doc);
  edits.emit(path); // autosave saves it like any edit
}

export function setDocumentLanguage(path: string, languageId: string): void {
  const doc = docs.get(path);
  if (!doc || doc.languageId === languageId) return;
  doc.languageId = languageId;
  doc.session?.setLanguage(languageId);
  syncIndentation(doc);
}

/** Moves a document to a new path (after a rename on disk). */
export function renameDocument(from: string, to: string): void {
  const doc = docs.get(from);
  if (!doc) return;
  docs.delete(from);
  doc.path = to;
  setPickedTabSize(to, pickedTabSize(from));
  setPickedTabSize(from, undefined);
  docs.set(to, doc);
}

export function disposeDocument(path: string): void {
  const doc = docs.get(path);
  if (!doc) return;
  clearTimeout(doc.cleanCheck);
  setPickedTabSize(path, undefined);
  doc.session?.dispose();
  docs.delete(path);
}
