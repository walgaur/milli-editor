// Terminal colour themes. "editor" takes the editor's background and text colour with VS
// Code's terminal colours for a dark or light background; the rest are well-known palettes.
import type { ITheme } from '@xterm/xterm';
import type { EditorColors } from '../engines/engine';

type Ansi = [string, string, string, string, string, string, string, string];

function palette(bg: string, fg: string, cursor: string, selection: string, normal: Ansi, bright: Ansi): ITheme {
  const [black, red, green, yellow, blue, magenta, cyan, white] = normal;
  const [bBlack, bRed, bGreen, bYellow, bBlue, bMagenta, bCyan, bWhite] = bright;
  return {
    background: bg,
    foreground: fg,
    cursor,
    cursorAccent: bg,
    selectionBackground: selection,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bBlack,
    brightRed: bRed,
    brightGreen: bGreen,
    brightYellow: bYellow,
    brightBlue: bBlue,
    brightMagenta: bMagenta,
    brightCyan: bCyan,
    brightWhite: bWhite,
  };
}

const VSCODE_DARK: [Ansi, Ansi] = [
  ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5'],
  ['#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#e5e5e5'],
];
const VSCODE_LIGHT: [Ansi, Ansi] = [
  ['#000000', '#cd3131', '#00bc00', '#949800', '#0451a5', '#bc05bc', '#0598bc', '#555555'],
  ['#666666', '#cd3131', '#14ce14', '#b5ba00', '#0451a5', '#bc05bc', '#0598bc', '#a5a5a5'],
];

const SOLARIZED: [Ansi, Ansi] = [
  ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5'],
  ['#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
];

export const PALETTES: Record<string, ITheme> = {
  'one-dark': palette(
    '#282c34',
    '#abb2bf',
    '#528bff',
    '#3e4451',
    ['#3f4451', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#d7dae0'],
    ['#4f5666', '#ff7b86', '#b1e18b', '#efb074', '#67cdff', '#e48bff', '#63d4e0', '#e6e6e6'],
  ),
  dracula: palette(
    '#282a36',
    '#f8f8f2',
    '#f8f8f2',
    '#44475a',
    ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2'],
    ['#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'],
  ),
  'tokyo-night': palette(
    '#1a1b26',
    '#c0caf5',
    '#c0caf5',
    '#33467c',
    ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6'],
    ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
  ),
  nord: palette(
    '#2e3440',
    '#d8dee9',
    '#d8dee9',
    '#434c5e',
    ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0'],
    ['#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
  ),
  'gruvbox-dark': palette(
    '#282828',
    '#ebdbb2',
    '#ebdbb2',
    '#504945',
    ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984'],
    ['#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'],
  ),
  'solarized-dark': palette('#002b36', '#839496', '#93a1a1', '#073642', ...SOLARIZED),
  'solarized-light': palette('#fdf6e3', '#657b83', '#586e75', '#eee8d5', ...SOLARIZED),
  'github-light': palette(
    '#ffffff',
    '#24292f',
    '#044289',
    '#b6d7ff',
    ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781'],
    ['#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
  ),
};

/** Whether a CSS colour (#rgb, #rrggbb, rgb()) is dark. */
export function isDark(color: string): boolean {
  const c = color.trim();
  let r = 0;
  let g = 0;
  let b = 0;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(c);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join('');
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(c);
    if (!m) return true;
    [r, g, b] = [m[1], m[2], m[3]].map(Number);
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;
}

/** The terminal theme for a setting, given the editor's colours (and the app's light/dark). */
export function terminalTheme(id: string, editor: EditorColors | null, appDark: boolean): ITheme {
  const named = PALETTES[id];
  if (named) return named;
  const bg = editor?.background || (appDark ? '#1e1f23' : '#ffffff');
  const fg = editor?.foreground || (appDark ? '#e2e4e8' : '#1f2328');
  const dark = editor ? isDark(bg) : appDark;
  const [normal, bright] = dark ? VSCODE_DARK : VSCODE_LIGHT;
  return palette(bg, fg, fg, dark ? 'rgba(120, 160, 255, 0.3)' : 'rgba(37, 99, 235, 0.22)', normal, bright);
}
