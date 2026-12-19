// JSON shapes of the /api/v1 contract, as the page uses them: they match the Go types in
// internal/api. Request bodies the client builds inline (a folder to make, a terminal to
// start…) aren't all written out here.

export interface ErrorBody {
  error: ErrorDetail;
}

export interface ErrorDetail {
  code: string;
  message: string;
  /** Affected files, where relevant (POST /workspace/move conflicts). */
  paths?: string[];
}

export const ErrorCode = {
  BadRequest: 'bad_request',
  Forbidden: 'forbidden',
  NotFound: 'not_found',
  MethodNotAllowed: 'method_not_allowed',
  UpgradeRequired: 'upgrade_required',
  Conflict: 'conflict',
  Exists: 'already_exists',
  BinaryFile: 'binary_file',
  FileTooLarge: 'file_too_large',
  CaseTooLarge: 'case_too_large',
  CasesUnreadable: 'cases_unreadable',
  TooManyRuns: 'too_many_runs',
  TooMany: 'too_many',
  InvalidPath: 'invalid_path',
  RunNotFound: 'run_not_found',
  StdinClosed: 'stdin_closed',
  OpenElsewhere: 'open_elsewhere',
  SignIn: 'sign_in',
  WrongSignIn: 'wrong_sign_in',
  NotSetUp: 'not_set_up',
  SignInExpired: 'sign_in_expired',
  Internal: 'internal_error',
  /** Made by the page, not the server: the server couldn't be reached. */
  Unreachable: 'network_error',
} as const;

/** GET /session: what signing in needs, and this browser's state. */
export interface SessionStatus {
  signedIn: boolean;
  /** Milli has a password (without one, Sign in alone signs in). */
  password: boolean;
  /** Minutes without use before this browser is signed out (signed in, with a password). */
  signOutAfter?: number;
  /** Why this browser was signed out, when Milli still knows. */
  ended?: SessionEnded;
}

/** POST /session: signed in, or Milli is active in another browser and takeOver asks first. */
export interface SignInResult {
  signedIn: boolean;
  takeOver?: TakeOver;
}

/** The other browser's session, and the ticket that opens Milli here instead (within a minute). */
export interface TakeOver {
  ticket: string;
  /** Where the other browser signed in from. */
  ip: string;
  /** When it signed in (ISO time). */
  since: string;
}

export type SignedOutReason = 'elsewhere' | 'idle' | 'logout' | 'closed' | 'command' | 'password';

export interface SessionEnded {
  reason: SignedOutReason;
  /** When (ISO time). */
  at: string;
  /** "elsewhere": where the new sign-in came from. */
  ip?: string;
}

export type LanguageKind = 'compiled' | 'interpreted';

export interface Language {
  id: string;
  name: string;
  extensions: string[];
  monacoId: string;
  kind: LanguageKind;
  defaultFlags: string;
  available: boolean;
  /** First line of the version output of the one a run uses. */
  version: string;
  /** The compiler/interpreter a run uses, or the usual one ("g++") when none was found. */
  program: string;
  /** The usual program ("g++"). */
  defaultProgram: string;
  /** Every compiler/interpreter found plus the added paths: usual family first, newest first. The first is "Latest". */
  versions: LanguageVersion[];
  /** Id of the version a run uses ("" when none was found). */
  selected: string;
  /** The version picked in the top bar isn't there any more; Latest is used. */
  pinMissing: boolean;
  /** The added paths in order, each with why it isn't listed ("" if it is). */
  addedPaths: AddedPath[];
  /** The skipped folders in order, each with how many programs it hides. */
  skipped: SkippedFolder[];
}

export interface SkippedFolder {
  path: string;
  hidden: number;
}

export interface LanguageVersion {
  /** The program's path; settings' `program` pins it. */
  id: string;
  /** The path for display ("~/…"). */
  program: string;
  /** "3.14.0", or "GCC 14.2.0" / "Clang 19.1.7" / "PyPy 3.10.14". */
  label: string;
  /** First line of its version output. */
  line: string;
  added: boolean;
  /** The user's path as typed in Settings, when added. */
  addedAs?: string;
}

export interface AddedPath {
  path: string;
  problem?: string;
}

/** Signing in. */
export interface AccessSettings {
  /** With a password: minutes without typing, clicking or scrolling before the browser is signed out. */
  signOutAfter: number;
}

export interface Settings {
  editor: EditorSettings;
  languages: Record<string, LanguageSettings>;
  limits: LimitSettings;
  terminal: TerminalSettings;
  access: AccessSettings;
  /** Shortcut overrides: action id → combo like "Mod+Shift+K" ("" = unbound). */
  keybindings: Record<string, string>;
  /**
   * The version of settings.toml these came from. Sent back when saving: if the file changed
   * meanwhile (edited by hand, or saved from another page) the save is refused with a conflict.
   */
  version?: string;
}

