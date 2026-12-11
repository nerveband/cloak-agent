import { selectors, type Page, type Frame, type JSHandle, type Locator } from 'playwright-core';

// ARIA snapshot engine — parses Playwright's accessibility tree and assigns
// @ref IDs to interactive elements so AI agents can target them with minimal tokens.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RefData {
  selector: string;
  role: string;
  name?: string;
  nth?: number;
}

export interface SnapshotOptions {
  urls?: boolean;
  cursor?: boolean;
  selector?: string;
  interactive?: boolean;
  compact?: boolean;
  maxDepth?: number;
}

export interface SnapshotStats {
  lines: number;
  chars: number;
  tokens: number;
  refs: number;
  interactive: number;
}

// ---------------------------------------------------------------------------
// Ref counter
// ---------------------------------------------------------------------------

let refCounter = 0;

export function resetRefs(): void {
  refCounter = 0;
}

export function nextRef(): string {
  refCounter++;
  return `e${refCounter}`;
}

// ---------------------------------------------------------------------------
// Role classifications
// ---------------------------------------------------------------------------

export const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'listbox',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'searchbox',
  'slider', 'spinbutton', 'switch', 'tab', 'treeitem',
]);

export const CONTENT_ROLES = new Set([
  'heading', 'cell', 'gridcell', 'columnheader', 'rowheader', 'listitem',
  'article', 'region', 'main', 'navigation',
]);

export const STRUCTURAL_ROLES = new Set([
  'generic', 'group', 'list', 'table', 'row', 'rowgroup', 'grid',
  'treegrid', 'menu', 'menubar', 'toolbar', 'tablist', 'tree',
  'directory', 'document', 'application', 'presentation', 'none',
]);

// ---------------------------------------------------------------------------
// Selector builder
// ---------------------------------------------------------------------------

export function buildSelector(role: string, name?: string): string {
  if (name) {
    return `getByRole('${role}', { name: ${JSON.stringify(name)}, exact: true })`;
  }
  return `getByRole('${role}')`;
}

// ---------------------------------------------------------------------------
// Role+name deduplication tracker
// ---------------------------------------------------------------------------

export interface RoleNameTracker {
  counts: Map<string, number>;
  refsByKey: Map<string, string[]>;
}

export function createRoleNameTracker(): RoleNameTracker {
  return {
    counts: new Map(),
    refsByKey: new Map(),
  };
}

function trackRoleName(tracker: RoleNameTracker, role: string, name: string | undefined, refId: string): number {
  const key = `${role}::${name ?? ''}`;
  const count = (tracker.counts.get(key) ?? 0) + 1;
  tracker.counts.set(key, count);

  const refs = tracker.refsByKey.get(key) ?? [];
  refs.push(refId);
  tracker.refsByKey.set(key, refs);

  return count;
}

// ---------------------------------------------------------------------------
// Remove nth from non-duplicates
// ---------------------------------------------------------------------------

