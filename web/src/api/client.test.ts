import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageUnloading, setPageSystem } from './client';

describe('requests while the page goes away', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('use keepalive, and stop once the page has stayed ("Leave site?": Stay)', async () => {
    vi.useFakeTimers();
    const keepalive: (boolean | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        keepalive.push(init.keepalive);
        return new Response(null, { status: 204 });
      }),
    );
    await setPageSystem(true);
    pageUnloading();
    await setPageSystem(true);
    await vi.advanceTimersByTimeAsync(1000); // still here: it stayed
    await setPageSystem(true);
    expect(keepalive).toEqual([undefined, true, undefined]);
  });
});
