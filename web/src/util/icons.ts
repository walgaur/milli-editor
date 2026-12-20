// Inline SVG icons (stroke-based, 16px grid) and the languages' logos for files.
import cLogo from 'devicon/icons/c/c-original.svg?raw';
import cppLogo from 'devicon/icons/cplusplus/cplusplus-original.svg?raw';
import javaLogo from 'devicon/icons/java/java-original.svg?raw';
import jsLogo from 'devicon/icons/javascript/javascript-original.svg?raw';
import pythonLogo from 'devicon/icons/python/python-original.svg?raw';
import { h, svg } from './dom';

const wrap = (body: string, size = 16): string =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" ` +
  `stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

// One hand-drawn set on a 16 px grid: 1.5 px strokes, round ends and joins, rounded corners;
// filled only where a shape means "go" or "stop".
const ICONS = {
  // Terminal panel: split side by side / stacked, maximise / restore, drop-down / panel.
  splitRight: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M8 3v10"/>',
  splitDown: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M2 8h12"/>',
  maximize: '<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9.5 6.5M2.5 13.5l4-4"/>',
  restore: '<path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4"/>',
  dropdown: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M2 7.5h12M6.5 10l1.5 1 1.5-1"/>',
  dockBottom: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M2 9.5h12"/>',
  explorer: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M6.5 3v10"/>',
  logout: '<path d="M6.5 2.5h-2a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/><path d="M10 5l3 3-3 3M13 8H6.5"/>',
  settings: '<path d="M3 5h6M12 5h1M3 11h1M7 11h6"/><circle cx="10.5" cy="5" r="1.5"/><circle cx="5.5" cy="11" r="1.5"/>',
  newFile:
    '<path d="M9 2.5H5a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 5 13.5h3"/><path d="M9 2.5l3.5 3.5v2.5M9 2.5V6h3.5M12 10.5v4M10 12.5h4"/>',
  newFolder:
    '<path d="M8 13H3.5A1.5 1.5 0 0 1 2 11.5v-7A1.5 1.5 0 0 1 3.5 3h2.6l1.5 1.5h4.9A1.5 1.5 0 0 1 14 6v2"/><path d="M12 10v4.5M9.75 12.25h4.5"/>',
  openFolder:
    '<path d="M2 11.5v-7A1.5 1.5 0 0 1 3.5 3h2.6l1.5 1.5h4.4A1.5 1.5 0 0 1 13.5 6v.5"/><path d="M2 11.5l1.6-4A1.5 1.5 0 0 1 5 6.5h8.6a.9.9 0 0 1 .8 1.3l-1.6 4.4a1.5 1.5 0 0 1-1.4.8H3.5A1.5 1.5 0 0 1 2 11.5z"/>',
  play: '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="2" fill="currentColor"/>',
  sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>',
  moon: '<path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z"/>',
  close: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  more: '<circle cx="4" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="M10 10l3 3"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  chevronRight: '<path d="M6 4l4 4-4 4"/>',
  /** "Hide panel to the right" / "show panel from the right". */
  panelHide: '<path d="M4 4l4 4-4 4M8.5 4l4 4-4 4"/>',
  panelShow: '<path d="M12 4 8 8l4 4M7.5 4l-4 4 4 4"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>',
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
  palette:
    '<path d="M8 2a6 6 0 1 0 0 12c.9 0 1.2-.7.8-1.4-.5-.8.1-1.8 1-1.8H11a3 3 0 0 0 3-3C14 4.6 11.3 2 8 2z"/><circle cx="5.2" cy="7" r=".8" fill="currentColor" stroke="none"/><circle cx="7.8" cy="4.8" r=".8" fill="currentColor" stroke="none"/><circle cx="10.6" cy="6.4" r=".8" fill="currentColor" stroke="none"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5"/>',
  /** The drawing board: a scribble on a card. */
  board: '<rect x="2" y="3" width="12" height="10" rx="2.5"/><path d="M4.75 9.5c1.1-2 2.2-2.2 2.9-.9s1.9 1.3 3.6-1.4"/>',
  inout: '<path d="M2.5 5.5h8M8.5 3.5l2 2-2 2M13.5 10.5h-8M7.5 8.5l-2 2 2 2"/>',
  chevronDown: '<path d="M4 6l4 4 4-4"/>',
  chevronUp: '<path d="M4 10l4-4 4 4"/>',
  up: '<path d="M8 13V3M4 7l4-4 4 4"/>',
  folder: '<path d="M2 5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.5 1.5h4.9A1.5 1.5 0 0 1 14 6.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>',
  file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  reset: '<path d="M13 5.5A5.5 5.5 0 1 0 13.5 9"/><path d="M13.5 2.5v3h-3"/>',
  minus: '<path d="M3.5 8h9"/>',
  warning: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 6.5v3M8 11.5v.01"/>',
  stopwatch: '<circle cx="8" cy="9" r="5"/><path d="M8 6.5V9l1.5 1.5M6.5 2h3"/>',
  hourglass: '<path d="M4.5 2h7M4.5 14h7M5.5 2v2c0 2 5 2.5 5 4s-5 2-5 4v2M10.5 2v2c0 2-5 2.5-5 4s5 2 5 4v2"/>',
  branch:
    '<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="6" r="1.5"/><path d="M5 5.5v5M11 7.5c0 2-2 2.5-6 3"/>',
  changes: '<rect x="3" y="2" width="10" height="12" rx="2.5"/><path d="M8 4.5v4M6 6.5h4M6 11h4"/>',
  copy: '<rect x="5" y="5" width="8.5" height="8.5" rx="2"/><path d="M11 5V4a1.5 1.5 0 0 0-1.5-1.5h-5A1.5 1.5 0 0 0 3 4v5a1.5 1.5 0 0 0 1.5 1.5H5"/>',
  tests: '<path d="M3 4.5h10M3 8h6M3 11.5h4"/><path d="M10 11l1.5 1.5L14 9.5"/>',
  // Run panel modes: Console (a prompt), Input (into a tray).
  prompt: '<path d="M3 5l3 3-3 3M8.5 11.5h4.5"/>',
  stdin: '<path d="M8 2.5v7M5 6.5l3 3 3-3M2.5 10.5v1.5a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5v-1.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

/** Parsed once per name and size; each use gets a copy (the explorer draws hundreds). */
const parsed = new Map<string, SVGElement>();

export function icon(name: IconName, size = 16): SVGElement {
  const key = `${name}|${size}`;
  let el = parsed.get(key);
  if (!el) {
    el = svg(wrap(ICONS[name], size));
    parsed.set(key, el);
  }
  return el.cloneNode(true) as SVGElement;
}

/**
 * Each language's own logo (devicon, MIT; see THIRD_PARTY.md), drawn as an image so the
 * logos' gradient ids can't clash when a logo shows many times on one page.
 *
 * The logos fill their 128-unit boxes very differently (C's solid letter reaches every edge,
 * Python sits well inside), so each one is re-framed: `ink` is where the logo is drawn and
 * `fill` how much of the icon's box its longer side takes. Solid shapes look bigger than
 * open ones, so they get less.
 */
type Logo = { name: string; svg: string; ink: [x: number, y: number, w: number, h: number]; fill: number };

const LANGUAGE_LOGOS: Record<string, Logo> = {
  c: { name: 'C', svg: cLogo, ink: [3, 0, 122, 128], fill: 0.8 },
  cpp: { name: 'C++', svg: cppLogo, ink: [6.5, 0, 113.75, 128], fill: 0.92 },
  python: { name: 'Python', svg: pythonLogo, ink: [12.75, 12.25, 102.5, 110.75], fill: 0.88 },
  javascript: { name: 'JavaScript', svg: jsLogo, ink: [1.25, 1.25, 125.5, 125.5], fill: 0.8 },
  java: { name: 'Java', svg: javaLogo, ink: [18, 1.5, 92, 125], fill: 1 },
};

/** A square viewBox with the logo's ink centred in it, taking `fill` of its side. */
export function logoViewBox(ink: Logo['ink'], fill: number): string {
  const [x, y, w, h] = ink;
  const side = Math.max(w, h) / fill;
  const r = (n: number) => Math.round(n * 100) / 100;
  return `${r(x + w / 2 - side / 2)} ${r(y + h / 2 - side / 2)} ${r(side)} ${r(side)}`;
}

const logoUrls = new Map<string, string>();

/** The logo as a data: URL. Python's soft shadow is left out: a smudge at 16 px. */
export function languageLogoUrl(langId: string): string | null {
  const logo = LANGUAGE_LOGOS[langId];
  if (!logo) return null;
  let url = logoUrls.get(langId);
  if (!url) {
    const svg = logo.svg
      .replace(/<radialGradient[\s\S]*?<\/radialGradient>/g, '')
      .replace(/<path[^>]*opacity="\.444"[^>]*\/>/g, '')
      .replace(/viewBox="[^"]*"/, `viewBox="${logoViewBox(logo.ink, logo.fill)}"`)
      .trim();
    url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    logoUrls.set(langId, url);
  }
  return url;
}

/** A language's logo (or its initials when it has none), or a plain file icon when `langId` is undefined. */
export function fileIcon(langId: string | undefined): HTMLElement {
  if (!langId) {
    const el = h('span', { class: 'file-icon generic' });
    el.append(icon('file', 14));
    return el;
  }
  const url = languageLogoUrl(langId);
  if (!url) return h('span', { class: 'file-icon lang-badge', text: langId.slice(0, 2), attrs: { 'aria-hidden': 'true' } });
  const el = h('span', { class: 'file-icon lang-logo', attrs: { role: 'img', 'aria-label': LANGUAGE_LOGOS[langId].name } });
  el.style.backgroundImage = `url("${url}")`;
  return el;
}

export function folderIcon(): HTMLElement {
  const el = h('span', { class: 'file-icon folder' });
  el.append(icon('folder', 14));
  return el;
}
