// A file's line endings and byte order mark (an invisible character some Windows programs
// write first). The editors only see "\n" text without the mark: each would otherwise change
// them in its own way. What the file has is put back when its text is saved.

/** "\n" (Linux, macOS) or "\r\n" (Windows). */
export type LineEnding = 'LF' | 'CRLF';

const MARK = '\uFEFF';

export interface FileText {
  /** With "\n" only, and no byte order mark. */
  text: string;
  /** The one used most (null: a single line, so none). */
  ending: LineEnding | null;
  mark: boolean;
}

/** Takes a file's content apart. */
export function splitContent(content: string): FileText {
  const mark = content.startsWith(MARK);
  const body = mark ? content.slice(1) : content;
  if (!body.includes('\r')) return { text: body, ending: body.includes('\n') ? 'LF' : null, mark };
  const text = body.replace(/\r\n?/g, '\n');
  const windows = body.split('\r\n').length - 1;
  const all = text.split('\n').length - 1;
  return { text, ending: windows > all / 2 ? 'CRLF' : 'LF', mark };
}

/** The content to save for an editor's text. */
export function joinContent(text: string, ending: LineEnding, mark: boolean): string {
  return (mark ? MARK : '') + (ending === 'CRLF' ? text.replaceAll('\n', '\r\n') : text);
}
