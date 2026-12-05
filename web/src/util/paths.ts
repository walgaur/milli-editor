// Helpers for workspace-relative, "/"-separated paths ("" is the workspace root).

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function joinPath(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

/** Lower-cased extension including the dot, e.g. ".cpp"; "" when there is none. */
export function extname(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i).toLowerCase();
}

/** True when `path` is `dir` itself or lies inside it. */
export function isWithin(path: string, dir: string): boolean {
  return dir === '' || path === dir || path.startsWith(`${dir}/`);
}

/** Rewrites the `from` prefix of `path` to `to` (for renames of files or folders). */
export function replacePrefix(path: string, from: string, to: string): string {
  if (path === from) return to;
  return to + path.slice(from.length);
}

/** Validates a single file/folder name typed by the user; returns an error message or null. */
export function validateName(name: string): string | null {
  if (name.trim() === '') return 'A name is required.';
  if (name === '.' || name === '..') return 'This name is not allowed.';
  if (/[\\/]/.test(name)) return 'Names cannot contain slashes.';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
  if (/[\u0000-\u001f<>:"|?*]/.test(name)) return 'Name contains invalid characters.';
  return null;
}

/**
 * An absolute path for display: the home folder shown as "~" ("/home/me/code" →
 * "~/code"). Paths outside home are shown as they are.
 */
export function displayPath(abs: string, home: string, sep: string): string {
  if (!home) return abs;
  if (abs === home) return '~';
  const prefix = home.endsWith(sep) ? home : home + sep;
  return abs.startsWith(prefix) ? `~${sep}${abs.slice(prefix.length)}` : abs;
}

/** The last segment of an absolute path ("/a/b" → "b"; a root stays as is). */
export function absBasename(abs: string, sep: string): string {
  const trimmed = abs.length > 1 && abs.endsWith(sep) ? abs.slice(0, -1) : abs;
  const i = trimmed.lastIndexOf(sep);
  return i === -1 || i === trimmed.length - 1 ? trimmed : trimmed.slice(i + 1);
}
