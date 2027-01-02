// Generated from the server's types (internal/api) by `make rules`. Don't edit it: change
// those and run `make rules` again (a Go test fails while this file is out of date). Import
// from types.ts, which adds what only the page has.

/** Prefix starts every API path: GET /languages is GET /api/v1/languages. */
export const API_PREFIX = '/api/v1';

/**
 * PageHeader carries the editor page's client id on API requests, so changes from a page
 * that doesn't have the editor (Milli is open in one place at a time) can be refused.
 */
export const PAGE_HEADER = 'X-Milli-Page';

export const MAX_TEST_CASES = 50;

/**
 * MaxTestBytes is the largest test: a case's input, or its expected output, or a
 * file's STDIN text.
 */
export const MAX_TEST_BYTES = 16384;

/** NoFile, as a save's BaseVersion, says there was no file: one that's there is a conflict. */
export const NO_FILE = 'none';

/** TerminalTaken is the WebSocket close code when another page took the terminal over. */
export const TERMINAL_TAKEN = 4001;

/** The error codes by name (the page's own are in types.ts). */
export const SERVER_ERRORS = {
  BadRequest: 'bad_request',
  Forbidden: 'forbidden',
  NotFound: 'not_found',
  /** the path exists, not with this method; Allow lists those it takes (405) */
  MethodNotAllowed: 'method_not_allowed',
  /** a terminal connection that isn't a WebSocket (426) */
  UpgradeRequired: 'upgrade_required',
  /** a file (or settings.toml) changed on disk since it was read (409) */
  Conflict: 'conflict',
  /** create/rename target exists (409) */
  Exists: 'already_exists',
  /** input for, or a stop of, a run that ended or never existed (404) */
  RunNotFound: 'run_not_found',
  /** stdin was already closed (EOF sent) (409) */
  StdinClosed: 'stdin_closed',
  /** file is not text (422) */
  BinaryFile: 'binary_file',
  /** the file may not be written to: it isn't saved (422) */
  ReadOnly: 'read_only',
  /** file exceeds 5 MB (422) */
  FileTooLarge: 'file_too_large',
  /** a test or STDIN text exceeds MaxTestBytes (413) */
  CaseTooLarge: 'case_too_large',
  /** a file's test case file can't be read: a typo, a merge conflict (422) */
  CasesUnreadable: 'cases_unreadable',
  /** too many programs running (in the tab or in total) (429) */
  TooManyRuns: 'too_many_runs',
  /** too many of something else, e.g. terminals (429) */
  TooMany: 'too_many',
  /** absolute, "..", or escapes the root (400) */
  InvalidPath: 'invalid_path',
  /** the editor is open in another tab, browser or device (409) */
  OpenElsewhere: 'open_elsewhere',
  /** sign in first (401) */
  SignIn: 'sign_in',
  /** wrong password (401) */
  WrongSignIn: 'wrong_sign_in',
  /** `milli setup` hasn't run (503) */
  NotSetUp: 'not_set_up',
  /** "open it here?" was answered too late: sign in again (401) */
  SignInExpired: 'sign_in_expired',
  Internal: 'internal_error',
} as const;

// Choices of settings (internal/settings/rules.go)

export type AutoSave = 'off' | 'delay' | 'focus';

export type EditorEngineId = 'monaco' | 'codemirror' | 'ace';

export type ThemeName = 'light' | 'dark';

export type TerminalThemeId = 'editor' | 'one-dark' | 'dracula' | 'solarized-dark' | 'solarized-light' | 'gruvbox-dark' | 'nord' | 'tokyo-night' | 'github-light';

export type TerminalCursor = 'block' | 'bar' | 'underline';

// about.go

/**
 * About is what Milli is, who made it and how this copy was built: GET /about, `milli about`
 * and Settings → General.
 */
export interface About {
  name: string;
  description: string;
  /** "v0.0.4", or "dev" */
  version: string;
  /**
   * Commit and Date: the source it was built from (a short commit id, and its date as
   * YYYY-MM-DD); "" when not known.
   */
  commit: string;
  date: string;
  /** BuiltBy: "GitHub release", "Fedora COPR" or "From source". */
  builtBy: string;
  license: string;
  author: string;
  homepage: string;
  issues: string;
}

