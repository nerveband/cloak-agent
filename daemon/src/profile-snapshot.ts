import { constants } from 'node:fs';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const ignored = new Set([
  'LOCK', 'DevToolsActivePort', 'Cache', 'Code Cache', 'GPUCache', 'ShaderCache',
  'GrShaderCache', 'DawnCache', 'CacheStorage', 'Crashpad', 'BrowserMetrics',
]);

export async function copyProfile(source: string, destination: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const name = entry.name;
    if (ignored.has(name) || name.startsWith('.cloak-agent.lock') || name.startsWith('Singleton')) continue;
    const from = join(source, name);
    const to = join(destination, name);
    try {
      if (entry.isDirectory()) {
        await mkdir(to, { mode: 0o700 });
        await copyProfile(from, to);
      } else if (entry.isFile()) {
        // FICLONE falls back to a regular copy on filesystems without reflinks.
        await copyFile(from, to, constants.COPYFILE_FICLONE);
      }
    } catch (error) {
      // A running browser can rotate or delete files while we copy.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
