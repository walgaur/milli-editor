// The Millis the tests run against: one per Playwright worker, since only one page may hold
// the editor at a time. setup.ts starts them; each worker uses its own.

export interface TestServer {
  /** The link it printed. */
  link: string;
  /** The session setup.ts signed in with: the tests' API calls and pages share it. */
  session: string;
  /** Its folder: home, temporary files, the tests' workspaces. */
  dir: string;
  home: string;
  /** Its own copy of the page. */
  webDir: string;
}

/** Each worker has ten ports in a row: its Milli's, then those its tests open servers on. */
export const portOf = (worker: number): number => Number(process.env.MILLI_E2E_PORT ?? '17399') + worker * 10;

const worker = Number(process.env.TEST_PARALLEL_INDEX ?? '0'); // set by Playwright
export const ownPort = portOf(worker);

export function publish(servers: TestServer[]): void {
  process.env.MILLI_E2E_SERVERS = JSON.stringify(servers);
}

/** This worker's Milli. */
export function server(): TestServer {
  const all = JSON.parse(process.env.MILLI_E2E_SERVERS ?? '[]') as TestServer[];
  const own = all[worker];
  if (!own) throw new Error('no Milli for this worker: run through playwright.config.ts');
  return own;
}
