import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser, CDPSession, Page } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';

const loopback = '127.0.0.1';
const devtoolsApp = '/devtools/devtools_app.html';

const bundled = 'devtools://devtools/bundled/';

async function startAssets(browser: Browser) {
  // Read the matching frontend through the existing private pipe, in a separate
  // context with no session state. Free CloakBrowser licenses allow one process.
  const context = await browser.newContext({ viewport: null });
  try {
    const reader = await context.newPage();
    await reader.goto(bundled + 'devtools_app.html', { waitUntil: 'domcontentloaded', timeout: 5000 });
    return {
      async read(path: string) {
        const url = URL.parse(bundled + path);
        if (!url?.href.startsWith(bundled)) return null;
        return reader.evaluate(async asset => {
          const response = await fetch(asset, { signal: AbortSignal.timeout(5000) });
          if (!response.ok) return null;
          return { type: response.headers.get('Content-Type'), body: new Uint8Array(await response.arrayBuffer()) };
        }, url.href);
      },
      stop: () => context.close(),
    };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

type CDPParams = Record<string, unknown>;
type CDPEvent = { method: string; params?: object };
type ChildSession = {
  createChildSession(id: string, listener: (method: string, params: CDPParams) => void): ChildSession;
  send(method: string, params?: CDPParams): Promise<unknown>;
  dispose(): void;
};

// Playwright exposes page CDP sessions and generic events. Its in-process
// Chromium session additionally tracks flattened worker and iframe sessions.
type LocalSession = CDPSession & {
  _connection: { toImpl?: (session: CDPSession) => { _session: ChildSession } };
};

function sendMessage(socket: WebSocket, message: object) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 8 * 1024 * 1024) { socket.terminate(); return; }
  socket.send(JSON.stringify(message));
}

async function connectPage(socket: WebSocket, page: Page) {
  const children = new Map<string, { session: ChildSession; parent?: string }>();
  const attach = page.context().newCDPSession(page) as Promise<LocalSession>;
  const release = () => {
    for (const child of children.values()) child.session.dispose();
    children.clear();
    void attach.then(session => session.detach()).catch(() => {});
  };
  socket.once('close', release);
  socket.on('error', () => socket.terminate());
  const ready = attach.then(session => {
    if (socket.readyState !== WebSocket.OPEN) return session;
    const root = session._connection.toImpl?.(session)?._session;
    const drop = (sessionId: string) => {
      for (const [id, child] of children) if (child.parent === sessionId) drop(id);
      children.get(sessionId)?.session.dispose();
      children.delete(sessionId);
    };
    const emit = (event: CDPEvent, parent: ChildSession | undefined, sessionId?: string) => {
      const id = event.params && 'sessionId' in event.params ? event.params.sessionId : undefined;
      if (parent && typeof id === 'string' && !children.has(id) && event.method === 'Target.attachedToTarget') {
        const child = parent.createChildSession(id, (method, params) => emit({ method, params }, child, id));
        children.set(id, { session: child, parent: sessionId });
      }
      if (typeof id === 'string' && event.method === 'Target.detachedFromTarget') drop(id);
      sendMessage(socket, { ...event, ...(sessionId && { sessionId }) });
    };
    session.on('event', event => emit(event, root));
    return session;
  });
  socket.on('message', async (data, binary) => {
    if (binary) { socket.close(1003, 'DevTools expects JSON text'); return; }
    let id: number | undefined;
    let sessionId: string | undefined;
    try {
      const frame = JSON.parse(data.toString()) as {
        id?: number; method?: string; params?: CDPParams; sessionId?: string;
      };
      if (!frame || !Number.isSafeInteger(frame.id) || typeof frame.method !== 'string'
        || frame.sessionId !== undefined && typeof frame.sessionId !== 'string') {
        throw new Error('Invalid CDP message');
      }
      ({ id, sessionId } = frame);
      const session = await ready;
      const child = sessionId ? children.get(sessionId)?.session : undefined;
      if (sessionId && !child) throw new Error('Session with given id not found');
      if (socket.readyState !== WebSocket.OPEN) return;
      const result = child ? await child.send(frame.method, frame.params)
        : await session.send(frame.method as never, frame.params as never);
      sendMessage(socket, { id, result, ...(sessionId && { sessionId }) });
    } catch (error) {
      sendMessage(socket, { id: id ?? null, error: { code: id === undefined ? -32600 : -32000,
        message: error instanceof Error ? error.message : String(error) }, ...(sessionId && { sessionId }) });
    }
  });
  try { await ready; }
  catch { socket.close(1011, 'DevTools could not attach to the page'); }
}

export class InspectServer {
  private constructor(readonly url: string, private readonly server: Server, private readonly sockets: WebSocketServer,
    private readonly assets: Awaited<ReturnType<typeof startAssets>>, private readonly page: Page, private readonly onPageClose: () => void) {}

  static async start(page: Page, browser: Browser): Promise<InspectServer> {
    const assets = await startAssets(browser);
    let host: string;
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
    const server = createServer((request, response) => {
      if (request.headers.host !== host || request.method !== 'GET') {
        response.writeHead(404).end();
        return;
      }
      if (request.url === '/') {
        const location = `http://${host}${devtoolsApp}?ws=${host}/ws`;
        response.writeHead(302, { Location: location, 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
          .end(`<html><body>Redirecting to <a href="${location}">${location}</a></body></html>`);
        return;
      }
      const path = URL.parse(request.url ?? '/', `http://${host}`)?.pathname;
      if (!path?.startsWith('/devtools/')) {
        response.writeHead(404).end();
        return;
      }
      void assets.read(path.slice('/devtools/'.length)).then(asset => {
        if (!asset) { response.writeHead(404).end(); return; }
        response.writeHead(200, {
          'Content-Type': asset.type ?? 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        }).end(asset.body);
      }, () => response.writeHead(502).end());
    });
    server.on('upgrade', (request, socket, head) => {
      if (request.url !== '/ws' || request.headers.host !== host) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const { origin } = request.headers;
      if (origin !== undefined && origin !== `http://${host}`) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      sockets.handleUpgrade(request, socket, head, connection => { void connectPage(connection, page); });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, loopback, resolve);
      });
      host = `${loopback}:${(server.address() as AddressInfo).port}`;
      const onPageClose = () => { void inspector.stop().catch(() => {}); };
      const inspector = new InspectServer(`http://${host}`, server, sockets, assets, page, onPageClose);
      page.once('close', onPageClose);
      if (page.isClosed()) {
        page.off('close', onPageClose);
        throw new Error('The page closed before inspection started');
      }
      return inspector;
    } catch (error) {
      if (server.listening) server.close();
      sockets.close();
      await assets.stop();
      throw error;
    }
  }

  private stopping?: Promise<void>;

  stop(): Promise<void> {
    return this.stopping ??= this.shutdown();
  }

  private async shutdown() {
    this.page.off('close', this.onPageClose);
    this.sockets.clients.forEach(socket => socket.terminate());
    this.sockets.close();
    const closed = new Promise<void>(resolve => this.server.close(() => resolve()));
    this.server.closeAllConnections();
    await Promise.all([closed, this.assets.stop()]);
  }
}

export function showDevTools(url: string) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] as const
    : process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '', url]] as const
      : ['xdg-open', [url]] as const;
  const viewer = spawn(command, args, { stdio: 'ignore', windowsHide: true });
  viewer.on('error', () => {});
  viewer.unref();
}
