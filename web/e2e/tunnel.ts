// Milli behind a connection that can be cut, as a tunnel or Wi-Fi does.
import net from 'node:net';

export interface Tunnel {
  url: string;
  /** Drops every connection and refuses new ones. */
  cut(): void;
  restore(): void;
  /** The connections open now carry nothing any more, and nobody is told. New ones work. */
  freeze(): void;
  close(): void;
}

export async function openTunnel(origin: string): Promise<Tunnel> {
  const milli = new URL(origin);
  const open = new Set<net.Socket>();
  let down = false;
  const server = net.createServer((from) => {
    if (down) return from.destroy();
    const to = net.connect(Number(milli.port), '127.0.0.1');
    for (const s of [from, to]) {
      open.add(s);
      s.on('error', () => {}).on('close', () => {
        open.delete(s);
        from.destroy();
        to.destroy();
      });
    }
    from.pipe(to).pipe(from);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const drop = (): void => {
    for (const s of open) s.destroy();
  };
  return {
    url: `http://${milli.hostname}:${(server.address() as net.AddressInfo).port}/`,
    cut: () => {
      down = true;
      drop();
    },
    restore: () => {
      down = false;
    },
    freeze: () => {
      for (const s of open) s.unpipe().pause();
    },
    close: () => {
      drop();
      server.close();
    },
  };
}
