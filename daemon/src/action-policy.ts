import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Command, Response } from './protocol.js';
import { actionSettings, errorResponse, successResponse } from './protocol.js';
import { normalizeDomains } from './domain-policy.js';

const policy = z.object({
  default: z.string().optional(), allow: z.array(z.string()).optional(),
  deny: z.array(z.string()).optional(), confirm: z.array(z.string()).optional(),
});

function actionsFor(command: Command) {
  const actions: string[] = [command.action];
  if (command.action === 'diff_url' || (['a11y', 'vitals', 'read', 'launch', 'tab_new'].includes(command.action)
    && 'url' in command && command.url)) actions.push('navigate');
  if (command.action.startsWith('getby') || command.action === 'nth') {
    const subaction = 'subaction' in command ? command.subaction : undefined;
    actions.push(subaction === 'text' ? 'gettext' : subaction ?? 'click');
  }
  return actions;
}

export class ActionPolicy {
  private path?: string;
  private categories = new Set<string>();
  domains?: string[];
  private pending = new Map<string, { command: Command; action: string; approved: Set<string>; expires: number }>();

  get controlsActions() { return !!this.path || this.categories.size > 0; }
  get enabled() { return this.controlsActions || !!this.domains; }

  async restore(file: string) {
    const raw = await readFile(file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (raw !== undefined) this.configure(actionSettings.parse(JSON.parse(raw)));
  }

  async save(file: string) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ allowedDomains: this.domains, actionPolicy: this.path,
        confirmActions: [...this.categories].join(',') }), { mode: 0o600, flag: 'wx' });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  configure(settings: Command['settings']): boolean {
    if (!settings) return false;
    const nextDomains = settings.allowedDomains ? normalizeDomains(settings.allowedDomains) : this.domains;
    const changedDomains = JSON.stringify(nextDomains) !== JSON.stringify(this.domains);
    const nextCategories = settings.confirmActions === undefined ? this.categories
      : new Set(settings.confirmActions.split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
    const changedCategories = this.categories.size !== nextCategories.size ||
      [...nextCategories].some(value => !this.categories.has(value));
    if (settings.actionPolicy !== undefined && this.path !== settings.actionPolicy ||
        changedCategories || changedDomains) this.pending.clear();
    this.path = settings.actionPolicy ?? this.path;
    this.categories = nextCategories;
    this.domains = nextDomains;
    return changedDomains;
  }

  async evaluate(command: Command, approved: Set<string>, extraActions: string[] = []): Promise<Response | undefined> {
    if (command.action === 'confirm' || command.action === 'deny') return undefined;
    const actions = [...actionsFor(command), ...extraActions];
    let rules: z.infer<typeof policy> | undefined;
    if (this.path) {
      try { rules = policy.parse(JSON.parse(await readFile(this.path, 'utf8'))); }
      catch {
        if (command.action === 'close') return undefined;
        return errorResponse(command.id, `Action '${command.action}' denied by policy: action policy failed to load (${this.path})`);
      }
    }
    for (const action of actions) {
      if (rules?.deny?.includes(action)) return errorResponse(command.id, `Action '${action}' denied by policy`);
      const defaultDeny = rules?.default?.toLowerCase() === 'deny' || rules?.default === undefined && !!rules?.allow?.length;
      if (defaultDeny && !rules?.allow?.includes(action) && !rules?.confirm?.includes(action)) {
        return errorResponse(command.id, `Action '${action}' denied by policy: action is not allowed`);
      }
    }
    if (command.dryRun) return undefined;
    const action = actions.find(name => !approved.has(name) && rules?.confirm?.includes(name)) ??
      actions.find(name => !approved.has(name) && this.categories.has(name));
    if (!action) return undefined;
    if (this.pending.size >= 32) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(command.id, { command: { ...command, settings: undefined }, action, approved, expires: Date.now() + 60_000 });
    return successResponse(command.id, { confirmation_required: true, confirmation_id: command.id, action });
  }

  async resolve(command: Extract<Command, { action: 'confirm' | 'deny' }>,
    dispatch: (command: Command, approved: Set<string>) => Promise<Response>): Promise<Response | undefined> {
    const pending = this.pending.get(command.confirmationId);
    if (!pending) return undefined;
    this.pending.delete(command.confirmationId);
    if (pending.expires <= Date.now()) return errorResponse(command.id, 'No pending confirmation');
    if (command.action === 'deny') return successResponse(command.id, { denied: true, action: pending.action });
    const result = await dispatch(pending.command, new Set([...pending.approved, pending.action]));
    return successResponse(command.id, { confirmed: true, action: pending.action,
      result: { ...result, success: result.ok } });
  }
}
