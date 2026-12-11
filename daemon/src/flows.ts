import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { BrowserManager, TrackedRequest } from './browser.js';
import type { Command, Response } from './protocol.js';
import { stateDirectory, writeStateJSON, readStateJSON } from './state-files.js';

const requestSchema = z.object({ id: z.string(), url: z.string(), method: z.string(),
  contentType: z.string().optional(), body: z.string().optional() });
const flowSchema = z.object({ name: z.string(), origin: z.url(), description: z.string().optional(),
  requests: z.array(requestSchema).min(1).max(256), verified: z.boolean(), output: z.string(),
  params: z.record(z.string(), z.string()) });
type Flow = z.infer<typeof flowSchema>;
type Request = z.infer<typeof requestSchema>;
type FlowCommand = Extract<Command, { action: 'flow_steps' | 'flow_save' | 'flow_run' | 'flow_list' }>;
type Step = { seq: number; command: string; url: string; ok: boolean; requests: TrackedRequest[] };
const usedFlows = new WeakMap<BrowserManager, { steps: Step[]; last: number; origin: string }>();
const ignored = new Set(['batch', 'close', 'runtime_status', 'schema', 'requests', 'request_detail', 'auth_save',
  'auth_login', 'credentials_set', 'credentials_get']);
type RunCommand = Extract<FlowCommand, { action: 'flow_run' }>;
const approvals = new WeakMap<BrowserManager, Map<string, { path: string; flow: Flow; command: RunCommand }>>();

export async function confirmFlow(browser: BrowserManager, confirmationId: string, allowed: boolean) {
  const pending = approvals.get(browser);
  const saved = pending?.get(confirmationId);
  if (!saved) throw new Error('Unknown flow confirmation ID');
  pending!.delete(confirmationId);
  if (!allowed) return { denied: true, confirmationId };
  return replay(browser, saved.path, saved.flow, saved.command);
}

const isRead = (method: string) => method === 'GET' || method === 'HEAD';

function httpURL(url: string): URL | undefined {
  try {
    const parsed = new URL(url);
    if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed;
  } catch { /* skip non-URL requests */ }
  return undefined;
}

export async function observeFlow(browser: BrowserManager, command: Command, execute: () => Promise<Response>) {
  if (command.dryRun || command.action.startsWith('flow_')) return execute();
  if (command.captureFlow && !usedFlows.has(browser)) usedFlows.set(browser, { steps: [], last: 0, origin: '' });
  const state = usedFlows.get(browser);
  if (!state || ignored.has(command.action)) return execute();
  if (command.action === 'navigate' || command.action === 'launch') {
    state.steps = [];
    state.last = 0;
    state.origin = '';
  }
  const tracked = browser.getTrackedRequests();
  if (state.last > tracked.length) state.last = 0;
  if (command.action === 'navigate') state.last = tracked.length;
  const response = await execute();
  if (!browser.isLaunched()) return response;
  const url = browser.getPage().url();
  state.origin ||= httpURL(url)?.origin ?? '';
  const next = browser.getTrackedRequests();
  const requests = next.slice(state.last);
  state.last = next.length;
  state.steps.push({ seq: (state.steps.at(-1)?.seq ?? 0) + 1, command: command.action, url, ok: response.ok, requests });
  if (state.steps.length > 256) state.steps.shift();
  return response;
}

function flowPath(name: string) {
  return join(stateDirectory(), '..', 'flows', `${name}.json`);
}

