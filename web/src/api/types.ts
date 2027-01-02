// The JSON of the /api/v1 contract. The types come from the server's (types.gen.ts, written
// from internal/api by `make rules`); here is only what the page adds.
import type * as Server from './types.gen';
import { SERVER_ERRORS } from './types.gen';

export type * from './types.gen';
export { API_PREFIX, MAX_TEST_BYTES, MAX_TEST_CASES, NO_FILE, PAGE_HEADER, TERMINAL_TAKEN } from './types.gen';

export const ErrorCode = {
  ...SERVER_ERRORS,
  /** Made by the page, not the server: the server couldn't be reached. */
  Unreachable: 'network_error',
} as const;

/** A run event of one type, with the fields it always carries (and those it may). */
type Step<T extends Server.RunEventType, Always extends keyof Server.RunEvent = never, May extends keyof Server.RunEvent = never> = {
  type: T;
} & Required<Pick<Server.RunEvent, Always>> &
  Pick<Server.RunEvent, May>;

/** One "run" event of GET /events: a run's progress, output and result. */
export type RunEvent =
  | Step<'started', 'id'>
  | Step<'phase', 'phase'>
  | Step<'output', 'stream' | 'data', 'case'>
  | Step<'caseStart', 'case'>
  | Step<'caseResult', 'case' | 'result'>
  | Step<'result', 'result'>;

/** A "run" event on the page's event stream: a run event plus its run id. */
export type PageRunEvent = RunEvent & { run: string };
