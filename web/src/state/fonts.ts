// The fonts installed on this computer, asked for once and shared by every font list (the
// editor's font picker, the app and terminal font selects, the command bar). Rescanning
// (the font picker's button) refreshes it for all of them.
import * as api from '../api/client';
import type { Font } from '../api/types';

let fonts: Promise<Font[]> | null = null;

/** The installed fonts (`rescan`: look on disk again instead of using the server's last look). */
export function installedFonts(rescan = false): Promise<Font[]> {
  if (rescan || !fonts) {
    const asked = api.getFonts(rescan).then((list) => list.fonts);
    fonts = asked;
    asked.catch(() => {
      if (fonts === asked) fonts = null; // asked again next time
    });
  }
  return fonts;
}
