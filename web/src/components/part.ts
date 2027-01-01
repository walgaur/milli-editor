// What every panel is to the place it's shown in: an element, and how to tell it things.

/** A panel's content. It's made the first time it's shown, and kept. */
export interface PartView {
  el: HTMLElement;
  /** Puts the keyboard where you'd want it there. */
  focus(): void;
  /** It can be seen, or no longer: what it shows is loaded and drawn only while it can. */
  shown?(visible: boolean): void;
  /** It was put somewhere else or has a new size (for what measures its place by itself). */
  moved?(): void;
  /** Its own buttons, for the right end of its heading. */
  buttons?: HTMLElement;
}
