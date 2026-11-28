// Pointer-driven drag handles for resizable panels.

export interface ResizeOptions {
  axis: 'x' | 'y';
  /** Called on every move with the total pointer delta since drag start. */
  onDrag(delta: number): void;
  onStart?(): void;
  onEnd?(): void;
}

export function makeResizable(handle: HTMLElement, opts: ResizeOptions): void {
  handle.addEventListener('pointerdown', (down: PointerEvent) => {
    if (down.button !== 0) return;
    down.preventDefault();
    handle.setPointerCapture(down.pointerId);
    const start = opts.axis === 'x' ? down.clientX : down.clientY;
    document.body.classList.add(opts.axis === 'x' ? 'resizing-x' : 'resizing-y');
    handle.classList.add('active');
    opts.onStart?.();

    const move = (e: PointerEvent): void => {
      opts.onDrag((opts.axis === 'x' ? e.clientX : e.clientY) - start);
    };
    const up = (e: PointerEvent): void => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing-x', 'resizing-y');
      handle.classList.remove('active');
      opts.onEnd?.();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
