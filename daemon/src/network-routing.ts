import type { BrowserContext } from 'playwright-core';
import type { Command } from './protocol.js';

type RouteCommand = Extract<Command, { action: 'route' }>;
type Matcher = string | ((url: URL) => boolean);
const registeredRoutes = new WeakMap<BrowserContext, Map<string, Matcher>>();

export async function registerRoute(context: BrowserContext, command: RouteCommand) {
  let routes = registeredRoutes.get(context);
  if (!routes) {
    routes = new Map();
    registeredRoutes.set(context, routes);
  }
  const previous = routes.get(command.url);
  if (previous) await context.unroute(previous);
  const pattern = command.url;
  const matcher: Matcher = /[*{}]/.test(pattern) ? pattern : (url) => url.href.includes(pattern);
  const response = command.response ?? command;
  const handler = command.abort ? 'abort' : command.handler ?? (command.response || command.body !== undefined ? 'fulfill' : 'continue');
  const typeOption = command.resourceTypes ?? command.resourceType ?? [];
  const types = (typeof typeOption === 'string' ? typeOption.split(',') : typeOption).map((type) => type.trim().toLowerCase());
  await context.route(matcher, async (route) => {
    const request = route.request();
    const requestHeaders = request.headers();
    const preflight = request.method() === 'OPTIONS' && !!requestHeaders['access-control-request-method'];
    const cors = response.allowOrigin && requestHeaders.origin === response.allowOrigin;
    if (!(preflight && cors) && types.length > 0 && !types.includes(request.resourceType())) {
      await route.fallback();
      return;
    }
    if (handler === 'abort') {
      await route.abort();
    } else if (handler === 'continue') {
      await route.fallback();
    } else {
      const headers: Record<string, string> = 'headers' in response ? { ...response.headers } : {};
      if (cors) {
        headers['access-control-allow-origin'] = response.allowOrigin!;
        headers['access-control-allow-credentials'] = 'true';
        headers.vary = headers.vary ? `${headers.vary}, Origin` : 'Origin';
      }
      if (preflight && cors) {
        headers['access-control-allow-methods'] = requestHeaders['access-control-request-method'];
        if (requestHeaders['access-control-request-headers']) {
          headers['access-control-allow-headers'] = requestHeaders['access-control-request-headers'];
        }
        await route.fulfill({ status: 204, headers });
        return;
      }
      const contentType = 'contentType' in response ? response.contentType : undefined;
      await route.fulfill({ status: response.status ?? 200, body: response.body,
        contentType: contentType ?? (response.body === undefined ? undefined : 'application/json'), headers });
    }
  });
  routes.set(pattern, matcher);
  return handler;
}

export async function unregisterRoutes(context: BrowserContext, pattern?: string): Promise<number> {
  const routes = registeredRoutes.get(context);
  if (!routes) return 0;
  const entries = pattern === undefined ? [...routes] : [...routes].filter(([url]) => url === pattern);
  for (const [url, matcher] of entries) {
    await context.unroute(matcher);
    routes.delete(url);
  }
  return entries.length;
}
