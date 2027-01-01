// A stand-in for the server's files, for tests of the code that keeps your text: it answers
// like /fs/file does, and any call can be held back (to let something else happen first) or
// made to fail. Use it in vi.mock('../api/client').
import type { FileContent, FileVersion, SaveFileRequest } from '../api/types';

type Client = typeof import('../api/client');

export class FakeServer {
  /** What's on disk. */
  files = new Map<string, string>();
  private readonly held = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, Error>();

  /** The next call of this name waits until the returned function is called. */
  hold(name: keyof Client): () => void {
    let release = (): void => {};
    this.held.set(name, new Promise((resolve) => (release = resolve)));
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
      const failure = this.failures.get(name);
      this.failures.delete(name);
      if (failure) throw failure;
      return run();
    };
    const read = (path: string): FileContent => {
      const content = this.files.get(path);
      if (content === undefined) throw new real.ApiError(404, 'not_found', `${path}: not found`);
      return { path, content, version: `v:${content}` };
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
      getTree: async () => ({ path: '', entries: [] }),
    };
  }
}
