// Linux pastes the text selected last, anywhere, on a middle click. The browser puts it where the
// keyboard is, not where the click was: closing a tab with a middle click changed the code.

/** Where a middle click still pastes, as everywhere on Linux: a text box under it, and the terminal. */
const PASTES = 'input, textarea, .term-view';

/** Stops a middle click from pasting into the code. What else it does (closing a tab) stays. */
export function installMiddleClick(): void {
  document.addEventListener(
    'mouseup', // the browsers paste after this one
    (e) => {
      if (e.button !== 1 || !(e.target instanceof Element)) return;
      // (The editors have text boxes of their own, for what's typed.)
      if (e.target.closest('.editor-host') || !e.target.closest(PASTES)) e.preventDefault();
    },
    true,
  );
}
