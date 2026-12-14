import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acquireProfileLock, profileOwner } from '../src/profile-lock.js';
import { copyProfile } from '../src/profile-snapshot.js';
import { parseCommand, dumpSchema } from '../src/protocol.js';
import { buildLaunchOptions } from '../src/launch-options.js';
import { executeCommand } from '../src/actions.js';
import { BrowserManager } from '../src/browser.js';

const root = await mkdtemp(join(tmpdir(), 'profile-test-'));
const dir = join(root, 'profiles', 'org');
const owner = { backend: 'cloakbrowser', session: 'writer' } as const;

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it('hands off to a waiter and ignores a second release from the old writer', async () => {
  const first = await acquireProfileLock(dir, owner);
  const next = acquireProfileLock(dir, { ...owner, session: 'next' }, 1000);
  await first.release();
  const second = await next;
  await first.release();
  expect(profileOwner(dir)?.session).toBe('next');
  await second.release();
  expect(await readdir(dir)).toEqual([]);
});

it('reports the active writer and a retryable deadline through the action handler', async () => {
  vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', root);
  const lock = await acquireProfileLock(dir, owner);
  const browser = new BrowserManager();
  const details = { ...owner, pid: process.pid };
  expect(await executeCommand(browser, { id: 'a', action: 'profile_list' }))
    .toMatchObject({ data: { locks: [{ name: 'org', ...details }] } });
  vi.spyOn(browser, 'launch').mockImplementation(async options => {
    await acquireProfileLock(dir, owner, options?.waitLockMs);
  });
  expect(await executeCommand(browser, { id: 'b', action: 'launch', profile: 'org', waitLockMs: 10 }))
    .toMatchObject({ ok: false, code: 'profile_lock_timeout', retryable: true, details: { owner: details } });
  await lock.release();
});

it('recovers even if a previous stale lock reclaimer crashed', async () => {
  await mkdir(dir, { recursive: true });
  for (const suffix of ['', '.reclaim']) {
    await writeFile(join(dir, '.cloak-agent.lock' + suffix), JSON.stringify({ pid: 2147483647 }));
  }
  const lock = await acquireProfileLock(dir, owner);
  expect(profileOwner(dir)?.pid).toBe(process.pid);
  await lock.release();
});

it('copies independent state alongside a writer and skips links, locks and caches', async () => {
  const lock = await acquireProfileLock(dir, owner);
  await mkdir(join(dir, 'Default', 'Cache'), { recursive: true });
  await writeFile(join(dir, 'Default', 'Cookies'), 'original');
  await writeFile(join(dir, 'Default', 'LOCK'), '');
  await symlink(dir, join(dir, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');
  const clones = await Promise.all(['one', 'two'].map(async name => {
    const copy = join(root, name);
    await mkdir(copy);
    await copyProfile(dir, copy);
    expect(await readdir(copy)).toEqual(['Default']);
    expect(await readdir(join(copy, 'Default'))).toEqual(['Cookies']);
    return copy;
  }));
  await writeFile(join(clones[0], 'Default', 'Cookies'), 'changed');
  for (const path of [dir, clones[1]]) {
    expect(await readFile(join(path, 'Default', 'Cookies'), 'utf8')).toBe('original');
  }
  expect(profileOwner(dir)?.session).toBe('writer');
  await lock.release();
});

it('exposes launch fields and rejects conflicting JSON options', async () => {
  const parse = (fields: object) => parseCommand(JSON.stringify({ id: 'c', action: 'launch', ...fields }));
  for (const fields of [{ profileReadonly: true }, { waitLockMs: 1 }, { profile: 'org', waitLockMs: -1 },
    { profile: 'org', waitLockMs: 0, profileReadonly: true }]) expect(parse(fields).ok).toBe(false);
  const fields = { profile: 'org', profileReadonly: true };
  const parsed = parse(fields);
  if (!parsed.ok || parsed.command.action !== 'launch') throw new Error('invalid launch');
  expect(await buildLaunchOptions(parsed.command)).toMatchObject(fields);
  expect(JSON.stringify(dumpSchema('launch'))).toContain('waitLockMs');
});