export type TerminalMode = 'dropdown' | 'panel';
export type TerminalCursor = 'block' | 'bar' | 'underline';

export interface TerminalSettings {
  enabled: boolean;
  /** Allowed while Milli can be reached from other machines. */
  allowRemote: boolean;
  /** Drop-down (slides over the editor) or a panel below it. */
  mode: TerminalMode;
  /** Program and arguments; "" = the login shell. */
  shell: string;
  /** The terminal's own font (an installed family); "" = the system monospace font. */
  fontFamily: string;
  /** 8–32, the terminal's own: zooming the editor doesn't change it. */
  fontSize: number;
  /** "editor" matches the editor's colours, or a palette id. */
  colorTheme: string;
  cursorStyle: TerminalCursor;
  cursorBlink: boolean;
  copyOnSelect: boolean;
  /** Lines kept per terminal. */
  scrollback: number;
}

export type ThemeName = 'light' | 'dark';
export type EditorEngineId = 'monaco' | 'codemirror' | 'ace';

export interface EditorSettings {
  fontSize: number;
  theme: ThemeName;
  /**
   * Color theme per engine: engine id → theme id from that engine's catalog
   * (engines/themes.ts). Missing or "default" follows the Light/Dark theme.
   */
  colorThemes: Partial<Record<EditorEngineId, string>>;
  wordWrap: boolean;
  tabSize: number;
  engine: EditorEngineId;
  /** Animated cursor movement (Monaco, CodeMirror, Ace). */
  smoothCaret: boolean;
  minimap: boolean;
  /** Installed font family from GET /fonts; "" = system monospace. */
  fontFamily: string;
  /** CPU and memory use, the open folder's size and the running program's usage in the status bar. */
  showSystemUsage: boolean;
  /** Mark files changed since the last commit in the explorer (in a git repository). */
  gitChanges: boolean;
  /** Accent colour (#rrggbb): Run, the active tab, selection, focus. */
  accent: string;
  /** Status bar items turned off (ids from STATUS_ITEMS); the rest show. */
  statusBarHidden: string[];
  /** Font of the app itself; "" = Inter (built in). */
  uiFont: string;
  /** The app's own text size in px (menus, panels, buttons, tabs); the editor and terminal have their own. */
  uiFontSize: number;
  /** Saving by itself: off, a moment after the last change (autoSaveDelay), or when focus moves to another file or window. */
  autoSave: AutoSave;
  /** With "delay": milliseconds after the last change. */
  autoSaveDelay: number;
}

export type AutoSave = 'off' | 'delay' | 'focus';

/** An installed font family (GET /fonts). */
export interface Font {
  family: string;
  monospace: boolean;
}

export interface FontList {
  fonts: Font[];
}

export interface LanguageSettings {
  flags: string;
  /** Compilers/interpreters added by the user (each one program), listed with the ones found. */
  paths?: string[];
  /** The version picked in the top bar (a version's id); absent = Latest. */
  program?: string;
  /** Folders not to look in ("~/.local/share/uv"); the user's own paths are always listed. */
  skip?: string[];
}

export interface LimitSettings {
  memoryLimitMB: number;
  outputLimitMB: number;
}

export interface State {
  lastFolder: string;
  /** Opened folders, most recent first (the page shows Workspace.recent instead). */
  recentFolders: string[] | null;
  /** Each recent folder's opened files, most recent first, relative to it (Quick Open). */
  recentFiles: Record<string, string[]> | null;
  /** Absolute file path → language id. */
  languageOverrides: Record<string, string>;
  explorerWidth: number;
  ioPanelWidth: number;
  stdinHeight: number;
  ioPanelCollapsed: boolean;
  stdinCollapsed: boolean;
  outputCollapsed: boolean;
  ioMode: IOMode | '';
  /** The I/O tab shows per-file test cases instead of one STDIN box. */
  testCases: boolean;
  /** A test case's input width next to its expected output: a percentage (20–80), 0 for half. */
  caseSplit: number;
  timer: Timer;
  terminal: TerminalLayout;
}

/** The terminal: open or not, its size, tabs and splits. */
export interface TerminalLayout {
  open: boolean;
  maximized: boolean;
  /** Drop-down height, percent of the window. */
  dropdownHeight: number;
  /** Bottom panel height, pixels. */
  panelHeight: number;
  tabs: TerminalTab[];
  active: number;
}

