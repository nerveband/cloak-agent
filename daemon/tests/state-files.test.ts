import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { executeStateFileAction, stateDirectory, statePath } from '../src/state-files.js';
import { parseCommand } from '../src/protocol.js';

it('manages only named state files and summarizes without serving cookie values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cloak-state-files-'));
  vi.stubEnv('CLOAK_AGENT_INSTALL_DIR', root);
  const id = 'test';
  try {
    expect(await executeStateFileAction({ id, action: 'state_list' })).toMatchObject({ files: [] });
    await mkdir(stateDirectory());
    const path = statePath({ sessionName: 'sample' });
    await writeFile(path, JSON.stringify({ cookies: [{ name: 'test', value: 'private-value' }], origins: [] }));
    const unrelated = join(stateDirectory(), 'notes.txt');
    await writeFile(unrelated, 'keep');
    expect(await executeStateFileAction({ id, action: 'state_list' })).toMatchObject({ files: [{ filename: 'sample.json' }] });
    const summary = await executeStateFileAction({ id, action: 'state_show', sessionName: 'sample' });
    expect(summary).toMatchObject({ cookieCount: 1, originCount: 0 });
    expect(JSON.stringify(summary)).not.toContain('private-value');
    expect(parseCommand(JSON.stringify({ id, action: 'state_clear', sessionName: '../sample' })).ok).toBe(false);
    const older = statePath({ sessionName: 'older' });
    await executeStateFileAction({ id, action: 'state_rename', sessionName: 'sample', newName: 'older' });
    await utimes(older, new Date(0), new Date(0));
    await writeFile(path, '{}');
    expect(await executeStateFileAction({ id, action: 'state_clean', days: 30 })).toEqual({ cleaned: 1, keptCount: 1, days: 30 });
    expect(await executeStateFileAction({ id, action: 'state_clear', all: true })).toEqual({ deleted: 1 });
    expect(await readFile(unrelated, 'utf8')).toBe('keep');
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
