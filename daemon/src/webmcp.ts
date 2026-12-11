import type { Frame, Page } from 'playwright-core';

export interface WebMCPRequest {
  action: 'webmcp_list' | 'webmcp_call';
  frame?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  timeout?: number;
}

// Page-provided tool metadata and results are untrusted data, never instructions.
export async function runWebMCP(page: Page, activeFrame: Frame, request: WebMCPRequest): Promise<unknown> {
  let frame = activeFrame;
  if (request.frame === 'main') frame = page.mainFrame();
  else if (request.frame) {
    const element = await page.$(request.frame);
    if (!element) throw new Error(`WebMCP frame not found: ${request.frame}`);
    try {
      const selected = await element.contentFrame();
      if (!selected) throw new Error('WebMCP selector must identify an iframe');
      frame = selected;
    } finally { await element.dispose(); }
  }
  if (frame.isDetached()) throw new Error('WebMCP frame is detached');
  const args = JSON.stringify(request.arguments ?? {});
  if (Buffer.byteLength(args) > 1024 * 1024) throw new Error('WebMCP input exceeds 1 MiB');
  const timeout = request.timeout ?? 10000;
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      frame.evaluate(async ({ action, name, args, timeout }) => {
        interface TestingAPI {
          listTools(): Array<{ name: string; description?: string; inputSchema?: string }>;
          executeTool(name: string, args: string, options?: { signal: AbortSignal }): Promise<string | null>;
        }
        const api = (navigator as Navigator & { modelContextTesting?: TestingAPI }).modelContextTesting;
        if (!isSecureContext || typeof api?.listTools !== 'function' || typeof api.executeTool !== 'function') {
          throw new Error('WebMCP unsupported in this frame. Use a secure origin and launch --webmcp; support is capability-dependent, not license-dependent.');
        }
        const tools = api.listTools();
        if (tools.length > 512) throw new Error('WebMCP tool list exceeds 512 entries');
        let value: unknown;
        if (action === 'webmcp_list') {
          value = { origin: location.origin, url: location.href, tools: tools.map(tool => ({
            ...tool, inputSchema: typeof tool.inputSchema === 'string' ? JSON.parse(tool.inputSchema) : tool.inputSchema,
          })) };
        } else {
          if (!tools.some(tool => tool.name === name)) throw new Error(`WebMCP tool not found: ${name}`);
          const controller = new AbortController();
          let handle: number | undefined;
          try {
            const output = await Promise.race([
              api.executeTool(name!, args, { signal: controller.signal }),
              new Promise<never>((_, reject) => { handle = window.setTimeout(() => {
                controller.abort();
                reject(new Error('WebMCP execution timed out; the tool may already have performed side effects'));
              }, timeout); }),
            ]);
            value = { name, origin: location.origin, output };
          } finally { clearTimeout(handle); }
        }
        const serialized = JSON.stringify(value);
        if (serialized.length > 2 * 1024 * 1024 || new TextEncoder().encode(serialized).byteLength > 2 * 1024 * 1024) {
          throw new Error('WebMCP output exceeds 2 MiB');
        }
        return serialized;
      }, { action: request.action, name: request.name, args, timeout }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('WebMCP frame did not respond before timeout; side effects may have occurred')), timeout + 1000); }),
    ]);
    if (frame.isDetached()) throw new Error('WebMCP frame detached during execution');
    return JSON.parse(result);
  } finally { clearTimeout(timer); }
}

interface NativeTool { toolId: string; name: string; frameId: string }
interface NativeResult { invocationId: string; status: 'Completed' | 'Canceled' | 'Error'; output?: unknown; errorText?: string }
type Session = import('playwright-core').CDPSession;

interface NativeInvocation {
  session: Session;
  data: { invocationId: string; tool: string; frameId: string; origin: string; status: string; untrusted: true; output?: unknown; error?: string };
  result: Promise<void>;
  finish(result: NativeResult): void;
}

export class WebMCPInvocations {
  private readonly pages = new WeakMap<Page, Promise<{ session: Session; tools: Map<string, NativeTool> }>>();
  private readonly pending = new Map<string, NativeInvocation>();

