// The timer in the top bar: a stopwatch or hourglass icon that shows the time once started.
// Clicking it opens a small panel: stopwatch or countdown, Start/Pause and Reset. A reset
// countdown shows its length as hh:mm:ss, each part editable. When a countdown ends it says
// "Time's up" and keeps counting how far over, in red.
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
import { icon } from '../util/icons';

const TICK_MS = 250;
const modeIcon = (mode: Timer['mode']): SVGElement => icon(mode === 'countdown' ? 'hourglass' : 'stopwatch', 14);

export function timerButton(): HTMLElement {
  const iconSlot = h('span', { class: 'timer-icon' });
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
        class: 'timer-mode',
        attrs: { type: 'button', role: 'tab' },
        on: { click: () => setTimerMode(mode) },
      },
      [modeIcon(mode), h('span', { text: mode === 'stopwatch' ? 'Stopwatch' : 'Countdown' })],
    ),
  );
  const faceText = h('span', { class: 'timer-face-text' });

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
  const fieldRow = h('div', { class: 'timer-fields' }, [
    fields[0].input,
    h('span', { class: 'timer-colon', text: ':' }),
    fields[1].input,
    h('span', { class: 'timer-colon', text: ':' }),
    fields[2].input,
  ]);
  const face = h('div', { class: 'timer-face' }, [faceText, fieldRow]);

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
  const panelEl = h('div', { class: 'timer-panel', attrs: { role: 'dialog', 'aria-label': 'Timer' } }, [
    h('div', { class: 'timer-modes', attrs: { role: 'tablist', 'aria-label': 'Timer kind' } }, modeTabs),
    face,
    h('div', { class: 'timer-actions' }, [primary, reset]),
  ]);

  let panel: HTMLElement | null = null;

  function openPanel(): void {
    panel = panelEl;
    document.body.append(panelEl);
    button.setAttribute('aria-expanded', 'true');
    render();
    place();
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', place);
    primary.focus({ preventScroll: true });
  }

  function closePanel(focusButton = false): void {
    if (!panel) return;
    if (fields.some((f) => f.input === document.activeElement)) commitFields();
    panel.remove();
    panel = null;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    if (focusButton) button.focus();
  }

  function onOutside(e: MouseEvent): void {
    const target = e.target as Node;
    if (!panelEl.contains(target) && !button.contains(target)) closePanel();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePanel(true);
    }
  }

  /** Below the button, right edges lined up, kept inside the window. */
  function place(): void {
    const a = button.getBoundingClientRect();
    const width = panelEl.offsetWidth;
    const left = Math.max(8, Math.min(a.right - width, window.innerWidth - width - 8));
    panelEl.style.left = `${left}px`;
    panelEl.style.top = `${a.bottom + 6}px`;
  }

  // --- Drawing ---
  let lastShown: number | null = null;
  let iconMode: Timer['mode'] | null = null;
  /** The time last drawn: a tick that doesn't change it draws nothing. */
  let drawnText = '';

  /** Every tick (4 a second, to turn over close to the second): drawn when the time shown changes. */
  function onTick(): void {
    if (timerText(timer(), Date.now()) !== drawnText) render();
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

    if (iconMode !== t.mode) {
      iconMode = t.mode;
      iconSlot.replaceChildren(modeIcon(t.mode));
    }
    const text = timerText(t, now);
    drawnText = text;
    time.textContent = idle ? '' : text;
    button.classList.toggle('active', !idle);
    button.classList.toggle('paused', !idle && !running);
    button.classList.toggle('over', over);
    const shortcut = formatCombo(bindingFor('toggleTimer'));
    const kind = countdown ? 'Countdown' : 'Stopwatch';
    button.title = idle ? `Timer${shortcut ? ` (${shortcut} starts and pauses)` : ''}` : `${kind}${running ? '' : ' (paused)'}: ${text}`;
    button.setAttribute('aria-label', idle ? 'Timer' : button.title);

    if (!panel) return;
    modeTabs.forEach((tab, i) => {
      const selected = (i === 1) === countdown;
      tab.classList.toggle('selected', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.disabled = !idle && !selected;
      tab.title = !idle && !selected ? 'Reset the timer to switch' : '';
    });
    const editing = countdown && idle;
    fieldRow.hidden = !editing;
    faceText.hidden = editing;
    if (editing) {
      splitTime(t.duration).forEach((n, i) => {
        if (document.activeElement !== fields[i].input) fields[i].input.value = pad(n);
      });
    } else {
      faceText.textContent = text;
    }
    face.classList.toggle('over', over);
    face.classList.toggle('paused', !idle && !running);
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
