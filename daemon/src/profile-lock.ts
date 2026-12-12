import * as fs from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Backend } from './backends.js';

const LOCK_NAME = '.cloak-agent.lock';

export interface ProfileLock {
  readonly path: string;
  release(): Promise<void>;
}

interface LockRecord {
  pid: number;
  backend: Backend;
  session?: string;
  startedAt: string;
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readRecord(path: string): Promise<LockRecord | null> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as LockRecord;
  } catch {
    return null;
  }
}

/**
 * Take an exclusive lock next to a persistent profile. A crashed owner leaves
 * a record whose PID is gone, so the next launch reclaims it. Distinct profile
 * directories use distinct lock files and run together.
 */
export async function acquireProfileLock(
  profileDir: string,
  owner: { backend: Backend; session?: string },
): Promise<ProfileLock> {
  await fs.mkdir(profileDir, { recursive: true, mode: 0o700 });
  const path = join(profileDir, LOCK_NAME);
  const record: LockRecord = {
    pid: process.pid,
    backend: owner.backend,
    session: owner.session,
    startedAt: new Date().toISOString(),
  };
  const payload = `${JSON.stringify(record)}\n`;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fs.open(path, 'wx', 0o600);
      try {
        await handle.writeFile(payload);
      } finally {
        await handle.close();
      }
      let released = false;
      return {
        path,
        async release() {
          if (released) return;
          released = true;
          const current = await readRecord(path);
          if (current && current.pid !== process.pid) return;
          await fs.unlink(path).catch(() => {});
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const current = await readRecord(path);
      if (current && isAlive(current.pid)) {
        throw new Error(`Profile ${profileDir} is in use by process ${current.pid}${current.session ? ` (session ${current.session})` : ''} on the ${current.backend} backend. Close that session or choose another profile.`);
      }
      await fs.unlink(path).catch(() => {});
    }
  }
  throw new Error(`Could not lock profile ${profileDir}.`);
}

/** Remove a lock this process left behind on an abrupt exit path. */
export function releaseProfileLockSync(lock: ProfileLock | undefined): void {
  if (!lock) return;
  try {
    unlinkSync(lock.path);
  } catch {
    // already released or never created
  }
}