export function removeNthFromNonDuplicates(
  refs: Record<string, RefData>,
  tracker: RoleNameTracker,
): void {
  for (const [key, count] of tracker.counts) {
    if (count === 1) {
      const refIds = tracker.refsByKey.get(key);
      if (refIds) {
        for (const refId of refIds) {
          if (refs[refId]) {
            delete refs[refId].nth;
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Parse a single ARIA tree line
// ---------------------------------------------------------------------------

const LINE_RE = /^(\s*-\s*)([\w-]+)(?:\s+"((?:[^"\\]|\\.)*)")?/;

interface ParsedLine {
  role: string;
  name?: string;
  depth: number;
}

function parseLine(line: string): ParsedLine | null {
  const m = line.match(LINE_RE);
  if (!m) return null;
  // Depth is determined by leading whitespace (each level = 2 spaces typically)
  const leadingSpaces = m[1].indexOf('-');
  const depth = Math.floor(leadingSpaces / 2);
  return {
    role: m[2],
    name: m[3] === undefined ? undefined : JSON.parse(`"${m[3]}"`),
    depth,
  };
}

// ---------------------------------------------------------------------------
// Main tree processor
// ---------------------------------------------------------------------------

export function processAriaTree(
  ariaTree: string,
  refs: Record<string, RefData>,
  options: SnapshotOptions = {},
): string {
  const lines = ariaTree.split('\n');
  const tracker = createRoleNameTracker();
  const outputLines: string[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;

    const parsed = parseLine(line);
    if (!parsed) {
      // Non-matching lines (e.g. "- paragraph: Some text") — keep them in
      // full mode, skip in interactive mode
      if (!options.interactive) {
        if (options.maxDepth !== undefined) {
          const leadingSpaces = line.match(/^(\s*)/)?.[1].length ?? 0;
          const depth = Math.floor(leadingSpaces / 2);
          if (depth > options.maxDepth) continue;
        }
        outputLines.push(line);
      }
      continue;
    }

    const { role, name, depth } = parsed;

    // maxDepth filter
    if (options.maxDepth !== undefined && depth > options.maxDepth) {
      continue;
    }

    const isInteractive = INTERACTIVE_ROLES.has(role);
    if (options.interactive && !isInteractive) continue;
    if (!options.interactive && options.compact && !name && STRUCTURAL_ROLES.has(role)) continue;
    if (!isInteractive && !(name !== undefined && CONTENT_ROLES.has(role))) {
      outputLines.push(line);
      continue;
    }
    const refId = nextRef();
    refs[refId] = {
      selector: buildSelector(role, name), role, ...(name !== undefined && { name }),
      nth: trackRoleName(tracker, role, name, refId),
    };
    outputLines.push(`${options.interactive ? line.trimStart() : line} [ref=${refId}]`);
  }

  removeNthFromNonDuplicates(refs, tracker);

  return outputLines.join('\n');
}

// ---------------------------------------------------------------------------
// Parse @ref argument
// ---------------------------------------------------------------------------

export function parseRef(arg: string): string | null {
  // @e1 → e1
  if (arg.startsWith('@')) {
    const rest = arg.slice(1);
    if (/^e\d+$/.test(rest)) return rest;
    return null;
  }
  // ref=e5 → e5
  if (arg.startsWith('ref=')) {
    const rest = arg.slice(4);
    if (/^e\d+$/.test(rest)) return rest;
    return null;
  }
  // bare e3 → e3
  if (/^e\d+$/.test(arg)) return arg;
  // anything else (CSS selectors, random text)
  return null;
}

// ---------------------------------------------------------------------------
// Snapshot stats
// ---------------------------------------------------------------------------

export function getSnapshotStats(
  tree: string,
  refs: Record<string, RefData>,
): SnapshotStats {
  const lines = tree.split('\n').filter((l) => l.length > 0);
  const chars = tree.length;
  const interactiveCount = Object.values(refs).filter((r) =>
    INTERACTIVE_ROLES.has(r.role),
  ).length;

  return {
    lines: lines.length,
    chars,
    tokens: Math.ceil(chars / 4),
    refs: Object.keys(refs).length,
    interactive: interactiveCount,
  };
}

// ---------------------------------------------------------------------------
// Enhanced snapshot (requires a Playwright Page)
// ---------------------------------------------------------------------------

// Keep ref registries in selector-engine closures and remote handles rather
// than adding properties or attributes to the page.
await selectors.register('cloakref', () => {
  const elements = new Map<string, Element>();
  let generation = '';
  let writes = 0;
  const query = (root: Node, selector: string): Element | null => {
    if (selector.startsWith('bind:') && root.nodeType === 1) {
      const [, nextGeneration, ref] = selector.split(':');
      if (generation !== nextGeneration) {
        generation = nextGeneration;
        elements.clear();
        writes = 0;
      }
      if (!elements.has(ref) && ++writes % 256 === 0) {
        for (const [id, element] of elements) {
          if (!element.isConnected) elements.delete(id);
        }
      }
      elements.set(ref, root as Element);
      return root as Element;
    }
    const element = elements.get(selector);
    if (!element) return null;
    if (!element.isConnected) {
      elements.delete(selector);
      return null;
    }
    return (root.nodeType === 9 ? element.ownerDocument === root : root.contains(element)) ? element : null;
  };
  return { query, queryAll(root: Node, selector: string) {
    const element = query(root, selector);
    return element ? [element] : [];
  } };
}, { contentScript: false });

const identities = new WeakMap<Page | Frame, { generation: number; handle: JSHandle<WeakMap<Element, string>> }>();

async function cursorSnapshot(scope: Locator, ids: JSHandle<WeakMap<Element, string>>,
  maxDepth: number | undefined, refs: Record<string, RefData>, generation: number): Promise<string> {
  const candidates = await scope.evaluateHandle((root, limit) => {
    const nativeSelector = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="textbox"]';
    const matches: Array<{ element: Element; kind: string; hints: string[]; name: string }> = [];
    function scan(element: Element, depth: number) {
      if ((limit !== undefined && limit < depth) || element.matches('[hidden],[aria-hidden="true"],[inert]')) return;
      const style = getComputedStyle(element);
      if (style.display === 'none') return;
      const pointer = style.cursor === 'pointer' && (!element.parentElement || getComputedStyle(element.parentElement).cursor !== 'pointer');
      const clickable = element.hasAttribute('onclick') || (element instanceof HTMLElement && element.onclick !== null);
      const tabindex = element.hasAttribute('tabindex') && element.getAttribute('tabindex') !== '-1';
      const editable = element.matches('[contenteditable="true"],[contenteditable=""]');
      if (style.visibility === 'visible' && (pointer || clickable || tabindex || editable) &&
          !element.closest(nativeSelector) && !element.querySelector(nativeSelector) &&
          element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0) {
        const hints = [];
        if (pointer) hints.push('cursor:pointer');
        if (clickable) hints.push('onclick');
        if (tabindex) hints.push('tabindex');
        if (editable) hints.push('contenteditable');
        const kind = pointer || clickable ? 'clickable' : editable ? 'editable' : 'focusable';
        matches.push({ element, kind, hints, name: (element.getAttribute('aria-label') ?? element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 100) });
      }
      for (const child of element.children) scan(child, depth + 1);
      if (element.shadowRoot) for (const child of element.shadowRoot.children) scan(child, depth + 1);
    }
    scan(root, 0);
    return matches;
  }, maxDepth);
  const lines = [];
  try {
    const length = await candidates.evaluate(items => items.length);
    for (let index = 0; index < length; index++) {
      const candidate = await candidates.getProperty(String(index));
      const element = await candidate.getProperty('element');
      try {
        const { ref, kind, name, hints } = await candidate.evaluate((item, { ids, proposed }) => {
          const ref = ids.get(item.element) ?? proposed;
          ids.set(item.element, ref);
          return { ref, kind: item.kind, name: item.name, hints: item.hints };
        }, { ids, proposed: nextRef() });
        if (refs[ref]) continue;
        await element.asElement()?.$$eval(`cloakref=bind:${generation}:${ref}`, () => null);
        refs[ref] = { role: 'generic', name, selector: `cloakref=${ref}` };
        lines.push(`- generic${name ? ` ${JSON.stringify(name)}` : ''} [ref=${ref}] ${kind} [${hints.join(', ')}]`);
      } finally {
        await element.dispose();
        await candidate.dispose();
      }
    }
  } finally {
    await candidates.dispose();
  }
  return lines.join('\n');
}

export async function getEnhancedSnapshot(
  page: Page | Frame,
  options: SnapshotOptions = {},
  generation = 0,
): Promise<{ tree: string; refs: Record<string, RefData> }> {
  let identity = identities.get(page);
  if (!identity || identity.generation !== generation) {
    await identity?.handle.dispose();
    identity = { generation, handle: await page.evaluateHandle(() => new WeakMap<Element, string>()) };
    identities.set(page, identity);
  }
  const locator = page.locator(options.selector ?? ':root');
  const scopes = options.selector ? await locator.all() : [locator];
  if (scopes.length === 0) throw new Error('Snapshot selector did not match any elements.');
  const refs: Record<string, RefData> = {};
  const trees: string[] = [];
  const ids = identity.handle;
  for (const scope of scopes) {
    const ariaTree = await scope.ariaSnapshot({ depth: options.maxDepth });
    const temporary: Record<string, RefData> = {};
    const tree = processAriaTree(ariaTree, temporary, options);
    const candidates = Object.entries(temporary);
    const replacements = new Map<string, string>();
    const batchSize = 24;
    for (let offset = 0; offset < candidates.length; offset += batchSize) {
      const batch = candidates.slice(offset, offset + batchSize);
      const bindings = await Promise.allSettled(batch.map(async ([candidate, data]) => {
        const role = data.role as Parameters<Locator['getByRole']>[0];
        const roleOptions = { name: data.name ?? '', exact: true };
        let target = scope.getByRole(role, roleOptions);
        // A selected root can itself be interactive.
        if (options.selector) target = scope.and(page.getByRole(role, roleOptions)).or(target);
        if (data.nth !== undefined) target = target.nth(data.nth - 1);
        const element = await target.elementHandle();
        try {
          const binding = await element.evaluate((node, { ids, proposed, includeHref }) => {
            const ref = ids.get(node) ?? proposed;
            ids.set(node, ref);
            return { ref, href: includeHref && node instanceof HTMLAnchorElement ? node.href : undefined };
          }, { ids, proposed: candidate, includeHref: options.urls && data.role === 'link' });
          // Bind the captured node itself, even if a new element takes its place.
          await element.$$eval(`cloakref=bind:${generation}:${binding.ref}`, () => null);
          return { candidate, data, ...binding };
        } finally {
          await element.dispose();
        }
      }));
      for (const binding of bindings) {
        if (binding.status === 'rejected') throw binding.reason;
        const { candidate, data, ref, href } = binding.value;
        refs[ref] = data;
        replacements.set(candidate, href ? `[ref=${ref}, url=${href}]` : `[ref=${ref}]`);
      }
    }
    if (tree) trees.push(tree.replace(/\[ref=(e\d+)\]$/gm, (match, candidate) => replacements.get(candidate) ?? match));
    if (options.cursor) {
      const cursor = await cursorSnapshot(scope, ids, options.maxDepth, refs, generation);
      if (cursor) trees.push(cursor);
    }
  }
  return { tree: trees.join('\n'), refs };
}