/**
 * Diagnostics is GET /diagnostics: what Copy diagnostics (About) puts on the clipboard for a
 * bug report: the build, the system, the languages found, the latest warnings and errors.
 */
export interface Diagnostics {
  text: string;
}

// board.go

/** Board is the open folder's drawing board, .milli/board.excalidraw: GET /board. */
export interface Board {
  /** Content is the file as it is, an Excalidraw scene in JSON ("" when there's none yet). */
  content: string;
  /** Version identifies the content ("" when there's no file); PUT /board sends it back. */
  version: string;
  /** Folder is the open folder it's in (absolute); PUT /board sends it back. */
  folder: string;
}

/** SaveBoard is the body of PUT /board. */
export interface SaveBoard {
  content: string;
  /**
   * BaseVersion is the version the page read or last saved ("" when there was no file):
   * a board changed on disk since then (a git pull, say) isn't overwritten (409).
   */
  baseVersion: string;
  /**
   * Folder is the folder the board was read from: after switching to another folder,
   * a save still waiting is refused (409) rather than written into the new one.
   */
  folder: string;
}

/** BoardVersion answers PUT /board. */
export interface BoardVersion {
  version: string;
}

// cases.go

/**
 * TestCase is one input, its (optional) expected output, and an (optional) note on what
 * it checks. The note is never given to the program.
 */
export interface TestCase {
  /** chosen by the client, stable across edits */
  id: string;
  input: string;
  expected: string;
  note?: string;
}

/**
 * TestCases is the response of GET /cases?path=… and the body of PUT /cases (Path is
 * workspace-relative).
 */
export interface TestCases {
  path: string;
  cases: TestCase[];
  /**
   * Version identifies the saved cases by what they say ("" = none). GET returns it; PUT
   * sends the version its edits started from, and is refused (409 conflict) when the
   * saved cases changed meanwhile, e.g. edited outside Milli or by a git pull.
   */
  version: string;
  /**
   * File is where they're kept, relative to the open folder (".milli/tests/a.cpp.toml"),
   * or "" in Milli's data folder (the temporary files).
   */
  file?: string;
}

/** SavedTestCases is the response of PUT /cases: the version of what was saved. */
export interface SavedTestCases {
  version: string;
}

/**
 * OrphanCases is the response of GET /cases/orphans: saved test cases whose file is gone
 * (renamed, moved or deleted outside Milli).
 */
export interface OrphanCases {
  files: OrphanFile[];
}

/** OrphanFile is one file's orphaned test cases. */
export interface OrphanFile {
  /** where the file was, relative to the open folder */
  path: string;
  cases: number;
  /** Unreadable says why its test case file can't be read ("" if it can). */
  unreadable?: string;
}

/**
 * AttachTestCases is the body of POST /cases/attach: the test cases of From (a file
 * that's gone) are added to those of To (a file), and removed from From.
 */
export interface AttachTestCases {
  from: string;
  to: string;
}

// errors.go

/** ErrorBody is the body of every error response: { "error": { "code", "message" } }. */
export interface ErrorBody {
  error: ErrorDetail;
}

/** ErrorDetail carries a machine-readable code and a human-readable message. */
export interface ErrorDetail {
  code: ErrorCode;
  message: string;
  /**
   * Paths lists the affected files where relevant: POST /workspace/move conflicts, and
   * the test case file that can't be read (cases_unreadable).
   */
  paths?: string[];
}

/** ErrorCode says what went wrong, for the page to act on. */
export type ErrorCode = 'bad_request' | 'forbidden' | 'not_found' | 'method_not_allowed' | 'upgrade_required' | 'conflict' | 'already_exists' | 'run_not_found' | 'stdin_closed' | 'binary_file' | 'read_only' | 'file_too_large' | 'case_too_large' | 'cases_unreadable' | 'too_many_runs' | 'too_many' | 'invalid_path' | 'open_elsewhere' | 'sign_in' | 'wrong_sign_in' | 'not_set_up' | 'sign_in_expired' | 'internal_error';

