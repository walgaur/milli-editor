// Signing in with a password: a Milli of its own (its own home folder and port), set up the
// way `milli setup` leaves it with a password and TOTP (login.toml), behind a small HTTPS
// reverse proxy (a throwaway certificate), the way it runs on a server.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '..', '..');
const bin = process.env.MILLI_E2E_BIN ?? path.join(root, 'bin', 'milli');
const port = Number(process.env.MILLI_E2E_PORT ?? '17399') + 1;
const proxyPort = port + 1;
/** Through the proxy, over HTTPS (the usual way). */
const origin = `https://localhost:${proxyPort}`;
/** Milli itself, over plain HTTP. */
const plainOrigin = `http://localhost:${port}`;
const PASSWORD = 'Correct-Horse-9';
const SECRET = Buffer.from('12345678901234567890');

let dir = '';
let env: NodeJS.ProcessEnv = {};
let server: ChildProcess | null = null;
let proxy: https.Server | null = null;

/**
 * The reverse proxy: HTTPS in front, Milli behind it on 127.0.0.1, saying the browser came
 * over HTTPS (X-Forwarded-Proto) and from where (X-Forwarded-For), as Caddy or nginx would.
 */
async function startProxy(): Promise<void> {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'],
    {
      stdio: 'ignore',
    },
  );
  const forwarded = (req: http.IncomingMessage) => ({
    ...req.headers,
    'x-forwarded-proto': 'https',
    'x-forwarded-for': req.socket.remoteAddress ?? '',
  });
  proxy = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: forwarded(req) }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  // The terminal's WebSocket: the handshake passed on, then the bytes both ways.
  proxy.on('upgrade', (req, socket, head) => {
    const up = net.connect(port, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(forwarded(req)).map(([k, v]) => `${k}: ${v}`)];
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
  });
  await new Promise<void>((resolve) => proxy?.listen(proxyPort, '127.0.0.1', resolve));
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf: Buffer): string {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((c) => BASE32[Number.parseInt(c.padEnd(5, '0'), 2)]).join('');
}

/** The 6-digit code for one 30-second step (RFC 6238, SHA-1). */
function codeAt(step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', SECRET).update(msg).digest();
  const o = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/**
 * A code Milli hasn't seen: each is accepted once, and codes from the steps just before
 * and after now are accepted too, so up to three sign-ins need no wait.
 */
let lastStep = 0;
async function freshCode(): Promise<string> {
  for (;;) {
    const now = Math.floor(Date.now() / 30_000);
    const step = Math.max(lastStep + 1, now - 1);
    if (step <= now + 1) {
      lastStep = step;
      return codeAt(step);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milli-e2e-public-'));
  const config = path.join(dir, 'config', 'milli');
  fs.mkdirSync(config, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(config, 'config.toml'), `port = ${port}\n`);
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(PASSWORD, salt, 1000, 32, 'sha256'); // fewer rounds than Milli's own: a quick test
  fs.writeFileSync(
    path.join(config, 'login.toml'),
    `[password]\nalgorithm = 'pbkdf2-sha256'\niterations = 1000\nsalt = '${salt.toString('base64')}'\nhash = '${hash.toString('base64')}'\n\n` +
      `[totp]\nsecret = '${base32(SECRET)}'\n`,
    { mode: 0o600 },
  );
  env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: dir,
    XDG_CONFIG_HOME: path.join(dir, 'config'),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
    XDG_DATA_HOME: path.join(dir, 'data'),
    TMPDIR: os.tmpdir(),
  };
  const webDir = process.env.MILLI_E2E_WEB_DIR ?? path.join(root, 'web', 'dist');
  server = spawn(bin, ['serve', '--web-dir', webDir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`milli did not start:\n${out}`)), 15_000);
    const read = (chunk: Buffer): void => {
      out += chunk.toString();
      if (out.includes('milli running at')) {
        clearTimeout(timer);
        resolve();
      }
    };
    server?.stdout?.on('data', read);
    server?.stderr?.on('data', read);
  });
  await startProxy();
});

