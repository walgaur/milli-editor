// The stopwatch and the timer in the top bar: each keeps its own time and one runs at a time;
// the icon pauses, the time opens the panel, the panel has its own keys, and "Time's up".
import type { Locator, Page } from '@playwright/test';
import type { Timer } from '../src/api/types';
import { type Api, expect, test } from './fixtures';
import { chord, hint, sel, topbarOverflows } from './helpers';

const MINUTE = 60_000;
const chip = (page: Page): Locator => page.locator(`${sel.topbar} .timer`);
/** The icon: at rest it opens the panel, then it pauses and goes on. */
const toggle = (page: Page): Locator => page.locator('.timer-toggle');
/** The time beside it, which opens the panel. */
const time = (page: Page): Locator => page.locator('.timer-time');
const panel = (page: Page): Locator => page.getByRole('dialog', { name: 'Stopwatch and timer' });
const big = (page: Page): Locator => panel(page).getByRole('timer');
const half = (page: Page, name: 'Stopwatch' | 'Timer'): Locator => panel(page).getByRole('tab', { name });
const button = (page: Page, name: 'Start' | 'Pause' | 'Resume' | 'Reset'): Locator => panel(page).getByRole('button', { name });
const pick = (page: Page, minutes: number): Locator => panel(page).getByRole('button', { name: `${minutes} minutes` });
const own = (page: Page): Locator => panel(page).getByRole('textbox');
const toast = (page: Page): Locator => page.locator('.toast', { hasText: "Time's up" });

const fresh: Timer = { shown: 'stopwatch', startedAt: 0, stopwatch: 0, timer: 0, length: 30 * MINUTE };

const setTimer = (api: Api, t: Partial<Timer>): Promise<unknown> => api.call('PATCH', '/api/v1/state', { timer: { ...fresh, ...t } });
const saved = async (api: Api): Promise<Timer> => (await api.call<{ timer: Timer }>('GET', '/api/v1/state')).timer;

test('stopwatch: start, pause, go on and reset', { tag: '@quick' }, async ({ api, launch }) => {
  await setTimer(api, {});
  const page = await launch();

  await test.step('at rest just an icon, which opens the panel', async () => {
    await expect(time(page)).toBeHidden();
    await toggle(page).hover();
    await expect(hint(page)).toHaveText(/^Stopwatch and timer/);
    await toggle(page).click();
    await expect(big(page)).toHaveText('0:00');
    await expect(half(page, 'Stopwatch')).toHaveAttribute('aria-selected', 'true');
    await expect(button(page, 'Reset')).toBeDisabled();
  });

  await test.step('started, the time stands beside the icon', async () => {
    await button(page, 'Start').click();
    await expect(time(page)).toHaveText('0:02', { timeout: 4000 });
    await expect(big(page)).toHaveText(/^0:0[2-3]$/);
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(time(page)).toBeFocused();
  });

  await test.step('the icon pauses and goes on, the time opens the panel', async () => {
    await toggle(page).click();
    await expect(chip(page)).toHaveClass(/paused/);
    const paused = (await time(page).textContent()) ?? '';
    await page.waitForTimeout(1200);
    await expect(time(page)).toHaveText(paused);
    await page.reload(); // paused and running both survive one
    await expect(time(page)).toHaveText(paused);
    await chord(page, 'Alt', 'Shift', 'KeyT');
    await expect(time(page)).not.toHaveText(paused, { timeout: 3000 });
    const running = (await time(page).textContent()) ?? '';
    await page.reload();
    await expect(chip(page)).not.toHaveClass(/paused/);
    await expect(time(page)).not.toHaveText(running, { timeout: 3000 });
    await time(page).click();
    await expect(button(page, 'Pause')).toBeVisible();
    await toggle(page).click(); // the panel stays: the icon is a part of it
    await expect(button(page, 'Resume')).toBeVisible();
  });

  await test.step('Reset goes back to the icon', async () => {
    await button(page, 'Reset').click();
    await expect(time(page)).toBeHidden();
    await expect(big(page)).toHaveText('0:00');
    await page.keyboard.press('Escape');
    await expect(toggle(page)).toBeFocused();
  });
});

