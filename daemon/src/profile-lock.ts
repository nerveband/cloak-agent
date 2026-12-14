import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Backend } from './backends.js';

const LOCK_NAME = '.cloak-agent.lock';

export interface ProfileLock {
  readonly path: string;
  release(): Promise<void>;
  releaseSync(): void;
}

interface LockRecord {
  pid: number;
  backend: Backend;
  session?: string;
  startedAt: string;
  token: string;
}

export class ProfileLockTimeout extends Error {
  constructor(readonly owner: LockRecord, message: string) {
    super(message);
  }
}

function liveOwner(path: string): LockRecord | null | undefined {
  try {
    const record: LockRecord = JSON.parse(readFileSync(path, 'utf8'));
    if (!Number.isInteger(record?.pid) || record.pid <= 0) return null;
    try {
      process.kill(record.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    }
    return record;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (error instanceof SyntaxError || code === 'ESRCH') return null;
    throw error;
  }
}

export function profileOwner(directory: string) {
  return liveOwner(join(directory, LOCK_NAME));
}

function remove(path: string) {
  try { unlinkSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

// Publish a fully written record atomically. Only stale recovery needs a
// second lock. Recheck under it so two reclaimers cannot evict a new owner.
function claim(candidate: string, path: string): LockRecord | null {
  try {
    linkSync(candidate, path);
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const current = liveOwner(path);
  if (current) return current;
  const guard = path + '.reclaim';
  const busy = claim(candidate, guard);
  if (busy) return busy;
  try {
    const owner = liveOwner(path);
    if (owner) return owner;
    if (owner === null) remove(path);
  } finally {
    remove(guard);
  }
  return claim(candidate, path);
}

export async function acquireProfileLock(
  profileDir: string,
  owner: { backend: Backend; session?: string },
  waitMs = 0,
): Promise<ProfileLock> {
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const path = join(profileDir, LOCK_NAME);
  const record: LockRecord = { ...owner, pid: process.pid, startedAt: new Date().toISOString(), token: randomUUID() };
  const candidate = path + '.' + record.token;
  const deadline = performance.now() + waitMs;
  writeFileSync(candidate, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    for (;;) {
      const current = claim(candidate, path);
      if (!current) {
        const releaseSync = () => {
          if (liveOwner(path)?.token === record.token) remove(path);
        };
        return { path, releaseSync, async release() { releaseSync(); } };
      }
      const message = `Profile ${profileDir} is in use by process ${current.pid}${current.session ? ` (session ${current.session})` : ''} on the ${current.backend} backend.`;
      if (!waitMs) throw new Error(message + ' Close that session or choose another profile.');
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new ProfileLockTimeout(current, `Timed out after ${waitMs}ms. ${message}`);
      await sleep(Math.min(100, remaining));
    }
  } finally {
    remove(candidate);
  }
}
