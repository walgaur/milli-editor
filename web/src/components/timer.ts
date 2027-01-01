// The timer in the top bar: a stopwatch or hourglass icon; once started, a small progress
// ring and the time. Clicking it opens a panel: stopwatch or countdown, a dial (the time in
// a ring: a countdown's drains, a stopwatch's goes round once a minute), Start/Pause and
// Reset. A reset countdown shows its length as hh:mm:ss, each part editable, with a few
// common lengths to pick. When a countdown ends it says "Time's up" and keeps counting how
// far over, in red.
import type { Timer } from '../api/types';
import { showToast, store } from '../state/appState';
import { bindingFor, formatCombo } from '../state/keybindings';
import {
  canStart,
  isIdle,
  isRunning,
  pauseTimer,
  resetTimer,
  setCountdownLength,
  setTimerMode,
  shown,
  splitTime,
  startTimer,
  timer,
  timerText,
} from '../state/timer';
import { h } from '../util/dom';
import { type Floating, openFloating, placeNear } from '../util/floating';
import { type IconSize, icon } from '../util/icons';

const TICK_MS = 250;
const modeIcon = (mode: Timer['mode'], size: IconSize = 15): SVGElement => icon(mode === 'countdown' ? 'hourglass' : 'stopwatch', size);

/** Common countdown lengths, in minutes. */
const PRESETS = [15, 30, 60, 120];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** How full a ring is (0–1) for `left` of a `unit`, full on the unit's last instant. */
const leftOf = (left: number, unit: number): number => (((left - 1) % unit) + 1) / unit;

/**
 * How full each of the dial's rings is (0–1, or null: not shown), outside in. A stopwatch: one
 * ring, its second hand. A countdown: the whole of it, then the hour (only if it's longer than
 * one) and the minute it's in.
 */
function dialRings(t: Timer, now: number): (number | null)[] {
  const value = shown(t, now);
  if (t.mode === 'stopwatch') return [isIdle(t) ? 0 : (value % MINUTE) / MINUTE, null, null];
  const hours = t.duration > HOUR;
  if (isIdle(t) || value <= 0 || t.duration <= 0) return [1, hours ? 1 : null, 1];
  return [value / t.duration, hours ? leftOf(value, HOUR) : null, leftOf(value, MINUTE)];
}

interface Rings {
  el: SVGSVGElement;
  /** How full each ring is (0–1), or null to hide it. */
  set(fractions: (number | null)[]): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Progress rings, one inside the other: each a faint track and an arc from the top, clockwise.
 * Radius and width are in 1/100s of the whole.
 */
function rings(className: string, specs: { r: number; width: number }[]): Rings {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 100 100');
  el.setAttribute('class', `timer-ring ${className}`);
  el.setAttribute('aria-hidden', 'true');
  const circle = (g: SVGGElement, cls: string, r: number, width: number): SVGCircleElement => {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '50');
    c.setAttribute('cy', '50');
    c.setAttribute('r', String(r));
    c.setAttribute('stroke-width', String(width));
    g.append(c);
    return c;
  };
  const parts = specs.map(({ r, width }, i) => {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', `timer-ring-${i}`);
    el.append(g);
    circle(g, 'timer-ring-track', r, width);
    const arc = circle(g, 'timer-ring-arc', r, width);
    arc.setAttribute('pathLength', '100');
    arc.setAttribute('stroke-dasharray', '100 100');
    arc.setAttribute('transform', 'rotate(-90 50 50)');
    return { g, arc, drawn: '' };
  });
  return {
    el,
    set(fractions) {
      parts.forEach((p, i) => {
        const f = fractions[i] ?? null;
        p.g.style.display = f === null ? 'none' : '';
        const offset = f === null ? '' : (100 * (1 - Math.min(1, Math.max(0, f)))).toFixed(2);
        if (f === null || offset === p.drawn) return;
        p.drawn = offset;
        p.arc.setAttribute('stroke-dashoffset', offset);
        // Empty: no arc at all (its round end would still show as a dot).
        p.arc.style.visibility = f > 0 ? '' : 'hidden';
      });
    },
  };
}

/** The word under the dial's time. */
function captionFor(t: Timer, over: boolean): string {
  if (over) return "Time's up";
  if (isIdle(t)) return 'Ready';
  if (!isRunning(t)) return 'Paused';
  return t.mode === 'countdown' ? 'Remaining' : 'Elapsed';
}

/** A clock text as digits and separators, so the separators can be styled apart. */
function clockParts(text: string): Node[] {
  return text.split(/(:)/).map((part) => (part === ':' ? h('span', { class: 'timer-sep', text: ':' }) : document.createTextNode(part)));
}

