// The page's session with Milli: what must happen when it goes away or hands the editor over.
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
