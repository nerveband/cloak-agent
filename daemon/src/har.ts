import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { validateFilePath } from './errors.js';

type ContentMode = 'all' | 'text' | 'none';
type Capture = {
  mode: ContentMode;
  directory: string;
  phase: 'starting' | 'recording' | 'saving' | 'ready';
  onClose?: () => void;
};
const captures = new WeakMap<BrowserContext, Capture>();

function discard(context: BrowserContext, capture: Capture) {
  if (captures.get(context) === capture) captures.delete(context);
  return fs.rm(capture.directory, { recursive: true, force: true });
}

export async function startHAR(context: BrowserContext, mode: ContentMode = 'text') {
  if (captures.has(context)) throw new Error('A HAR recording is already active or awaiting export.');
  const capture: Capture = { mode, directory: '', phase: 'starting' };
  captures.set(context, capture);
  const onClose = () => { void discard(context, capture).catch(() => {}); };
  try {
    capture.directory = await fs.mkdtemp(join(tmpdir(), 'cloak-har-'));
    capture.onClose = onClose;
    context.once('close', onClose);
    await context.tracing.startHar(join(capture.directory, 'capture.har'), {
      content: mode === 'none' ? 'omit' : 'embed',
    });
    capture.phase = 'recording';
  } catch (error) {
    context.off('close', onClose);
    if (capture.directory) await discard(context, capture);
    else captures.delete(context);
    throw error;
  }
}

function isTextMimeType(mimeType: string): boolean {
  const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
  return mime.startsWith('text/') || mime.endsWith('+json') || mime.endsWith('+xml') ||
    /^application\/(json|xml|javascript|x-javascript|ecmascript|x-www-form-urlencoded|graphql)$/.test(mime);
}

export async function stopHAR(context: BrowserContext, outputPath?: string) {
  const capture = captures.get(context);
  if (!capture) throw new Error('No HAR recording is active.');
  if (capture.phase === 'starting' || capture.phase === 'saving') {
    throw new Error('A HAR start or export is already in progress.');
  }

  const defaultDirectory = join(process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent'), 'tmp', 'har');
  const path = validateFilePath(outputPath ?? join(defaultDirectory, `har-${Date.now()}.har`));
  const needsStop = capture.phase === 'recording';
  capture.phase = 'saving';
  let published = false;
  let stopped = !needsStop;
  try {
    if (needsStop) {
      await context.tracing.stopHar();
      stopped = true;
    }
    const har = JSON.parse(await fs.readFile(join(capture.directory, 'capture.har'), 'utf8'));
    if (capture.mode === 'text') {
      for (const entry of har.log.entries) {
        const content = entry.response.content;
        if (!isTextMimeType(content.mimeType)) {
          delete content.text;
          delete content.encoding;
        }
      }
    }
    if (!outputPath) await fs.mkdir(defaultDirectory, { recursive: true, mode: 0o700 });
    const outputDirectory = await fs.mkdtemp(join(dirname(path), '.cloak-har-'));
    try {
      const temporary = join(outputDirectory, 'capture.har');
      await fs.writeFile(temporary, JSON.stringify(har, null, 2), { mode: 0o600 });
      await fs.rename(temporary, path);
      published = true;
    } finally {
      await fs.rm(outputDirectory, { recursive: true, force: true });
    }
    return { path, requestCount: har.log.entries.length };
  } finally {
    if (published) {
      if (capture.onClose) context.off('close', capture.onClose);
      await discard(context, capture);
    } else {
      capture.phase = stopped ? 'ready' : 'recording';
    }
  }
}
