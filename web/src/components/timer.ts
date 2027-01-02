// The stopwatch and the timer in the top bar: one icon at rest, whichever was used last. Once
// started the time stands beside it. Pressing the icon then pauses or goes on, pressing the
// time opens the panel: a switch between the two, the time, Reset and Start or Pause, and for
// the timer how far it is and its length. A timer that's over says "Time's up" and counts on.
// While the top bar is hidden, a time that was started stands in the status bar.
import { dismissToast, showToast, store } from '../state/appState';
import { focusFront } from '../state/dock';
import { withShortcut } from '../state/keybindings';
import {
  addFiveMinutes,
  type Clock,
  lengthText,
  look,
  parseLength,
  type Reading,
  readClock,
  resetClock,
  setLength,
  setPanelClock,
  startClock,
  timer,
  toggleClock,
} from '../state/timer';
import { arrowKeys, h } from '../util/dom';
import { type Floating, openFloating, placeNear } from '../util/floating';
import { formatClock } from '../util/format';
import { type IconName, icon } from '../util/icons';
import { animate, moves, slidingChoice } from '../util/motion';

const TICK_MS = 250;
const MINUTE = 60_000;

/** The timer's lengths to pick from, in minutes. */
const LENGTHS = [15, 30, 45, 60];

const CLOCKS: { id: Clock; name: string; icon: IconName }[] = [
  { id: 'stopwatch', name: 'Stopwatch', icon: 'stopwatch' },
  { id: 'timer', name: 'Timer', icon: 'hourglass' },
];
const nameOf = (clock: Clock): string => (clock === 'timer' ? 'Timer' : 'Stopwatch');

/** What pressing start or pause does now. */
const verb = (r: Reading): string => (r.running ? 'Pause' : r.started ? 'Resume' : 'Start');

/**
 * The sand in the hourglass, as a path: what's left above, what has gone by below. `part` is
 * how much has gone, 0 to 1.
 */
function sand(part: number): string {
  // Half the glass's width at a height of its upper bulb.
  const half = (y: number): number => (y < 3.3 ? 4 : y < 5.3 ? 4 - (y - 3.3) * 0.45 : Math.max(0, 7.5 - y) * 1.41);
  const heap = (top: number, ends: number[], lower: boolean): string => {
    const rows = [top, ...ends.filter((y) => y > top)].map((y) => [half(lower ? 15 - y : y), y]);
    const point = (x: number, y: number): string => `${x.toFixed(2)} ${y.toFixed(2)}`;
    const right = rows.map(([w, y]) => point(7.5 + w, y));
    const left = rows.reverse().map(([w, y]) => point(7.5 - w, y));
    return `M${[...right, ...left].join('L')}z`;
  };
  const above = part < 1 ? heap(3 + part * 4.5, [3.3, 5.3, 7.5], false) : '';
  return above + (part > 0 ? heap(13.5 - part * 4.5, [9.7, 11.7, 13.5], true) : '');
}

/** The large time, one element for each digit: a new one comes up into its place. */
function setDigits(el: HTMLElement, text: string): void {
  const same = el.childElementCount === text.length;
  if (!same) el.replaceChildren(...[...text].map((c) => h('span', { class: c === ':' ? 'timer-colon' : 'timer-digit', text: c })));
  else
    [...text].forEach((c, i) => {
      const digit = el.children[i];
      if (digit.textContent === c) return;
      digit.textContent = c;
      digit.className = c === ':' ? 'timer-colon' : 'timer-digit';
      animate(digit, { opacity: ['0', '1'], translate: ['0 0.3em', '0 0'] }, 210);
    });
}

/** A time as digits and colons, so the colons can be fainter. */
function clockParts(text: string): Node[] {
  return text.split(/(:)/).map((part) => (part === ':' ? h('span', { class: 'timer-colon', text: ':' }) : document.createTextNode(part)));
}

/** Its place in the status bar. */
export const timerSpot = h('div', { class: 'status-timer' });

