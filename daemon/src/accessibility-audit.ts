import axe from 'axe-core';
import type { CDPSession, Frame, Page } from 'playwright-core';

type FrameSpec = { selector: Array<string | string[]> };
type AuditWorld = { session: CDPSession; id: number };
const engine = `const saved = Object.getOwnPropertyDescriptor(window, 'axe');
const module = { exports: {} };
const define = undefined;
try { ${axe.source}\n } finally {
  if (saved) Object.defineProperty(window, 'axe', saved);
  else delete window.axe;
}
const audit = module.exports;`;

async function evaluate(world: AuditWorld, expression: string, returnByValue = true) {
  const { result, exceptionDetails } = await world.session.send('Runtime.evaluate', {
    contextId: world.id, expression, awaitPromise: true, returnByValue,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result;
}

async function isolatedWorld(session: CDPSession, frameId?: string): Promise<AuditWorld> {
  const frame = frameId ?? (await session.send('Page.getFrameTree')).frameTree.frame.id;
  const { executionContextId } = await session.send('Page.createIsolatedWorld', {
    frameId: frame, worldName: 'cloak-agent accessibility audit',
  });
  return { session, id: executionContextId };
}

export async function auditAccessibility(page: Page, tags?: string, selector?: string) {
  const options = {
    resultTypes: ['violations', 'incomplete'],
    iframes: false,
    ...(tags ? { runOnly: { type: 'tag', values: tags.split(',').map(tag => tag.trim()).filter(Boolean) } } : {}),
  };
  const optionsJSON = JSON.stringify(options);
  const sessions: CDPSession[] = [];
  async function attach(target: Page | Frame) {
    const session = await page.context().newCDPSession(target);
    sessions.push(session);
    return session;
  }
  const partials: unknown[] = [];
  async function visit(world: AuditWorld, frame: Frame, context?: unknown) {
    const scope = context ? JSON.stringify(context) : selector ? JSON.stringify(selector) : 'document';
    const { value } = await evaluate(world, `(async () => {
      ${engine}
      const context = ${scope};
      if (typeof context === 'string') {
        let element;
        try { element = document.querySelector(context); }
        catch { throw new Error('Invalid selector: ' + context); }
        if (!element) throw new Error('No element matches selector: ' + context);
      }
      const frames = audit.utils.getFrameContexts(context).map(child => child.frameContext);
      return JSON.stringify({ partial: await audit.runPartial(context, ${optionsJSON}), frames });
    })()`);
    const { partial, frames } = JSON.parse(value) as { partial: { frames: FrameSpec[] }; frames: unknown[] };
    partials.push(partial);

    for (const [index, frameSpec] of partial.frames.entries()) {
      const path = frameSpec.selector.at(-1);
      const selectors = typeof path === 'string' ? [path] : path;
      if (!selectors?.length) throw new Error('Accessibility audit could not resolve an iframe selector');
      const { objectId } = await evaluate(world, `(() => {
        let scope = document;
        let element;
        for (const selector of ${JSON.stringify(selectors)}) {
          element = scope?.querySelector(selector);
          scope = element?.shadowRoot;
        }
        return element;
      })()`, false);
      if (!objectId) throw new Error('Accessibility audit iframe was detached');
      let frameId: string | undefined;
      try {
        const { node } = await world.session.send('DOM.describeNode', { objectId, depth: 1 });
        frameId = node.contentDocument?.frameId ?? node.frameId;
      } finally {
        await world.session.send('Runtime.releaseObject', { objectId }).catch(() => {});
      }
      const owner = await frame.locator(selectors.join(' >> ')).elementHandle({ timeout: 2_000 });
      try {
        const child = await owner?.contentFrame();
        if (!child || !frameId) throw new Error('Accessibility audit iframe was detached');
        const childWorld = await isolatedWorld(world.session, frameId).catch(async () => isolatedWorld(await attach(child), frameId));
        await visit(childWorld, child, frames[index]);
      } finally {
        await owner?.dispose();
      }
    }
  }
  try {
    const root = await isolatedWorld(await attach(page));
    await visit(root, page.mainFrame());
    const { value } = await evaluate(root, `(async () => {
      ${engine}
      const result = await audit.finishRun(${JSON.stringify(partials)}, ${optionsJSON});
      const trim = (rules) => rules.map(rule => ({
        id: rule.id, impact: rule.impact || 'unknown', help: rule.help, helpUrl: rule.helpUrl,
        tags: rule.tags, nodeCount: rule.nodes.length,
        nodes: rule.nodes.slice(0, 10).map(node => ({
          target: node.target, html: (node.html || '').slice(0, 300),
          failureSummary: node.failureSummary || '',
        })),
      }));
      return {
        url: result.url, axeVersion: result.testEngine.version,
        counts: Object.fromEntries(['violations', 'incomplete', 'passes', 'inapplicable']
          .map(key => [key, result[key].length])),
        violations: trim(result.violations), incomplete: trim(result.incomplete),
      };
    })()`);
    return value;
  } finally {
    await Promise.allSettled(sessions.map(session => session.detach()));
  }
}
