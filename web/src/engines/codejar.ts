// Lightweight engine: CodeJar (a contenteditable code editor) + Prism highlighting.
// Each document has its own element, so undo history and scroll are kept per document.
import './prismSetup';
import Prism from 'prismjs';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-python';
import { CodeJar, type Position } from 'codejar';
import type { EditorSettings } from '../api/types';
import { isMac } from '../util/dom';
import type { EditorEngine, EditorSession, EngineFactory } from './engine';
import './codejar.css';

/** Above this size highlighting is skipped so typing stays responsive. */
const MAX_HIGHLIGHT_CHARS = 200_000;

function grammarFor(languageId: string): { grammar: Prism.Grammar; name: string } | null {
  const name = languageId === 'c' || languageId === 'cpp' || languageId === 'python' ? languageId : '';
  const grammar = name ? Prism.languages[name] : undefined;
  return grammar ? { grammar, name } : null;
}

function isMod(e: KeyboardEvent): boolean {
  return isMac() ? e.metaKey : e.ctrlKey;
}

export const createCodeJarEngine: EngineFactory = ({ host, settings: initial, commands }) => {
  let settings = initial;
  const root = document.createElement('div');
  root.className = 'cj-root';
  host.append(root);
  let shown: CodeJarSession | null = null;
  const sessions = new Set<CodeJarSession>();

  function applyTheme(s: EditorSettings): void {
    root.dataset.theme = s.theme;
    root.dataset.contrast = s.colorTheme === 'high-contrast' ? 'high' : 'normal';
    root.style.fontSize = `${s.fontSize}px`;
    root.style.tabSize = String(s.tabSize);
    root.classList.toggle('cj-wrap', s.wordWrap);
  }
  applyTheme(settings);

  class CodeJarSession implements EditorSession {
    readonly scroller = document.createElement('div');
    private readonly gutter = document.createElement('div');
    private readonly code = document.createElement('div');
    private readonly jar: ReturnType<typeof CodeJar>;
    private languageId: string;
    private lineCount = 0;
    private caret: Position | null = null;

    constructor(content: string, languageId: string, onChange: () => void) {
      this.languageId = languageId;
      this.scroller.className = 'cj-scroller';
      this.scroller.hidden = true;
      this.gutter.className = 'cj-gutter';
      this.gutter.setAttribute('aria-hidden', 'true');
      this.code.className = 'cj-code';
      this.code.spellcheck = false;
      const row = document.createElement('div');
      row.className = 'cj-row';
      row.append(this.gutter, this.code);
      this.scroller.append(row);
      root.append(this.scroller);

      // Editor shortcuts run before CodeJar's own keydown handling (capture phase).
      this.code.addEventListener(
        'keydown',
        (e) => {
          if (!isMod(e)) return;
          if (e.key === 's' || e.key === 'S') {
            e.preventDefault();
            e.stopImmediatePropagation();
            commands.save();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopImmediatePropagation();
            commands.run();
          }
        },
        { capture: true },
      );
      this.code.addEventListener('focusout', () => {
        try {
          this.caret = this.jar.save();
        } catch {
          this.caret = null;
        }
      });

      this.jar = CodeJar(this.code, (el) => this.highlight(el), {
        tab: ' '.repeat(settings.tabSize),
        addClosing: false,
        spellcheck: false,
      });
      this.jar.updateCode(content, false);
      this.updateGutter(content);
      this.jar.onUpdate((code) => {
        this.updateGutter(code);
        onChange();
      });
    }

    private highlight(el: HTMLElement): void {
      const text = el.textContent ?? '';
      const lang = grammarFor(this.languageId);
      if (!lang || text.length > MAX_HIGHLIGHT_CHARS) {
        if (el.childElementCount > 0) el.textContent = text; // drop stale token spans
        return;
      }
      el.innerHTML = Prism.highlight(text, lang.grammar, lang.name);
    }

    private updateGutter(code: string): void {
      let lines = 1;
      for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) lines++;
      // CodeJar keeps a trailing newline; don't number the empty line after it.
      if (code.endsWith('\n') && lines > 1) lines--;
      if (lines === this.lineCount) return;
      this.lineCount = lines;
      let text = '';
      for (let i = 1; i <= lines; i++) text += `${i}\n`;
      this.gutter.textContent = text;
    }

    getValue(): string {
      return this.jar.toString();
    }

    replaceAll(text: string): void {
      const scrollTop = this.scroller.scrollTop;
      this.jar.recordHistory();
      this.jar.updateCode(text, false);
      this.jar.recordHistory();
      this.updateGutter(text);
      this.scroller.scrollTop = scrollTop;
      if (this.caret) this.caret = { start: Math.min(this.caret.start, text.length), end: Math.min(this.caret.end, text.length) };
    }

    setLanguage(languageId: string): void {
      if (languageId === this.languageId) return;
      this.languageId = languageId;
      this.jar.updateCode(this.jar.toString(), false); // re-highlight
    }

    setTabSize(size: number): void {
      this.jar.updateOptions({ tab: ' '.repeat(size) });
    }

    focus(): void {
      this.code.focus({ preventScroll: true });
      if (this.caret) {
        try {
          this.jar.restore(this.caret);
        } catch {
          // Content changed shape; the caret stays where focus put it.
        }
      }
    }

    dispose(): void {
      if (shown === this) engine.show(null);
      sessions.delete(this);
      this.jar.destroy();
      this.scroller.remove();
    }
  }

  const engine: EditorEngine = {
    createSession(content, languageId, onChange) {
      const s = new CodeJarSession(content, languageId, onChange);
      sessions.add(s);
      return s;
    },
    show(session) {
      if (shown) shown.scroller.hidden = true;
      shown = session as CodeJarSession | null;
      if (shown) shown.scroller.hidden = false;
    },
    focus: () => shown?.focus(),
    updateSettings(s) {
      const tabChanged = s.tabSize !== settings.tabSize;
      settings = s;
      applyTheme(s);
      if (tabChanged) for (const session of sessions) session.setTabSize(s.tabSize);
    },
    dispose() {
      root.remove();
    },
  };
  return engine;
};
