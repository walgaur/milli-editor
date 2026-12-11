// Applies the cached theme and accent before the first paint (no flicker); main.ts syncs the
// settings afterwards. A file of its own rather than inline in index.html, so the page's
// Content-Security-Policy can refuse every inline script.
try {
  const s = JSON.parse(localStorage.getItem('milli.settings') || 'null');
  if (s?.editor && (s.editor.theme === 'light' || s.editor.theme === 'dark')) {
    document.documentElement.dataset.theme = s.editor.theme;
  }
  if (s?.editor && /^#[0-9a-f]{6}$/i.test(s.editor.accent || '')) {
    document.documentElement.style.setProperty('--accent', s.editor.accent);
  }
} catch {}
