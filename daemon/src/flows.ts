import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { Page, Route, Response as BrowserResponse } from 'playwright-core';
import { z } from 'zod';
import type { BrowserManager, TrackedRequest } from './browser.js';
import { parseCommand, type Command, type Response } from './protocol.js';
import { stateDirectory, writeStateJSON, readStateJSON } from './state-files.js';
import { assertDomain } from './domain-policy.js';
import { boundedBody, mainList, maxFlowBody, shapeMismatch, shapeSchema, signature } from './flow-response.js';

const tiers = ['http', 'page', 'replay'] as const;
type Tier = typeof tiers[number];
const interactions = z.enum(['click', 'check', 'uncheck', 'hover', 'fill', 'type', 'select', 'press']);
const interactionSchema = z.object({ action: interactions, selector: z.string(), options: z.object({
  button: z.enum(['left', 'right', 'middle']).optional(), clickCount: z.number().optional(),
  modifiers: z.array(z.string()).optional(), position: z.object({ x: z.number(), y: z.number() }).optional(),
  force: z.boolean().optional(), value: z.string().optional(), text: z.string().optional(),
  delay: z.number().optional(), values: z.union([z.string(), z.array(z.string())]).optional(),
  by: z.enum(['value', 'label']).optional(), key: z.string().optional(),
}) });
type Interaction = z.infer<typeof interactionSchema>;
const requestSchema = z.object({ id: z.string(), url: z.string(), method: z.string(),
  contentType: z.string().optional(), body: z.string().optional(), shape: shapeSchema.optional(),
  tier: z.enum(tiers).optional(), step: z.number().optional() });
const flowSchema = z.object({ name: z.string(), origin: z.url(), startURL: z.url().optional(),
  description: z.string().optional(), interactions: z.array(interactionSchema).max(256).optional(),
  requests: z.array(requestSchema).min(1).max(256), verified: z.boolean(), output: z.string(),
  params: z.record(z.string(), z.string()) });
type Flow = z.infer<typeof flowSchema>;
type Request = z.infer<typeof requestSchema>;
type FlowCommand = Extract<Command, { action: 'flow_steps' | 'flow_save' | 'flow_run' | 'flow_list' }>;
type Step = { seq: number; command: string; url: string; ok: boolean; requests: TrackedRequest[]; interaction?: Interaction };
type Dispatch = (command: Command) => Promise<Response>;
type RunCommand = Extract<FlowCommand, { action: 'flow_run' }>;
type PendingWrite = { flow: Flow; path: string; command: RunCommand; expires: number };
const usedFlows = new WeakMap<BrowserManager, { steps: Step[]; last: number; saved: number; origin: string; startURL?: string }>();
const replaying = new WeakSet<BrowserManager>();
const ignored = new Set(['batch', 'close', 'runtime_status', 'schema', 'requests', 'request_detail', 'auth_save',
  'auth_login', 'credentials_set', 'credentials_get']);
const approvals = new WeakMap<BrowserManager, Map<string, PendingWrite>>();
const privateName = /password|authorization|api.?key|access.?token|client.?secret|one.time.code|credit.?card|cc-|csrf/i;
const telemetry = /^\/(?:collect|track|beacon|analytics|pixel|telemetry|metrics|log|rum|sentry)(?:\/|$)/i;
const isRead = (method: string) => method === 'GET' || method === 'HEAD';

export function flowPolicyActions(flow: Flow) {
  const writes = flow.requests.filter(request => !isRead(request.method)).map(request => `flow_write:${request.id}`);
  if (writes.length || !flow.interactions?.length) return writes;
  return [...new Set(['navigate', ...flow.interactions.map(step => step.action)])];
}

export async function getSavedFlow(name: string) {
  const path = flowPath(name);
  const { data } = await readStateJSON(path);
  return { flow: flowSchema.parse(data), path };
}

export function getPendingFlowWrite(browser: BrowserManager, id: string) {
  const entry = approvals.get(browser)?.get(id);
  return entry && entry.expires > Date.now() ? entry : undefined;
}

export async function confirmFlow(browser: BrowserManager, confirmationId: string, allowed: boolean, dispatch: Dispatch) {
  const saved = getPendingFlowWrite(browser, confirmationId);
  approvals.get(browser)?.delete(confirmationId);
  if (!saved) throw new Error('Unknown flow confirmation ID');
  if (!allowed) return { denied: true, confirmationId };
  return replay(browser, saved.path, saved.flow, saved.command, dispatch);
}

