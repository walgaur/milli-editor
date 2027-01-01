// Acting when the mouse button goes down, not when it comes up: a tab shows its file up to a
// tenth of a second sooner that way.

/**
 * Calls `act` as `el` is pressed. A finger counts when it's lifted (it may be scrolling), the
 * keyboard as always. The press takes the keyboard from nowhere and selects no text.
 */
export function onPress(el: HTMLElement, act: () => void): void {
  let acted = false;
  el.addEventListener('pointerdown', (e) => {
    acted = e.button === 0 && e.pointerType !== 'touch';
    if (acted) act();
  });
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    if (e.detail === 0 || !acted) act(); // (0: the keyboard's)
    acted = false;
  });
}
