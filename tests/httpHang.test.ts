import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type net from 'node:net';
import { probeHttpTiming } from '../src/main/monitoring/probes';
import { inspectHttpAndTls } from '../src/main/discovery/ports';
import { fetchXmlMetadata } from '../src/main/discovery/ssdp';
import type { PortServiceInfo } from '../src/shared/types';

/**
 * Devices that answer an HTTP request and then never finish it: a camera's MJPEG stream, an event stream,
 * or a connection that drops halfway through the page. None of them may leave a probe waiting forever,
 * because a probe that never returns stops its host being monitored and a sweep from ever finishing.
 */
describe('HTTP responses that never finish', () => {
  let server: http.Server | null = null;
  const sockets = new Set<net.Socket>();
  const timers = new Set<NodeJS.Timeout>();

  afterEach(async () => {
    for (const t of timers) clearInterval(t);
    timers.clear();
    for (const s of sockets) s.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  function listen(handler: http.RequestListener): Promise<number> {
    return new Promise((resolve) => {
      server = http.createServer(handler);
      server.on('connection', (s) => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
      });
      server.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port));
    });
  }

  /** Sends a page title, then a little more every 20 ms for as long as the connection lives. */
  const endlessStream: http.RequestListener = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', Server: 'cam/1.0' });
    res.write('<html><head><title>Camera</title></head><body>');
    const t = setInterval(() => res.write('x'.repeat(512)), 20);
    timers.add(t);
    res.on('close', () => clearInterval(t));
  };

  /** Sends part of a page, then drops the connection without finishing it. */
  const dropsMidBody: http.RequestListener = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': '100000' });
    res.write('<html><head><title>Half</title></head>');
    setTimeout(() => res.socket?.destroy(), 30);
  };

  /** Fails the test instead of hanging it when the call under test never returns. */
  function within<T>(ms: number, p: Promise<T>): Promise<T> {
    return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);
  }

  it('the HTTP probe returns from a stream that never ends, having read the status and title', async () => {
    const port = await listen(endlessStream);
    const res = await within(4000, probeHttpTiming(`http://127.0.0.1:${port}/`, 1000));
    expect(res).toMatchObject({ ok: true, statusCode: 200, title: 'Camera', server: 'cam/1.0' });
  });

  it('the HTTP probe returns when the connection drops partway through the page', async () => {
    const port = await listen(dropsMidBody);
    const res = await within(4000, probeHttpTiming(`http://127.0.0.1:${port}/`, 1000));
    // The server did answer, so this is a reply with a status, not a hang.
    expect(res).toMatchObject({ statusCode: 200, title: 'Half' });
  });

  it('the HTTP probe gives up on a page that trickles in slower than its timeout allows', async () => {
    const port = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      // Never reaches the size limit, and never goes quiet for long enough to trip the idle timeout.
      const t = setInterval(() => res.write('.'), 20);
      timers.add(t);
      res.on('close', () => clearInterval(t));
    });
    const started = Date.now();
    const res = await within(4000, probeHttpTiming(`http://127.0.0.1:${port}/`, 600));
    expect(res.statusCode).toBe(200);
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it('a port scan finishes inspecting a web server that streams forever', async () => {
    const port = await listen(endlessStream);
    const info: PortServiceInfo = { port, protocol: 'tcp', service: 'HTTP', open: true };
    await within(4000, inspectHttpAndTls('127.0.0.1', info, { http: true, tls: false }));
    expect(info).toMatchObject({ httpStatus: 200, httpTitle: 'Camera', httpServer: 'cam/1.0' });
  });

  it('a port scan finishes when the web server drops the connection mid-page', async () => {
    const port = await listen(dropsMidBody);
    const info: PortServiceInfo = { port, protocol: 'tcp', service: 'HTTP', open: true };
    await within(4000, inspectHttpAndTls('127.0.0.1', info, { http: true, tls: false }));
    expect(info.httpStatus).toBe(200);
  });

  it('nothing waits on a device that answers a plain request with "101 Switching Protocols"', async () => {
    // Node drops such a connection with no reply, error or timeout event; only the request closing says so.
    const raw = (await import('node:net')).createServer((sock) => {
      sock.on('error', () => {});
      sock.once('data', () => sock.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'));
    });
    const port = await new Promise<number>((resolve) => raw.listen(0, '127.0.0.1', () => resolve((raw.address() as net.AddressInfo).port)));
    try {
      const res = await within(4000, probeHttpTiming(`http://127.0.0.1:${port}/`, 500));
      expect(res.ok).toBe(false);
      const info: PortServiceInfo = { port, protocol: 'tcp', service: 'HTTP', open: true };
      await within(4000, inspectHttpAndTls('127.0.0.1', info, { http: true, tls: false }));
      await expect(within(4000, fetchXmlMetadata(`http://127.0.0.1:${port}/d.xml`, '127.0.0.1'))).resolves.toEqual({});
    } finally {
      await new Promise<void>((resolve) => raw.close(() => resolve()));
    }
  });

  it('reading a UPnP description finishes when the device streams forever or drops the connection', async () => {
    let port = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.write('<root><device><friendlyName>Living Room TV</friendlyName>');
      const t = setInterval(() => res.write(' '.repeat(512)), 20);
      timers.add(t);
      res.on('close', () => clearInterval(t));
    });
    await expect(within(4000, fetchXmlMetadata(`http://127.0.0.1:${port}/desc.xml`, '127.0.0.1'))).resolves.toMatchObject({
      friendlyName: 'Living Room TV',
    });

    await new Promise<void>((resolve) => server!.close(() => resolve()));
    for (const s of sockets) s.destroy();
    port = await listen(dropsMidBody);
    await expect(within(4000, fetchXmlMetadata(`http://127.0.0.1:${port}/desc.xml`, '127.0.0.1'))).resolves.toBeDefined();
  });
});
