// Shared test setup: a logged-in API client, a fresh workspace folder per test, and the
// editor page. Settings and app state are put back after every test, so tests can change
// them freely.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type BrowserContext, test as base, expect, type Page } from '@playwright/test';
import type { Settings, State } from '../src/api/types';

export { expect };

const link = (): string => {
  const l = process.env.MILLI_E2E_LINK;
  if (!l) throw new Error('MILLI_E2E_LINK is not set: run through playwright.config.ts');
  return l;
};

/** The fake Python added by hand in the version tests (see setup.ts). */
export const extraPython = (): string => path.join(process.env.MILLI_E2E_DIR ?? '', 'extra', 'python3.97');

export interface Api {
  origin: string;
  call<T = unknown>(method: string, apiPath: string, body?: unknown): Promise<T>;
  /** Changes the settings (put back after the test). */
  settings(change: (s: Settings) => void): Promise<void>;
}

/** A folder with files in it, for one test. */
export interface Workspace {
  dir: string;
  put(rel: string, text: string): void;
  read(rel: string): string;
  git(...args: string[]): string;
}

interface Fixtures {
  api: Api;
  workspace: Workspace;
  /** Opens the editor on `workspace` in `page` (for tests that set things up first). */
  launch: () => Promise<Page>;
  /** The editor, open on `workspace`. */
  app: Page;
}

/** The fields PATCH /state accepts (StatePatch in internal/api/state.go). */
const PATCHABLE = [
  'languageOverrides',
  'explorerWidth',
  'explorerHidden',
  'ioPanelWidth',
  'stdinHeight',
  'ioPanelCollapsed',
  'stdinCollapsed',
  'outputCollapsed',
  'ioMode',
  'testCases',
  'casesAllShown',
  'caseHeights',
  'casePanel',
  'timer',
  'terminal',
  'board',
] as const;

function patchableState(s: State): Partial<State> {
  return Object.fromEntries(PATCHABLE.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
}

/** The session setup.ts signed in with: the API client's and every page's. */
const session = (): string => {
  const s = process.env.MILLI_E2E_SESSION;
  if (!s) throw new Error('MILLI_E2E_SESSION is not set: run through playwright.config.ts');
  return s;
};

/** Gives a browser context the session: its pages are signed in. */
async function signedIn(context: BrowserContext): Promise<void> {
  await context.addCookies([{ name: 'milli_session', value: session(), url: new URL(link()).origin }]);
}

export const test = base.extend<Fixtures>({
  api: async ({}, use) => {
    const origin = new URL(link()).origin;
    const c = `milli_session=${session()}`;
    const call = async <T>(method: string, apiPath: string, body?: unknown): Promise<T> => {
      const r = await fetch(origin + apiPath, {
        method,
        headers: { Cookie: c, 'Content-Type': 'application/json', Origin: origin },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${method} ${apiPath}: ${r.status} ${await r.text()}`);
      return (r.status === 204 ? null : await r.json()) as T;
    };
    const before = await call<Settings>('GET', '/api/v1/settings');
    const beforeState = await call<State>('GET', '/api/v1/state');
    const api: Api = {
      origin,
      call,
      // Like a script editing settings.toml: saved without the version check.
      settings: async (change) => {
        const s = await call<Settings>('GET', '/api/v1/settings');
        change(s);
        await call('PUT', '/api/v1/settings', { ...s, version: undefined });
      },
    };
    await use(api);
    // Put everything back for the next test: settings, app state, no terminals.
    await call('PUT', '/api/v1/settings', { ...before, version: undefined });
    await call('PATCH', '/api/v1/state', patchableState(beforeState));
    const { terminals } = await call<{ terminals: { id: string }[] }>('GET', '/api/v1/terminals');
    for (const t of terminals) await call('DELETE', `/api/v1/terminals/${t.id}`);
  },

  workspace: async ({}, use, info) => {
    const dir = path.join(process.env.MILLI_E2E_DIR ?? '', 'work', `${info.workerIndex}-${info.testId}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const ws: Workspace = {
      dir,
      put: (rel, text) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
      },
      read: (rel) => fs.readFileSync(path.join(dir, rel), 'utf8'),
      git: (...args) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
          cwd: dir,
          encoding: 'utf8',
        }),
    };
    await use(ws);
  },

  launch: async ({ page, api, workspace }, use) => {
    const errors: string[] = [];
    let opened = false;
    await use(async () => {
      if (!opened) {
        page.on('pageerror', (e) => errors.push(e.message));
        // Anything the Content-Security-Policy blocks is a bug: the page needs only its own code.
        page.on('console', (m) => {
          if (m.text().includes('Content Security Policy')) errors.push(m.text());
        });
        page.on('dialog', (d) => void d.accept());
        opened = true;
      }
      await api.call('PUT', '/api/v1/workspace', { path: workspace.dir });
      await signedIn(page.context());
      await page.goto(link());
      await expect(page.locator('.topbar')).toBeVisible();
      return page;
    });
    // Close it before settings and state are put back: an open page saves its own copy.
    if (!page.isClosed()) await page.close();
    expect(errors, 'errors thrown in the page').toEqual([]);
  },

  app: async ({ launch }, use) => {
    await use(await launch());
  },
});
