// Installing Milli as an app (a PWA): Chrome finds the manifest, its icons and nothing it
// would refuse to install (on localhost; elsewhere browsers need HTTPS).
import { expect, test } from './fixtures';

test('Chrome can install it as an app: manifest, icons, its own window', async ({ app: page }) => {
  const cdp = await page.context().newCDPSession(page);
  const { url, errors, data } = (await cdp.send('Page.getAppManifest')) as { url: string; errors: { message: string }[]; data?: string };
  expect(url).toMatch(/\/manifest\.webmanifest$/);
  expect(errors).toEqual([]);
  const manifest = JSON.parse(data ?? '{}') as {
    name: string;
    display: string;
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  expect(manifest).toMatchObject({ name: 'Milli', display: 'standalone', start_url: '/' });
  expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const r = await page.request.get(new URL(icon.src, page.url()).href);
    expect(r.status(), icon.src).toBe(200);
    expect(r.headers()['content-type']).toBe('image/png');
  }
  const manifestFile = await page.request.get(new URL('/manifest.webmanifest', page.url()).href);
  expect(manifestFile.headers()['content-type']).toBe('application/manifest+json');

  // Chrome's own check: what would stop it offering "Install Milli". (A test browser is a
  // private window, where Chrome never installs; that one doesn't count.)
  const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as {
    installabilityErrors: { errorId: string }[];
  };
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]);

  // The window's title bar follows Light/Dark (the top bar's colour).
  const themeColor = () => page.locator('meta[name="theme-color"]').getAttribute('content');
  const dark = await themeColor();
  await page.locator('.statusbar .theme-toggle').click();
  await expect.poll(themeColor).not.toBe(dark);
  await page.locator('.statusbar .theme-toggle').click();
  await expect.poll(themeColor).toBe(dark);
});