/** The icon and the time, in their place in the top bar. `settle` is for when that bar hides or shows. */
export function timerChip(barHidden: () => boolean): { el: HTMLElement; settle(): void } {
  // --- In the bar ---
  const watchIcon = icon('stopwatch');
  const hand = watchIcon.querySelector('.stopwatch-hand');
  const glassIcon = icon('hourglass');
  const sandPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  sandPath.setAttribute('class', 'timer-sand');
  glassIcon.prepend(sandPath);
  const mark = h('span', { class: 'timer-mark' }, [watchIcon, glassIcon]);
  /** In the icon's place while the pointer is on it, or while paused: what a press does. */
  const act = h('span', { class: 'timer-act' });
  const toggle = h(
    'button',
    {
      class: 'timer-toggle',
      attrs: { type: 'button' },
      on: { click: () => (chip.classList.contains('started') ? toggleShown() : flipPanel()) },
    },
    [mark, act],
  );
  const time = h('button', {
    class: 'timer-time',
    attrs: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    on: { click: () => flipPanel() },
  });
  const chip = h('div', { class: 'timer' }, [toggle, time]);
  const home = h('div', { class: 'timer-home' }, [chip]);
  const toggleShown = (): void => toggleClock(timer().shown);

  // --- The panel (built once, opened and closed) ---
  /** The half it shows. */
  let half: Clock = 'stopwatch';
  let floating: Floating | null = null;

  const halves = CLOCKS.map(({ id, name, icon: drawing }) => {
    const other = h('span', { class: 'timer-other' });
    const el = h('button', { class: 'segment', attrs: { type: 'button', role: 'tab' }, on: { click: () => turnTo(id) } }, [
      icon(drawing),
      h('span', { text: name }),
      other,
    ]);
    return { id, el, other };
  });
  const switcher = h('div', { class: 'segmented timer-halves', attrs: { role: 'tablist', 'aria-label': 'Stopwatch or timer' } }, [
    ...halves.map((x) => x.el),
  ]);
  arrowKeys(switcher);
  const slideHalf = slidingChoice();

  const big = h('span', { class: 'timer-big', attrs: { role: 'timer' } });
  const reset = h(
    'button',
    { class: 'icon-btn timer-reset', title: 'Reset', attrs: { type: 'button', 'aria-label': 'Reset' }, on: { click: () => clear() } },
    [icon('reset')],
  );
  const go = h('button', { class: 'btn btn-primary timer-go', attrs: { type: 'button' }, on: { click: () => toggleClock(half) } });

  const bar = h('span', { class: 'timer-bar' });
  const gone = h('span');
  const whole = h('span');
  const progress = h('div', { class: 'timer-progress' }, [
    h('div', {}, [h('div', { class: 'timer-line' }, [bar]), h('div', { class: 'timer-ends' }, [gone, whole])]),
  ]);
  const picks = LENGTHS.map((min) => ({
    ms: min * MINUTE,
    el: h('button', {
      class: 'segment',
      text: String(min),
      attrs: { type: 'button', 'aria-label': `${min} minutes` },
      on: { click: () => setLength(min * MINUTE) },
    }),
  }));
  const field = h('input', {
    attrs: {
      type: 'text',
      placeholder: '–',
      maxlength: '8',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Another length, in minutes',
    },
  });
  const unit = h('span', { text: 'min' });
  const own = h('label', { class: 'timer-own' }, [field, unit]);
  const length = h('div', { class: 'timer-length' }, [
    h('span', { text: 'Length' }),
    h('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': 'Length' } }, [...picks.map((p) => p.el)]),
    own,
  ]);
  const timerOnly = h('div', {}, [progress, length]);

  const panel = h('div', { class: 'popover timer-panel', attrs: { role: 'dialog', 'aria-label': 'Stopwatch and timer', tabindex: '-1' } }, [
    switcher,
    h('div', { class: 'timer-main' }, [big, h('span', { class: 'spacer' }), reset, go]),
    timerOnly,
  ]);
  const focusPanel = (): void => panel.focus({ preventScroll: true });

  function flipPanel(): void {
    if (floating) {
      floating.close();
      return;
    }
    half = timer().shown;
    setPanelClock(half);
    floating = openFloating(panel, {
      within: chip,
      beforeClose: () => void takeLength(), // one being typed counts, however the panel closes
      onClose: (reason) => {
        floating = null;
        setPanelClock(null);
        render();
        // What opened it may be gone by now: the time goes with a reset.
        if (reason === 'escape' || document.activeElement === document.body)
          (chip.classList.contains('started') ? time : toggle).focus({ preventScroll: true });
        if (document.activeElement === document.body) focusFront(); // it went into the hidden bar
      },
      place,
    });
    render();
    place(); // with what render put in it
    focusPanel();
  }
  const place = (): void => placeNear(panel, chip, chip.parentElement === timerSpot ? 'above' : 'below', 'end');

  /** Puts the chip where it can be seen; not from under its panel. */
  function settle(): void {
    if (floating) return;
    const spot = barHidden() && chip.classList.contains('started') ? timerSpot : home;
    if (chip.parentElement !== spot) spot.append(chip);
  }

  /** Shows the other half. Only a look: what runs goes on. */
  function turnTo(clock: Clock): void {
    if (clock === half) return;
    takeLength();
    if (timerOnly.contains(document.activeElement)) focusPanel(); // it's about to go
    half = clock;
    setPanelClock(half);
    const was = panel.offsetHeight;
    look(clock);
    render();
    animate(panel, { height: [`${was}px`, `${panel.offsetHeight}px`], overflow: ['hidden', 'hidden'] }, 150);
    animate(big, { opacity: ['0', '1'], translate: ['0 3px', '0 0'] }, 150);
    animate(timerOnly, { opacity: ['0', '1'], translate: ['0 -3px', '0 0'] }, 150);
  }

  function clear(): void {
    resetClock(half);
    focusPanel(); // Reset is off now, and would take the keys with it
  }

  // --- A length of your own ---
  /** What's in the field was typed, and isn't the length yet. */
  let typed = false;

  /** Takes the length typed, if there is one. False: what's typed isn't a length. */
  function takeLength(): boolean {
    if (!typed) return true;
    typed = false;
    const ms = parseLength(field.value);
    const empty = field.value.trim() === '';
    if (ms) setLength(ms);
    render();
    return !!ms || empty;
  }

  function typing(): void {
    typed = true;
    field.value = field.value.replace(/[^\d:hms ]/gi, '');
    renderLength();
  }

  field.addEventListener('input', typing);
  field.addEventListener('focus', () => field.select());
  field.addEventListener('blur', () => void takeLength());
  field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation(); // the panel's Enter would pause it again
    if (takeLength()) startClock('timer');
    focusPanel();
  });

  /** Enter or Space starts and pauses, Left and Right turn to the other half, a digit is a length. */
  panel.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.target === field) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      turnTo(e.key === 'ArrowLeft' ? 'stopwatch' : 'timer');
    } else if (e.target === panel && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      if (!e.repeat) toggleClock(half);
    } else if (/^\d$/.test(e.key)) {
      e.preventDefault();
      turnTo('timer');
      field.focus({ preventScroll: true });
      field.value = e.key;
      typing();
    }
  });
  // After a press with the mouse the keys are the panel's again, not the button's.
  panel.addEventListener('click', (e) => {
    if (e.detail > 0 && e.target instanceof Element && e.target.closest('button')) focusPanel();
  });

  // --- Drawing ---
  /** The times last drawn: a tick that changes none draws nothing. */
  let drawn = '';
  const times = (): string => `${readClock(timer(), 'stopwatch').text} ${readClock(timer(), 'timer').text}`;

  function setIcon(slot: HTMLElement, name: IconName): void {
    if (slot.dataset.icon === name) return;
    slot.dataset.icon = name;
    slot.replaceChildren(icon(name));
  }

  function setState(el: HTMLElement, r: Reading): void {
    el.classList.toggle('started', r.started);
    el.classList.toggle('paused', r.started && !r.running);
    el.classList.toggle('low', r.low);
    el.classList.toggle('over', r.over);
  }

  /** What the bar showed last: which of the two, and whether it was started. */
  let inBar = '';

  function render(): void {
    const before = inBar && moves() ? toggle.getBoundingClientRect().x : 0;
    draw();
    const now = `${timer().shown} ${readClock(timer(), timer().shown).started}`;
    if (before > 0 && now !== inBar) show(inBar, before);
    inBar = now;
  }

  /** The icon slides to its place, and the time that came fades in; the one that was started shows it. */
  function show(was: string, before: number): void {
    const by = before - toggle.getBoundingClientRect().x;
    if (by !== 0) animate(toggle, { translate: [`${by}px`, '0'] }, 180);
    if (was.endsWith('true') || time.hidden) return;
    animate(time, { opacity: ['0', '1'] }, 210);
    if (timer().shown === 'timer') animate(glassIcon, { rotate: ['-180deg', '0deg'] }, 220);
    else animate(watchIcon, { translate: ['0 0', '0 1px', '0 0'] }, 180);
  }

  function draw(): void {
    drawn = times();
    const { shown } = timer();
    const r = readClock(timer(), shown);
    const word = verb(r);
    setState(chip, r);
    chip.classList.toggle('open', floating !== null);
    watchIcon.toggleAttribute('hidden', shown === 'timer');
    glassIcon.toggleAttribute('hidden', shown !== 'timer');
    hand?.setAttribute('transform', `rotate(${Math.floor((r.counted % MINUTE) / 1000) * 6} 7.5 8.5)`);
    sandPath.setAttribute('d', r.started ? sand(r.part) : '');
    setIcon(act, r.running ? 'pause' : 'play');
    time.hidden = !r.started;
    time.replaceChildren(...clockParts(r.text));
    time.setAttribute('aria-label', `${nameOf(shown)}: ${r.text}`);
    time.setAttribute('aria-expanded', String(floating !== null));
    toggle.title = withShortcut(r.started ? word : 'Stopwatch and timer', 'toggleTimer');
    toggle.setAttribute('aria-label', r.started ? `${word} the ${shown}` : 'Stopwatch and timer');
    // At rest it's the one that opens the panel.
    if (r.started) for (const name of ['aria-haspopup', 'aria-expanded']) toggle.removeAttribute(name);
    else {
      toggle.setAttribute('aria-haspopup', 'dialog');
      toggle.setAttribute('aria-expanded', String(floating !== null));
    }
    if (floating) renderPanel();
    else settle();
  }

  function renderPanel(): void {
    slideHalf(halves.find((x) => x.id === half)?.el);
    for (const { id, el, other } of halves) {
      el.classList.toggle('active', id === half);
      el.setAttribute('aria-selected', String(id === half));
      const r = readClock(timer(), id);
      other.textContent = id !== half && r.started ? r.text : '';
    }
    const r = readClock(timer(), half);
    setState(panel, r);
    setDigits(big, r.text);
    reset.disabled = !r.started;
    setIcon(go, r.running ? 'pause' : 'play');
    go.title = withShortcut(verb(r), 'toggleTimer');
    go.setAttribute('aria-label', verb(r));
    timerOnly.hidden = half !== 'timer';
    bar.style.transform = `scaleX(${r.part.toFixed(4)})`;
    gone.textContent = formatClock(r.counted);
    whole.textContent = formatClock(timer().length);
    renderLength();
  }

  function renderLength(): void {
    const ms = timer().length;
    const picked = picks.some((p) => p.ms === ms);
    for (const p of picks) {
      p.el.classList.toggle('active', p.ms === ms);
      p.el.setAttribute('aria-pressed', String(p.ms === ms));
    }
    if (!typed) field.value = picked ? '' : lengthText(ms);
    own.classList.toggle('active', !picked && !typed);
    unit.hidden = /[:hs]/i.test(field.value);
  }

  // --- Time's up ---
  /** Whether the timer was over at the last look. */
  let wasOver = true;
  let note: number | null = null;

  /** Every tick (4 a second, to turn over close to the second). */
  function onTick(): void {
    if (times() !== drawn) render();
    const { over } = readClock(timer(), 'timer');
    if (over && !wasOver) timesUp();
    wasOver = over;
  }

  function timesUp(): void {
    note = showToast("Time's up", 'info', { label: '+5 min', run: addFiveMinutes, brief: true });
    chip.classList.remove('ended');
    void chip.offsetWidth; // starts the animation again
    chip.classList.add('ended');
  }

  // Drawn again on changes, and every tick while one runs.
  let tick: ReturnType<typeof setInterval> | undefined;
  store.select(
    (s) => s.timer,
    (t) => {
      clearInterval(tick);
      tick = t.startedAt > 0 ? setInterval(onTick, TICK_MS) : undefined;
      // Over by a change (a shorter length, a reload) isn't news; no longer over, the note is old.
      wasOver = readClock(t, 'timer').over;
      if (!wasOver && note !== null) {
        dismissToast(note);
        note = null;
      }
      render();
    },
  );
  store.select((s) => s.settings.keybindings, render);
  return {
    el: home,
    settle: () => {
      floating?.close();
      settle();
    },
  };
}
