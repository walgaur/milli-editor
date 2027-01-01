// What a test's store starts from: no file open, and the layout of someone who never changed it.
import { DEFAULT_LAYOUT, loadLayout } from '../dock/saved';
import type { AppState } from '../state/appState';

export const noFiles = (): Pick<AppState, 'files' | 'activePath' | 'dock' | 'terminals'> => ({
  files: [],
  activePath: null,
  dock: loadLayout(DEFAULT_LAYOUT, []),
  terminals: [],
});