// git.go

/**
 * GitStatus is the open folder's changes since the last commit (GET /git/status, and the
 * "git" page event).
 */
export interface GitStatus {
  /** Repo is true when the open folder is in a git repository (and changes are shown). */
  repo: boolean;
  /**
   * Files maps changed paths (relative to the open folder, "/"-separated) to a code:
   * "M" modified, "A" added, "D" deleted, "R" renamed, "U" untracked (new, not in git),
   * "C" conflicted. A folder that's new as a whole is listed with a trailing "/".
   */
  files: Record<string, string>;
}

/** GitOriginal is a file as it is in the last commit (GET /git/original). */
export interface GitOriginal {
  /** Exists is false for a file that isn't in the last commit (new). */
  exists: boolean;
  content: string;
  binary: boolean;
  tooLarge: boolean;
}

// languages.go

/** Language is one entry of GET /languages. */
export interface Language {
  id: string;
  name: string;
  extensions: string[];
  kind: LanguageKind;
  defaultFlags: string;
  /**
   * Starter is the code a new file starts with; {name} in it is the file's name without
   * its extension.
   */
  starter: string;
  available: boolean;
  /** first line of the version output; "" when unavailable */
  version: string;
  /**
   * Program is the compiler/interpreter a run uses, or the usual one ("g++") when none
   * was found.
   */
  program: string;
  /** DefaultProgram is the usual program for the language ("g++"). */
  defaultProgram: string;
  /**
   * Versions are the compilers/interpreters found, with the user's added paths: the
   * usual family first (GCC before Clang), newest first. The first is "Latest".
   */
  versions: LanguageVersion[];
  /** Selected is the id of the version a run uses ("" when none was found). */
  selected: string;
  /** PinMissing: the version picked in the top bar isn't there any more; Latest is used. */
  pinMissing: boolean;
  /** AddedPaths are the user's paths in the order set, each with why it isn't listed ("" if it is). */
  addedPaths: AddedPath[];
  /** Skipped are the folders skipped, in the order set, each with how many it hides. */
  skipped: SkippedFolder[];
}

/** LanguageKind tells whether a language has a build step. */
export type LanguageKind = 'compiled' | 'interpreted';

/** SkippedFolder is one of the folders a language skips, with how many programs it hides. */
export interface SkippedFolder {
  path: string;
  hidden: number;
}

/** LanguageVersion is one compiler or interpreter found for a language. */
export interface LanguageVersion {
  /** ID is the program's path; settings' program pins it. */
  id: string;
  /** Program is the path for display, with the home folder as "~". */
  program: string;
  /** Label is how it is shown: "3.14.0", or "GCC 14.2.0" / "Clang 19.1.7" / "PyPy 3.10.14". */
  label: string;
  /** Line is the first line of its version output. */
  line: string;
  /** one of the user's paths */
  added: boolean;
  /** AddedAs is the user's path as typed in Settings, when Added. */
  addedAs?: string;
}

/** AddedPath is one of the user's paths for a language, with why it isn't listed. */
export interface AddedPath {
  path: string;
  /** "" when it is listed */
  problem?: string;
}

// pages.go

/**
 * ClaimRequest is the body of POST /pages/{client}/claim: the page asks for the editor
 * (Milli is open in one place at a time). Takeover takes it from the page that has it.
 */
export interface ClaimRequest {
  takeover: boolean;
}

/**
 * PageSystemRequest is the body of POST /pages/{client}/system: the page's event stream
 * carries system usage (On) or not, switched without reopening it (a page hidden in the
 * background doesn't need it).
 */
export interface PageSystemRequest {
  on: boolean;
}

/** PageEventName names an event on a page's event stream (GET /events). */
export type PageEventName = 'fs' | 'runs' | 'system' | 'git' | 'run' | 'taken' | 'handoff' | 'ping';

// run.go

