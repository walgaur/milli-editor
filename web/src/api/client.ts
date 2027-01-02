// Typed API client: one function per /api/v1 endpoint. All fetch logic lives here.
import type {
  About,
  AttachTestCases,
  Board,
  BoardVersion,
  BrowseResult,
  ClaimRequest,
  Diagnostics,
  DuplicateRequest,
  DuplicateResult,
  ErrorBody,
  FileContent,
  FileList,
  FileVersion,
  FontList,
  FSEvent,
  GitOriginal,
  GitStatus,
  Language,
  MakeFolderRequest,
  MakeFolderResult,
  MoveWorkspaceRequest,
  NewTerminalRequest,
  OpenWorkspaceRequest,
  OrphanCases,
  PageEventName,
  PageRunEvent,
  PageSystemRequest,
  PathRequest,
  RenameRequest,
  RevealRequest,
  RunList,
  RunRequest,
  RunStarted,
  SaveBoard,
  SavedTestCases,
  SaveFileRequest,
  SaveStdin,
  SessionStatus,
  Settings,
  SignInRequest,
  SignInResult,
  State,
  StatePatch,
  StdinRequest,
  StdinTexts,
  SystemStats,
  TakeOverRequest,
  TerminalInfo,
  TerminalList,
  TestCases,
  TreeResult,
  Workspace,
} from './types';
import { API_PREFIX, ErrorCode, PAGE_HEADER } from './types';

/** An API failure carrying the HTTP status and the server's error code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Affected files, where the server lists them. */
    readonly paths: string[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isApiError(err: unknown, code?: string): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}

/** Human-readable message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

let signedOutHandler: () => void = () => {};

/** Registers the callback for a 401 answer: this browser is signed out. */
export function onSignedOut(handler: () => void): void {
  signedOutHandler = handler;
}

let openElsewhereHandler: () => void = () => {};

/** Registers the callback invoked when the server refuses a change because the editor is open elsewhere. */
export function onOpenElsewhere(handler: () => void): void {
  openElsewhereHandler = handler;
}

type Method = 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';

/** This page's id: runs carry it, so the shared run list can tell "this tab" from others. */
export const CLIENT_ID: string =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Request bodies up to this size are sent with keepalive (browsers cap all of them at 64 KB). */
const KEEPALIVE_LIMIT = 16 * 1024;

let unloading = false;
let stayed: ReturnType<typeof setTimeout> | undefined;

/** A page still here this long after it started going away stayed ("Leave site?": Stay). */
const STAYED_AFTER_MS = 1000;

/**
 * The page is going away (a reload, a close): changes sent from now on use keepalive, so
 * they still arrive. Only then: browsers share one small keepalive budget per page. If the
 * person chose to stay, the page is still here a moment later (timers don't run in a page
 * that's gone), and requests go back to normal.
 */
export function pageUnloading(): void {
  unloading = true;
  clearTimeout(stayed);
  stayed = setTimeout(() => (unloading = false), STAYED_AFTER_MS);
}

async function request<T>(method: Method, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    // The server only accepts changes from the page that has the editor.
    headers: { Accept: 'application/json', [PAGE_HEADER]: CLIENT_ID, ...headers },
  };
  if (body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
    // A change sent as the page goes away still arrives (small bodies only).
    if (unloading && init.body.length < KEEPALIVE_LIMIT) init.keepalive = true;
  }

  let res: Response;
  try {
    res = await fetch(API_PREFIX + path, init);
  } catch {
    throw new ApiError(0, ErrorCode.Unreachable, 'Cannot reach the milli server. Is it still running?');
  }

  if (!res.ok && res.status !== 304) {
    const err = await toApiError(res);
    // A wrong password (or a late "open it here") is an answer for the sign-in screen, not a sign-out.
    if (res.status === 401 && err.code !== ErrorCode.WrongSignIn && err.code !== ErrorCode.SignInExpired) signedOutHandler();
    if (err.code === ErrorCode.OpenElsewhere && !path.startsWith('/pages/')) openElsewhereHandler();
    throw err;
  }
  if (res.status === 204 || res.status === 304) {
    return undefined as T;
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as Partial<ErrorBody>;
    if (body.error && typeof body.error.code === 'string') {
      return new ApiError(res.status, body.error.code, body.error.message || res.statusText, body.error.paths ?? []);
    }
  } catch {
    // Not a JSON error body; fall through.
  }
  const code = res.status === 401 ? ErrorCode.SignIn : ErrorCode.Internal;
  return new ApiError(res.status, code, `${res.status} ${res.statusText}`.trim());
}

