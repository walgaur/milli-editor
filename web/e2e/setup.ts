// Starts a milli per worker for the whole run: each with its own home folder (settings, state,
// temp files), its own port and its own copy of the page (web/dist), set up without a password.
// It signs in to each once: the worker's tests share that session (Milli has one at a time),
// and an event stream kept open here keeps it from ending between pages. See servers.ts.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FullConfig } from '@playwright/test';
import { portOf, publish, type TestServer } from './servers';

const root = path.resolve(import.meta.dirname, '..', '..');

interface Started {
  server: TestServer;
  stop(): Promise<void>;
}

export default async function setup(config: FullConfig): Promise<() => Promise<void>> {
  const all = await Promise.allSettled(Array.from({ length: config.workers }, (_, worker) => start(portOf(worker))));
  const started = all.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const stop = async (): Promise<void> => {
    await Promise.all(started.map((s) => s.stop()));
  };
  const failed = all.find((r) => r.status === 'rejected');
  if (failed) {
    await stop();
    throw failed.reason;
  }
  publish(started.map((s) => s.server));
  return stop;
}

async function start(port: number): Promise<Started> {
  const bin = process.env.MILLI_E2E_BIN ?? path.join(root, 'bin', 'milli');
  if (!fs.existsSync(bin)) throw new Error(`${bin} is missing: run \`make build\` (or \`make e2e\`) first`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milli-e2e-'));
  const home = path.join(dir, 'home');
  for (const d of ['home/.config', 'home/.local/share', 'home/.local/state', 'home/.cache', 'run', 'tmp', 'work'])
    fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.chmodSync(path.join(dir, 'run'), 0o700);

  makeFakePythons(home, dir);

  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_RUNTIME_DIR: path.join(dir, 'run'),
    TMPDIR: path.join(dir, 'tmp'),
    SHELL: '/bin/sh', // terminal tests want a plain, quiet shell
    ...goCache(),
  };
  execFileSync(bin, ['setup', '--defaults'], { env, stdio: 'ignore' });
  // A copy: upgrade.spec.ts changes it, which would reload the other workers' pages.
  const webDir = path.join(dir, 'web');
  fs.cpSync(process.env.MILLI_E2E_WEB_DIR ?? path.join(root, 'web', 'dist'), webDir, { recursive: true });
  const server: ChildProcess = spawn(bin, ['serve', '--port', String(port), '--web-dir', webDir], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = fs.createWriteStream(path.join(dir, 'server.log'));
  server.stdout?.pipe(log);
  server.stderr?.pipe(log);

  const link = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`milli did not start within 15 s:\n${out}`)), 15_000);
    const read = (chunk: Buffer) => {
      out += chunk.toString();
      const m = out.match(/milli \S+ running at (http:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    server.stdout?.on('data', read);
    server.stderr?.on('data', read);
    server.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`milli exited (${code}):\n${out}`));
    });
  });

  const origin = new URL(link).origin;
  const signedIn = await fetch(`${origin}/api/v1/session`, { method: 'POST', body: JSON.stringify({ password: '' }) });
  const session = (signedIn.headers.get('set-cookie') ?? '').match(/milli_session=([^;]+)/)?.[1];
  if (!signedIn.ok || !session) throw new Error(`signing in: ${signedIn.status} ${await signedIn.text()}`);
  // A page with the session open, for the whole run (a session no page has ends after a minute).
  const stream = new AbortController();
  void fetch(`${origin}/api/v1/events`, { headers: { Cookie: `milli_session=${session}` }, signal: stream.signal })
    .then(async (r) => {
      for await (const _ of r.body ?? []) {
        // Only kept open.
      }
    })
    .catch(() => {});

  // Autosave is on by default; the tests count on edits staying unsaved until they save
  // (autosave.spec.ts turns it on where it's tested).
  const headers = { Cookie: `milli_session=${session}`, 'Content-Type': 'application/json', Origin: origin };
  const settings = await (await fetch(`${origin}/api/v1/settings`, { headers })).json();
  settings.editor.autoSave = 'off';
  const put = await fetch(`${origin}/api/v1/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ...settings, version: undefined }),
  });
  if (!put.ok) throw new Error(`turning autosave off: ${put.status} ${await put.text()}`);

  const stop = async (): Promise<void> => {
    stream.abort();
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
    if (!process.env.MILLI_E2E_KEEP) fs.rmSync(dir, { recursive: true, force: true });
  };
  return { server: { link, session, dir, home, webDir }, stop };
}

/**
 * This machine's own Go build cache: with an empty one, the first Go program compiles the whole
 * standard library, on every core, and the tests running beside it time out.
 */
function goCache(): { GOCACHE?: string } {
  try {
    return { GOCACHE: execFileSync('go', ['env', 'GOCACHE'], { encoding: 'utf8' }).trim() };
  } catch {
    return {}; // no Go here
  }
}

/**
 * Pythons the version tests can count on, whatever this machine has: 3.99.1 where uv puts
 * its Pythons, 3.98.2 where pyenv does, and 3.97.3 in a folder of its own (added by hand in
 * Settings). Each says its version, and runs programs with the real python3, telling them
 * which one they are in MILLI_FAKE_PYTHON.
 */
function makeFakePythons(home: string, dir: string): void {
  const fake = (folder: string, version: string) => {
    const [major, minor] = version.split('.');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `python${major}.${minor}`);
    fs.writeFileSync(
      file,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Python ${version}"; exit 0; fi\nMILLI_FAKE_PYTHON=${version} exec python3 "$@"\n`,
    );
    fs.chmodSync(file, 0o755);
  };
  fake(path.join(home, '.local/share/uv/python/cpython-3.99.1-linux-x86_64-gnu/bin'), '3.99.1');
  fake(path.join(home, '.pyenv/versions/3.98.2/bin'), '3.98.2');
  fake(path.join(dir, 'extra'), '3.97.3');
}