/** RunRequest is the body of POST /run/start. */
export interface RunRequest {
  /** base name only, e.g. "main.cpp" */
  fileName: string;
  /** language id; "" means detect from the extension */
  language: string;
  content: string;
  stdin: string;
  /**
   * Interactive keeps the program's stdin open after Stdin, so more input can be sent
   * with POST /run/{id}/stdin while it runs.
   */
  interactive?: boolean;
  /**
   * Path is the file's workspace-relative path and Client the browser tab's id; both are
   * shown in the list of running programs. A tab runs one program at a time.
   */
  path?: string;
  client?: string;
  /**
   * Cases runs the program once per input (compiled once), instead of once with Stdin.
   * Not with Interactive. At most MaxRunInputs, each input at most MaxTestBytes.
   */
  cases?: string[];
  /** Rebuild compiles even when a build of the same code is kept, and keeps the new one. */
  rebuild?: boolean;
}

/**
 * RunEventType is what a run event says. A run's events reach the page that started it as
 * "run" events on its event stream (GET /events; see PageRunEvent).
 */
export type RunEventType = 'started' | 'phase' | 'output' | 'result' | 'caseStart' | 'caseResult';

/** RunPhase is what a run is doing. */
export type RunPhase = 'compiling' | 'running';

/** OutputStream is where a run's output came from. */
export type OutputStream = 'compile' | 'stdout' | 'stderr';

/**
 * RunEvent is one step of a run: it started, changed phase, printed output, or ended. Which
 * fields each type carries is written out for the page in web/src/api/types.ts.
 */
export interface RunEvent {
  type: RunEventType;
  id?: string;
  phase?: RunPhase;
  stream?: OutputStream;
  data?: string;
  result?: RunResult;
  /** test case index (test case runs) */
  case?: number;
}

/**
 * RunList is the response of GET /runs and each "runs" event of GET /events: every run in
 * progress on this server, from every browser tab.
 */
export interface RunList {
  /** server time, Unix ms (for elapsed times) */
  now: number;
  runs: RunInfo[];
}

/** RunInfo describes a run in progress. */
export interface RunInfo {
  id: string;
  /** source file name */
  file: string;
  /** workspace-relative path ("" if unknown) */
  path: string;
  /** the open folder when it started */
  folder: string;
  /** the browser tab that started it */
  client: string;
  /** Unix ms */
  startedAt: number;
  /** none while starting, and between steps */
  phase?: RunPhase;
  interactive: boolean;
  /** test cases (test case runs) */
  cases: number;
  /** Resource use of its compiler or program now. CPUPercent is like top: 100 = one core. */
  cpuPercent: number;
  memoryBytes: number;
  /** while compiling: the compiler's */
  memoryLimitBytes: number;
}

/**
 * RunStarted is the response of POST /run/start. The run's events then arrive on the
 * page's event stream (GET /events) as "run" events.
 */
export interface RunStarted {
  id: string;
}

/** PageRunEvent is a "run" event on a page's event stream: a run event plus its run id. */
export interface PageRunEvent extends RunEvent {
  run: string;
}

/** StdinRequest is the body of POST /run/{id}/stdin. */
export interface StdinRequest {
  data: string;
  /** close the program's stdin after Data */
  eof?: boolean;
}

/** RunStatus is how a run, or one of its test cases, ended. */
export type RunStatus = 'success' | 'compile_error' | 'runtime_error' | 'stopped' | 'memory_limit_exceeded' | 'time_limit_exceeded' | 'output_limit_exceeded' | 'toolchain_missing' | 'invalid_request' | 'internal_error';

/**
 * RunResult is how a run (or one test case) ended. In "result" and "caseResult" events the
 * output fields are empty: the output has already arrived as "output" events.
 */