function httpURL(url: string): URL | undefined {
  try {
    const parsed = new URL(url);
    if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed;
  } catch { /* skip non-URL requests */ }
}

function shareableURL(url: URL): boolean {
  return ![...url.searchParams.keys()].some(key => /token|auth|secret|password|api.?key/i.test(key));
}

async function recordInteraction(browser: BrowserManager, command: Command): Promise<Interaction | undefined> {
  if (!browser.isLaunched() || !('selector' in command) || !command.selector) return;
  const action = interactions.safeParse(command.action);
  if (!action.success || browser.getFrame() !== browser.getPage().mainFrame()) return;
  const ref = /^@?(e\d+)$/.exec(command.selector)?.[1];
  try {
    const locator = ref ? browser.getLocatorForRef(ref) : browser.getPage().locator(command.selector);
    const target = await locator.evaluate(element => {
      const hints = ['type', 'name', 'autocomplete', 'placeholder', 'aria-label', 'id'].map(name => element.getAttribute(name)).join(' ');
      if (element.getRootNode() !== document) return { hints };
      if (element.id) return { hints, css: '#' + CSS.escape(element.id) };
      const path = [];
      for (let node: Element | null = element; node?.parentElement; node = node.parentElement) {
        const tag = node.localName;
        const index = Array.from(node.parentElement.children).filter(sibling => sibling.localName === tag).indexOf(node);
        path.unshift(`${CSS.escape(tag)}:nth-of-type(${index + 1})`);
      }
      return { hints, css: path.length ? 'html > ' + path.join(' > ') : undefined };
    }, undefined, { timeout: 400 });
    if (!target.css || privateName.test(target.hints)) return;
    const options = Object.fromEntries(['button', 'clickCount', 'modifiers', 'position', 'force', 'value',
      'text', 'delay', 'values', 'by', 'key'].flatMap(key => Object.hasOwn(command, key) ? [[key, (command as Record<string, unknown>)[key]]] : []));
    return interactionSchema.parse({ action: action.data, selector: ref ? target.css : command.selector, options });
  } catch { /* an unstable selector can still be sent directly by the caller */ }
}

export async function observeFlow(browser: BrowserManager, command: Command, execute: () => Promise<Response>) {
  if (command.dryRun || command.action.startsWith('flow_') || replaying.has(browser)) return execute();
  if (command.captureFlow && !usedFlows.has(browser)) usedFlows.set(browser, { steps: [], last: 0, saved: 0, origin: '' });
  const state = usedFlows.get(browser);
  if (!state || ignored.has(command.action)) return execute();
  if (command.action === 'navigate' || command.action === 'launch') {
    state.steps = [];
    state.saved = 0;
    state.last = browser.getTrackedRequests().length;
    state.origin = '';
    state.startURL = undefined;
  }
  const interaction = await recordInteraction(browser, command);
  const response = await execute();
  if (!browser.isLaunched()) return response;
  const url = browser.getPage().url();
  const parsed = httpURL(url);
  if (parsed && !state.origin) {
    state.origin = parsed.origin;
    state.startURL = shareableURL(parsed) ? parsed.href : parsed.origin;
  }
  const next = browser.getTrackedRequests();
  const requests = next.slice(state.last > next.length ? 0 : state.last);
  state.last = next.length;
  state.steps.push({ seq: (state.steps.at(-1)?.seq ?? 0) + 1, command: command.action, url, ok: response.ok, requests, interaction });
  if (state.steps.length > 256) state.steps.shift();
  return response;
}

function flowPath(name: string) {
  return join(stateDirectory(), '..', 'flows', `${name}.json`);
}

function atOrigin(value: string, origin: string) {
  const url = httpURL(value);
  if (!url || url.origin !== origin) throw new Error('Flow request must stay on the recorded origin');
  return url;
}

async function readPlaybackResponse(response: BrowserResponse) {
  return { status: response.status(), text: await boundedBody(response.headers(), () => response.body()) };
}

async function pageFetch(page: Page, request: Request, timeout: number) {
  return page.evaluate(async ({ request, timeout, maxBytes }) => {
    const response = await fetch(request.url, { method: request.method, body: request.body,
      ...(request.contentType && { headers: { 'content-type': request.contentType } }),
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(timeout) });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    if (reader) {
      try {
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
          size += chunk.value.byteLength;
          if (size > maxBytes) throw new Error('Flow response exceeds 2 MiB');
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
      } finally { await reader.cancel(); }
    }
    return { status: response.status, text };
  }, { request, timeout, maxBytes: maxFlowBody });
}