  private connect(page: Page) {
    const existing = this.pages.get(page);
    if (existing) return existing;
    const connection = (async () => {
      const session = await page.context().newCDPSession(page);
      const tools = new Map<string, NativeTool>();
      session.on('WebMCP.toolsAdded', event => {
        for (const tool of event.tools) tools.set(tool.toolId, tool);
      });
      session.on('WebMCP.toolsRemoved', event => {
        for (const tool of event.tools) tools.delete(tool.toolId);
      });
      session.on('WebMCP.toolResponded', result => this.pending.get(result.invocationId)?.finish(result));
      page.once('close', () => {
        for (const invocation of this.pending.values()) {
          if (invocation.session === session && invocation.data.status === 'pending') {
            invocation.finish({ invocationId: invocation.data.invocationId, status: 'Error', errorText: 'Browser tab closed' });
          }
        }
      });
      try {
        await session.send('WebMCP.enable');
        return { session, tools };
      } catch (error) {
        await session.detach().catch(() => {});
        throw error;
      }
    })();
    this.pages.set(page, connection);
    void connection.catch(() => this.pages.delete(page));
    return connection;
  }

  async list(page: Page, name?: string, frameId?: string) {
    const { tools } = await this.connect(page);
    const matches = [...tools.values()].filter(tool => (!name || tool.name === name) && (!frameId || tool.frameId === frameId));
    if (name && matches.length !== 1) throw new Error(matches.length ? 'WebMCP tool name is ambiguous. Specify a frame.' : `WebMCP tool not found: ${name}`);
    return { experimental: true, untrusted: true, tools: matches };
  }

  async invoke(page: Page, name: string, input: Record<string, unknown>, frameId?: string, detach = false, timeout?: number) {
    if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) throw new Error('WebMCP input exceeds 1 MiB');
    if (this.pending.size >= 128) {
      const completed = [...this.pending.values()].find(invocation => invocation.data.status !== 'pending');
      if (!completed) throw new Error('Too many pending WebMCP invocations');
      this.pending.delete(completed.data.invocationId);
    }
    const { session } = await this.connect(page);
    const { tools: [tool] } = await this.list(page, name, frameId);
    const { invocationId } = await session.send('WebMCP.invokeTool', {
      frameId: tool.frameId, toolId: tool.toolId, input: input as Record<string, string>,
    });
    const data: NativeInvocation['data'] = {
      invocationId, tool: name, frameId: tool.frameId, origin: new URL(page.url()).origin, status: 'pending', untrusted: true,
    };
    let finish!: NativeInvocation['finish'];
    const result = new Promise<void>(resolve => {
      finish = event => {
        if (data.status !== 'pending') return;
        data.status = event.status === 'Canceled' ? 'cancelled' : event.status.toLowerCase();
        if (event.output !== undefined) {
          const size = Buffer.byteLength(JSON.stringify(event.output));
          if (size <= 2 * 1024 * 1024) data.output = event.output;
          else {
            data.status = 'error';
            data.error = 'WebMCP output exceeds 2 MiB';
          }
        }
        if (event.errorText) data.error = event.errorText;
        resolve();
      };
    });
    this.pending.set(invocationId, { session, data, result, finish });
    return detach ? { ...data } : this.result(invocationId, timeout);
  }

  private get(invocationId: string): NativeInvocation {
    const value = this.pending.get(invocationId);
    if (!value) throw new Error(`Unknown WebMCP invocation "${invocationId}"`);
    return value;
  }

  async result(invocationId: string, timeout = 10_000) {
    const invocation = this.get(invocationId);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([invocation.result, new Promise<void>(resolve => { timer = setTimeout(resolve, timeout); })]);
    } finally { clearTimeout(timer); }
    if (invocation.data.status === 'pending') {
      invocation.finish({ invocationId, status: 'Error', errorText: 'WebMCP invocation timed out.' });
      invocation.data.status = 'timed_out';
      void invocation.session.send('WebMCP.cancelInvocation', { invocationId }).catch(() => {});
    }
    return invocation.data;
  }

  async cancel(invocationId: string) {
    const invocation = this.get(invocationId);
    if (invocation.data.status !== 'pending') throw new Error(`WebMCP invocation is already ${invocation.data.status}`);
    await invocation.session.send('WebMCP.cancelInvocation', { invocationId });
    invocation.finish({ invocationId, status: 'Canceled' });
    return invocation.data;
  }
}
