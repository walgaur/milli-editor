// Typed API client: one function per /api/v1 endpoint. All fetch logic lives here.
import type {
  BrowseResult,
  ErrorBody,
  FileContent,
  FileVersion,
  FontList,
  FSEvent,
  Info,
  Language,
  RunEvent,
  RunRequest,
  RunResult,
  SaveFileRequest,
  Settings,
  State,
  StatePatch,
  StdinRequest,
  SystemStats,
  TestCases,
  TreeResult,
  Workspace,
} from './types';
import { ErrorCode } from './types';

const BASE = '/api/v1';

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

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** Human-readable message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

let unauthorizedHandler: () => void = () => {};

/** Registers the callback invoked whenever the server answers 401. */
export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

type Method = 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  };
  if (signal) init.signal = signal;
  if (body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(BASE + path, init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(0, 'network_error', 'Cannot reach the milli server. Is it still running?');
  }

  if (res.status === 401) {
    unauthorizedHandler();
  }
  if (!res.ok) {
    throw await toApiError(res);
  }
  if (res.status === 204) {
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
  const code = res.status === 401 ? ErrorCode.Unauthorized : ErrorCode.Internal;
  return new ApiError(res.status, code, `${res.status} ${res.statusText}`.trim());
}

function query(params: Record<string, string>): string {
  return '?' + new URLSearchParams(params).toString();
}

// Meta

export function getInfo(): Promise<Info> {
  return request('GET', '/info');
}

// Languages

export function getLanguages(): Promise<Language[]> {
  return request('GET', '/languages');
}

// Test cases

export function getTestCases(path: string): Promise<TestCases> {
  return request('GET', `/cases?path=${encodeURIComponent(path)}`);
}

export function saveTestCases(body: TestCases): Promise<void> {
  return request('PUT', '/cases', body);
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

export function patchState(patch: StatePatch): Promise<State> {
  return request('PATCH', '/state', patch);
}

// Run

export function run(req: RunRequest, signal: AbortSignal): Promise<RunResult> {
  return request('POST', '/run', req, signal);
}

/**
 * Runs with live events (newline-delimited JSON). Resolves when the stream ends; aborting
 * `signal` stops the run on the server.
 */
export async function runStream(req: RunRequest, signal: AbortSignal, onEvent: (event: RunEvent) => void): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/run/stream`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(0, 'network_error', 'Cannot reach the milli server. Is it still running?');
  }
  if (res.status === 401) unauthorizedHandler();
  if (!res.ok || !res.body) throw await toApiError(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffered += value;
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line) onEvent(JSON.parse(line) as RunEvent);
      newline = buffered.indexOf('\n');
    }
  }
  if (buffered.trim()) onEvent(JSON.parse(buffered) as RunEvent);
}

/** Sends input to an interactive run (`eof` closes the program's stdin afterwards). */
export function sendStdin(runId: string, body: StdinRequest): Promise<void> {
  return request('POST', `/run/${encodeURIComponent(runId)}/stdin`, body);
}

// Workspace

export function getWorkspace(): Promise<Workspace> {
  return request('GET', '/workspace');
}

export function openWorkspace(path: string): Promise<Workspace> {
  return request('PUT', '/workspace', { path });
}

/** Switches to temporary files (deleted when milli stops). */
export function useTemporaryWorkspace(): Promise<Workspace> {
  return request('PUT', '/workspace', { temporary: true });
}

/** Moves the temporary files into a folder and opens it. */
export function moveTemporaryFiles(path: string, overwrite = false): Promise<Workspace> {
  return request('POST', '/workspace/move', { path, overwrite });
}

/** Creates a folder (the folder picker's New Folder); returns its absolute path. */
export async function makeFolder(parent: string, name: string): Promise<string> {
  return (await request<{ path: string }>('POST', '/browse/folder', { parent, name })).path;
}

/** Shows a workspace path ("" = the folder) in the OS file manager. */
export function reveal(path: string): Promise<void> {
  return request('POST', '/fs/reveal', { path });
}

export function browse(path: string): Promise<BrowseResult> {
  return request('GET', '/browse' + query({ path }));
}

export function getTree(path: string): Promise<TreeResult> {
  return request('GET', '/fs/tree' + query({ path }));
}

export function readFile(path: string): Promise<FileContent> {
  return request('GET', '/fs/file' + query({ path }));
}

export function saveFile(req: SaveFileRequest): Promise<FileVersion> {
  return request('PUT', '/fs/file', req);
}

export function createFile(path: string): Promise<FileVersion> {
  return request('POST', '/fs/file', { path });
}

export function createDir(path: string): Promise<void> {
  return request('POST', '/fs/dir', { path });
}

export function renameEntry(from: string, to: string): Promise<void> {
  return request('POST', '/fs/rename', { from, to });
}

export function deleteEntry(path: string): Promise<void> {
  return request('DELETE', '/fs/entry' + query({ path }));
}

/**
 * Subscribes to system usage samples (SSE, one every ~2 s; the server samples only while
 * someone listens). Returns a function that closes the stream.
 */
export function subscribeSystem(onSample: (stats: SystemStats) => void, onError?: () => void): () => void {
  const source = new EventSource(BASE + '/system/events', { withCredentials: true });
  source.onmessage = (msg: MessageEvent<string>) => {
    try {
      onSample(JSON.parse(msg.data) as SystemStats);
    } catch {
      // Ignore malformed events.
    }
  };
  if (onError) source.onerror = onError;
  return () => source.close();
}

/**
 * Subscribes to workspace change events (SSE). EventSource reconnects on its own.
 * Returns a function that closes the stream.
 */
export function subscribeEvents(onEvent: (event: FSEvent) => void, onOpen?: () => void): () => void {
  const source = new EventSource(BASE + '/fs/events', { withCredentials: true });
  source.onmessage = (msg: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(msg.data) as FSEvent);
    } catch {
      // Ignore malformed events.
    }
  };
  if (onOpen) source.onopen = onOpen;
  return () => source.close();
}
