// Generated from the server's settings types (internal/api/settings.go) and rules
// (internal/settings/rules.go) by `make rules`. Don't edit it: change those and run
// `make rules` again (a Go test fails while this file is out of date).

export type AutoSave = 'off' | 'delay' | 'focus';

export type EditorEngineId = 'monaco' | 'codemirror' | 'ace';

export type ThemeName = 'light' | 'dark';

export type TerminalThemeId = 'editor' | 'one-dark' | 'dracula' | 'solarized-dark' | 'solarized-light' | 'gruvbox-dark' | 'nord' | 'tokyo-night' | 'github-light';

export type TerminalCursor = 'block' | 'bar' | 'underline';

export type TerminalMode = 'dropdown' | 'panel';

/** Settings is the settings document: GET and PUT /settings, and the file settings.toml. */
export interface Settings {
  editor: EditorSettings;
  languages: Record<string, LanguageSettings>;
  limits: LimitSettings;
  terminal: TerminalSettings;
  access: AccessSettings;
  /**
   * Keybindings overrides default shortcuts: action id → key combo such as "Mod+Shift+K".
   * "Mod" is Ctrl (Cmd in a browser on a Mac); an empty combo unbinds the action. Defaults live with
   * the action list in the frontend.
   */
  keybindings: Record<string, string>;
  /**
   * Version names the content of settings.toml these settings were read from ("none":
   * there is no file). A page sends it back when saving; if the file changed meanwhile
   * (edited by hand, or saved from another page) the save is refused with a conflict, so
   * the page can re-apply its change on top instead of overwriting the other one. Not
   * part of the file.
   */
  version?: string;
  /**
   * Problem says why settings.toml can't be saved now ("" when it can): it was written
   * by a newer Milli, or has values Milli can't read (the defaults are used for those).
   * Not part of the file.
   */
  problem?: string;
}

/** EditorSettings configure the editor (whichever engine) and the app's look. */
export interface EditorSettings {
  /** 8–32 */
  fontSize: number;
  /** "light" | "dark" */
  theme: ThemeName;
  /**
   * ColorThemes holds the color theme picked for each engine: engine id → theme id. Each
   * engine has its own themes (the frontend owns the catalogs); a missing entry or
   * "default" follows the light/dark Theme.
   */
  colorThemes: Partial<Record<EditorEngineId, string>>;
  wordWrap: boolean;
  /** 2 | 4 | 8 */
  tabSize: number;
  /** "monaco" | "codemirror" | "ace" */
  engine: EditorEngineId;
  /** SmoothCaret animates cursor movement (engines with a custom-drawn caret only). */
  smoothCaret: boolean;
  minimap: boolean;
  /** FontFamily is an installed font family (from GET /fonts); "" = the system monospace font. */
  fontFamily: string;
  /**
   * ShowSystemUsage shows the machine's CPU and memory use, the open folder's size and
   * the running program's usage in the status bar.
   */
  showSystemUsage: boolean;
  /**
   * GitChanges marks files changed since the last commit in the explorer (in a git
   * repository) and offers Show Changes.
   */
  gitChanges: boolean;
  /**
   * Accent colours Run, the active tab, selection and focus; lighter and darker shades
   * are worked out from it for each theme.
   */
  accent: string;
  /**
   * StatusBarHidden lists the status bar items turned off (right-click the status bar).
   * Items not listed show, so new ones appear by default. System usage has its own switch.
   */
  statusBarHidden: string[];
  /** UIFont is the font of the app itself (menus, panels, buttons); "" = Inter, built in. */
  uiFont: string;
  /**
   * UIFontSize is the app's text size in px (9–28): menus, panels, buttons, tabs. The
   * editor and the terminal have their own.
   */
  uiFontSize: number;
  /**
   * AutoSave saves edited files by themselves: "off", "delay" (AutoSaveDelay after the
   * last change) or "focus" (when another file, tab or window is chosen).
   */
  autoSave: AutoSave;
  /** AutoSaveDelay is how long after the last change "delay" saves, in milliseconds. */
  autoSaveDelay: number;
}

/** LanguageSettings hold per-language user settings. */
export interface LanguageSettings {
  flags: string;
  /**
   * Paths are compilers or interpreters the user added, listed with the ones milli finds:
   * each one program, a full path ("/opt/jdk-25/bin/java", "~/venvs/ml/bin/python") or a
   * name on PATH ("python3.12").
   */
  paths?: string[];
  /** Program is the version picked in the top bar (a version's id); "" uses the latest. */
  program?: string;
  /**
   * Skip are folders not to look in: programs found inside them (or linking into them)
   * aren't listed ("~/.local/share/uv"). The user's own paths are always listed.
   */
  skip?: string[];
}

/** LimitSettings hold run limits. */
export interface LimitSettings {
  memoryLimitMB: number;
  /**
   * TimeLimitSec stops a program that runs longer (wall clock, not compiling), in the
   * I/O tab and with test cases; never in the console, where it may wait for you.
   */
  timeLimitSec: number;
  outputLimitMB: number;
}

/** TerminalSettings configure the built-in terminal. */
export interface TerminalSettings {
  enabled: boolean;
  /**
   * AllowRemote lets the terminal work in a browser on another machine (or through a
   * reverse proxy). Off by default: a terminal is a shell on this machine.
   */
  allowRemote: boolean;
  /** Mode is where it opens: "dropdown" slides down over the editor, "panel" sits below it. */
  mode: TerminalMode;
  /** Shell is the program (and arguments) to run; "" = the login shell ($SHELL). */
  shell: string;
  /** FontFamily is the terminal's own font (an installed family); "" = the system monospace font. */
  fontFamily: string;
  /** FontSize is 8–32, the terminal's own (zooming the editor doesn't change it). */
  fontSize: number;
  /** ColorTheme is "editor" (the editor's colours) or a terminal palette id. */
  colorTheme: TerminalThemeId;
  cursorStyle: TerminalCursor;
  cursorBlink: boolean;
  copyOnSelect: boolean;
  /** Scrollback is how many lines each terminal keeps. */
  scrollback: number;
}

/** AccessSettings configure signing in. */
export interface AccessSettings {
  /**
   * SignOutAfter is how many minutes without typing, clicking or scrolling sign the
   * browser out, when Milli has a password.
   */
  signOutAfter: number;
}