function shapeOutput(output: unknown, command: RunCommand) {
  const filters = Object.entries(command.where ?? {});
  const fields = command.fields?.split(',').map(key => key.trim()).filter(Boolean);
  if (!filters.length && !fields?.length && command.limit === undefined) return output;
  const entries = mainList(output);
  if (!entries) return output;
  const lookup = (value: unknown, key: string) => key.split('.').reduce<unknown>(
    (part, field) => part && typeof part === 'object' && Object.hasOwn(part, field) ? (part as Record<string, unknown>)[field] : undefined, value);
  const unknown = [...new Set([...filters.map(([key]) => key), ...fields ?? []])]
    .filter(key => entries.length > 0 && !entries.some(row => lookup(row, key) !== undefined));
  if (unknown.length) throw new Error(`no item has field(s) ${unknown.join(', ')}`);
  const matched = entries.filter(value => filters.every(([key, expected]) => {
    const property = lookup(value, key);
    return property !== undefined && (typeof property === 'string' ? property : JSON.stringify(property)).toLowerCase().includes(expected.toLowerCase());
  }));
  const items = matched.slice(0, command.limit ?? matched.length).map(value => fields?.length
    ? Object.fromEntries(fields.map(key => [key, lookup(value, key)]).filter(([, property]) => property !== undefined)) : value);
  return { list: Array.isArray(output) ? null : findListPath(output, entries), total: entries.length, matched: matched.length, items };
}

function findListPath(value: unknown, list: unknown[], prefix = ''): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, property] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (property === list) return path;
    const nested = findListPath(property, list, path);
    if (nested) return nested;
  }
}

async function replay(browser: BrowserManager, path: string, flow: Flow, command: RunCommand, dispatch: Dispatch) {
  if (replaying.has(browser)) throw new Error('A flow is already running in this session');
  replaying.add(browser);
  try { return await runReplay(browser, path, flow, command, dispatch); }
  finally {
    const capture = usedFlows.get(browser);
    if (capture) capture.last = browser.getTrackedRequests().length;
    replaying.delete(browser);
  }
}

