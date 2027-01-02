// One terminal pane: xterm.js connected to a terminal on the server over a WebSocket.
// Loaded on demand (with xterm.js) the first time a terminal opens.
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { type ILink, type ITheme, Terminal } from '@xterm/xterm';
import { terminalSocketURL } from '../api/client';
import { TERMINAL_TAKEN, type TerminalMessage, type TerminalRequest } from '../api/types';

export interface ViewOptions {
  fontFamily: string;
  fontSize: number;
  theme: ITheme;
  cursorStyle: 'block' | 'bar' | 'underline';
  cursorBlink: boolean;
  scrollback: number;
  copyOnSelect: boolean;
}

export interface ViewEvents {
  /** What runs in it and its folder changed. */
  onInfo(title: string, cwd: string): void;
  /** The shell ended (or the terminal is gone). */
  onExit(code: number | null): void;
  /** A file path (as printed) was clicked: open it at line/column if it's a file. */
  onOpenPath(path: string, line: number, column: number): void;
}

export interface TerminalView {
  readonly element: HTMLElement;
  focus(): void;
  /** Fits to the element's size (call when it was resized or shown). */
  fit(): void;
  setOptions(o: ViewOptions): void;
  /** Search the output: next (or previous) match of text; false when there's none. */
  find(text: string, previous?: boolean): boolean;
  clearFind(): void;
  /** Its connection died without the browser noticing: a new one takes its place. */
  reconnect(): void;
  dispose(): void;
}

/** Acks are sent once this much output was shown, or soon after the last output. */
const ACK_BYTES = 128 << 10;
const ACK_DELAY_MS = 30;
/**
 * A hidden tab's timers run about once a second or less, and xterm.js draws in timers: with
 * more than this still to draw, new output is skipped until the tab is seen again, so the
 * program doesn't wait for it. More than the recent output Milli sends (1 MB), less than what
 * it lets a page be behind by (2 MB).
 */
const HIDDEN_BEHIND_BYTES = 1536 << 10;
/** A large paste goes in pieces this big: Milli takes at most 1 MB in one message. */
const INPUT_BYTES = 64 << 10;

/**
 * A path printed by a compiler, grep or ls: main.cpp:12:5, ./src/a.py, src/x.h:3, …
 * Group 1 is the path, 2 the line, 3 the column.
 */
