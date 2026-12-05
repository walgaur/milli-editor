// Inline SVG icons (stroke-based, 16px grid) and language badges for the file tree.
import { h, svg } from './dom';

const wrap = (body: string, size = 16): string =>
  `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" ` +
  `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  // Terminal panel: split side by side / stacked, maximise / restore, drop-down / panel.
  splitRight: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M8 2.5v11"/>',
  splitDown: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 8h12"/>',
  maximize: '<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/>',
  restore: '<path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5 14 2M6.5 9.5 2 14"/>',
  dropdown: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 7.5h12"/><path d="M6 10.5 8 12l2-1.5"/>',
  dockBottom: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 9.5h12"/>',
  explorer: '<path d="M3 2.5h6l3 3v8H3z"/><path d="M9 2.5v3h3"/><path d="M5.5 8.5h4M5.5 11h4"/>',
  // 8-tooth gear outline (outer r=7, root r=5.3) around a hub; distinct from the sun icon.
  settings:
    '<path d="M13.15 6.76 14.94 7.12 14.94 8.88 13.15 9.24 12.52 10.77 13.53 12.29 12.29 13.53 10.77 12.52 9.24 13.15 8.88 14.94 7.12 14.94 6.76 13.15 5.23 12.52 3.71 13.53 2.47 12.29 3.48 10.77 2.85 9.24 1.06 8.88 1.06 7.12 2.85 6.76 3.48 5.23 2.47 3.71 3.71 2.47 5.23 3.48 6.76 2.85 7.12 1.06 8.88 1.06 9.24 2.85 10.77 3.48 12.29 2.47 13.53 3.71 12.52 5.23Z"/><circle cx="8" cy="8" r="2.2"/>',
  newFile: '<path d="M3.5 1.5h5l3 3v4"/><path d="M8.5 1.5v3h3"/><path d="M3.5 1.5v13h5"/><path d="M12 10.5v4M10 12.5h4"/>',
  newFolder: '<path d="M1.5 3.5h4l1.5 1.5h7.5v3"/><path d="M1.5 3.5v9h7"/><path d="M12 9.5v5M9.5 12h5"/>',
  openFolder: '<path d="M1.5 3.5h4l1.5 1.5h6v2"/><path d="M1.5 3.5v9l2-5.5h11l-2 5.5h-11"/>',
  play: '<path d="M4.5 2.8v10.4L13 8z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.2" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1"/>',
  moon: '<path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  more: '<circle cx="3.5" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12.5" cy="8" r=".6"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.4 3.4"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  chevronRight: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  /** "Hide panel to the right" / "show panel from the right". */
  panelHide: '<path d="M4 3.5 8.5 8 4 12.5M8.5 3.5 13 8l-4.5 4.5"/>',
  panelShow: '<path d="M12 3.5 7.5 8l4.5 4.5M7.5 3.5 3 8l4.5 4.5"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5"/>',
  code: '<path d="M5 4 1.5 8 5 12M11 4l3.5 4L11 12"/>',
  palette:
    '<circle cx="5" cy="6.5" r="1"/><circle cx="8.5" cy="4.5" r="1"/><circle cx="11.5" cy="7" r="1"/><path d="M8 1.5a6.5 6.5 0 1 0 0 13c1 0 1.3-.8.9-1.6-.5-.9.1-1.9 1.1-1.9H12a2.5 2.5 0 0 0 2.5-2.5C14.5 4.4 11.6 1.5 8 1.5z"/>',
  terminal: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4.5 6.2 6.6 8l-2.1 1.8M8.2 10.2h3.3"/>',
  inout: '<path d="M2 5.5h9M8.6 3.2 11 5.5 8.6 7.8M14 10.5H5M7.4 8.2 5 10.5l2.4 2.3"/>',
  chevronDown: '<path d="M3.5 6 8 10.5 12.5 6"/>',
  chevronUp: '<path d="M3.5 10 8 5.5 12.5 10"/>',
  up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>',
  folder: '<path d="M1.5 3.5h4.5l1.5 1.5h7v8h-13z"/>',
  file: '<path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3"/>',
  reset: '<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9"/><path d="M2.5 2v3h3"/>',
  minus: '<path d="M3 8h10"/>',
  warning: '<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3.5M8 12v.01"/>',
  stopwatch: '<circle cx="8" cy="8.9" r="5.1"/><path d="M8 8.9V6.4M6.4 1.9h3.2M12 4.6l.9-.9"/>',
  hourglass:
    '<path d="M4.2 1.9h7.6M4.2 14.1h7.6M5.3 1.9v1.8C5.3 6 10.7 6.4 10.7 8s-5.4 2-5.4 4.3v1.8M10.7 1.9v1.8C10.7 6 5.3 6.4 5.3 8s5.4 2 5.4 4.3v1.8"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 16): SVGElement {
  return svg(wrap(ICONS[name], size));
}

/** Badge colors for known language ids; unknown ids get a neutral badge with their initials. */
const LANGUAGE_BADGES: Record<string, { label: string; color: string }> = {
  c: { label: 'C', color: '#5c8dd6' },
  cpp: { label: 'C++', color: '#9b6bd6' },
  python: { label: 'Py', color: '#e0b43a' },
  javascript: { label: 'JS', color: '#5fa04e' },
  java: { label: 'Jv', color: '#e76f00' },
};

/** A small colored badge for a language id, or a generic file icon when `langId` is undefined. */
export function fileIcon(langId: string | undefined): HTMLElement {
  if (!langId) {
    const el = h('span', { class: 'file-icon generic' });
    el.append(icon('file', 14));
    return el;
  }
  const badge = LANGUAGE_BADGES[langId] ?? { label: langId.slice(0, 2), color: 'var(--text-muted)' };
  const el = h('span', { class: 'file-icon lang-badge', text: badge.label });
  el.style.color = badge.color;
  return el;
}

export function folderIcon(): HTMLElement {
  const el = h('span', { class: 'file-icon folder' });
  el.append(icon('folder', 14));
  return el;
}
