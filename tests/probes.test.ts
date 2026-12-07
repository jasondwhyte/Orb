import { afterEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import { probeTcpConnect } from '../src/main/monitoring/probes';

describe('TCP probe', () => {
  let server: net.Server | null = null;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  const listen = () =>
    new Promise<number>((resolve) => {
      server = net.createServer((sock) => sock.destroy());
      server.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port));
    });

  it('connects using a source address of the same family', async () => {
    const port = await listen();
    await expect(probeTcpConnect('127.0.0.1', port, 2000, '127.0.0.1')).resolves.toMatchObject({ ok: true });
  });

  it('ignores a source address of the other family instead of failing every probe', async () => {
    const port = await listen();
    // An IPv6 monitor on a network bound to an IPv4 adapter has the mirror-image problem.
    await expect(probeTcpConnect('127.0.0.1', port, 2000, '::1')).resolves.toMatchObject({ ok: true });
  });
});