async function runReplay(browser: BrowserManager, path: string, flow: Flow, command: RunCommand, dispatch: Dispatch) {
  const expected = new URL(flow.origin);
  if (command.origin && ![expected.hostname, expected.host, expected.origin].includes(command.origin)) throw new Error('Saved flow origin does not match');
  const grants = new Set(command.allowWrite?.split(',').map(id => id.trim()) ?? []);
  const params = { ...flow.params, ...command.params };
  const interpolate = (value: string) => value.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) =>
    Object.hasOwn(params, key) ? params[key] : (() => { throw new Error(`Missing flow parameter "${key}"`); })());
  const prepared = flow.requests.map(request => {
    const url = atOrigin(interpolate(request.url), expected.origin);
    assertDomain(browser.allowedDomains, url.href);
    if (!isRead(request.method) && !grants.has('all') && !grants.has(request.id)) {
      const pending = approvals.get(browser) ?? new Map();
      if (pending.size === 16) pending.delete(pending.keys().next().value!);
      const confirmationId = randomUUID();
      pending.set(confirmationId, { path, flow, expires: Date.now() + 60_000,
        command: { ...command, allowWrite: [...grants, request.id].join(',') } });
      approvals.set(browser, pending);
      throw new Error(`Flow write "${request.id}" requires --allow-write or confirm ${confirmationId}`);
    }
    return { ...request, url: url.href, body: request.body === undefined ? undefined : interpolate(request.body) };
  });

  const start = Date.now();
  const deadline = start + (command.timeout ?? 15_000);
  const remaining = () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('Flow replay timed out');
    return timeout;
  };
  const page = browser.getPage();
  const startURL = atOrigin(flow.startURL ?? expected.origin, expected.origin);
  const send = async (payload: Record<string, unknown>) => {
    const parsed = parseCommand(JSON.stringify({ ...payload, id: randomUUID() }));
    if (!parsed.ok) throw new Error(parsed.error);
    const result = await dispatch(parsed.command);
    if (!result.ok) throw new Error(result.error);
    if ((result.data as { confirmation_required?: boolean } | undefined)?.confirmation_required) {
      throw new Error(`Flow command ${parsed.command.action} requires action-policy approval`);
    }
  };
  const safeRoute = async (route: Route) => {
    const request = route.request();
    if (httpURL(request.url())?.origin !== expected.origin || !isRead(request.method())) return route.abort();
    return route.fallback();
  };
  let routed = false;
  const routeUI = async () => {
    if (routed) return;
    await page.route('**/*', safeRoute);
    routed = true;
  };
  const ensurePage = async (reset: boolean) => {
    if (reset || httpURL(page.url())?.origin !== expected.origin) {
      await routeUI();
      await send({ action: 'navigate', url: startURL.href, waitUntil: 'domcontentloaded' });
    }
    atOrigin(page.url(), expected.origin);
  };

  const responses = new Map<string, BrowserResponse>();
  const track = (response: BrowserResponse) => {
    const request = response.request();
    if (['xhr', 'fetch'].includes(request.resourceType())) responses.set(`${request.method()} ${response.url()}`, response);
  };
  let uiStarted = false;
  const runUI = async (request: Request) => {
    if (!flow.interactions?.length || prepared.some(item => !isRead(item.method))) {
      throw new Error('Flow has no read-only UI replay for this request');
    }
    const key = `${request.method} ${request.url}`;
    if (!uiStarted) {
      uiStarted = true;
      await routeUI();
      page.on('response', track);
      await ensurePage(true);
      for (const interaction of flow.interactions) {
        remaining();
        atOrigin(page.url(), expected.origin);
        const interpolateOption = (value: unknown): unknown => typeof value === 'string' ? interpolate(value)
          : Array.isArray(value) ? value.map(interpolateOption) : value;
        const options = Object.fromEntries(Object.entries(interaction.options).map(([key, value]) => [key, interpolateOption(value)]));
        await send({ ...options, action: interaction.action, selector: interaction.selector });
      }
    }
    const response = responses.get(key) ?? await page.waitForResponse(
      candidate => ['xhr', 'fetch'].includes(candidate.request().resourceType())
        && candidate.request().method() === request.method && candidate.url() === request.url,
      { timeout: remaining() });
    return readPlaybackResponse(response);
  };

  const requestHTTP = async (request: Request) => {
    const response = await browser.getContext().request.fetch(request.url, { method: request.method,
      data: request.body, ...(request.contentType && { headers: { 'content-type': request.contentType } }),
      maxRedirects: 0, maxRetries: 0, timeout: remaining() });
    try { return { status: response.status(), text: await boundedBody(response.headers(), () => response.body()) }; }
    finally { await response.dispose(); }
  };

  const steps = [];
  const requests = [];
  let output: unknown;
  let drift: { tier: Tier; step?: number; reason: string } | undefined;
  let anyEmpty = false;
  let outputEmpty = false;
  try {
    for (const request of prepared) {
      const began = Date.now();
      const fellBack: Array<{ tier: Tier; error: string }> = [];
      let matched = false;
      for (const tier of tiers.slice(tiers.indexOf(request.tier ?? 'http'))) {
        if (tier === 'replay' && !flow.interactions?.length) break;
        let status: number | undefined;
        try {
          remaining();
          if (tier === 'page') await ensurePage(false);
          const response = tier === 'http' ? await requestHTTP(request)
            : tier === 'page' ? await pageFetch(page, request, remaining()) : await runUI(request);
          status = response.status;
          if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
          let body: unknown;
          try { body = JSON.parse(response.text); }
          catch {
            if (request.shape) throw new Error('response is not JSON');
            body = response.text;
          }
          const current = request.shape && signature(body);
          const mismatch = request.shape && current && shapeMismatch(request.shape, current);
          const empty = !!mismatch && !!request.shape && !!current && !shapeMismatch(request.shape, current, 'response', true)
            && !mainList(body)?.length;
          if (mismatch && !empty) {
            const reason = `response shape changed: ${mismatch}`;
            drift ??= { tier, step: request.step, reason };
            throw new Error(reason);
          }
          anyEmpty ||= empty;
          if (flow.output === request.id) {
            output = body;
            outputEmpty = empty;
          }
          const { id, step } = request;
          steps.push({ id, step, tier, status, ms: Date.now() - began, error: null, ...(fellBack.length && { fellBack }) });
          requests.push({ id, status, ok: true, method: tier });
          const stored = flow.requests.find(value => value.id === id)!;
          if (stored.shape) stored.tier = tier;
          matched = true;
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          fellBack.push({ tier, error: message });
          if (!isRead(request.method) || (status !== undefined && (status < 200 || status >= 300))) break;
        }
      }
      if (!matched) {
        if (drift) {
          flow.verified = false;
          await writeStateJSON(path, flow);
        }
        const reason = fellBack.map(({ tier, error }) => `${tier}: ${error}`).join('; ');
        throw new Error(`Flow '${flow.name}' stopped at ${request.id}: ${reason || 'no replay tier available'}`);
      }
    }
  } finally {
    page.off('response', track);
    if (routed) await page.unroute('**/*', safeRoute).catch(() => {});
  }
  if (drift) flow.verified = false;
  else if (!anyEmpty) flow.verified = true;
  const data = outputEmpty ? { total: 0, matched: 0, items: [] } : shapeOutput(output, command);
  const saveError = await writeStateJSON(path, flow).then(() => undefined, error => String(error));
  return { ok: true, name: flow.name, origin: flow.origin, output: data, data, requests, steps,
    ms: Date.now() - start, verified: flow.verified && !anyEmpty, ...(outputEmpty && { empty: true }),
    ...(drift && { drift }), ...(saveError && { saveError }) };
}

