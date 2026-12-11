import fs from 'node:fs/promises';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { validateFilePath } from './errors.js';
import type { Command } from './protocol.js';

type StateFileCommand = Extract<Command, { action: 'state_list' | 'state_show' | 'state_rename' | 'state_clear' | 'state_clean' }>;

export function sessionNamespace(): string {
  let value = '';
  let separator = true;
  for (const rune of process.env.CLOAK_AGENT_NAMESPACE ?? '') {
    if (/[\p{L}\p{N}]/u.test(rune)) {
      value += [...rune.toLowerCase()][0];
      separator = false;
    } else if (!separator) {
      value += rune === '_' ? '_' : '-';
      separator = true;
    }
  }
  return value.replace(/[-_]+$/, '');
}

export function stateDirectory(): string {
  const root = process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent');
  const namespace = sessionNamespace();
  return namespace ? join(root, 'namespaces', namespace, 'sessions') : join(root, 'sessions');
}

export function statePath({ path, sessionName }: { path?: string; sessionName?: string }): string {
  if (!!path === !!sessionName) throw new Error('Provide exactly one state path or session name.');
  if (path) return validateFilePath(path);
  const name = sessionName!;
  if (!/^[a-zA-Z0-9_-]+(?:\.json(?:\.enc)?)?$/.test(name)) throw new Error('Invalid state name.');
  return join(stateDirectory(), /\.json(\.enc)?$/.test(name) ? name : `${name}.json`);
}

async function stateMetadata(path: string) {
  const stats = await fs.lstat(path);
  if (!stats.isFile()) throw new Error('State path must be a regular file.');
  return { filename: basename(path), path, size: stats.size, modified: Math.floor(stats.mtimeMs / 1000), encrypted: path.endsWith('.enc') };
}

async function managedFiles(directory: string) {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries.filter(entry => entry.isFile() && /^[a-zA-Z0-9_-]+\.json(?:\.enc)?$/.test(entry.name))
      .map(entry => join(directory, entry.name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function encryptionKey() {
  const secret = process.env.CLOAK_AGENT_ENCRYPTION_KEY ?? process.env.AGENT_BROWSER_ENCRYPTION_KEY;
  return secret ? createHash('sha256').update(secret).digest() : undefined;
}

export async function resolveStateFile(path: string): Promise<string> {
  if (path.endsWith('.enc')) return path;
  const alternatives = encryptionKey() ? [`${path}.enc`, path] : [path, `${path}.enc`];
  for (const candidate of alternatives) {
    try {
      await stateMetadata(candidate);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return path;
}

export async function readStateJSON(path: string): Promise<{ path: string; data: unknown }> {
  const selected = await resolveStateFile(path);
  await stateMetadata(selected);
  const buffer = await fs.readFile(selected);
  try {
    if (!selected.endsWith('.enc')) return { path: selected, data: JSON.parse(buffer.toString('utf8')) };
    const key = encryptionKey();
    if (!key || buffer.length < 28) throw new Error('Invalid encrypted state.');
    const decoder = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
    decoder.setAuthTag(buffer.subarray(-16));
    const plaintext = Buffer.concat([decoder.update(buffer.subarray(12, -16)), decoder.final()]);
    return { path: selected, data: JSON.parse(plaintext.toString('utf8')) };
  } catch {
    throw new Error('Could not read state. Check that the file and its encryption key are valid.');
  }
}

export async function writeStateJSON(path: string, data: unknown, requireEncryption = false): Promise<string> {
  const key = encryptionKey();
  if (!key && (path.endsWith('.enc') || requireEncryption)) {
    throw new Error('Set CLOAK_AGENT_ENCRYPTION_KEY before writing encrypted state.');
  }
  let contents = Buffer.from(JSON.stringify(data, null, 2));
  if (key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    contents = Buffer.concat([iv, cipher.update(contents), cipher.final(), cipher.getAuthTag()]);
    if (!path.endsWith('.enc')) path += '.enc';
  }
  const directory = await fs.mkdtemp(join(dirname(path), '.cloak-state-'));
  try {
    const temporary = join(directory, 'state');
    await fs.writeFile(temporary, contents, { mode: 0o600 });
    await fs.rename(temporary, path);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
  return path;
}

export async function executeStateFileAction(command: StateFileCommand) {
  const directory = stateDirectory();
  switch (command.action) {
    case 'state_list':
      return { directory, files: await Promise.all((await managedFiles(directory)).map(stateMetadata)) };
    case 'state_show': {
      const { path, data } = await readStateJSON(statePath(command));
      const metadata = await stateMetadata(path);
      const state = data as { cookies?: unknown[]; origins?: unknown[] };
      if (!Array.isArray(state?.cookies) || !Array.isArray(state?.origins)) throw new Error('Invalid browser state file.');
      const cookieCount = state.cookies.length;
      const originCount = state.origins.length;
      return { ...metadata, cookieCount, originCount, summary: `${cookieCount} cookies, ${originCount} origins` };
    }
    case 'state_rename': {
      const from = await resolveStateFile(statePath(command));
      const stem = statePath({ sessionName: command.newName }).replace(/\.enc$/, '');
      const to = from.endsWith('.enc') ? `${stem}.enc` : stem;
      await stateMetadata(from);
      await fs.rename(from, to);
      return { renamed: true, from, to };
    }
    case 'state_clear': {
      if (!!command.all === !!command.sessionName) throw new Error('Provide a session name or --all.');
      if (command.sessionName) {
        const path = await resolveStateFile(statePath(command));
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