test('two times, one running at a time', async ({ api, context, launch }) => {
  await setTimer(api, { stopwatch: 65_000 });
  const page = await launch();
  await expect(time(page)).toHaveText('1:05');
  await time(page).click();

  await test.step('a look at the timer changes nothing in the bar', async () => {
    await half(page, 'Timer').click();
    await expect(big(page)).toHaveText('30:00');
    await expect(half(page, 'Stopwatch')).toContainText('1:05');
    await expect(time(page)).toHaveText('1:05');
  });

  await test.step('starting it puts it there; starting the stopwatch pauses it', async () => {
    await button(page, 'Start').click();
    await expect(time(page)).toHaveText(/^29:5\d$/);
    await half(page, 'Stopwatch').click();
    await expect(big(page)).toHaveText('1:05');
    await button(page, 'Resume').click();
    await expect(time(page)).toHaveText('1:07', { timeout: 4000 });
    const left = (await half(page, 'Timer').textContent())?.replace('Timer', '') ?? '';
    expect(left).toMatch(/^29:5\d$/);
    await expect.poll(async () => (await saved(api)).shown).toBe('stopwatch');

    // Another window takes over: both times go with it.
    const other = await context.newPage();
    await other.goto(page.url());
    await other.getByRole('button', { name: 'Use here' }).click();
    await expect(time(other)).toHaveText(/^1:\d\d$/);
    await time(other).click();
    await expect(half(other, 'Timer')).toContainText(left);
    await half(other, 'Timer').click();
    await button(other, 'Reset').click(); // only its own
    await expect(big(other)).toHaveText('30:00');
    await expect(time(other)).toHaveText(/^1:\d\d$/);
    await other.close();
  });
});

test("timer: lengths, the last minute and Time's up", async ({ api, launch }) => {
  await setTimer(api, { shown: 'timer' });
  const page = await launch();
  await toggle(page).click();
  const length = async (): Promise<number> => (await saved(api)).length / MINUTE;

  await test.step('one to pick, or your own', async () => {
    await expect(pick(page, 30)).toHaveAttribute('aria-pressed', 'true');
    await pick(page, 45).click();
    await expect(big(page)).toHaveText('45:00');
    await own(page).fill('1:30');
    await expect(panel(page).getByText('min', { exact: true })).toBeHidden();
    await own(page).press('Tab');
    await expect(big(page)).toHaveText('1:30:00');
    await expect(own(page)).toHaveValue('90');
    await expect(panel(page).getByText('min', { exact: true })).toBeVisible();
    await expect.poll(length).toBe(90);
    await own(page).fill('1:5'); // isn't one: as it was
    await own(page).press('Tab');
    await expect(own(page)).toHaveValue('90');
    await own(page).fill('20');
    await page.locator(sel.statusbar).click({ position: { x: 300, y: 5 } }); // closed half typed: it counts
    await expect(panel(page)).toBeHidden();
    await expect.poll(length).toBe(20);
  });

  await test.step('changed while it runs; amber in the last minute', async () => {
    await toggle(page).click();
    await button(page, 'Start').click();
    await expect(time(page)).toHaveText(/^19:5\d$/);
    await pick(page, 15).click();
    await expect(time(page)).toHaveText(/^14:5\d$/);
    await expect(chip(page)).not.toHaveClass(/low|over/);
    await own(page).fill('50s');
    await own(page).press('Enter'); // it runs on
    await expect(chip(page)).toHaveClass(/low/);
    await expect(button(page, 'Pause')).toBeVisible();
  });

  await test.step("a length that's over by a change says nothing", async () => {
    await own(page).fill('1s');
    await own(page).press('Enter');
    await expect(chip(page)).toHaveClass(/over/);
    await page.waitForTimeout(600);
    await expect(toast(page)).toHaveCount(0);
    await button(page, 'Reset').click();
  });

  await test.step("at zero: Time's up, and it counts on", async () => {
    await own(page).fill('2s');
    await own(page).press('Enter');
    await page.keyboard.press('Escape');
    await expect(toast(page)).toBeVisible({ timeout: 6000 });
    await expect(chip(page)).toHaveClass(/over/);
    await expect(time(page)).toHaveText(/^\+0:0\d$/);
  });

  await test.step('five more minutes; the note goes', async () => {
    await toast(page).getByRole('button', { name: '+5 min' }).click();
    await expect(toast(page)).toHaveCount(0);
    await expect(time(page)).toHaveText(/^4:5\d$/);
    await expect(chip(page)).not.toHaveClass(/over/);
  });
});

