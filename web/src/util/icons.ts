// Milli's own icons, drawn by hand on a 15 px grid, and the languages' marks for files.
import { languageName, type PAGE_LANGUAGES, pageLanguage } from '../languages';
import { h, svg } from './dom';

// Lines are 1.2 px wide with round ends. A straight line runs through the middle of a pixel
// (x.5), so on an ordinary screen it's one sharp pixel; filled only where a shape means "go" or
// "stop", or to show which part of a box is meant.
const box = '<rect x="1.5" y="2.5" width="12" height="10" rx="2.5"/>';
const page = '<path d="M8.5 1.5H4A1.5 1.5 0 0 0 2.5 3v9A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V5.5z"/>';
const folder =
  '<path d="M1.5 4A1.5 1.5 0 0 1 3 2.5h2.3c.4 0 .8.2 1.1.5l1.2 1.5H12A1.5 1.5 0 0 1 13.5 6v5a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 11z"/>';
const filled = 'fill="currentColor" stroke="none"';
const dot = (x: number, y: number, r = 1): string => `<circle cx="${x}" cy="${y}" r="${r}" ${filled}/>`;
/** The soft fill a button's icon gets while what it opens is open (.icon-soft, utilities.css). */
const soft = (d: string): string => `<path class="icon-soft" d="${d}"/>`;