async function replay(browser: BrowserManager, path: string, flow: Flow, command: RunCommand) {
  const expected = new URL(flow.origin);
  if (command.origin && ![expected.hostname, expected.host, expected.origin].includes(command.origin)) throw new Error('Saved flow origin does not match');
  const grants = new Set(command.allowWrite?.split(',').map(id => id.trim()) ?? []);
  const params = { ...flow.params, ...command.params };
  const interpolate = (value: string) => value.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) =>
    Object.hasOwn(params, key) ? params[key] : (() => { throw new Error(`Missing flow parameter "${key}"`); })());
  const prepared = flow.requests.map(request => {
    const url = httpURL(interpolate(request.url));
    if (!url || url.origin !== expected.origin) throw new Error('Flow request must stay on the recorded origin');
    if (!isRead(request.method) && !grants.has('all') && !grants.has(request.id)) {
      const pending = approvals.get(browser) ?? new Map();
      if (pending.size === 16) pending.delete(pending.keys().next().value!);
      const confirmationId = randomUUID();
      pending.set(confirmationId, { path, flow, command: { ...command, allowWrite: [...grants, request.id].join(',') } });
      approvals.set(browser, pending);
      throw new Error(`Flow write "${request.id}" requires --allow-write or confirm ${confirmationId}`);
    }
    return { ...request, url: url.href, body: request.body === undefined ? undefined : interpolate(request.body) };
  });
  const results = [];
  let output: unknown;
  const deadline = Date.now() + (command.timeout ?? 15_000);
  for (const request of prepared) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('Flow replay timed out');
    const response = await browser.getContext().request.fetch(request.url, { method: request.method, data: request.body,
      ...(request.contentType ? { headers: { 'content-type': request.contentType } } : {}),
      maxRedirects: 0, maxRetries: 0, timeout });
    try {
      if (!response.ok()) throw new Error(`Flow request "${request.id}" returned HTTP ${response.status()}`);
      results.push({ id: request.id, status: response.status(), ok: true, method: 'browser' });
      if (flow.output === request.id) {
        const text = await response.text();
        if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('Flow output exceeds 2 MiB');
        try { output = JSON.parse(text); } catch { output = text; }
      }
    } finally { await response.dispose(); }
  }
  if (Array.isArray(output)) {
    const filters = Object.entries(command.where ?? {});
    const fields = command.fields?.split(',').map(key => key.trim());
    output = output.filter(value => filters.every(([key, expected]) => value && String(value[key]) === expected))
      .slice(0, command.limit ?? output.length)
      .map(value => fields && value && typeof value === 'object'
        ? Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])) : value);
  }
  await writeStateJSON(path, { ...flow, verified: true });
  return { ok: true, name: flow.name, output, requests: results, verified: true };
}

export async function runFlowCommand(browser: BrowserManager, command: FlowCommand) {
  if (command.action === 'flow_list') {
    const dir = dirname(flowPath('unused'));
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const names = new Set(entries.filter(entry => entry.isFile() && /\.json(?:\.enc)?$/.test(entry.name))
      .map(entry => entry.name.replace(/\.json(?:\.enc)?$/, '')));
    const flows = await Promise.all([...names].sort().map(async name => {
      const { data } = await readStateJSON(flowPath(name));
      const parsed = flowSchema.parse(data);
      return { name, origin: parsed.origin, description: parsed.description, verified: parsed.verified, params: Object.keys(parsed.params) };
    }));
    return { flows: flows.filter(flow => !command.origin || [flow.origin, new URL(flow.origin).hostname, new URL(flow.origin).host].includes(command.origin)) };
  }
  if (command.action === 'flow_run') {
    const path = flowPath(command.name);
    const { data } = await readStateJSON(path);
    return replay(browser, path, flowSchema.parse(data), command);
  }
  const state = usedFlows.get(browser);
  if (!state) throw new Error('This session is not capturing flows. Use --capture flow.');
  if (command.action === 'flow_steps') {
    return { steps: state.steps.map(step => ({ ...step, requests: step.requests.length })) };
  }
  const range = state.steps.filter(step => step.ok && step.seq >= (command.from ?? 1) && step.seq <= (command.to ?? Infinity));
  const requests: Request[] = range.flatMap(step => step.requests.flatMap((request, index) => {
    const url = httpURL(request.url);
    if (!url || url.origin !== state.origin || !['fetch', 'xhr'].includes(request.resourceType)) return [];
    if ([...url.searchParams.keys()].some(key => /token|auth|secret|password|api.?key/i.test(key))) return [];
    const body = request.postData ?? undefined;
    if (body && /password|authorization|api.?key|access.?token|client.?secret/i.test(body)) return [];
    return [{ id: `s${step.seq}r${index + 1}`, url: url.href, method: request.method,
      contentType: request.requestHeaders['content-type'], body }];
  }));
  const output = command.output ?? requests.at(-1)?.id;
  if (!output || !requests.some(request => request.id === output)) throw new Error('No matching same-origin fetch or XHR was captured');
  const path = flowPath(command.name);
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const flow = flowSchema.parse({ name: command.name, origin: state.origin, requests, output,
    description: command.description, params: command.params ?? {}, verified: false });
  await writeStateJSON(path, flow);
  return { saved: true, name: flow.name, origin: flow.origin, output, requests: requests.length,
    writes: requests.filter(request => !isRead(request.method)).map(({ id, method, url }) => ({ id, method, url })), verified: false };
}