export function timerButton(): HTMLElement {
  const iconSlot = h('span', { class: 'timer-icon' });
  const miniRing = rings('timer-ring-mini', [{ r: 42, width: 16 }]);
  const time = h('span', { class: 'timer-time' });
  const button = h(
    'button',
    {
      class: 'timer-btn',
      attrs: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      on: { click: () => (panel ? closePanel() : openPanel()) },
    },
    [iconSlot, time],
  );

  // --- The panel (built once, opened and closed) ---
  const modeTabs = (['stopwatch', 'countdown'] as const).map((mode) =>
    h(
      'button',
      {
        class: 'segment timer-mode',
        attrs: { type: 'button', role: 'tab' },
        on: { click: () => setTimerMode(mode) },
      },
      [modeIcon(mode, 13), h('span', { text: mode === 'stopwatch' ? 'Stopwatch' : 'Countdown' })],
    ),
  );
  const faceText = h('span', { class: 'timer-face-text' });
  const caption = h('span', { class: 'timer-caption' });
  // Outside in: the whole time, the hour, the minute (dialRings).
  const dialRing = rings('timer-ring-dial', [
    { r: 48.5, width: 3 },
    { r: 43.5, width: 2.2 },
    { r: 39, width: 2.2 },
  ]);

  // A reset countdown's length: hh:mm:ss, each part typed or stepped with the arrow keys.
  const fields = (['Hours', 'Minutes', 'Seconds'] as const).map((label, i) => ({
    max: i === 0 ? 99 : 59,
    input: h('input', {
      class: 'timer-field',
      attrs: { type: 'text', inputmode: 'numeric', maxlength: '2', autocomplete: 'off', spellcheck: 'false', 'aria-label': label },
    }),
  }));
  const pad = (n: number): string => String(n).padStart(2, '0');
  const fieldValue = (i: number): number => {
    const n = Number(fields[i].input.value.replace(/\D/g, '') || '0');
    return Math.min(n, fields[i].max);
  };
  const commitFields = (): void => {
    const [hh, mm, ss] = [0, 1, 2].map(fieldValue);
    setCountdownLength(((hh * 60 + mm) * 60 + ss) * 1000);
    // Show what was kept (e.g. 77 minutes is 59).
    splitTime(timer().duration).forEach((n, i) => (fields[i].input.value = pad(n)));
    render();
  };
  const focusField = (i: number): void => {
    const f = fields[Math.max(0, Math.min(2, i))].input;
    f.focus();
    f.select();
  };
  fields.forEach(({ input, max }, i) => {
    // Clicking a part selects it, so typing replaces it.
    input.addEventListener('focus', () => input.select());
    input.addEventListener('click', () => input.select());
    input.addEventListener('blur', commitFields);
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 2);
      if (input.value.length === 2) {
        commitFields();
        if (i < 2) focusField(i + 1);
        else input.select();
      }
    });
    input.addEventListener('keydown', (e) => {
      const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
      const atEnd = input.selectionStart === input.value.length;
      if (/^\d$/.test(e.key) && input.value.length >= 2 && input.selectionStart === input.selectionEnd) {
        input.value = ''; // typing into a full part starts it over
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = e.key === 'ArrowUp' ? 1 : -1;
        input.value = pad((fieldValue(i) + step + max + 1) % (max + 1));
        commitFields();
        input.select();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitFields();
        startTimer();
      } else if ((e.key === 'ArrowLeft' && atStart) || (e.key === 'Backspace' && input.value === '')) {
        if (i > 0) {
          e.preventDefault();
          focusField(i - 1);
        }
      } else if ((e.key === 'ArrowRight' && atEnd) || e.key === ':') {
        e.preventDefault();
        if (i < 2) focusField(i + 1);
      }
    });
  });
  const part = (i: number, unit: string): HTMLElement =>
    h('label', { class: 'timer-part' }, [fields[i].input, h('span', { class: 'timer-unit', text: unit })]);
  const fieldRow = h('div', { class: 'timer-fields' }, [
    part(0, 'hr'),
    h('span', { class: 'timer-sep', text: ':' }),
    part(1, 'min'),
    h('span', { class: 'timer-sep', text: ':' }),
    part(2, 'sec'),
  ]);
  const face = h('div', { class: 'timer-face' }, [dialRing.el, h('div', { class: 'timer-readout' }, [faceText, caption]), fieldRow]);

  const presets = PRESETS.map((min) =>
    h('button', {
      class: 'timer-preset',
      text: min < 60 ? `${min}m` : `${min / 60}h`,
      attrs: { type: 'button', title: `Count down ${min < 60 ? `${min} minutes` : `${min / 60} hour${min > 60 ? 's' : ''}`}` },
      on: {
        click: () => {
          setCountdownLength(min * 60_000);
          primary.focus({ preventScroll: true });
        },
      },
    }),
  );
  const presetRow = h('div', { class: 'timer-presets' }, presets);

  const primary = h('button', {
    class: 'btn btn-primary timer-primary',
    attrs: { type: 'button' },
    on: { click: () => (isRunning(timer()) ? pauseTimer() : startTimer()) },
  });
  const reset = h('button', {
    class: 'btn timer-reset',
    text: 'Reset',
    attrs: { type: 'button' },
    on: { click: () => resetTimer() },
  });
  const panelEl = h('div', { class: 'popover timer-panel', attrs: { role: 'dialog', 'aria-label': 'Timer' } }, [
    h('div', { class: 'segmented timer-modes', attrs: { role: 'tablist', 'aria-label': 'Timer kind' } }, modeTabs),
    face,
    presetRow,
    h('div', { class: 'timer-actions' }, [primary, reset]),
  ]);

  let panel: HTMLElement | null = null;

  let floating: Floating | null = null;

  function openPanel(): void {
    panel = panelEl;
    floating = openFloating(panelEl, {
      anchor: button,
      // A length being typed counts, however the panel closes.
      beforeClose: () => {
        if (fields.some((f) => f.input === document.activeElement)) commitFields();
      },
      onClose: () => {
        cancelAnimationFrame(frame);
        floating = null;
        panel = null;
      },
      place,
    });
    render();
    place(); // with what render put in it
    primary.focus({ preventScroll: true });
  }

  function closePanel(): void {
    floating?.close();
  }

  /** Below the button, right edges lined up, kept inside the window. */
  function place(): void {
    placeNear(panelEl, button, 'below', 'end');
  }

  // --- Drawing ---
  let lastShown: number | null = null;
  let iconMode: Timer['mode'] | 'ring' | null = null;
  /** The time last drawn: a tick that doesn't change it draws nothing. */
  let drawnText = '';

  /** Every tick (4 a second, to turn over close to the second): drawn when the time shown changes. */
  function onTick(): void {
    if (timerText(timer(), Date.now()) !== drawnText) render();
    else drawRings();
  }

  /** The rings move every tick; the dial's every frame while it's open and running (glide). */
  function drawRings(): void {
    const fractions = dialRings(timer(), Date.now());
    miniRing.set(fractions.slice(0, 1));
    if (panel) dialRing.set(fractions);
    cancelAnimationFrame(frame);
    if (panel && isRunning(timer())) frame = requestAnimationFrame(glide);
  }

  let frame = 0;
  function glide(): void {
    if (!panel) return;
    dialRing.set(dialRings(timer(), Date.now()));
    if (isRunning(timer())) frame = requestAnimationFrame(glide);
  }

  function render(): void {
    const t = timer();
    const now = Date.now();
    const value = shown(t, now);
    const running = isRunning(t);
    const idle = isIdle(t);
    const countdown = t.mode === 'countdown';
    const over = countdown && !idle && value <= 0;

    // A countdown reaching zero while it runs (also after the laptop slept through it).
    if (countdown && running && lastShown !== null && lastShown > 0 && value <= 0) timesUp();
    lastShown = countdown && running ? value : null;

    // Idle: the kind's icon. Started: a small ring of the progress.
    const slot = idle ? t.mode : 'ring';
    if (iconMode !== slot) {
      iconMode = slot;
      iconSlot.replaceChildren(idle ? modeIcon(t.mode) : miniRing.el);
    }
    const text = timerText(t, now);
    drawnText = text;
    time.replaceChildren(...(idle ? [] : clockParts(text)));
    button.classList.toggle('active', !idle);
    button.classList.toggle('paused', !idle && !running);
    button.classList.toggle('over', over);
    const shortcut = formatCombo(bindingFor('toggleTimer'));
    const kind = countdown ? 'Countdown' : 'Stopwatch';
    button.title = idle ? `Timer${shortcut ? ` (${shortcut} starts and pauses)` : ''}` : `${kind}${running ? '' : ' (paused)'}: ${text}`;
    button.setAttribute('aria-label', idle ? 'Timer' : button.title);

    drawRings();
    if (!panel) return;
    modeTabs.forEach((tab, i) => {
      const selected = (i === 1) === countdown;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.disabled = !idle && !selected;
      tab.title = !idle && !selected ? 'Reset the timer to switch' : '';
    });
    const editing = countdown && idle;
    fieldRow.hidden = !editing;
    presetRow.hidden = !editing;
    faceText.parentElement?.toggleAttribute('hidden', editing);
    if (editing) {
      splitTime(t.duration).forEach((n, i) => {
        if (document.activeElement !== fields[i].input) fields[i].input.value = pad(n);
      });
      presets.forEach((p, i) => p.classList.toggle('active', t.duration === PRESETS[i] * 60_000));
    } else {
      faceText.replaceChildren(...clockParts(text));
      faceText.classList.toggle('long', text.replace(/\D/g, '').length > 4);
      caption.textContent = captionFor(t, over);
    }
    face.classList.toggle('over', over);
    face.classList.toggle('paused', !idle && !running);
    face.classList.toggle('idle', idle);
    primary.textContent = running ? 'Pause' : idle ? 'Start' : 'Resume';
    primary.disabled = !running && !canStart(t);
    primary.title = shortcut ? `${primary.textContent} (${shortcut})` : '';
    reset.disabled = idle;
  }

  function timesUp(): void {
    showToast("Time's up", 'info');
    button.classList.remove('ended');
    void button.offsetWidth; // restart the animation
    button.classList.add('ended');
  }

  // Redraw on changes, and every tick while it runs.
  let tick: ReturnType<typeof setInterval> | undefined;
  store.select(
    (s) => s.timer,
    (t) => {
      clearInterval(tick);
      tick = isRunning(t) ? setInterval(onTick, TICK_MS) : undefined;
      render();
    },
  );
  store.select(
    (s) => s.settings.keybindings,
    () => render(),
  );
  render();
  return button;
}