/** Exported for its test. */
export const ICONS = {
  // The top bar.
  explorer: `${soft('M4 2.5h1.5v10H4A2.5 2.5 0 0 1 1.5 10V5A2.5 2.5 0 0 1 4 2.5z')}${box}<path d="M5.5 2.5v10"/>`,
  stopwatch: '<circle cx="7.5" cy="8.5" r="5"/><path d="M5.5 1.5h4"/><path class="stopwatch-hand" d="M7.5 8.5v-3"/>',
  hourglass:
    '<path d="M2.5 1.5h10M2.5 13.5h10M3.5 1.5v1.8c0 .8.3 1.5.9 2l3.1 2.2 3.1-2.2c.6-.5.9-1.2.9-2V1.5M3.5 13.5v-1.8c0-.8.3-1.5.9-2l3.1-2.2 3.1 2.2c.6.5.9 1.2.9 2v1.8"/>',
  terminal: `${soft('M4 2.5h7A2.5 2.5 0 0 1 13.5 5v5a2.5 2.5 0 0 1-2.5 2.5H4A2.5 2.5 0 0 1 1.5 10V5A2.5 2.5 0 0 1 4 2.5z')}${box}<path d="M4.5 5.5l2 2-2 2M8.5 9.5h2"/>`,
  board: `${soft('M9.8 2.7l2.5 2.5-7.3 7.3-3 .5.5-3z')}<path d="M9.8 2.7l2.5 2.5-7.3 7.3-3 .5.5-3zM8 4.5l2.5 2.5"/>`,
  layout: `${soft('M3 2.5h2A1.5 1.5 0 0 1 6.5 4v7A1.5 1.5 0 0 1 5 12.5H3A1.5 1.5 0 0 1 1.5 11V4A1.5 1.5 0 0 1 3 2.5z')}<rect x="1.5" y="2.5" width="5" height="10" rx="1.5"/><rect x="8.5" y="2.5" width="5" height="4" rx="1.5"/><rect x="8.5" y="8.5" width="5" height="4" rx="1.5"/>`,
  settings: `${soft('M9.5 2.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM5.5 8.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4z')}<path d="M1.5 4.5h6M11.5 4.5h2M1.5 10.5h2M7.5 10.5h6"/><circle cx="9.5" cy="4.5" r="2"/><circle cx="5.5" cy="10.5" r="2"/>`,
  logout: '<path d="M5.5 2.5H4A1.5 1.5 0 0 0 2.5 4v7A1.5 1.5 0 0 0 4 12.5h1.5M6.5 7.5h7M10.5 4.5l3 3-3 3"/>',
  play: `<path d="M4 3.2v8.6c0 .8.9 1.3 1.6.8l6.5-4.3c.6-.4.6-1.2 0-1.6L5.6 2.4C4.9 1.9 4 2.4 4 3.2z" ${filled}/>`,
  pause: `<rect x="4" y="3" width="2.5" height="9" rx="1" ${filled}/><rect x="8.5" y="3" width="2.5" height="9" rx="1" ${filled}/>`,
  stop: `<rect x="3" y="3" width="9" height="9" rx="2.25" ${filled}/>`,

  // Files.
  file: page,
  folder,
  newFile: `${page}<path d="M7.5 6.5v4M5.5 8.5h4"/>`,
  newFolder: `${folder}<path d="M7.5 6.5v4M5.5 8.5h4"/>`,
  openFolder:
    '<path d="M12.5 6.5V6A1.5 1.5 0 0 0 11 4.5H7.6L6.4 3a1.5 1.5 0 0 0-1.1-.5H3A1.5 1.5 0 0 0 1.5 4v7"/><path d="M1.5 11l1.6-3.6a1.5 1.5 0 0 1 1.4-.9h8.2a1 1 0 0 1 .9 1.4l-1.5 3.7a1.5 1.5 0 0 1-1.4.9H3A1.5 1.5 0 0 1 1.5 11z"/>',
  up: '<path d="M7.5 12.5v-9M4 7l3.5-3.5L11 7"/>',

  // The panels: Console (a prompt), Input (a field with its cursor), Tests (a flask) …
  prompt: '<path d="M2.5 4l3.5 3.5L2.5 11M7.5 11.5h5"/>',
  stdin: '<rect x="1.5" y="3.5" width="12" height="8" rx="2.5"/><path d="M4.5 6v3"/>',
  tests:
    '<path d="M4.5 1.5h6M5.5 1.5v3.9c0 .3-.1.6-.2.8l-3 5.2a1.4 1.4 0 0 0 1.2 2.1h8a1.4 1.4 0 0 0 1.2-2.1l-3-5.2a1.5 1.5 0 0 1-.2-.8V1.5M4 9.5h7"/>',
  stdout: '<path d="M2.5 3.5h10M2.5 7.5h10M2.5 11.5h5"/>',
  result: '<circle cx="7.5" cy="7.5" r="6"/><path d="M4.9 7.7l1.8 1.8 3.4-3.7"/>',
  changes: '<path d="M7.5 2.5v6M4.5 5.5h6M4.5 11.5h6"/>',

  // Panes: fold, maximise / restore, side by side / stacked, and where one can be put.
  fold: '<path d="M2.5 2.5v10M10.5 4.5l-3 3 3 3"/>',
  splitRight: `${box}<path d="M7.5 2.5v10"/>`,
  splitDown: `${box}<path d="M1.5 7.5h12"/>`,
  maximize:
    '<path d="M9.5 2.5H11A1.5 1.5 0 0 1 12.5 4v1.5M5.5 12.5H4A1.5 1.5 0 0 1 2.5 11V9.5M5.5 2.5H4A1.5 1.5 0 0 0 2.5 4v1.5M9.5 12.5H11a1.5 1.5 0 0 0 1.5-1.5V9.5"/>',
  restore:
    '<path d="M5.5 2.5V4A1.5 1.5 0 0 1 4 5.5H2.5M9.5 2.5V4A1.5 1.5 0 0 0 11 5.5h1.5M5.5 12.5V11A1.5 1.5 0 0 0 4 9.5H2.5M9.5 12.5V11A1.5 1.5 0 0 1 11 9.5h1.5"/>',
  dropdown: `${box}<path d="M4 2.5h7A2.5 2.5 0 0 1 13.5 5v1h-12V5A2.5 2.5 0 0 1 4 2.5z" ${filled}/><path d="M6 8.5L7.5 10 9 8.5"/>`,
  putBack: `${box}<path d="M8 7.5H3.5M5.5 5.5l-2 2 2 2M10.5 2.5v10"/>`,
  plLeft: `${box}<path d="M4 2.5h2.5v10H4A2.5 2.5 0 0 1 1.5 10V5A2.5 2.5 0 0 1 4 2.5z" ${filled}/>`,
  plRight: `${box}<path d="M8.5 2.5H11A2.5 2.5 0 0 1 13.5 5v5a2.5 2.5 0 0 1-2.5 2.5H8.5z" ${filled}/>`,
  /** For hiding the top bar. */
  plTop: `${box}<path d="M4 2.5h7A2.5 2.5 0 0 1 13.5 5v1h-12V5A2.5 2.5 0 0 1 4 2.5z" ${filled}/>`,
  plBottom: `${box}<path d="M1.5 8h12v2a2.5 2.5 0 0 1-2.5 2.5H4A2.5 2.5 0 0 1 1.5 10z" ${filled}/>`,
  plFloat: `${box}<rect x="6" y="6" width="5" height="4" rx="1" ${filled}/>`,

  // Small marks.
  close: '<path d="M4 4l7 7M11 4l-7 7"/>',
  /** For tabs and pills. */
  closeSmall: '<path d="M5 5l5 5M10 5l-5 5"/>',
  plus: '<path d="M7.5 3v9M3 7.5h9"/>',
  minus: '<path d="M3.5 7.5h8"/>',
  check: '<path d="M3 8l3 3 6-6.5"/>',
  chevronDown: '<path d="M4.5 6l3 3 3-3"/>',
  chevronUp: '<path d="M4.5 9l3-3 3 3"/>',
  chevronRight: '<path d="M6 4.5l3 3-3 3"/>',
  more: dot(3.5, 7.5) + dot(7.5, 7.5) + dot(11.5, 7.5),
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M3.5 9.5A2 2 0 0 1 1.5 7.5v-4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2"/>',
  search: '<circle cx="6.5" cy="6.5" r="4"/><path d="M9.5 9.5l3 3"/>',
  reset: '<path d="M2.5 2.5v3h3"/><path d="M2.8 5.5A5.3 5.3 0 1 1 2.3 8.2"/>',
  warning: `<path d="M6.6 2.3L1.7 10.9a1 1 0 0 0 .9 1.6h9.8a1 1 0 0 0 .9-1.6L8.4 2.3a1 1 0 0 0-1.8 0zM7.5 5.5v3"/>${dot(7.5, 10.5, 0.75)}`,

  // The status bar.
  code: '<path d="M5 4L1.5 7.5 5 11M10 4l3.5 3.5L10 11"/>',
  palette: '<path d="M7.5 1.5s4.5 4 4.5 7.3a4.5 4.5 0 0 1-9 0C3 5.5 7.5 1.5 7.5 1.5z"/>',
  moon: '<path d="M12.9 9.1A5.6 5.6 0 1 1 5.9 2.1a4.6 4.6 0 0 0 7 7z"/>',
  sun: '<circle cx="7.5" cy="7.5" r="2.5"/><path d="M7.5 1.5v1M7.5 12.5v1M1.5 7.5h1M12.5 7.5h1M3.3 3.3l.6.6M11.1 11.1l.6.6M3.3 11.7l.6-.6M11.1 3.9l.6-.6"/>',
  /** Milli can't be reached: a cloud, struck through. */
  disconnected: '<path d="M6 4a3.5 3.5 0 0 1 5 2.7 2.8 2.8 0 0 1 2 4M9.5 11.5H4.3a2.8 2.8 0 0 1-.8-5.5M2 2l11 11"/>',
} as const;