function query(params: Record<string, string>): string {
  return `?${new URLSearchParams(params).toString()}`;
}

// Languages

/** What Milli is, its version and build, who made it. */
export function getAbout(): Promise<About> {
  return request('GET', '/about');
}

export function getDiagnostics(): Promise<Diagnostics> {
  return request('GET', '/diagnostics');
}

/** What signing in needs, and whether this browser is signed in. */
export function getSession(): Promise<SessionStatus> {
  return request('GET', '/session');
}

/**
 * Signs in with the password: the server sets the cookie, or, while another browser is
 * signed in, answers with a ticket for takeOver.
 */
export function signIn(password: string): Promise<SignInResult> {
  return request('POST', '/session', { password } satisfies SignInRequest);
}

/** "Open it here": ends the other browser's session and signs this one in. */
export function takeOver(ticket: string): Promise<SignInResult> {
  return request('POST', '/session/takeover', { ticket } satisfies TakeOverRequest);
}

/** Log out (the session ends on the server). */
export function logOut(): Promise<void> {
  return request('DELETE', '/session');
}

/** The person here typed, clicked or scrolled (keeps the session from ending as unused, with a password). */
export function reportActivity(): Promise<void> {
  return request('POST', '/session/active');
}

/** The languages with the compilers/interpreters found; `refresh` looks for them again. */
export function getLanguages(refresh = false): Promise<Language[]> {
  return request('GET', refresh ? '/languages?refresh=1' : '/languages');
}

// Test cases

export function getTestCases(path: string): Promise<TestCases> {
  return request('GET', `/cases?path=${encodeURIComponent(path)}`);
}

export function saveTestCases(body: TestCases): Promise<SavedTestCases> {
  return request('PUT', '/cases', body);
}

/** Deletes a file's saved test cases (a file that's gone). */
export function deleteTestCases(path: string): Promise<void> {
  return request('DELETE', `/cases${query({ path })}`);
}

/** Saved test cases whose file is gone. */
export function getOrphanCases(): Promise<OrphanCases> {
  return request('GET', '/cases/orphans');
}

/** Gives the test cases of a file that's gone to another file. */
export function attachTestCases(from: string, to: string): Promise<void> {
  return request('POST', '/cases/attach', { from, to } satisfies AttachTestCases);
}

// The drawing board (.milli/board.excalidraw in the open folder)

export function getBoard(): Promise<Board> {
  return request('GET', '/board');
}

/** Saves the board unless it changed on disk since `baseVersion` (409 conflict). */
export function saveBoard(body: SaveBoard): Promise<BoardVersion> {
  return request('PUT', '/board', body);
}

// Fonts

/** Font families installed on this machine (`refresh` rescans the font folders). */
export function getFonts(refresh = false): Promise<FontList> {
  return request('GET', refresh ? '/fonts?refresh=1' : '/fonts');
}

// Settings

export function getSettings(): Promise<Settings> {
  return request('GET', '/settings');
}

export function putSettings(settings: Settings): Promise<Settings> {
  return request('PUT', '/settings', settings);
}

// State

export function getState(): Promise<State> {
  return request('GET', '/state');
}

export function patchState(patch: StatePatch): Promise<void> {
  return request('PATCH', '/state', patch);
}

/** The STDIN texts kept for the files open in a folder ("" = the temporary files). */
export function getStdin(folder: string): Promise<StdinTexts> {
  return request('GET', `/stdin?folder=${encodeURIComponent(folder)}`);
}

export function saveStdin(save: SaveStdin): Promise<void> {
  return request('PUT', '/stdin', save);
}

// ---------------------------------------------------------------- git

