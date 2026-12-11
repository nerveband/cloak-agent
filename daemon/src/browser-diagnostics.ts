import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import * as scripts from './react-diagnostics-scripts.js';

const enabledContexts = new WeakSet<BrowserContext>();
const measuredPages = new WeakSet<Page>();
const renderRecordings = new WeakMap<Page, { session: CDPSession; identifier: string }>();

export async function installReactDevTools(context: BrowserContext) {
  if (enabledContexts.has(context)) return;
  const content = await readFile(new URL('./react-devtools-hook.js', import.meta.url), 'utf8');
  await context.addInitScript({ content });
  await Promise.all(context.pages().map(page => page.evaluate(content)));
  enabledContexts.add(context);
}

interface ReactNode {
  id: number;
  type: number;
  name: string | null;
  key: string | null;
  parent: number;
}

export async function inspectReactTree(page: Page, json = false) {
  const nodes = JSON.parse(await page.evaluate<string>(scripts.TREE_SNAPSHOT.replace('{{PICK_RI}}', scripts.PICK_REACT_RENDERER))) as ReactNode[];
  if (json) return { nodes };

  const children = new Map<number, ReactNode[]>();
  for (const node of nodes) {
    const group = children.get(node.parent) ?? [];
    group.push(node);
    children.set(node.parent, group);
  }
  const lines = ['# React component tree', '# Columns: depth id parent name [key=...]'];
  const names: Record<number, string> = { 11: 'Root', 12: 'Suspense', 13: 'SuspenseList' };
  function walk(parent: number, depth: number) {
    for (const node of children.get(parent) ?? []) {
      const name = node.name ?? names[node.type] ?? `(${node.type})`;
      const key = node.key === null ? '' : ` key=${JSON.stringify(node.key)}`;
      lines.push(`${depth} ${node.id} ${node.parent || '-'} ${name}${key}`);
      walk(node.id, depth + 1);
    }
  }
  walk(0, 0);
  return { tree: lines.join('\n') };
}

export async function inspectReactFiber(page: Page, id: number) {
  return JSON.parse(await page.evaluate<string>(scripts.TREE_INSPECT
    .replace('{{PICK_RI}}', scripts.PICK_REACT_RENDERER).replaceAll('{{ID}}', String(id))));
}

export async function startReactRenders(page: Page) {
  let recording = renderRecordings.get(page);
  if (!recording) {
    const session = await page.context().newCDPSession(page);
    try {
      const { identifier } = await session.send('Page.addScriptToEvaluateOnNewDocument', { source: scripts.RENDERS_INIT });
      await page.evaluate(scripts.RENDERS_INIT);
      recording = { session, identifier };
      renderRecordings.set(page, recording);
    } catch (error) {
      await session.detach().catch(() => {});
      throw error;
    }
  }
  return { recording: true, identifier: recording.identifier, message: 'Interact with the page, then run react renders stop.' };
}

export async function stopReactRenders(page: Page, json = false) {
  const recording = renderRecordings.get(page);
  let data;
  try {
    data = JSON.parse(await page.evaluate<string>(scripts.RENDERS_STOP));
  } finally {
    if (recording) {
      renderRecordings.delete(page);
      await recording.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: recording.identifier }).catch(() => {});
      await recording.session.detach().catch(() => {});
    }
  }
  if (json) return data;
  const report = [
    `${data.totalRenders} renders across ${data.totalComponents} components in ${data.elapsed}s`,
    `FPS avg ${data.fps.avg}, min ${data.fps.min}, max ${data.fps.max}, drops ${data.fps.drops}`,
    ...data.components.slice(0, 50).map((component: { name: string; count: number; totalTime: number }) =>
      `${component.name}: ${component.count} renders, ${component.totalTime}ms`),
  ];
  return { report: report.join('\n') };
}

interface SuspenseBoundary {
  id: number;
  name: string | null;
  parentID: number;
  isSuspended: boolean;
  suspendedBy: unknown[];
  unknownSuspenders: unknown;
}

export async function inspectSuspense(page: Page, onlyDynamic = false, json = false) {
  const parsed = JSON.parse(await page.evaluate<string>(scripts.SUSPENSE_WALK.replace('{{PICK_RI}}', scripts.PICK_REACT_RENDERER))) as SuspenseBoundary[];
  const boundaries = onlyDynamic
    ? parsed.filter(boundary => boundary.parentID && (boundary.isSuspended || boundary.suspendedBy.length || boundary.unknownSuspenders))
    : parsed;
  if (json) return { boundaries };
  const report = boundaries.map(boundary =>
    `${boundary.id} ${boundary.name ?? 'Suspense'} ${boundary.isSuspended ? '(suspended)' : ''}`.trim());
  return { report: report.join('\n') || 'No Suspense boundaries found.' };
}

interface ReactTiming {
  label: string;
  startTime: number;
  endTime: number;
  track: string;
  trackGroup: string;
  color: string;
}

export async function measureVitals(page: Page, url?: string) {
  if (!measuredPages.has(page)) {
    await page.addInitScript({ content: scripts.VITALS_INIT });
    measuredPages.add(page);
  }
  if (url) await page.goto(url, { waitUntil: 'load' });
  else await page.reload({ waitUntil: 'load' });
  await setTimeout(3_000);
  const { cwv, timing, ttfb } = JSON.parse(await page.evaluate<string>(scripts.VITALS_READ));
  const round = (value: number) => Math.round(value * 100) / 100;
  const measurements = (timing as ReactTiming[]).filter(entry => entry.endTime > entry.startTime);
  const span = (start: number, end: number) => ({ startTime: round(start), endTime: round(end), duration: round(end - start) });
  const phases = measurements.filter(entry => entry.trackGroup === 'Scheduler ⚛')
    .map(entry => ({ label: entry.label, ...span(entry.startTime, entry.endTime) }));
  const hydrated = phases.filter(entry => entry.label === 'Hydrated');
  const hydration = hydrated.length ? span(Math.min(...hydrated.map(entry => entry.startTime)), Math.max(...hydrated.map(entry => entry.endTime))) : null;
  const hydratedComponents = measurements.filter(entry => entry.track === 'Components ⚛' && entry.color.startsWith('tertiary'))
    .map(entry => ({ name: entry.label, ...span(entry.startTime, entry.endTime) }))
    .sort((left, right) => right.duration - left.duration);
  return { url: page.url(), ttfb, lcp: cwv.lcp ?? null, cls: { score: round(cwv.cls ?? 0), entries: cwv.clsEntries ?? [] },
    fcp: cwv.fcp ?? null, inp: cwv.inp ?? null, hydration, phases, hydratedComponents };
}
