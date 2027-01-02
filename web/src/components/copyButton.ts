// A button that copies a text. Once it's copied, a tick takes the icon's place for a moment.
import { copyText } from '../state/workspace';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { animate } from '../util/motion';

const TICK_MS = 1200;

interface CopyButton {
  /** Its hint ("Copy the output"). */
  label: string;
  /** What's copied, for the note ("Output"). */
  what: string;
  text(): string;
  class?: string;
  size?: 13;
  /** There's nothing to copy. */
  none?(): void;
}

export function copyButton({ label, what, text, class: extra = '', size, none }: CopyButton): HTMLButtonElement {
  let back: ReturnType<typeof setTimeout> | undefined;
  const button = h(
    'button',
    { class: `icon-btn ${extra}`, title: label, attrs: { type: 'button', 'aria-label': label }, on: { click: () => void copy() } },
    [icon('copy', size)],
  );
  async function copy(): Promise<void> {
    const t = text();
    if (!t && none) return none();
    if (!(await copyText(t, what))) return;
    const tick = icon('check', size);
    button.replaceChildren(tick);
    animate(tick, { clipPath: ['inset(0 100% 0 0)', 'inset(0 0 0 0)'] }, 210);
    clearTimeout(back);
    back = setTimeout(() => {
      const again = icon('copy', size);
      button.replaceChildren(again);
      animate(again, { opacity: ['0', '1'], scale: ['0.5', '1'] }, 90);
    }, TICK_MS);
  }
  return button;
}
