import { copyFile } from 'node:fs/promises';

for (const asset of ['react-devtools-hook.js', 'react-diagnostics-LICENSE.txt']) {
  await copyFile(new URL(`../src/${asset}`, import.meta.url), new URL(`../dist/${asset}`, import.meta.url));
}
