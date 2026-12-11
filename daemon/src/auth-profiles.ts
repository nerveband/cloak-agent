import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { z } from 'zod';
import { readStateJSON, writeStateJSON } from './state-files.js';

const profileSchema = z.object({
  name: z.string(), url: z.string().optional(), username: z.string(), password: z.string(),
  usernameSelector: z.string().optional(), passwordSelector: z.string().optional(), submitSelector: z.string().optional(),
});
type AuthProfile = z.infer<typeof profileSchema>;
type LoginOptions = Pick<AuthProfile, 'name' | 'url' | 'usernameSelector' | 'passwordSelector' | 'submitSelector'> & { noNavigate?: boolean };

function authDirectory() {
  return join(process.env.CLOAK_AGENT_INSTALL_DIR || join(homedir(), '.cloak-agent'), 'auth');
}

function profilePath(name: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid authentication profile name.');
  return join(authDirectory(), `${name}.json.enc`);
}

function parseLoginURL(value: string | undefined) {
  let url: URL;
  try { url = new URL(value ?? ''); }
  catch { throw new Error('The login URL must be an absolute HTTP or HTTPS URL.'); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Invalid login URL.');
  return url;
}

async function loadProfile(name: string): Promise<AuthProfile> {
  const { data } = await readStateJSON(profilePath(name));
  const profile = profileSchema.safeParse(data);
  if (!profile.success) throw new Error('The saved authentication profile is invalid.');
  return profile.data;
}

export async function saveAuthProfile(profile: AuthProfile) {
  if (profile.url) parseLoginURL(profile.url);
  if (!profile.password) throw new Error('A password is required.');
  await fs.mkdir(authDirectory(), { recursive: true, mode: 0o700 });
  await writeStateJSON(profilePath(profile.name), profileSchema.parse(profile), true);
  return { saved: profile.name };
}

export async function showAuthProfile(name: string) {
  const { password: _password, ...settings } = await loadProfile(name);
  return { ...settings, hasPassword: true };
}

export async function listAuthProfiles() {
  let entries;
  try { entries = await fs.readdir(authDirectory(), { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { profiles: [] };
    throw error;
  }
  const names = entries.filter(entry => entry.isFile() && /^[a-zA-Z0-9_-]+\.json\.enc$/.test(entry.name))
    .map(entry => entry.name.slice(0, -9)).sort();
  return { profiles: await Promise.all(names.map(showAuthProfile)) };
}

export async function deleteAuthProfile(name: string) {
  await fs.unlink(profilePath(name));
  return { deleted: name };
}

export async function loginWithProfile(page: Page, settings: LoginOptions) {
  const profile = await loadProfile(settings.name);
  const url = parseLoginURL(settings.url ?? profile.url);
  if (profile.url && parseLoginURL(profile.url).origin !== url.origin) {
    throw new Error('The login URL must use the origin saved with this authentication profile.');
  }
  if (!settings.noNavigate) await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  if (parseLoginURL(page.url()).origin !== url.origin) throw new Error('The login page is on a different origin.');

  const password = page.locator(settings.passwordSelector ?? profile.passwordSelector ?? 'input[type="password"]:visible').first();
  const fallbackUsername = 'input[autocomplete="username"]:visible, input[type="email"]:visible, input[name="username"]:visible, input[type="text"]:visible';
  const username = page.locator(settings.usernameSelector ?? profile.usernameSelector ?? fallbackUsername).first();
  const submitSelector = settings.submitSelector ?? profile.submitSelector;
  const handles = [];
  try {
    for (const locator of [username, password, ...(submitSelector ? [page.locator(submitSelector).first()] : [])]) {
      const handle = await locator.elementHandle({ timeout: 10000 });
      handles.push(handle);
      if (await handle.evaluate(node => node.ownerDocument.location.origin) !== url.origin) {
        throw new Error('The login page changed origin before authentication.');
      }
    }
    await handles[0].fill(profile.username);
    await handles[1].fill(profile.password);
    if (handles[2]) await handles[2].click();
    else await handles[1].press('Enter');
    return { loggedIn: true, name: profile.name, url: page.url() };
  } finally {
    await Promise.all(handles.map(handle => handle.dispose().catch(() => {})));
  }
}
