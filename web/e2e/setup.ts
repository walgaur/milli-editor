// Starts milli for the whole run: its own home folder (settings, state, temp files), its
// own port, the frontend from web/dist. Workers find it through MILLI_E2E_* variables.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');

export default async function setup(): Promise<() => Promise<void>> {
  const bin = process.env.MILLI_E2E_BIN ?? path.join(root, 'bin', 'milli');
  if (!fs.existsSync(bin)) throw new Error(`${bin} is missing: run \`make build\` (or \`make e2e\`) first`);
  const port = process.env.MILLI_E2E_PORT ?? '17399';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milli-e2e-'));
  const home = path.join(dir, 'home');
  for (const d of ['home/.config', 'home/.local/share', 'home/.cache', 'run', 'tmp', 'work'])
    fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.chmodSync(path.join(dir, 'run'), 0o700);

  makeFakePythons(home, dir);

  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_RUNTIME_DIR: path.join(dir, 'run'),
    TMPDIR: path.join(dir, 'tmp'),
    SHELL: '/bin/sh', // terminal tests want a plain, quiet shell
  };
  const webDir = process.env.MILLI_E2E_WEB_DIR ?? path.join(root, 'web', 'dist');
  const server: ChildProcess = spawn(bin, ['serve', '--port', port, '--web-dir', webDir], {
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
      const m = out.match(/http:\/\/\S+token=\S+/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    };
    server.stdout?.on('data', read);
    server.stderr?.on('data', read);
    server.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`milli exited (${code}):\n${out}`));
    });
  });

  process.env.MILLI_E2E_LINK = link;
  process.env.MILLI_E2E_DIR = dir;
  process.env.MILLI_E2E_HOME = home;

  return async () => {
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
    if (!process.env.MILLI_E2E_KEEP) fs.rmSync(dir, { recursive: true, force: true });
  };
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