test("timer: Time's up after a sleep, but not again after a reload", async ({ api, launch }) => {
  await setTimer(api, { shown: 'timer', startedAt: Date.now() - 29 * MINUTE });
  const page = await launch();
  await expect(time(page)).toHaveText(/^(1:00|0:5\d)$/);
  await page.evaluate((ms) => {
    const now = Date.now;
    Date.now = () => now() + ms;
  }, 10 * MINUTE);
  await expect(toast(page)).toBeVisible();
  await expect(time(page)).toHaveText(/^\+9:\d\d$/);

  await setTimer(api, { shown: 'timer', startedAt: Date.now() - 31 * MINUTE });
  await page.reload();
  await expect(time(page)).toHaveText(/^\+1:0\d$/);
  await page.waitForTimeout(600);
  await expect(toast(page)).toHaveCount(0);
});

test("the panel's keys, and the command bar", async ({ api, launch }) => {
  await setTimer(api, {});
  const page = await launch();

  await test.step('Left and Right turn, Space and Enter start and pause', async () => {
    await toggle(page).click();
    await page.keyboard.press('ArrowRight');
    await expect(half(page, 'Timer')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(half(page, 'Stopwatch')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Space');
    await expect(button(page, 'Pause')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Resume')).toBeVisible();
    await button(page, 'Reset').click(); // the keys stay the panel's
    await page.keyboard.press('Enter');
    await expect(button(page, 'Pause')).toBeVisible();
  });

  await test.step("a number is the timer's length, Enter starts it", async () => {
    await page.keyboard.type('12');
    await expect(half(page, 'Timer')).toHaveAttribute('aria-selected', 'true');
    await expect(own(page)).toHaveValue('12');
    await page.keyboard.press('Enter');
    await expect(time(page)).toHaveText(/^1[12]:\d\d$/);
    await expect(button(page, 'Pause')).toBeVisible();
  });

  await test.step("the shortcut is for the half you're looking at", async () => {
    await page.keyboard.press('ArrowLeft');
    await chord(page, 'Alt', 'Shift', 'KeyT');
    await expect(chip(page).getByRole('button', { name: 'Pause the stopwatch' })).toBeVisible();
    await page.keyboard.press('Escape');
    await chord(page, 'Alt', 'Shift', 'KeyT');
    await expect(chip(page).getByRole('button', { name: 'Resume the stopwatch' })).toBeVisible();
  });

  await test.step('"timer 1:30" in the command bar; pause and reset there too', async () => {
    const run = async (typed: string, row: string): Promise<void> => {
      await page.keyboard.press('Control+KeyK');
      await page.locator('.qs-input').fill(typed);
      await expect(page.locator('.qs-row.active')).toContainText(row);
      await page.keyboard.press('Enter');
    };
    await run('timer 1:30', 'Timer: 1:30:00');
    await expect(time(page)).toHaveText(/^1:(30:00|29:5\d)$/);
    await run('pause the timer', 'Pause the timer');
    await expect(chip(page)).toHaveClass(/paused/);
    await run('reset the timer', 'Reset the timer');
    await expect(time(page)).toBeHidden();
    await run('countdown 25', 'Timer: 25:00');
    await expect(time(page)).toHaveText(/^2[45]:\d\d$/);
  });
});

test('at 400 px the top bar fits and the panel stays inside', async ({ api, launch }) => {
  await setTimer(api, { shown: 'timer', timer: 1000, length: 100 * 60 * MINUTE - 1000 });
  const page = await launch();
  await page.setViewportSize({ width: 400, height: 700 });
  await expect(time(page)).toHaveText('99:59:58');
  expect(await topbarOverflows(page)).toBe(false);
  await time(page).click();
  const box = await panel(page).boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(8);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(392);
});
