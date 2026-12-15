import type { ClientRequest, IncomingMessage } from 'node:http';

/**
 * Reads the start of an HTTP response body and always comes back.
 *
 * Waiting for the response to end is not safe with devices on a network: a camera's video stream or an event
 * stream never ends, and a connection that drops partway through never says it is done. This resolves with
 * what was read as soon as the body ends, the connection closes or fails, or maxChars have arrived (the rest
 * is then not downloaded).
 */
export function readBodyPrefix(res: IncomingMessage, maxChars: number): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(body);
    };
    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      if (done) return;
      body += chunk;
      if (body.length >= maxChars) {
        body = body.slice(0, maxChars);
        finish();
        res.destroy();
      }
    });
    res.on('end', finish);
    res.on('close', finish);
    res.on('aborted', finish);
    res.on('error', finish);
  });
}

/**
 * Ends a request that is still going after `ms`, however it is stalling. The socket's own timeout only fires
 * when nothing at all arrives for that long, so a reply that trickles in a byte at a time never trips it.
 * Returns a function that calls the deadline off.
 */
export function requestDeadline(req: ClientRequest, ms: number): () => void {
  const timer = setTimeout(() => req.destroy(new Error('TimedOut')), ms);
  return () => clearTimeout(timer);
}