export interface RunResult {
  status: RunStatus;
  compileOutput: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  compileTimeMs: number | null;
  /** BuildReused: the code was built before unchanged, so that build ran (no compile). */
  buildReused: boolean;
  runTimeMs: number | null;
  /**
   * PeakMemoryBytes is the most memory the program held at once; nil when not known
   * (the program was stopped or killed, or didn't get to run).
   */
  peakMemoryBytes: number | null;
  /**
   * PeakMemoryAtMost means the program used PeakMemoryBytes or less (it used less than
   * the few MB that can be measured).
   */
  peakMemoryAtMost: boolean;
  truncated: boolean;
  message: string;
}

// session.go

/**
 * SessionStatus is GET /session (answered without signing in): what signing in needs and
 * whether this browser is signed in.
 */
export interface SessionStatus {
  signedIn: boolean;
  /** Password: Milli has a password (without one, Sign in alone signs in). */
  password: boolean;
  /**
   * SignOutAfter is how many minutes without use sign this browser out (signed in, with a
   * password; 0 = never).
   */
  signOutAfter?: number;
  /** Ended says why this browser was signed out, when it was and Milli still knows. */
  ended?: SessionEnded;
}

/** SessionEnded is how a browser's session ended. */
export interface SessionEnded {
  reason: SignedOutReason;
  /** an ISO time in JSON */
  at: string;
  /** "elsewhere": where the new sign-in came from */
  ip?: string;
}

/** SignedOutReason is why a browser was signed out. */
export type SignedOutReason = 'elsewhere' | 'idle' | 'logout' | 'closed' | 'command' | 'password';

/** SignInRequest is the body of POST /session: signing in. */
export interface SignInRequest {
  password: string;
}

/**
 * SignInResult answers POST /session: signed in (the cookie is set), or Milli is active in
 * another browser and TakeOver asks "open it here?".
 */
export interface SignInResult {
  signedIn: boolean;
  takeOver?: TakeOver;
}

/**
 * TakeOver is the other browser's session, and the ticket that opens Milli here instead:
 * POST /session/takeover with it, within a minute, ends the other session.
 */
export interface TakeOver {
  ticket: string;
  /** where the other browser signed in from */
  ip: string;
  /** when it signed in (an ISO time in JSON) */
  since: string;
}

/** TakeOverRequest is the body of POST /session/takeover. */
export interface TakeOverRequest {
  ticket: string;
}

// settings.go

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
   * Animations lets the page move and fade things; the system's setting for less motion
   * turns that off too.
   */
  animations: boolean;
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

