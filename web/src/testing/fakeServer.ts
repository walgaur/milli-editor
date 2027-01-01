// A stand-in for the server, for tests of the code that keeps your text and follows runs: it
// answers like /fs, /cases, /stdin, /state, /run and /workspace do, and any call can be held back (to let
// something else happen first) or made to fail. Use it in vi.mock('../api/client').
import type {
  FileContent,
  FileVersion,
  Language,
  RunRequest,
  SaveFileRequest,
  SaveStdin,
  StatePatch,
  TestCase,
  TestCases,
  Workspace,
} from '../api/types';
import { isWithin, replacePrefix } from '../util/paths';

type Client = typeof import('../api/client');

export class FakeServer {
  /** What's on disk. */
  files = new Map<string, string>();
  cases = new Map<string, TestCase[]>();
  stdin = new Map<string, string>();
  /** Other folders that can be opened, with their files: opening one puts them in `files`. */
  folders = new Map<string, Map<string, string>>();
  /** What the page asked to remember, in order. */
  patches: StatePatch[] = [];
  /** The runs started. Their events are the test's to send (dispatchRunEvent). */
  runs: { id: string; request: RunRequest; stopped: boolean }[] = [];
  languages: Language[] = [];
  /** Nothing gets through: every call fails as it does when Milli can't be reached. */
  down = false;
  private started = 0;
  private readonly held = new Map<string, Promise<void>>();
  private readonly heldAnswers = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, Error>();

  /** The next call of this name waits until the returned function is called. */
  hold(name: keyof Client): () => void {
    return this.holdIn(this.held, name);
  }

  /** The next call of this name is done at once, but its answer waits until the returned function is called. */
  holdAnswer(name: keyof Client): () => void {
    return this.holdIn(this.heldAnswers, name);
  }

  private holdIn(calls: Map<string, Promise<void>>, name: keyof Client): () => void {
    let release = (): void => {};
    calls.set(name, new Promise((resolve) => (release = resolve)));
    return () => release();
  }

  /** The next call of this name fails. */
  fail(name: keyof Client, error: Error): void {
    this.failures.set(name, error);
  }

  /** The client with its file calls answered here. */
  client(real: Client) {
    const answer = async <T>(name: keyof Client, run: () => T): Promise<T> => {
      const gate = this.held.get(name);
      this.held.delete(name);
      await gate;
      if (this.down) throw new real.ApiError(0, 'unreachable', 'Cannot reach the milli server.');
      const failure = this.failures.get(name);
      this.failures.delete(name);
      if (failure) throw failure;
      const answerGate = this.heldAnswers.get(name);
      this.heldAnswers.delete(name);
      try {
        return run();
      } finally {
        await answerGate;
      }
    };
    const read = (path: string): FileContent => {
      const content = this.files.get(path);
      if (content === undefined) throw new real.ApiError(404, 'not_found', `${path}: not found`);
      return { path, content, version: `v:${content}` };
    };
    const savedCases = (path: string): TestCases => {
      const cases = structuredClone(this.cases.get(path) ?? []);
      return { path, cases, version: cases.map((c) => `${c.input}>${c.expected}`).join('|'), file: '' };
    };
    return {
      ...real,
      readFile: (path: string) => answer('readFile', () => read(path)),
      readFileIfChanged: (path: string, version: string) =>
        answer('readFileIfChanged', () => {
          const file = read(path);
          return file.version === version ? undefined : file;
        }),
      saveFile: ({ path, content, baseVersion }: SaveFileRequest) =>
        answer('saveFile', (): FileVersion => {
          const now = this.files.has(path) ? read(path).version : 'none';
          if (baseVersion !== '' && baseVersion !== now) throw new real.ApiError(409, 'conflict', `${path} changed on disk`);
          this.files.set(path, content);
          return { path, version: read(path).version };
        }),
      getTestCases: (path: string) => answer('getTestCases', () => savedCases(path)),
      saveTestCases: ({ path, cases, version }: Pick<TestCases, 'path' | 'cases' | 'version'>) =>
        answer('saveTestCases', () => {
          if (version !== savedCases(path).version) throw new real.ApiError(409, 'conflict', `${path}'s cases changed on disk`);
          this.cases.set(path, structuredClone(cases));
          return { version: savedCases(path).version };
        }),
      getStdin: () => answer('getStdin', () => ({ texts: Object.fromEntries(this.stdin) })),
      saveStdin: ({ path, text }: SaveStdin) => answer('saveStdin', () => void this.stdin.set(path, text)),
      patchState: (patch: StatePatch) => answer('patchState', () => void this.patches.push(structuredClone(patch))),
      renameEntry: (from: string, to: string) =>
        answer('renameEntry', () => {
          if (![...this.files.keys()].some((p) => isWithin(p, from))) throw new real.ApiError(404, 'not_found', `${from} not found`);
          const moved = <T>(all: Map<string, T>) =>
            new Map([...all].map(([p, v]): [string, T] => [isWithin(p, from) ? replacePrefix(p, from, to) : p, v]));
          this.files = moved(this.files);
          this.cases = moved(this.cases);
        }),
      startRun: (request: RunRequest) =>
        answer('startRun', () => {
          const id = `r${++this.started}`; // never used again: events that come late name it
          this.runs.push({ id, request, stopped: false });
          return { id };
        }),
      stopRunById: (id: string) =>
        answer('stopRunById', () => {
          for (const run of this.runs) if (run.id === id) run.stopped = true;
        }),
      getLanguages: () => answer('getLanguages', () => this.languages),
      openWorkspace: (root: string) =>
        answer('openWorkspace', (): Workspace => {
          const files = this.folders.get(root);
          if (!files) throw new real.ApiError(404, 'not_found', `${root}: no such folder`);
          this.files = files;
          this.cases = new Map();
          this.stdin = new Map(); // each folder has its own
          return { root, name: root, sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
        }),
      getTree: async () => ({ path: '', entries: [] }),
    };
  }
}
