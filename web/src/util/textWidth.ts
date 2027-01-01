// How wide words are in the app's font, without asking the page (which would lay it out first).

const widths = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null = null;
let font = '';

/** The app's font or its size changed, or finished loading. */
export function fontChanged(): void {
  font = '';
  widths.clear();
}

export function textWidth(text: string): number {
  let width = widths.get(text);
  if (width === undefined) {
    ctx ??= document.createElement('canvas').getContext('2d');
    font ||= getComputedStyle(document.body).font;
    if (ctx) ctx.font = font;
    width = ctx?.measureText(text).width ?? text.length * 7;
    if (widths.size > 2000) widths.clear();
    widths.set(text, width);
  }
  return width;
}
