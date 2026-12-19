// Saving what's still waiting, in one place: the page going away and the page handing the
// editor to another one both use it.
import { flushLayout } from './layout';
import { flushSettings } from './settings';
import { flushTerminalLayout } from './terminal';
import { flushCaseSaves } from './testcases';

/**
 * Sends every change still waiting for its debounce: settings, layout, the terminal's
 * layout and test cases. Used when the page is going away (reload, close) and when it
 * hands the editor to another page, so both lists can't drift apart.
 */
export function flushPending(): Promise<void> {
  flushSettings();
  flushLayout();
  flushTerminalLayout();
  return flushCaseSaves().catch(() => {});
}