export interface TerminalTab {
  /** The name the user gave the tab; absent = named after what runs in it. */
  name?: string;
  root: TerminalPane;
  /** Session of the pane last focused. */
  focused: string;
}

/** A terminal (session) or a split of panes. */
export interface TerminalPane {
  session?: string;
  /** Last known folder: a pane whose terminal is gone gets a new one there. */
  cwd?: string;
  split?: 'row' | 'column';
  sizes?: number[];
  children?: TerminalPane[];
}

/** Changes since the last commit (GET /git/status, and the "git" page event). */
export interface GitStatus {
  /** The open folder is in a git repository. */
  repo: boolean;
  /**
   * Changed paths → "M" modified, "A" added, "D" deleted, "R" renamed, "U" new (not in
   * git), "C" conflicted. A folder that's new as a whole ends with "/".
   */
  files: Record<string, string>;
}

/** A file as it is in the last commit. */
export interface GitOriginal {
  exists: boolean;
  content: string;
  binary: boolean;
  tooLarge: boolean;
}

export interface TerminalInfo {
  id: string;
  title: string;
  cwd: string;
}

export interface TerminalList {
  terminals: TerminalInfo[];
  /** Why terminals can't be used ("" = they can). */
  disabled: string;
}

/**
 * The top bar's stopwatch or countdown: kept as time counted plus when it was started, so it
 * carries on across reloads and restarts. Milliseconds.
 */
export interface Timer {
  mode: 'stopwatch' | 'countdown';
  /** The countdown's length. */
  duration: number;
  /** Time counted before startedAt (kept while paused). */
  elapsed: number;
  /** When it was last started (Unix ms); 0 while stopped. */
  startedAt: number;
}

/** Right panel tab: STDIN given up front ("io") or typed while the program runs ("console"). */
export type IOMode = 'io' | 'console';

/** Body of PATCH /state. In languageOverrides an empty string removes the override. */
export interface StatePatch {
  languageOverrides?: Record<string, string>;
  /** Replaces the list of each folder given (an empty list removes it). */
  recentFiles?: Record<string, string[]>;
  explorerWidth?: number;
  ioPanelWidth?: number;
  stdinHeight?: number;
  ioPanelCollapsed?: boolean;
  stdinCollapsed?: boolean;
  outputCollapsed?: boolean;
  ioMode?: IOMode;
  testCases?: boolean;
  caseSplit?: number;
  timer?: Timer;
  terminal?: TerminalLayout;
}

export interface RunRequest {
  fileName: string;
  language: string;
  content: string;
  stdin: string;
  /** Keep stdin open after `stdin` so input can be typed while the program runs. */
  interactive?: boolean;
  /** Run once per input (compiled once) instead of once with `stdin`. */
  cases?: string[];
  /** The file's workspace-relative path and this page's id (for the list of running programs). */
  path?: string;
  client?: string;
}

/** POST /run/start answers with the run's id; its events come on the page's event stream. */
export interface RunStarted {
  id: string;
}

/** A "run" event on the page's event stream: a run event plus its run id. */
export type PageRunEvent = RunEvent & { run: string };

/** Programs one page (browser tab) can run at once; the server also caps all tabs together. */
export const MAX_RUNS_PER_TAB = 7;

/** GET /runs and each "runs" event of GET /events: runs in progress from every browser tab. */
export interface RunList {
  /** Server time, Unix ms. */
  now: number;
  runs: RunInfo[];
}

export interface RunInfo {
  id: string;
  file: string;
  /** Workspace-relative path ("" if unknown). */
  path: string;
  /** The open folder when it started. */
  folder: string;
  /** The page (browser tab) that started it. */
  client: string;
  startedAt: number;
  phase: RunPhase | '';
  interactive: boolean;
  cases: number;
  /** Like top: 100 = one core. */
  cpuPercent: number;
  memoryBytes: number;
  /** 0 while compiling (no limit). */
  memoryLimitBytes: number;
}

/** Test case limits (per source file). */
export const MAX_TEST_CASES = 50;
export const MAX_TEST_CASE_BYTES = 500 * 1024; // input + expected output of one case

export interface TestCase {
  /** Chosen by the client; stable across edits. */
  id: string;
  input: string;
  expected: string;
  /** What the case checks, in the person's words (never given to the program). */
  note?: string;
}

/** GET /cases?path=… and the body of PUT /cases (path is workspace-relative). */
export interface TestCases {
  path: string;
  cases: TestCase[];
  /**
   * Identifies the saved cases by what they say ('' = none). GET returns it; PUT sends the
   * version its edits started from and is refused (409 conflict) when they changed meanwhile.
   */
  version: string;
  /** Where they're kept, relative to the open folder ('.milli/tests/a.cpp.toml'), or '' in Milli's data folder (temporary files). */
  file?: string;
}