const PATH_PATTERN =
  /(?:^|[\s'"([])((?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*\.(?:cpp|cxx|cc|c|hpp|hxx|hh|h|pyi|py|mjs|cjs|js|ts|java|kt|go|rs|rb|sh|txt|md|json|toml|yaml|yml|in|out)(?![\w.+-]))(?::(\d+))?(?::(\d+))?/g;

export function createTerminalView(sessionId: string, options: ViewOptions, events: ViewEvents): TerminalView {
  const element = document.createElement('div');
  element.className = 'term-view';

  const term = new Terminal({
    allowProposedApi: true, // unicode11
    fontFamily: options.fontFamily,
    fontSize: options.fontSize,
    theme: options.theme,
    cursorStyle: options.cursorStyle,
    cursorBlink: options.cursorBlink,
    scrollback: options.scrollback,
    macOptionIsMeta: true,
    drawBoldTextInBrightColors: false,
    minimumContrastRatio: 1,
  });
  let copyOnSelect = options.copyOnSelect;
  const fitAddon = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(search);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(
    new WebLinksAddon((e, uri) => {
      e.preventDefault();
      window.open(uri, '_blank', 'noopener,noreferrer');
    }),
  );
  term.open(element);
  // The GPU renderer is much faster; the DOM one remains if WebGL isn't available.
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch {
    // DOM renderer
  }

  // File paths in the output open in the editor.
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
      const links: ILink[] = [];
      for (const m of line.matchAll(PATH_PATTERN)) {
        const text = m[0].slice(m[0].indexOf(m[1]));
        const start = (m.index ?? 0) + m[0].length - text.length;
        links.push({
          text,
          range: { start: { x: start + 1, y }, end: { x: start + text.length, y } },
          decorations: { pointerCursor: true, underline: true },
          activate: (e) => {
            e.preventDefault();
            events.onOpenPath(m[1], Number(m[2] ?? 0), Number(m[3] ?? 0));
          },
        });
      }
      callback(links);
    },
  });

  // Copy and paste with Ctrl+Shift+C / V (Ctrl+C stays ^C for the shell).
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return true;
    if (e.code === 'KeyC') {
      const text = term.getSelection();
      if (text) void navigator.clipboard?.writeText(text).catch(() => {});
      e.preventDefault();
      return false;
    }
    if (e.code === 'KeyV') {
      e.preventDefault();
      void navigator.clipboard
        ?.readText()
        .then((text) => term.paste(text))
        .catch(() => {});
      return false;
    }
    return true;
  });
  term.onSelectionChange(() => {
    if (!copyOnSelect) return;
    const text = term.getSelection();
    if (text) void navigator.clipboard?.writeText(text).catch(() => {});
  });

  // ---- connection
  const encoder = new TextEncoder();
  let ws: WebSocket | null = null;
  let disposed = false;
  let unacked = 0;
  let ackTimer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let ended = false;
  // Output some page was already sent comes again (a reload): the questions programs asked in
  // it (where is the cursor, which colours) were answered then. The shell would take a second
  // answer for typing, so nothing is sent until that output, the next to come, is through.
  let repeat: 'no' | 'next' | 'writing' = 'no';
  let undrawn = 0; // bytes xterm.js has yet to draw
  let skipping = false; // see HIDDEN_BEHIND_BYTES

  const send = (data: string | Uint8Array<ArrayBuffer>): void => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(data);
  };
  const sendInput = (data: Uint8Array<ArrayBuffer>): void => {
    for (let i = 0; i < data.length; i += INPUT_BYTES) send(data.subarray(i, i + INPUT_BYTES));
  };
  const ask = (request: TerminalRequest): void => send(JSON.stringify(request));
  const flushAck = (): void => {
    clearTimeout(ackTimer);
    ackTimer = undefined;
    if (unacked > 0) ask({ type: 'ack', bytes: unacked });
    unacked = 0;
  };
  const sendSize = (): void => ask({ type: 'resize', cols: term.cols, rows: term.rows });

  function connect(): void {
    if (disposed || ended) return;
    const socket = new WebSocket(terminalSocketURL(sessionId));
    socket.binaryType = 'arraybuffer';
    ws = socket;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      retries = 0;
      unacked = 0;
      repeat = 'no';
      skipping = false;
      // What it shows is replayed from the server: start clean, after what it has yet to draw
      // (a page that was far behind has more).
      term.write('', () => term.reset());
      sendSize();
    };
    socket.onmessage = (e) => {
      if (typeof e.data === 'string') {
        let msg: TerminalMessage;
        try {
          msg = JSON.parse(e.data);
        } catch {
          return;
        }
        if (msg.type === 'info') {
          if (msg.again) repeat = 'next';
          events.onInfo(msg.title ?? '', msg.cwd ?? '');
        } else if (msg.type === 'exit') {
          ended = true;
          events.onExit(msg.code ?? 0);
        }
        return;
      }
      const data = new Uint8Array(e.data as ArrayBuffer);
      if (document.hidden && undrawn > HIDDEN_BEHIND_BYTES) skipping = true;
      if (skipping) {
        unacked += data.length;
        if (unacked >= ACK_BYTES) flushAck();
        return;
      }
      undrawn += data.length;
      const repeated = repeat === 'next';
      if (repeated) repeat = 'writing';
      term.write(data, () => {
        undrawn -= data.length;
        if (ws !== socket) return; // from a connection before this one
        if (repeated) repeat = 'no';
        unacked += data.length;
        if (unacked >= ACK_BYTES) flushAck();
        else ackTimer ??= setTimeout(flushAck, ACK_DELAY_MS);
      });
    };
    socket.onclose = (e) => {
      if (ws === socket) ws = null;
      if (disposed || ended || e.code === TERMINAL_TAKEN) return;
      // Not even opened: the terminal is gone (milli restarted) or not allowed.
      if (!opened && retries >= 2) {
        ended = true;
        events.onExit(null);
        return;
      }
      retries++;
      setTimeout(connect, Math.min(4000, 300 * 2 ** retries));
    };
  }

  function reconnect(): void {
    if (!ws) return; // noticed after all: trying again already
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    connect();
  }

  // Seen again after output was skipped: the recent output comes once more.
  const seenAgain = (): void => {
    if (!document.hidden && skipping) reconnect();
  };
  document.addEventListener('visibilitychange', seenAgain);

  term.onData((d) => {
    if (repeat === 'no') sendInput(encoder.encode(d));
  });
  term.onBinary((d) => sendInput(Uint8Array.from(d, (c) => c.charCodeAt(0))));
  term.onResize(() => sendSize());
  connect();

  let fitFrame = 0;
  return {
    element,
    focus: () => term.focus(),
    fit() {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(() => {
        if (disposed || element.clientWidth === 0 || element.clientHeight === 0) return;
        try {
          fitAddon.fit();
        } catch {
          // not rendered yet
        }
      });
    },
    setOptions(o) {
      // Only what changed: xterm redraws its glyphs for any new theme object or font.
      const opts = term.options;
      const resize = opts.fontFamily !== o.fontFamily || opts.fontSize !== o.fontSize;
      if (opts.fontFamily !== o.fontFamily) opts.fontFamily = o.fontFamily;
      if (opts.fontSize !== o.fontSize) opts.fontSize = o.fontSize;
      if (JSON.stringify(opts.theme) !== JSON.stringify(o.theme)) opts.theme = o.theme;
      if (opts.cursorStyle !== o.cursorStyle) opts.cursorStyle = o.cursorStyle;
      if (opts.cursorBlink !== o.cursorBlink) opts.cursorBlink = o.cursorBlink;
      if (opts.scrollback !== o.scrollback) opts.scrollback = o.scrollback;
      copyOnSelect = o.copyOnSelect;
      if (resize) this.fit();
    },
    find(text, previous) {
      const opts = {
        decorations: {
          matchOverviewRuler: '#888',
          activeMatchColorOverviewRuler: '#fff',
          matchBackground: '#7a5d00',
          activeMatchBackground: '#c08000',
        },
      };
      return previous ? search.findPrevious(text, opts) : search.findNext(text, opts);
    },
    clearFind() {
      search.clearDecorations();
      term.clearSelection();
    },
    reconnect,
    dispose() {
      disposed = true;
      document.removeEventListener('visibilitychange', seenAgain);
      flushAck();
      cancelAnimationFrame(fitFrame);
      ws?.close(1000);
      term.dispose();
      element.remove();
    },
  };
}
