// Shared minimap for engines without a built-in one (CodeMirror, Ace): a canvas
// overview of the document drawn as character blocks, with a viewport slider. Click to jump,
// drag the slider to scroll, wheel to scroll. Drawing is batched per animation frame, and
// re-reading the text after edits waits for a short typing pause, so it costs nothing per
// keystroke. Detached (Monaco has its own; or turned off), it reads nothing.
import type { EditorEngine } from '../engines/engine';
import { h } from '../util/dom';

export const MINIMAP_WIDTH = 90;
const LINE_HEIGHT = 2; // css px per document line
const CHAR_WIDTH = 1; // css px per character
const MAX_COLUMNS = MINIMAP_WIDTH - 6;
const TEXT_REFRESH_DELAY_MS = 120;

export interface Minimap {
  readonly element: HTMLElement;
  /** Attaches to an engine (null detaches). */
  setEngine(engine: EditorEngine | null): void;
  /** The shown document's text changed (or another document is shown). */
  textChanged(immediate?: boolean): void;
  setTabSize(size: number): void;
  /** Re-reads theme colors. */
  themeChanged(): void;
}

/** `getText` returns the shown document's text, or null when nothing is shown. */
export function createMinimap(getText: () => string | null): Minimap {
  const canvas = h('canvas', { class: 'milli-minimap-canvas' });
  const element = h('div', { class: 'milli-minimap', attrs: { 'aria-hidden': 'true' } }, [canvas]);
  const ctx = canvas.getContext('2d');

  let engine: EditorEngine | null = null;
  let unsubscribeScroll: (() => void) | null = null;
  let lines: string[] = [];
  let tabSize = 4;
  let textColor = '#888';
  let sliderColor = 'rgba(128,128,128,0.16)';
  let sliderHoverColor = 'rgba(128,128,128,0.26)';
  let hovering = false;
  let frame = 0;
  let textTimer: ReturnType<typeof setTimeout> | undefined;

  function readColors(): void {
    const style = getComputedStyle(element);
    textColor = (style.getPropertyValue('--editor-fg') || style.getPropertyValue('--text')).trim() || textColor;
    const bg = style.backgroundColor.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
    const dark = (bg[0] * 299 + bg[1] * 587 + bg[2] * 114) / 1000 < 128;
    sliderColor = dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)';
    sliderHoverColor = dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)';
  }

  function refreshText(): void {
    // Detached (minimap off, or an engine with its own): don't copy and split the document.
    const text = engine ? getText() : null;
    lines = text === null ? [] : text.split('\n');
    schedule();
  }

  function schedule(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  /** Geometry shared by drawing and mouse handling. */
  function geometry(): { contentPx: number; offset: number; sliderTop: number; sliderHeight: number; canvasHeight: number } | null {
    const m = engine?.scrollMetrics();
    if (!m || m.height <= 0) return null;
    const canvasHeight = element.clientHeight;
    const contentPx = lines.length * LINE_HEIGHT;
    let offset = 0;
    if (contentPx > canvasHeight) {
      const scrollable = Math.max(1, m.height - m.viewport);
      offset = Math.min(1, Math.max(0, m.top / scrollable)) * (contentPx - canvasHeight);
    }
    const sliderHeight = Math.max(8, (m.viewport / m.height) * contentPx);
    const sliderTop = (m.top / m.height) * contentPx - offset;
    return { contentPx, offset, sliderTop, sliderHeight, canvasHeight };
  }

  function draw(): void {
    if (!ctx) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const g = geometry();
    if (!g) return;

    // Document lines as blocks (runs of non-space characters), only those in view.
    ctx.fillStyle = textColor;
    ctx.globalAlpha = 0.42;
    const first = Math.floor(g.offset / LINE_HEIGHT);
    const last = Math.min(lines.length, first + Math.ceil(height / LINE_HEIGHT) + 1);
    const blockHeight = Math.max(1, LINE_HEIGHT * 0.65);
    for (let i = first; i < last; i++) {
      const line = lines[i] ?? '';
      const y = i * LINE_HEIGHT - g.offset;
      let col = 0;
      let runStart = -1;
      for (let c = 0; c < line.length && col < MAX_COLUMNS; c++) {
        const ch = line.charCodeAt(c);
        const isSpace = ch === 32 || ch === 9 || ch === 13;
        if (isSpace && runStart >= 0) {
          ctx.fillRect(3 + runStart * CHAR_WIDTH, y, (col - runStart) * CHAR_WIDTH, blockHeight);
          runStart = -1;
        } else if (!isSpace && runStart < 0) {
          runStart = col;
        }
        col += ch === 9 ? tabSize - (col % tabSize) : 1;
      }
      if (runStart >= 0) ctx.fillRect(3 + runStart * CHAR_WIDTH, y, (Math.min(col, MAX_COLUMNS) - runStart) * CHAR_WIDTH, blockHeight);
    }

    // Viewport slider.
    ctx.globalAlpha = 1;
    ctx.fillStyle = hovering ? sliderHoverColor : sliderColor;
    ctx.fillRect(0, g.sliderTop, width, g.sliderHeight);
  }

  // --- Mouse: click to jump, drag the slider, wheel to scroll ---
  canvas.addEventListener('mousedown', (e) => {
    const m = engine?.scrollMetrics();
    const g = geometry();
    if (!engine || !m || !g || e.button !== 0) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const y = e.clientY - rect.top;
    let grab = y - g.sliderTop;
    if (grab < 0 || grab > g.sliderHeight) {
      // Jump so the clicked line is centered, then keep dragging from the slider's middle.
      const lineY = (y + g.offset) / g.contentPx;
      engine.scrollTo(Math.max(0, lineY * m.height - m.viewport / 2));
      grab = g.sliderHeight / 2;
    }
    const startOffset = g.offset;
    const fits = g.contentPx <= g.canvasHeight;
    const onMove = (ev: MouseEvent): void => {
      const metrics = engine?.scrollMetrics();
      if (!engine || !metrics) return;
      const sliderTop = ev.clientY - rect.top - grab;
      if (fits) {
        engine.scrollTo(Math.max(0, ((sliderTop + startOffset) / g.contentPx) * metrics.height));
      } else {
        const track = Math.max(1, g.canvasHeight - g.sliderHeight);
        const ratio = Math.min(1, Math.max(0, sliderTop / track));
        engine.scrollTo(ratio * (metrics.height - metrics.viewport));
      }
    };
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      const m = engine?.scrollMetrics();
      if (!engine || !m || e.ctrlKey) return;
      e.preventDefault();
      engine.scrollTo(Math.max(0, m.top + e.deltaY));
    },
    { passive: false },
  );
  element.addEventListener('mouseenter', () => {
    hovering = true;
    schedule();
  });
  element.addEventListener('mouseleave', () => {
    hovering = false;
    schedule();
  });
  new ResizeObserver(schedule).observe(element);

  return {
    element,
    setEngine(next) {
      readColors();
      // The same engine again (it's set on every editor-settings change): the text is current.
      if (next === engine) {
        schedule();
        return;
      }
      unsubscribeScroll?.();
      unsubscribeScroll = null;
      engine = next;
      if (engine) unsubscribeScroll = engine.onScroll(schedule);
      refreshText();
    },
    textChanged(immediate = false) {
      // Not in use (off, or the engine draws its own): nothing to redraw while typing.
      // Turning it on reads the text afresh (setEngine).
      if (!engine) return;
      clearTimeout(textTimer);
      if (immediate) refreshText();
      else textTimer = setTimeout(refreshText, TEXT_REFRESH_DELAY_MS);
    },
    setTabSize(size) {
      tabSize = size;
      schedule();
    },
    themeChanged() {
      readColors();
      schedule();
    },
  };
}
