// The timer in the top bar: stopwatch (start, pause, resume, survives reloads, Alt+Shift+T)
// and countdown (hh:mm:ss fields, Enter starts, "Time's up" and counting over).
import type { Page } from '@playwright/test';
import type { Timer } from '../src/api/types';
import { type Api, expect, test } from './fixtures';
import { chord } from './helpers';

const btn = (page: Page) => page.locator('.timer-btn');
const time = (page: Page) => page.locator('.timer-time');
const fields = (page: Page) => page.locator('.timer-field');
const fieldText = async (page: Page) => (await fields(page).evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value))).join(':');

async function setTimer(api: Api, t: Timer): Promise<void> {
  await api.call('PATCH', '/api/v1/state', { timer: t });
}

async function openPanel(page: Page): Promise<void> {
  if ((await page.locator('.timer-panel').count()) === 0) await btn(page).click();
  await expect(page.locator('.timer-panel')).toBeVisible();
}

test('stopwatch', async ({ api, launch }) => {
  await setTimer(api, { mode: 'stopwatch', duration: 1_800_000, elapsed: 0, startedAt: 0 });
  const page = await launch();

  await test.step('idle: just the icon', async () => {
    await expect(time(page)).toHaveText('');
    await expect(btn(page)).not.toHaveClass(/active/);
  });

  await test.step('start and pause', async () => {
    await openPanel(page);
    await page.locator('.timer-primary').click();
    await expect(time(page)).toHaveText('0:02', { timeout: 4000 });
    await expect(page.locator('.timer-primary')).toHaveText('Pause');
    await page.locator('.timer-primary').click();
    const paused = await time(page).textContent();
    await page.waitForTimeout(1200);
    await expect(time(page)).toHaveText(paused ?? '');
    await expect(btn(page)).toHaveClass(/paused/);
    await expect(page.locator('.timer-primary')).toHaveText('Resume');
    await page.keyboard.press('Escape');
    await expect(page.locator('.timer-panel')).toHaveCount(0);
  });

  await test.step('paused and running both survive a reload; Alt+Shift+T resumes', async () => {
    const paused = await time(page).textContent();
    await page.reload();
    await expect(time(page)).toHaveText(paused ?? '');
    await chord(page, 'Alt', 'Shift', 'KeyT');
    await expect(btn(page)).not.toHaveClass(/paused/);
    await expect(time(page)).not.toHaveText(paused ?? '', { timeout: 3000 });
    const before = await time(page).textContent();
    await page.reload();
    await expect(time(page)).not.toHaveText('');
    await expect(time(page)).not.toHaveText(before ?? '', { timeout: 3000 });
  });

  await test.step('Reset goes back to the icon', async () => {
    await openPanel(page);
    await page.locator('.timer-reset').click();
    await expect(time(page)).toHaveText('');
  });

  await test.step('at 400 px the top bar fits and the panel stays inside', async () => {
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 400, height: 700 });
    expect(await page.locator('.topbar').evaluate((t) => t.scrollWidth > t.clientWidth)).toBe(false);
    await openPanel(page);
    const box = await page.locator('.timer-panel').boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(8);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(392);
  });
});

test('countdown', async ({ api, launch }) => {
  test.setTimeout(60_000);
  await setTimer(api, { mode: 'countdown', duration: 1_800_000, elapsed: 0, startedAt: 0 });
  const page = await launch();
  await openPanel(page);

  await test.step('its length as hh:mm:ss fields', async () => {
    expect(await fieldText(page)).toBe('00:30:00');
  });

  await test.step('typing moves on after two digits; Tab pads; it is saved', async () => {
    await fields(page).nth(0).click();
    await page.keyboard.type('01');
    expect(await page.evaluate(() => document.activeElement === document.querySelectorAll('.timer-field')[1])).toBe(true);
    await page.keyboard.type('5');
    await page.keyboard.press('Tab');
    await expect.poll(() => fieldText(page)).toBe('01:05:00');
    await expect.poll(async () => (await api.call<{ timer: Timer }>('GET', '/api/v1/state')).timer.duration).toBe(3_900_000);
  });

  await test.step('arrows wrap; over the limit is clamped; zero cannot start', async () => {
    await fields(page).nth(2).click();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => fieldText(page)).toBe('01:05:59');
    await fields(page).nth(1).click();
    await page.keyboard.type('77');
    await expect.poll(() => fieldText(page)).toMatch(/^01:59/);
    for (const i of [0, 1, 2]) {
      await fields(page).nth(i).click();
      await page.keyboard.type('00');
    }
    await page.locator('.timer-modes').click();
    await expect(page.locator('.timer-primary')).toBeDisabled();
  });

  await test.step("Enter starts it; at zero: Time's up, red, counting over", async () => {
    await fields(page).nth(2).click();
    await page.keyboard.type('03');
    await page.keyboard.press('Enter');
    await expect(time(page)).toHaveText(/^0:0[0-2]$/);
    await expect(page.locator('.timer-fields')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('.toast')).toContainText("Time's up", { timeout: 6000 });
    await expect(btn(page)).toHaveClass(/over/);
    await expect(time(page)).toHaveText(/^−0:0/);
  });
});