export async function runFlowCommand(browser: BrowserManager, command: FlowCommand, dispatch: Dispatch, saved?: Awaited<ReturnType<typeof getSavedFlow>>) {
  if (command.action === 'flow_list') {
    const dir = dirname(flowPath('unused'));
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const names = new Set(entries.filter(entry => entry.isFile() && /\.json(?:\.enc)?$/.test(entry.name))
      .map(entry => entry.name.replace(/\.json(?:\.enc)?$/, '')));
    const flows = await Promise.all([...names].sort().map(async name => {
      const { flow } = await getSavedFlow(name);
      return { name, origin: flow.origin, description: flow.description, verified: flow.verified, params: Object.keys(flow.params) };
    }));
    return { flows: flows.filter(flow => !command.origin || [flow.origin, new URL(flow.origin).hostname, new URL(flow.origin).host].includes(command.origin)) };
  }
  if (command.action === 'flow_run') {
    const { flow, path } = saved ?? await getSavedFlow(command.name);
    return replay(browser, path, flow, command, dispatch);
  }
  const state = usedFlows.get(browser);
  if (!state) throw new Error('This session is not capturing flows. Use --capture flow.');
  if (command.action === 'flow_steps') {
    return { steps: state.steps.map(({ interaction, ...step }) => ({ ...step, requests: step.requests.length })) };
  }
  const from = command.from ?? state.saved + 1;
  const to = command.to ?? state.steps.at(-1)?.seq ?? 0;
  if (!state.steps.some(step => step.seq >= from && step.seq <= to)) {
    throw new Error(`no recorded steps from ${from} to ${to}; run \`flow steps\` to see them`);
  }
  const range = state.steps.filter(step => step.ok && step.seq >= from && step.seq <= to);
  const candidates = range.flatMap(step => step.requests.map((request, index) => ({ request, step: step.seq, id: `s${step.seq}r${index + 1}` })));
  const requests: Request[] = [];
  for (const { request, step, id } of candidates) {
    const url = httpURL(request.url);
    if (!url || url.origin !== state.origin || !['fetch', 'xhr'].includes(request.resourceType)
      || !shareableURL(url) || telemetry.test(url.pathname) || request.postData && privateName.test(request.postData)) continue;
    const response = browser.getFlowResponse(request);
    let shape;
    if (response?.ok() && /json/i.test(request.responseHeaders?.['content-type'] ?? '')) {
      const text = await boundedBody(response.headers(), () => response.body()).catch(() => undefined);
      if (text !== undefined) {
        try { shape = signature(JSON.parse(text)); } catch { /* no JSON shape to record */ }
      }
    }
    requests.push({ id, step, url: url.href, method: request.method, contentType: request.requestHeaders['content-type'],
      body: request.postData ?? undefined, shape });
    if (requests.length === 256) break;
  }
  const output = command.output ?? requests.at(-1)?.id;
  if (!output || !requests.some(request => request.id === output)) throw new Error('No matching same-origin fetch or XHR was captured');
  const path = flowPath(command.name);
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const flow = flowSchema.parse({ name: command.name, origin: state.origin, startURL: state.startURL, requests, output,
    interactions: range.flatMap(step => step.interaction ? [step.interaction] : []),
    description: command.description, params: command.params ?? {}, verified: false });
  await writeStateJSON(path, flow);
  state.saved = Math.max(state.saved, to);
  return { saved: true, name: flow.name, origin: flow.origin, output, requests: requests.length,
    writes: requests.filter(request => !isRead(request.method)).map(({ id, method, url }) => ({ id, method, url })), verified: false };
}
