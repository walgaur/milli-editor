// Language versions: the newest by default, picking one in the top bar or in Settings,
// adding one by hand, and a picked one that disappears. Uses the fake Pythons from setup.ts.
import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import type { LanguageSettings } from '../src/api/types';
import { type Api, expect, extraPython, test } from './fixtures';
import { ioMode, openFile } from './helpers';

const LATEST = '3.99.1';

async function run(page: Page): Promise<string> {
  await page.locator('.btn-run').click();
  await expect(page.locator('.btn-run.running')).toHaveCount(0, { timeout: 30_000 });
  return (await page.locator('.output-body').allTextContents()).join('\n');
}

const versionBtn = (page: Page) => page.locator('.version-btn');
const menu = (page: Page) => page.locator('.popup-item');

async function setPython(api: Api, ls: Partial<LanguageSettings>): Promise<void> {
  await api.settings((s) => {
    s.languages.python = { flags: '', ...ls };
  });
}

async function openLanguages(page: Page): Promise<void> {
  await page.keyboard.press('Control+Comma');
  await expect(page.locator('.settings-modal')).toBeVisible();
  await page.locator('.settings-tab', { hasText: /^Languages$/ }).click();
  await expect(page.locator('.language-row.current')).toBeVisible();
}

async function addPath(page: Page, p: string): Promise<void> {
  const input = page.locator('.language-row.current .language-inline input').first();
  await input.fill(p);
  await input.press('Enter');
}

test('Python versions', async ({ api, workspace: ws, launch }) => {
  test.setTimeout(120_000);
  ws.put('v.py', 'import os\nprint("PY", os.environ.get("MILLI_FAKE_PYTHON", "real"))\n');
  await setPython(api, {});
  const page = await launch();
  await ioMode(page, 'input');
  await openFile(page, 'v.py');

  await test.step('the newest by default', async () => {
    await expect(versionBtn(page)).toHaveText(LATEST);
    expect(await run(page)).toContain(`PY ${LATEST}`);
  });

  await test.step('pick another in the top bar; it stays after a reload', async () => {
    await versionBtn(page).click();
    await expect(menu(page).first()).toHaveText(new RegExp(`^Latest \\(${LATEST.replaceAll('.', '\\.')}\\)`));
    await menu(page)
      .filter({ hasText: /^3\.98\.2/ })
      .click();
    await expect(versionBtn(page)).toHaveText('3.98.2');
    await expect(versionBtn(page)).toHaveClass(/pinned/);
    expect(await run(page)).toContain('PY 3.98.2');
    await page.reload();
    await openFile(page, 'v.py');
    await expect(versionBtn(page)).toHaveText('3.98.2');
  });

  await test.step('Settings → Languages opens on the active file’s language', async () => {
    await openLanguages(page);
    await expect(page.locator('.language-nav-item.selected')).toHaveAttribute('data-id', 'python');
    await expect(page.locator('.language-nav-item')).toHaveCount(5);
    expect(await page.locator('.language-row').evaluateAll((es) => es.filter((e) => getComputedStyle(e).display !== 'none').length)).toBe(
      1,
    );
  });

  await test.step('add a Python by hand; a missing one; a relative path', async () => {
    await addPath(page, extraPython());
    await expect(page.locator('.language-row.current .language-found-row').filter({ hasText: /^3\.97\.3/ })).toContainText('added');
    await expect(page.locator('.language-row.current .language-added-state').first()).toHaveText('3.97.3');
    await addPath(page, '/nowhere/python');
    await expect(page.locator('.language-row.current .language-added-state.bad', { hasText: 'not found' })).toHaveCount(1);
    await addPath(page, 'relative/python');
    await expect(page.locator('.language-row.current .language-path-error').filter({ hasText: 'full path' })).toHaveCount(1);
  });

  await test.step('pick it in Settings: the top bar follows, and runs use it', async () => {
    await page.locator('.language-row.current .language-version-select').selectOption(extraPython());
    await expect(versionBtn(page)).toHaveText('3.97.3');
    await page.locator('.settings-search-input').fill('flags');
    expect(
      await page
        .locator('.language-row')
        .evaluateAll((es) => es.filter((e) => getComputedStyle(e).display !== 'none' && !(e as HTMLElement).hidden).length),
    ).toBe(5);
    await expect(page.locator('.language-nav')).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    expect(await run(page)).toContain('PY 3.97.3');
  });

  await test.step('removing the picked one goes back to the newest', async () => {
    await openLanguages(page);
    await page.locator('.language-row.current .language-added-row', { hasText: extraPython() }).locator('button').click();
    await expect
      .poll(
        async () =>
          (await api.call<{ languages: Record<string, LanguageSettings> }>('GET', '/api/v1/settings')).languages.python.program ?? '',
      )
      .toBe('');
    const py = (await api.call<{ languages: Record<string, LanguageSettings> }>('GET', '/api/v1/settings')).languages.python;
    expect(py.paths ?? []).not.toContain(extraPython());
    await page.keyboard.press('Escape');
    await expect(versionBtn(page)).toHaveText(LATEST);
  });

  await test.step('a picked version that is gone: the newest, said once, pick cleared', async () => {
    await setPython(api, { program: '/gone/python3.9' });
    await page.reload();
    await openFile(page, 'v.py');
    await expect(page.locator('.toast')).toContainText(`isn't there any more: using ${LATEST}`);
    await expect
      .poll(
        async () =>
          (await api.call<{ languages: Record<string, LanguageSettings> }>('GET', '/api/v1/settings')).languages.python.program ?? '',
      )
      .toBe('');
  });

  await test.step("an older settings file's single path becomes an added, picked path", async () => {
    await setPython(api, { path: extraPython() } as Partial<LanguageSettings>);
    const py = (await api.call<{ languages: Record<string, LanguageSettings & { path?: string }> }>('GET', '/api/v1/settings')).languages
      .python;
    expect(py.paths?.[0]).toBe(extraPython());
    expect(py.program).toBe(extraPython());
    expect(py.path).toBeFalsy();
    await page.reload();
    await openFile(page, 'v.py');
    await expect(versionBtn(page)).toHaveText('3.97.3');
    expect(await run(page)).toContain('PY 3.97.3');
  });

  await test.step('the top bar fits at 400 px', async () => {
    await page.setViewportSize({ width: 400, height: 760 });
    expect(await page.locator('.topbar').evaluate((t) => t.scrollWidth > t.clientWidth)).toBe(false);
  });
});

const hasClang = (() => {
  try {
    execFileSync('clang++', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('C++: GCC by default, Clang one pick away', async ({ app: page, workspace: ws }) => {
  test.skip(!hasClang, 'clang++ is not installed');
  ws.put('v.cpp', '#include <cstdio>\nint main(){\n#ifdef __clang__\nputs("CLANG");\n#else\nputs("GCC");\n#endif\n}\n');
  await page.reload();
  await ioMode(page, 'input');
  await openFile(page, 'v.cpp');
  await expect(versionBtn(page)).toHaveText(/^GCC \d/);
  expect(await run(page)).toContain('GCC');
  await versionBtn(page).click();
  await menu(page)
    .filter({ hasText: /^Clang/ })
    .first()
    .click();
  await expect(versionBtn(page)).toHaveText(/^Clang/);
  expect(await run(page)).toContain('CLANG');
});
