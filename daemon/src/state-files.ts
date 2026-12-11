import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { validateFilePath } from './errors.js';
import type { Command } from './protocol.js';

type StateFileCommand = Extract<Command, { action: 'state_list' | 'state_show' | 'state_rename' | 'state_clear' | 'state_clean' }>;

export function stateDirectory(): string {
  return join(process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent'), 'sessions');
}

export function statePath({ path, sessionName }: { path?: string; sessionName?: string }): string {
  if (!!path === !!sessionName) throw new Error('Provide exactly one state path or session name.');
  if (path) return validateFilePath(path);
  const name = sessionName!;
  return join(stateDirectory(), name.endsWith('.json') ? name : `${name}.json`);
}

async function stateMetadata(path: string) {
  const stats = await fs.lstat(path);
  if (!stats.isFile()) throw new Error('State path must be a regular file.');
  return { filename: basename(path), path, size: stats.size, modified: Math.floor(stats.mtimeMs / 1000), encrypted: false };
}

async function managedFiles(directory: string) {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries.filter(entry => entry.isFile() && /^[a-zA-Z0-9_-]+\.json$/.test(entry.name))
      .map(entry => join(directory, entry.name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function executeStateFileAction(command: StateFileCommand) {
  const directory = stateDirectory();
  switch (command.action) {
    case 'state_list':
      return { directory, files: await Promise.all((await managedFiles(directory)).map(stateMetadata)) };
    case 'state_show': {
      const path = statePath(command);
      const metadata = await stateMetadata(path);
      let state: { cookies?: unknown[]; origins?: unknown[] };
      try {
        state = JSON.parse(await fs.readFile(path, 'utf8'));
        if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) throw new Error();
      } catch {
        throw new Error('Could not read a valid browser state file.');
      }
      const cookieCount = state.cookies.length;
      const originCount = state.origins.length;
      return { ...metadata, cookieCount, originCount, summary: `${cookieCount} cookies, ${originCount} origins` };
    }
    case 'state_rename': {
      const from = statePath(command);
      const to = statePath({ sessionName: command.newName });
      await stateMetadata(from);
      await fs.rename(from, to);
      return { renamed: true, from, to };
    }
    case 'state_clear': {
      if (!!command.all === !!command.sessionName) throw new Error('Provide a session name or --all.');
      if (command.sessionName) {
        const path = statePath(command);
        await stateMetadata(path);
        await fs.unlink(path);
        return { deleted: path };
      }
      const paths = await managedFiles(directory);
      for (const path of paths) await fs.unlink(path);
      return { deleted: paths.length };
    }
    case 'state_clean': {
      const cutoff = Date.now() - command.days * 86400000;
      const paths = await managedFiles(directory);
      let cleaned = 0;
      for (const path of paths) {
        if ((await fs.lstat(path)).mtimeMs < cutoff) {
          await fs.unlink(path);
          cleaned++;
        }
      }
      return { cleaned, keptCount: paths.length - cleaned, days: command.days };
    }
  }
}