export type IconName = keyof typeof ICONS;

/**
 * The sizes an icon may have: 15 is its drawing, 30 twice that. The smaller ones are the same
 * drawing with less room around it, never scaled, which would blur it.
 */
export type IconSize = 9 | 11 | 13 | 15 | 30;

/** Parsed once per drawing and size; each use gets a copy (the explorer draws hundreds). */
const parsed = new Map<string, SVGElement>();

function draw(key: string, body: string, size: IconSize): SVGElement {
  key += `|${size}`;
  let el = parsed.get(key);
  if (!el) {
    const [start, side] = size === 30 ? [0, 15] : [(15 - size) / 2, size];
    el = svg(
      `<svg class="icon" width="${size}" height="${size}" viewBox="${start} ${start} ${side} ${side}" fill="none" stroke="currentColor" ` +
        `stroke-width="${size === 30 ? 1 : 1.2}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`,
    );
    parsed.set(key, el);
  }
  return el.cloneNode(true) as SVGElement;
}

export function icon(name: IconName, size: IconSize = 15): SVGElement {
  return draw(name, ICONS[name], size);
}

/** A language's mark; null for one this page doesn't know. */
export function languageMark(langId: string, size: IconSize = 15): SVGElement | null {
  const lang = pageLanguage(langId);
  return lang && draw(`language ${langId}`, lang.mark, size);
}

/** A language's or format's mark (or its initials when it has none), or a plain file icon when `langId` is undefined. */
export function fileIcon(langId: string | undefined): HTMLElement {
  if (!langId) return h('span', { class: 'file-icon generic' }, [icon('file')]);
  const mark = languageMark(langId);
  if (!mark) return h('span', { class: 'file-icon lang-badge', text: langId.slice(0, 2), attrs: { 'aria-hidden': 'true' } });
  return h('span', { class: 'file-icon', attrs: { role: 'img', 'aria-label': languageName(langId as (typeof PAGE_LANGUAGES)[number]) } }, [
    mark,
  ]);
}

export function folderIcon(): HTMLElement {
  return h('span', { class: 'file-icon folder' }, [icon('folder')]);
}