export function getGitStatus(): Promise<GitStatus> {
  return request('GET', '/git/status');
}

export function getGitOriginal(path: string): Promise<GitOriginal> {
  return request('GET', `/git/original?path=${encodeURIComponent(path)}`);
}

// ---------------------------------------------------------------- terminals

export function getTerminals(): Promise<TerminalList> {
  return request('GET', '/terminals');
}

export function newTerminal(cwd: string, cols: number, rows: number): Promise<TerminalInfo> {
  return request('POST', '/terminals', { cwd, cols, rows } satisfies NewTerminalRequest);
}

export function closeTerminal(id: string): Promise<void> {
  return request('DELETE', `/terminals/${encodeURIComponent(id)}`);
}

/** The WebSocket address that connects this page to a terminal. */
export function terminalSocketURL(id: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${API_PREFIX}/terminals/${encodeURIComponent(id)}/connect?page=${encodeURIComponent(CLIENT_ID)}`;
}

// Run

/** Sends input to an interactive run (`eof` closes the program's stdin afterwards). */
export function sendStdin(runId: string, body: StdinRequest): Promise<void> {
  return request('POST', `/run/${encodeURIComponent(runId)}/stdin`, body);
}

// Workspace

export function getWorkspace(): Promise<Workspace> {
  return request('GET', '/workspace');
}

export function openWorkspace(path: string): Promise<Workspace> {
  return request('PUT', '/workspace', { path } satisfies OpenWorkspaceRequest);
}

/** Switches to temporary files (deleted when milli stops). */
export function useTemporaryWorkspace(): Promise<Workspace> {
  return request('PUT', '/workspace', { temporary: true } satisfies OpenWorkspaceRequest);
}

/** Moves the temporary files into a folder and opens it. */
export function moveTemporaryFiles(path: string, overwrite = false): Promise<Workspace> {
  return request('POST', '/workspace/move', { path, overwrite } satisfies MoveWorkspaceRequest);
}

/** Creates a folder (the folder picker's New Folder); returns its absolute path. */
export async function makeFolder(parent: string, name: string): Promise<string> {
  return (await request<MakeFolderResult>('POST', '/browse/folder', { parent, name } satisfies MakeFolderRequest)).path;
}

/** Shows a workspace path ("" = the folder) in the OS file manager. */
export function reveal(path: string): Promise<void> {
  return request('POST', '/fs/reveal', { path } satisfies RevealRequest);
}

export function browse(path: string): Promise<BrowseResult> {
  return request('GET', `/browse${query({ path })}`);
}

export function getTree(path: string): Promise<TreeResult> {
  return request('GET', `/fs/tree${query({ path })}`);
}

export function readFile(path: string): Promise<FileContent> {
  return request('GET', `/fs/file${query({ path })}`);
}

/** The file, unless its version on disk is still `version` (then undefined: nothing sent). */
export async function readFileIfChanged(path: string, version: string): Promise<FileContent | undefined> {
  return request('GET', `/fs/file${query({ path })}`, undefined, { 'If-None-Match': `"${version}"` });
}

export function saveFile(req: SaveFileRequest): Promise<FileVersion> {
  return request('PUT', '/fs/file', req);
}

export function createFile(path: string): Promise<FileVersion> {
  return request('POST', '/fs/file', { path } satisfies PathRequest);
}

export function createDir(path: string): Promise<void> {
  return request('POST', '/fs/dir', { path } satisfies PathRequest);
}

/** Copies a file or folder next to itself ("_copy" name); returns the copy's path. */
export async function duplicateEntry(path: string): Promise<string> {
  return (await request<DuplicateResult>('POST', '/fs/duplicate', { path } satisfies DuplicateRequest)).path;
}

/** Every file in the open folder (relative paths), for quick open. */
export function listFiles(): Promise<FileList> {
  return request('GET', '/fs/files');
}

export function renameEntry(from: string, to: string): Promise<void> {
  return request('POST', '/fs/rename', { from, to } satisfies RenameRequest);
}

export function deleteEntry(path: string): Promise<void> {
  return request('DELETE', `/fs/entry${query({ path })}`);
}

/**
 * Starts a run; its events arrive on this page's event stream (openPageEvents) as "run"
 * events. One stream per page instead of one connection per run: browsers allow only 6
 * connections per http:// server, shared by all tabs.
 */
export function startRun(req: RunRequest): Promise<RunStarted> {
  return request('POST', '/run/start', { ...req, client: CLIENT_ID });
}

export interface PageEventHandlers {
  fs: (event: FSEvent) => void;
  runs: (list: RunList) => void;
  system: (stats: SystemStats) => void;
  git: (status: GitStatus) => void;
  run: (event: PageRunEvent) => void;
  /** Another page took the editor over. */
  taken: () => void;
  /** Unsaved edits from the page that had the editor are waiting to be collected. */
  handoff: () => void;
  /** Anything arrived, if only the server's regular "ping": the connection is alive. */
  heard: () => void;
  open?: () => void;
  /** `closed`: the browser gave up (an answer other than 200) and won't reconnect by itself. */
  error?: (closed: boolean) => void;
}

/**
 * Opens this page's one event stream (SSE): file changes, the runs in progress, system usage
 * (only with `system`) and this page's runs' events. EventSource reconnects on its own;
 * returns a function that closes it.
 */
export function openPageEvents(system: boolean, on: PageEventHandlers): () => void {
  const source = new EventSource(`${API_PREFIX}/events?client=${encodeURIComponent(CLIENT_ID)}&system=${system ? 1 : 0}`, {
    withCredentials: true,
  });
  const listen = <T>(name: PageEventName, fn: (v: T) => void): void => {
    source.addEventListener(name, (msg) => {
      on.heard();
      let value: T;
      try {
        value = JSON.parse((msg as MessageEvent<string>).data) as T;
      } catch {
        return; // a malformed event is skipped
      }
      fn(value); // outside the try: a handler's error shows in the console
    });
  };
  listen('fs', on.fs);
  listen('runs', on.runs);
  listen('system', on.system);
  listen('git', on.git);
  listen('run', on.run);
  listen('taken', on.taken);
  listen('handoff', on.handoff);
  listen('ping', () => {});
  if (on.open) source.onopen = on.open;
  const onError = on.error;
  if (onError) source.onerror = () => onError(source.readyState === EventSource.CLOSED);
  return () => source.close();
}

/** Switches system usage on or off on this page's open event stream (404: it has none). */
export function setPageSystem(on: boolean): Promise<void> {
  return request('POST', `/pages/${encodeURIComponent(CLIENT_ID)}/system`, { on } satisfies PageSystemRequest);
}

/**
 * This page is going away (closed or reloaded): its runs stop now. sendBeacon still
 * delivers while the page unloads.
 */
export function closePage(): void {
  const url = `${API_PREFIX}/pages/${encodeURIComponent(CLIENT_ID)}/close`;
  if (!navigator.sendBeacon?.(url)) {
    void fetch(url, { method: 'POST', credentials: 'same-origin', keepalive: true }).catch(() => {});
  }
}

/**
 * Asks for the editor: Milli is open in one place at a time. Without takeover this fails
 * with open_elsewhere while another page has it; with it, that page loses it.
 */
export function claimEditor(takeover: boolean): Promise<void> {
  return request('POST', `/pages/${encodeURIComponent(CLIENT_ID)}/claim`, { takeover } satisfies ClaimRequest);
}

/** Leaves this page's unsaved edits for the page that took the editor over. */
export function handOver(data: unknown): Promise<void> {
  return request('POST', `/pages/${encodeURIComponent(CLIENT_ID)}/handoff`, data);
}

/** Collects unsaved edits other pages left for this one (it must have the editor). */
export function collectHandoffs<T>(): Promise<T[]> {
  return request('POST', `/pages/${encodeURIComponent(CLIENT_ID)}/handoffs`);
}

/** Lists the runs in progress from every browser tab. */
export function getRuns(): Promise<RunList> {
  return request('GET', '/runs');
}

/** Stops a run started from any browser tab. */
export function stopRunById(id: string): Promise<void> {
  return request('POST', `/run/${encodeURIComponent(id)}/stop`);
}