test.afterAll(async () => {
  proxy?.closeAllConnections();
  proxy?.close();
  server?.kill('SIGTERM');
  if (server) await new Promise((r) => server?.once('exit', r));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A page through the HTTPS proxy (or straight to Milli over plain HTTP), collecting errors. */
async function openPage(browser: Browser, errors: string[], overHTTPS = true): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true }); // the throwaway certificate
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.text().includes('Content Security Policy')) errors.push(m.text());
  });
  await page.goto(`${overHTTPS ? origin : plainOrigin}/`);
  return page;
}

async function signIn(page: Page, password = PASSWORD): Promise<void> {
  await page.locator('.sign-in-form input[type="password"]').fill(password);
  await page.locator('.sign-in-code').fill(await freshCode());
  await page.locator('.sign-in-form button[type="submit"]').click();
}

test('sign in with a password, signed out from the command line, log out, another browser', async ({ browser }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  const page = await openPage(browser, errors);

  // Signing in needs the password and the code; a wrong one says so (never which part).
  await expect(page.locator('.sign-in-card')).toBeVisible();
  await signIn(page, 'Wrong-Horse-9');
  await expect(page.locator('.sign-in-error')).toHaveText('Wrong password or code.');
  await signIn(page);
  await expect(page.locator('.topbar')).toBeVisible({ timeout: 15_000 });
  const logOutButton = page.locator('.top-btn[aria-label="Log out"]');
  await expect(logOutButton).toBeVisible();

  // An unsaved edit in a temporary file.
  await page.getByText('Continue without a folder').click();
  await page.getByText('Python', { exact: true }).first().click();
  await expect(page.locator('.tree-name', { hasText: 'scratch.py' })).toBeVisible();
  await page.locator('.monaco-editor').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nprint("gone")');

  // Signed out from the command line: the page is cleared (the unsaved edit with it, so
  // nothing of the code is left in the browser), and the sign-in screen says why.
  execFileSync(bin, ['signout'], { env });
  await expect(page.locator('.sign-in-layer .sign-in-note')).toHaveText('You were signed out from the command line (milli signout).', {
    timeout: 20_000,
  });
  expect(await page.content()).not.toContain('gone');
  await signIn(page);
  await expect(page.locator('.topbar')).toBeVisible({ timeout: 15_000 });

  // The terminal is off in a browser on another machine (here: through the proxy) until
  // it's allowed; then it works through the proxy (its WebSocket too).
  await page.locator('.top-btn[aria-label="Settings"]').click();
  await page.locator('.settings-tab', { hasText: 'Terminal' }).click();
  const allow = page.locator('.settings-row', { hasText: 'Allow in browsers on other machines' }).getByRole('switch');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings') && r.request().method() === 'PUT');
  await allow.click();
  await saved; // settings are saved a moment after a change
  await page.keyboard.press('Escape');
  await page.locator('.top-btn[aria-label^="Terminal"]').click();
  await expect(page.locator('.terminal.open .xterm')).toBeVisible();
  const proof = path.join(dir, 'terminal-works');
  await expect(async () => {
    await page.locator('.terminal.open .xterm').click();
    await page.keyboard.type(`echo $((40+2)) > ${proof}\n`, { delay: 2 });
    expect(fs.readFileSync(proof, 'utf8').trim()).toBe('42');
  }).toPass({ timeout: 15_000 });

  // Log out says what happened.
  await logOutButton.click();
  await expect(page.locator('.sign-in-note')).toHaveText('You logged out.', { timeout: 15_000 });

  // HTTPS is up to whoever runs Milli: straight to it over plain HTTP, signing in works too.
  const plain = await openPage(browser, errors, false);
  await signIn(plain);
  await expect(plain.locator('.topbar')).toBeVisible({ timeout: 15_000 });

  // Another browser signs in while that one is open: asked first, then Milli moves there,
  // and the first browser is told where it went.
  const other = await openPage(browser, errors);
  await signIn(other);
  await expect(other.locator('.sign-in-ask')).toContainText('Milli is active in another browser');
  await other.getByRole('button', { name: 'Open here' }).click();
  await expect(other.locator('.topbar')).toBeVisible({ timeout: 15_000 });
  await expect(plain.locator('.sign-in-layer .sign-in-note')).toContainText('Milli was opened in another browser', { timeout: 20_000 });

  expect(errors, 'errors in the page').toEqual([]);
});