/** TerminalSettings configure the built-in terminal. */
export interface TerminalSettings {
  enabled: boolean;
  /**
   * AllowRemote lets the terminal work in a browser on another machine (or through a
   * reverse proxy). Off by default: a terminal is a shell on this machine.
   */
  allowRemote: boolean;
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

/** LimitSettings hold run limits. */
export interface LimitSettings {
  memoryLimitMB: number;
  /**
   * TimeLimitSec stops a program that runs longer (wall clock, not compiling), in
   * Input and with test cases; never in the console, where it may wait for you.
   */
  timeLimitSec: number;
  outputLimitMB: number;
}

// state.go

/**
 * State is what Milli remembers between sessions: GET and PATCH /state. It's kept in the
 * state folder (~/.local/state/milli): state.toml, and a file per folder (folders/) for the
 * folders' parts (RecentFiles, ExpandedFolders, OpenFiles), so a change in one folder
 * writes only that folder's file.
 */
export interface State {
  /** "" = temporary files */
  lastFolder: string;
  /** RecentFolders are opened folders, most recent first. */
  recentFolders: string[];
  /**
   * RecentFiles are the files opened in each recent folder (by its path), most recent
   * first, relative to it: Quick Open lists them before anything is typed.
   */
  recentFiles: Record<string, string[]>;
  /**
   * ExpandedFolders are the folders shown open in Files in each recent folder (by its
   * path), relative to it: a reload, or coming back later, shows the tree as it was.
   */
  expandedFolders: Record<string, string[]>;
  /**
   * OpenFiles is what was open in each recent folder (by its path; "" for the temporary
   * files), so a reload, a restart or coming back to the folder brings it back.
   */
  openFiles: Record<string, OpenFiles>;
  /** LanguageOverrides maps an absolute file path to a language id. */
  languageOverrides: Record<string, string>;
  /**
   * Layout is where every panel and terminal is, for small and for big windows: JSON that
   * only the page understands (web/src/dock/saved.ts). "" = as it comes.
   */
  layout: string;
  /** StdinHeight, StdinCollapsed and OutputCollapsed are how Input shares its height with Output. */
  stdinHeight: number;
  stdinCollapsed: boolean;
  outputCollapsed: boolean;
  /**
   * CasesAllShown shows every test case's pill at once (wrapped onto rows) instead of one
   * row that scrolls sideways.
   */
  casesAllShown: boolean;
  /** CaseHeights are the heights the test case boxes were dragged to. */
  caseHeights: CaseHeights;
  /** CasePanel is how the case's card and its result share the Tests panel. */
  casePanel: CasePanel;
  /** Timer is the top bar's stopwatch and timer. */
  timer: Timer;
}

/** OpenFiles is what's open in a folder: its files in tab order and the one shown. */
export interface OpenFiles {
  files: OpenFile[];
  /** "" = none */
  active: string;
  /**
   * Panes is which pane shows which of them, in which order: JSON that only the page
   * understands. "" = all in one.
   */
  panes?: string;
}

/**
 * OpenFile is an open file (relative to the folder), with the test case picked in it (its
 * position, 0 = the first). Its STDIN text is kept on its own (StdinTexts).
 */
export interface OpenFile {
  path: string;
  case?: number;
}

/**
 * StdinTexts is the response of GET /stdin?folder=…: the STDIN text of each file open in a
 * folder ("" = the temporary files), by its path relative to it.
 */
export interface StdinTexts {
  texts: Record<string, string>;
}

/**
 * SaveStdin is the body of PUT /stdin: a file's STDIN text (at most MaxTestBytes; ""
 * removes it). Each file's is saved on its own, so a save stays small.
 */
export interface SaveStdin {
  /** "" = the temporary files */
  folder: string;
  /** relative to Folder */
  path: string;
  text: string;
}

/**
 * CaseHeights are the heights, in pixels, the test case card's boxes were dragged to (the
 * same for every case): each still grows with its text. 0 = not dragged (its default).
 */
export interface CaseHeights {
  note: number;
  input: number;
  expected: number;
}

/**
 * CasePanel is how the Tests panel shares its height between the case's card and its
 * result (the same for every case).
 */
export interface CasePanel {
  /**
   * CardHeight is the card's height in pixels when a result is shown below it, as its
   * handle was dragged; 0 = as tall as its boxes make it (up to most of the panel).
   */
  cardHeight: number;
  /** CardFolded shows the card as one line (its number, note, ⋯ and Run). */
  cardFolded: boolean;
  /** ResultFolded shows the result as its verdict line alone. */
  resultFolded: boolean;
}

/** Clock is one of the top bar's two clocks. */
export type Clock = 'stopwatch' | 'timer';

/**
 * Timer is the top bar's stopwatch and timer: each has its own time, and one of them runs at
 * a time. It keeps when that was started, not a running count, so it carries on across
 * reloads and restarts. Times are milliseconds.
 */
export interface Timer {
  /** Shown is the one the top bar shows: only it can be running. */
  shown: Clock;
  /** StartedAt is when it was last started (Unix milliseconds); 0 while paused. */
  startedAt: number;
  /** Stopwatch and Timer are the times counted before StartedAt. */
  stopwatch: number;
  timer: number;
  /** Length is what the timer counts down from. */
  length: number;
}

/**
 * StatePatch is the body of PATCH /state. Nil fields are left unchanged.
 * In LanguageOverrides an empty string value removes that override (reset to auto).
 */
export interface StatePatch {
  languageOverrides?: Record<string, string>;
  /** RecentFiles replaces the list of each folder given (an empty list removes it). */
  recentFiles?: Record<string, string[]>;
  /** ExpandedFolders replaces the list of each folder given (an empty list removes it). */
  expandedFolders?: Record<string, string[]>;
  /** OpenFiles replaces what's open in each folder given (no files removes it). */
  openFiles?: Record<string, OpenFiles>;
  layout?: string;
  stdinHeight?: number;
  stdinCollapsed?: boolean;
  outputCollapsed?: boolean;
  casesAllShown?: boolean;
  caseHeights?: CaseHeights;
  casePanel?: CasePanel;
  timer?: Timer;
}

// system.go

/**
 * SystemStats is one sample of the machine Milli runs on: a "system" event of GET /events,
 * sent while the page asks for them (system=1).
 */
export interface SystemStats {
  /** Unix milliseconds */
  time: number;
  cpu: CPUStats;
  memory: MemoryStats;
  /** nil until first measured */
  folder: FolderStats | null;
}

/** CPUStats is the machine's CPU use since the previous sample. */
export interface CPUStats {
  /** 0–100, all cores together */
  percent: number;
  /** logical cores */
  cores: number;
  /** 1-minute load average */
  load1: number | null;
}

/** MemoryStats is the machine's memory (bytes). Used = Total - Available. */
export interface MemoryStats {
  total: number;
  used: number;
  available: number;
  percent: number;
}

/** FolderStats is the size of the open folder: its files added up. */
export interface FolderStats {
  path: string;
  bytes: number;
  files: number;
  /** Partial: the folder was too big to measure in time; Bytes and Files are a lower bound. */
  partial: boolean;
}

/** Font is an installed font family (GET /fonts). */
export interface Font {
  family: string;
  monospace: boolean;
}

/** FontList is returned by GET /fonts (?refresh=1 looks for fonts again). */
export interface FontList {
  fonts: Font[];
}

// terminal.go

/** TerminalInfo describes a running terminal (GET /terminals). */
export interface TerminalInfo {
  id: string;
  /** Title is what runs in it now ("zsh", "vim"); Cwd its shell's folder. */
  title: string;
  cwd: string;
}

/** TerminalList is GET /terminals: the running terminals, and whether they can be used. */
export interface TerminalList {
  terminals: TerminalInfo[];
  /** Disabled says why terminals can't be used ("" = they can). */
  disabled: string;
}

/** NewTerminalRequest is the body of POST /terminals. */
export interface NewTerminalRequest {
  /**
   * Cwd is where the shell starts: absolute, or relative to the open folder ("" = the
   * open folder). A folder that doesn't exist falls back to the open folder.
   */
  cwd: string;
  cols: number;
  rows: number;
}

/** TerminalMessageType says what a terminal tells its page. */
export type TerminalMessageType = 'info' | 'exit';

/**
 * TerminalMessage is a text message from a terminal to its page, as JSON. (Binary messages
 * are what the terminal prints; internal/terminal/ws.go describes the whole protocol.)
 */
export interface TerminalMessage {
  type: TerminalMessageType;
  title?: string;
  /** the shell's folder */
  cwd?: string;
  /**
   * Again: a page was sent the recent output that follows before. This one doesn't answer
   * the questions programs asked in it once more.
   */
  again?: boolean;
  code?: number;
}

/** TerminalRequestType says what a page asks of its terminal. */
export type TerminalRequestType = 'resize' | 'ack';

/**
 * TerminalRequest is a text message from a page to its terminal, as JSON. (Binary messages
 * are keystrokes.)
 */
export interface TerminalRequest {
  type: TerminalRequestType;
  cols?: number;
  rows?: number;
  bytes?: number;
}

// workspace.go

/** Workspace is returned by GET/PUT /workspace. */
export interface Workspace {
  /** absolute path of the open folder */
  root: string;
  /** base name of the root, for display */
  name: string;
  /** path separator, always "/" (Milli runs on Linux) */
  sep: string;
  /**
   * Temporary: no folder is chosen; files live in a private temporary folder that is
   * deleted when milli stops.
   */
  temporary: boolean;
  /**
   * Prompt: milli started without a folder (none was opened before, or it is gone) and
   * the user hasn't chosen yet; the UI asks where to save files.
   */
  prompt: boolean;
  /** Missing is the last opened folder when it couldn't be found at startup ("" otherwise). */
  missing: string;
  /** Home is the user's home folder, to show paths as "~/...". */
  home: string;
  /** Recent lists recently opened folders that still exist, most recent first (not the open one). */
  recent: string[];
}

/**
 * OpenWorkspaceRequest is the body of PUT /workspace: open a folder (Path, absolute) or
 * switch to temporary files (Temporary, with no Path).
 */
export interface OpenWorkspaceRequest {
  path?: string;
  temporary?: boolean;
}

/**
 * MoveWorkspaceRequest is the body of POST /workspace/move: move the temporary files into
 * a folder (absolute Path) and open it. Files that exist there are only replaced with
 * Overwrite; otherwise the request fails with already_exists and ErrorDetail.Paths.
 */
export interface MoveWorkspaceRequest {
  path: string;
  overwrite?: boolean;
}

/** MakeFolderRequest is the body of POST /browse/folder (the folder picker's New Folder). */
export interface MakeFolderRequest {
  /** absolute */
  parent: string;
  name: string;
}

/** MakeFolderResult is returned by POST /browse/folder. */
export interface MakeFolderResult {
  /** absolute */
  path: string;
}

/**
 * RevealRequest is the body of POST /fs/reveal: show a workspace path ("" = the folder)
 * in the OS file manager.
 */
export interface RevealRequest {
  path: string;
}

/** BrowseResult is returned by GET /browse?path= (absolute path; "" = home dir). */
export interface BrowseResult {
  /** absolute, cleaned */
  path: string;
  /** absolute; "" at a filesystem root */
  parent: string;
  entries: BrowseEntry[];
}

/** BrowseEntry is a directory in a BrowseResult. */
export interface BrowseEntry {
  name: string;
  /** absolute */
  path: string;
}

/** FileList is the response of GET /fs/files: every file in the open folder, for quick open. */
export interface FileList {
  /** workspace-relative, "/"-separated, sorted */
  files: string[];
  /** the folder is too big to list fully */
  truncated: boolean;
}

/** TreeResult is returned by GET /fs/tree?path= (relative; "" = root). One level only. */
export interface TreeResult {
  path: string;
  /** directories first, then files; each group sorted by name */
  entries: TreeEntry[];
}

/** TreeEntry is a file or directory in a TreeResult. */
export interface TreeEntry {
  name: string;
  /** relative to the root, always "/"-separated */
  path: string;
  type: EntryType;
}

/** EntryType says whether an entry is a file or a folder. */
export type EntryType = 'file' | 'dir';

/** FileContent is returned by GET /fs/file?path=. */
export interface FileContent {
  path: string;
  content: string;
  version: string;
}

/**
 * SaveFileRequest is the body of PUT /fs/file. BaseVersion is the version the edits were
 * made on (or NoFile); empty skips the conflict check.
 */
export interface SaveFileRequest {
  path: string;
  content: string;
  baseVersion: string;
}

/** FileVersion is returned by PUT /fs/file and POST /fs/file. */
export interface FileVersion {
  path: string;
  version: string;
}

/** PathRequest is the body of POST /fs/file and POST /fs/dir. */
export interface PathRequest {
  path: string;
}

/** DuplicateRequest is the body of POST /fs/duplicate. */
export interface DuplicateRequest {
  path: string;
}

/** DuplicateResult is returned by POST /fs/duplicate. */
export interface DuplicateResult {
  /** the copy's */
  path: string;
}

/** RenameRequest is the body of POST /fs/rename. */
export interface RenameRequest {
  from: string;
  to: string;
}

/** FSEventType is what happened to a file, sent as "fs" events on GET /events. */
export type FSEventType = 'created' | 'changed' | 'deleted' | 'resync';

/**
 * FSEvent is one change in the open folder. Path is relative and "/"-separated. A rename
 * arrives as "deleted" for the old path and "created" for the new one (the file watcher
 * can't pair them reliably).
 */
export interface FSEvent {
  type: FSEventType;
  path: string;
}
