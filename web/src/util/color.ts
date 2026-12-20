// Colour helpers.

/** Whether a CSS colour (#rgb, #rrggbb, rgb()) is dark. */
export function isDark(color: string): boolean {
  const c = color.trim();
  let r = 0;
  let g = 0;
  let b = 0;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(c);
  if (hex) {
    let h = hex[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join('');
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(c);
    if (!m) return true;
    [r, g, b] = [m[1], m[2], m[3]].map(Number);
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;
}