/** PUT /cases: the version of what was saved. */
export interface SavedTestCases {
  version: string;
}

/** GET /cases/orphans: saved test cases whose file is gone (renamed, moved or deleted outside Milli). */
export interface OrphanCases {
  files: OrphanFile[];
}

export interface OrphanFile {
  /** Where the file was, relative to the open folder. */
  path: string;
  cases: number;
  /** Why its test case file can't be read (absent if it can). */
  unreadable?: string;
}

export type RunPhase = 'compiling' | 'running';
export type OutputStream = 'compile' | 'stdout' | 'stderr';

/** One "run" event of GET /events: a run's progress, output and result. */
export type RunEvent =
  | { type: 'started'; id: string }
  | { type: 'phase'; phase: RunPhase }
  | { type: 'output'; stream: OutputStream; data: string; case?: number }
  | { type: 'caseStart'; case: number }
  | { type: 'caseResult'; case: number; result: RunResult }
  | { type: 'result'; result: RunResult };

/** One sample of the machine Milli runs on ("system" events of GET /events). */
export interface SystemStats {
  /** Unix milliseconds. */
  time: number;
  cpu: { percent: number; cores: number; load1: number | null };
  memory: { total: number; used: number; available: number; percent: number };
  /** Size of the open folder (its files added up); null until first measured. */
  folder: { path: string; bytes: number; files: number; partial: boolean } | null;
}

export interface StdinRequest {
  data: string;
  eof?: boolean;
}

export type RunStatus =
  | 'success'
  | 'compile_error'
  | 'runtime_error'
  | 'stopped'
  | 'memory_limit_exceeded'
  | 'output_limit_exceeded'
  | 'toolchain_missing'
  | 'invalid_request'
  | 'internal_error';

export interface RunResult {
  status: RunStatus;
  compileOutput: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  compileTimeMs: number | null;
  runTimeMs: number | null;
  /** The most memory the program held at once; null if not known (stopped, killed, didn't run). */
  peakMemoryBytes: number | null;
  /** The program used peakMemoryBytes or less (too little to measure exactly). */
  peakMemoryAtMost: boolean;
  truncated: boolean;
  message: string;
}

/** What Milli is, who made it and how this copy was built (GET /about). */
export interface About {
  name: string;
  description: string;
  version: string;
  /** The source it was built from: a short commit id and its date (YYYY-MM-DD); "" if unknown. */
  commit: string;
  date: string;
  /** "GitHub release", "Fedora COPR" or "From source". */
  builtBy: string;
  license: string;
  author: string;
  homepage: string;
  issues: string;
}

export interface Workspace {
  root: string;
  name: string;
  sep: string;
  /** No folder chosen: files live in a temporary folder deleted when milli stops. */
  temporary: boolean;
  /** milli started without a folder and the user hasn't chosen where to save yet. */
  prompt: boolean;
  /** The last folder, when it couldn't be found at startup ("" otherwise). */
  missing: string;
  /** Home folder, to show paths as "~/…". */
  home: string;
  /** Recently opened folders that still exist, most recent first (not the open one). */
  recent: string[];
}

export interface OpenWorkspaceRequest {
  path?: string;
  temporary?: boolean;
}

export interface MoveWorkspaceRequest {
  path: string;
  overwrite?: boolean;
}

export interface BrowseResult {
  path: string;
  parent: string;
  entries: BrowseEntry[];
}

export interface BrowseEntry {
  name: string;
  path: string;
}

/** GET /fs/files: every file in the open folder (relative, "/"-separated, sorted). */
export interface FileList {
  files: string[];
  /** The folder is too big to list fully. */
  truncated: boolean;
}

export interface TreeResult {
  path: string;
  entries: TreeEntry[];
}

export type EntryType = 'file' | 'dir';

export interface TreeEntry {
  name: string;
  path: string;
  type: EntryType;
}

export interface FileContent {
  path: string;
  content: string;
  version: string;
}

export interface SaveFileRequest {
  path: string;
  content: string;
  baseVersion: string;
}

export interface FileVersion {
  path: string;
  version: string;
}

export interface PathRequest {
  path: string;
}

export interface RenameRequest {
  from: string;
  to: string;
}

/**
 * A change in the open folder. A rename arrives as 'deleted' plus 'created'. 'resync' says
 * changes were missed (many at once): list the folders and check the open files again.
 */
export type FSEventType = 'created' | 'changed' | 'deleted' | 'resync';

export interface FSEvent {
  type: FSEventType;
  path: string;
}
