/**
 * Electron hardening: Orb only ever shows its own bundled renderer, so anything that tries to
 * navigate elsewhere, open a window, embed a webview, or ask for a browser permission is refused.
 */
import type { App, IpcMainInvokeEvent, Session, WebContents } from 'electron';

/** Permissions the renderer actually uses. Everything else is denied. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write']);

/**
 * Returns a predicate that says whether a URL belongs to Orb's renderer.
 * In production that is the bundled index.html (any hash route); in development it is the Vite origin.
 */
export function createRendererUrlCheck(rendererUrl: string): (url: string) => boolean {
  let expected: URL;
  try {
    expected = new URL(rendererUrl);
  } catch {
    return () => false;
  }
  return (url: string) => {
    let actual: URL;
    try {
      actual = new URL(url);
    } catch {
      return false;
    }
    if (expected.protocol === 'file:') {
      return actual.protocol === 'file:' && actual.pathname === expected.pathname;
    }
    return actual.origin === expected.origin;
  };
}

export function isExternalWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Rejects IPC calls that do not come from the top frame of an Orb window. */
export function isTrustedIpcSender(event: Pick<IpcMainInvokeEvent, 'senderFrame'>, isRendererUrl: (url: string) => boolean): boolean {
  const frame = event.senderFrame;
  if (!frame) return false;
  if (frame.parent) return false;
  return isRendererUrl(frame.url);
}

export function hardenWebContents(
  contents: WebContents,
  isRendererUrl: (url: string) => boolean,
  openExternal: (url: string) => void,
): void {
  contents.on('will-navigate', (event, url) => {
    if (isRendererUrl(url)) return;
    event.preventDefault();
    if (isExternalWebUrl(url)) openExternal(url);
  });
  contents.on('will-redirect', (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) openExternal(url);
    return { action: 'deny' };
  });
}

export function hardenSession(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
}

export function installAppHardening(
  app: App,
  isRendererUrl: (url: string) => boolean,
  openExternal: (url: string) => void,
): void {
  app.on('web-contents-created', (_event, contents) => {
    hardenWebContents(contents, isRendererUrl, openExternal);
  });
}
