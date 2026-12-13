// daemon.ts — Unix socket server with session management for cloak-agent.
// The Go CLI connects to this daemon over a Unix socket (or TCP on Windows)
// and sends newline-delimited JSON commands.  The daemon manages the browser
// lifecycle via BrowserManager and dispatches actions via executeCommand.

import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

import { parseCommand, serializeResponse, successResponse, errorResponse, type Command, type Response } from './protocol.js';
import { flowPolicyActions, getPendingFlowWrite, getSavedFlow, observeFlow } from './flows.js';
import { saveAutomaticRestore } from './automatic-restore.js';
import { executeCommand } from './actions.js';
import { BrowserManager } from './browser.js';
import { StreamServer } from './stream-server.js';
import { ActionPolicy } from './action-policy.js';
import { assertDomain } from './domain-policy.js';
import { sessionNamespace } from './state-files.js';

// ---------------------------------------------------------------------------
// Session management
// ---------------------------------------------------------------------------

let currentSession: string = process.env.CLOAK_AGENT_SESSION || 'default';

export function setSession(session: string): void {
  currentSession = session;
}

export function getSession(): string {
  return currentSession;
}

// ---------------------------------------------------------------------------
// Directory helpers
// ---------------------------------------------------------------------------

/**
 * Application directory used for socket files, PID files, etc.
 * Prefers XDG_RUNTIME_DIR/cloak-agent, falls back to ~/.cloak-agent,
 * then to os.tmpdir()/cloak-agent.
 */
export function getAppDir(): string {
  if (process.platform !== 'win32' && process.env.XDG_RUNTIME_DIR) {
    return path.join(process.env.XDG_RUNTIME_DIR, 'cloak-agent');
  }
  const home = os.homedir();
  if (home) {
    return path.join(home, '.cloak-agent');
  }
  return path.join(os.tmpdir(), 'cloak-agent');
}

/**
 * Directory where socket files live.
 * Respects CLOAK_AGENT_SOCKET_DIR env override.
 */
export function getSocketDir(): string {
  const base = process.env.CLOAK_AGENT_SOCKET_DIR || getAppDir();
  const namespace = sessionNamespace();
  return namespace ? path.join(base, 'namespaces', namespace, 'run') : base;
}

/**
 * Hash a session name into a TCP port in the ephemeral range 49152-65535.
 * Used on Windows where Unix sockets are unavailable.
 */
export function getPortForSession(session: string): number {
  const namespace = sessionNamespace();
  if (namespace) session = `${namespace}:${session}`;
  const hash = crypto.createHash('sha256').update(session).digest();
  const value = hash.readUInt16BE(0);
  return 49152 + (value % (65535 - 49152 + 1));
}

/**
 * Return the socket path for a given session.
 * On Windows returns a TCP port number (as a number); on Unix returns a
 * filesystem path to the .sock file.
 */
export function getSocketPath(session?: string): string | number {
  const s = session ?? currentSession;
  if (process.platform === 'win32') {
    return getPortForSession(s);
  }
  return path.join(getSocketDir(), `${s}.sock`);
}

/**
 * PID file path for the daemon of a given session.
 */
export function getPidFile(session?: string): string {
  const s = session ?? currentSession;
  return path.join(getSocketDir(), `${s}.pid`);
}

/**
 * Stream port file path for a given session.
 */
export function getStreamPortFile(session?: string): string {
  const s = session ?? currentSession;
  return path.join(getSocketDir(), `${s}.stream`);
}

// ---------------------------------------------------------------------------
// Lifecycle helpers
// ---------------------------------------------------------------------------

/**
 * Check whether a daemon is already running for the given session by
 * reading the PID file and sending signal 0 to the process.
 */
export function isDaemonRunning(session?: string): boolean {
  const pidFile = getPidFile(session);
  try {
    const raw = fs.readFileSync(pidFile, 'utf-8').trim();
    const pid = parseInt(raw, 10);
    if (isNaN(pid)) return false;
    process.kill(pid, 0); // throws if process doesn't exist
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove stale socket, PID, and stream files for the given session.
 */
export function cleanupSocket(session?: string): void {
  const sockPath = getSocketPath(session);
  const pidFile = getPidFile(session);
  const streamFile = getStreamPortFile(session);

  for (const f of [sockPath, pidFile, streamFile]) {
    if (typeof f === 'string') {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore — file may not exist
      }
    }
  }
}

/**
 * Return connection info for the daemon of a given session.
 */
export function getConnectionInfo(session?: string): { type: 'unix'; path: string } | { type: 'tcp'; port: number } {
  const sockPath = getSocketPath(session);
  if (typeof sockPath === 'number') {
    return { type: 'tcp', port: sockPath };
  }
  return { type: 'unix', path: sockPath };
}

// ---------------------------------------------------------------------------
// HTTP method detection (security — reject browser requests)
// ---------------------------------------------------------------------------

const HTTP_METHODS = ['GET ', 'POST ', 'PUT ', 'DELETE ', 'PATCH ', 'HEAD ', 'OPTIONS ', 'CONNECT '];

function looksLikeHTTP(data: Buffer): boolean {
  const head = data.subarray(0, 8).toString('ascii');
  return HTTP_METHODS.some((m) => head.startsWith(m));
}

// ---------------------------------------------------------------------------
// Actions that don't require a running browser
// ---------------------------------------------------------------------------

const NO_BROWSER_ACTIONS = new Set(['launch', 'close', 'schema', 'profile_create', 'profile_list', 'runtime_status',
  'stealth_binary', 'stealth_license',
  'state_list', 'state_show', 'state_rename', 'state_clear', 'state_clean', 'har_stop',
  'flow_list', 'flow_steps', 'flow_save', 'session_info', 'stream_enable', 'stream_disable', 'stream_status', 'webmcp_cancel', 'webmcp_result',
  'confirm', 'deny', 'inspect', 'auth_save', 'auth_list', 'auth_show', 'auth_delete', 'credentials_set', 'credentials_get', 'credentials_list', 'credentials_delete']);

// ---------------------------------------------------------------------------
// Environment-driven launch options
// ---------------------------------------------------------------------------

function buildAutoLaunchOptions(): Record<string, unknown> {
  const opts: Record<string, unknown> = {};

  if (process.env.CLOAK_AGENT_HEADED) {
    opts.headless = false;
  }
  if (process.env.CLOAK_AGENT_BACKEND) {
    opts.backend = process.env.CLOAK_AGENT_BACKEND;
  }
  if (process.env.CLOAK_AGENT_EXECUTABLE_PATH) {
    opts.cloakbrowserPath = process.env.CLOAK_AGENT_EXECUTABLE_PATH;
  }
  if (process.env.CLOAK_AGENT_ALIASMODE_PATH) {
    opts.aliasmodePath = process.env.CLOAK_AGENT_ALIASMODE_PATH;
  }
  if (process.env.CLOAK_AGENT_APOSTATE_PATH) {
    opts.apostatePath = process.env.CLOAK_AGENT_APOSTATE_PATH;
  }
  if (process.env.CLOAK_AGENT_PROXY) {
    const proxyObj: Record<string, string> = { server: process.env.CLOAK_AGENT_PROXY };
    if (process.env.CLOAK_AGENT_PROXY_BYPASS) {
      proxyObj.bypass = process.env.CLOAK_AGENT_PROXY_BYPASS;
    }
    opts.proxy = proxyObj;
  }
  if (process.env.CLOAK_AGENT_ARGS) {
    opts.args = process.env.CLOAK_AGENT_ARGS.split(',').map((a) => a.trim()).filter(Boolean);
  }
  if (process.env.CLOAK_AGENT_USER_AGENT) {
    opts.userAgent = process.env.CLOAK_AGENT_USER_AGENT;
  }
  if (process.env.CLOAK_AGENT_PROFILE) {
    opts.profile = process.env.CLOAK_AGENT_PROFILE;
  }
  if (process.env.CLOAK_AGENT_STATE) {
    opts.storageState = process.env.CLOAK_AGENT_STATE;
  }
  if (process.env.CLOAK_AGENT_IGNORE_HTTPS_ERRORS) {
    opts.ignoreHTTPSErrors = true;
  }

  return opts;
}

// ---------------------------------------------------------------------------
// startDaemon
// ---------------------------------------------------------------------------

export interface DaemonOptions {
  session?: string;
}

export async function startDaemon(options?: DaemonOptions): Promise<void> {
  const session = options?.session ?? currentSession;

  // Ensure socket directory exists
  const socketDir = getSocketDir();
  fs.mkdirSync(socketDir, { recursive: true });

  // Clean stale socket/pid/stream files
  cleanupSocket(session);

  // Create browser manager
  const browserManager = new BrowserManager();
  const policy = new ActionPolicy();
  const policyFile = path.join(socketDir, `policy-${crypto.createHash('sha256').update(session).digest('hex')}.json`);
  policy.configure({
    allowedDomains: process.env.CLOAK_AGENT_ALLOWED_DOMAINS?.split(','),
    actionPolicy: process.env.CLOAK_AGENT_ACTION_POLICY,
    confirmActions: process.env.CLOAK_AGENT_CONFIRM_ACTIONS,
  });
  let policyUnreadable = false;
  await policy.restore(policyFile).catch(() => { policyUnreadable = true; });
  if (policy.enabled && !policyUnreadable) await policy.save(policyFile);
  let streamServer: StreamServer | null = new StreamServer(browserManager, 0, () => !policy.enabled);
  let streamPort: number | null = await streamServer.start();
  let explicitStream = false;
  let streamOperation = Promise.resolve();
  const streamStatus = () => ({ enabled: streamServer !== null, port: streamPort,
    connected: browserManager.isLaunched(), screencasting: browserManager.isScreencasting() });
  fs.writeFileSync(getStreamPortFile(session), String(streamPort), 'utf-8');

  let needsRestrictedRelaunch = false;
  let commandQueue: Promise<unknown> = Promise.resolve();
  const dispatch = async (command: Command, approved = new Set<string>()): Promise<Response> => {
    try {
      if (policyUnreadable && command.action !== 'close') {
        throw new Error('Stored action controls could not be read. Close this session to reset them.');
      }
      needsRestrictedRelaunch = policy.configure(command.settings) && browserManager.isLaunched() || needsRestrictedRelaunch;
      if (command.settings && policy.enabled) await policy.save(policyFile);
      if (policy.enabled) await browserManager.stopInspection();
      if (needsRestrictedRelaunch && browserManager.isLaunched() && !command.dryRun) {
        await browserManager.close({ preserveLaunchOptions: true });
      }
      const blocked = await policy.evaluate(command, approved);
      if (blocked) return blocked;
      if (policy.controlsActions && ['inspect', 'cdp'].includes(command.action)) {
        throw new Error(`Action controls do not permit unrestricted DevTools access (${command.action}).`);
      }
      const savedFlow = policy.enabled && command.action === 'flow_run' && !command.dryRun ? await getSavedFlow(command.name) : undefined;
      if (savedFlow) {
        const blocked = await policy.evaluate(command, approved, flowPolicyActions(savedFlow.flow));
        if (blocked) return blocked;
      }
      if (policy.domains) {
        if (command.restore || ['cdp', 'inspect', 'state_load', 'addinitscript', 'addscript'].includes(command.action)) {
          throw new Error(`Allowed domains does not permit ${command.restore ? 'session restore' : command.action}.`);
        }
        if ('url' in command && command.url) assertDomain(policy.domains, command.url,
          browserManager.isLaunched() ? browserManager.getPage().url() : undefined);
        if (command.action === 'diff_url') {
          assertDomain(policy.domains, command.url1);
          assertDomain(policy.domains, command.url2);
        }
      }
      if (!command.dryRun && (command.action === 'confirm' || command.action === 'deny')) {
        const result = await policy.resolve(command, dispatch);
        if (result) return result;
        if (policy.enabled && command.action === 'confirm') {
          const pending = getPendingFlowWrite(browserManager, command.confirmationId);
          if (pending) {
            const blocked = await policy.evaluate(pending.command, approved, flowPolicyActions(pending.flow));
            if (blocked) return blocked;
          }
        }
      }
      if (!command.dryRun) {
        browserManager.allowedDomains = policy.domains;
        needsRestrictedRelaunch = false;
        if (!browserManager.isLaunched() && !NO_BROWSER_ACTIONS.has(command.action)) {
          const requested: Record<string, unknown> = {};
          if ('backend' in command && command.backend) requested.backend = command.backend;
          if ('executablePath' in command && command.executablePath) requested.executablePath = command.executablePath;
          if ('aliasmodePath' in command && command.aliasmodePath) requested.aliasmodePath = command.aliasmodePath;
          if ('apostatePath' in command && command.apostatePath) requested.apostatePath = command.apostatePath;
          if ('cloakbrowserPath' in command && command.cloakbrowserPath) requested.cloakbrowserPath = command.cloakbrowserPath;
          if ('headless' in command && command.headless !== undefined) requested.headless = command.headless;
          const launch = parseCommand(JSON.stringify({ ...buildAutoLaunchOptions(),
            ...browserManager.getLastLaunchOptions(), ...requested, id: command.id, action: 'launch' }));
          if (!launch.ok) return errorResponse(command.id, launch.error);
          const result = await executeCommand(browserManager, launch.command);
          if (!result.ok) return result;
        }
      }
      let result;
      if (command.dryRun) result = await executeCommand(browserManager, command);
      else if (command.action === 'session_info') {
        result = successResponse(command.id, { session });
      } else if (['stream_enable', 'stream_disable', 'stream_status', 'screencast_start', 'screencast_stop'].includes(command.action)) {
        const operation = streamOperation.then(async () => {
          switch (command.action) {
            case 'stream_enable': {
              if (explicitStream && streamServer) throw new Error('Streaming is already enabled for this session');
              if (!streamServer || (command.port && command.port !== streamPort)) {
                const candidate = new StreamServer(browserManager, command.port ?? 0, () => !policy.enabled);
                const port = await candidate.start();
                try {
                  await streamServer?.stop();
                  fs.writeFileSync(getStreamPortFile(session), String(port), 'utf-8');
                } catch (error) {
                  await candidate.stop().catch(() => {});
                  throw error;
                }
                streamServer = candidate;
                streamPort = port;
              }
              explicitStream = true;
              return streamStatus();
            }
            case 'stream_disable':
              if (!streamServer) throw new Error('Streaming is not enabled for this session');
              await streamServer.stop();
              streamServer = null;
              streamPort = null;
              fs.rmSync(getStreamPortFile(session), { force: true });
              return { disabled: true };
            case 'screencast_start': {
              if (browserManager.isScreencasting()) throw new Error('Screencast already active');
              const { format, quality, maxWidth, maxHeight } = command;
              const options = { ...(format && { format }), ...(quality !== undefined && { quality }),
                ...(maxWidth && { maxWidth }), ...(maxHeight && { maxHeight }) };
              if (streamServer) await streamServer.startScreencast(options);
              else await browserManager.startScreencast(() => {}, undefined, options);
              return { screencasting: true };
            }
            case 'screencast_stop':
              if (streamServer) await streamServer.stopScreencast();
              await browserManager.stopScreencast();
              return { screencasting: false };
            default:
              return streamStatus();
          }
        });
        streamOperation = operation.then(() => {}, () => {});
        result = successResponse(command.id, await operation);
      } else result = await observeFlow(browserManager, command,
        () => executeCommand(browserManager, command, nested => dispatch(nested, approved), savedFlow));
      return result;
    } catch (error) {
      return errorResponse(command.id, error instanceof Error ? error.message : String(error));
    }
  };

  // Create TCP/Unix server
  const server = net.createServer((socket: net.Socket) => {
    let buffer = '';

    socket.on('data', async (chunk: Buffer) => {
      // Security: reject raw HTTP requests
      if (buffer.length === 0 && looksLikeHTTP(chunk)) {
        socket.write(
          serializeResponse(
            errorResponse('_http', 'HTTP requests are not supported. Send newline-delimited JSON.'),
          ) + '\n',
        );
        socket.destroy();
        return;
      }

      buffer += chunk.toString('utf-8');

      // Process complete newline-delimited JSON messages
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (line.length === 0) continue;

        // Parse the command
        const parsed = parseCommand(line);
        if (!parsed.ok) {
          const fail = parsed as import('./protocol.js').ParseFailure;
          const resp = errorResponse(fail.id ?? 'unknown', fail.error);
          socket.write(serializeResponse(resp) + '\n');
          continue;
        }

        const success = parsed as import('./protocol.js').ParseSuccess;
        const command = success.command;

        const run = () => dispatch(command);
        const result = command.settings || policy.enabled || ['inspect', 'launch', 'close'].includes(command.action)
          ? await (commandQueue = commandQueue.then(run, run))
          : await run();
        const closeCompleted = (response: Response): boolean => {
          if (!response.ok || typeof response.data !== 'object' || response.data === null) return false;
          const data = response.data as { closed?: boolean; confirmed?: boolean; result?: Response };
          return data.closed === true || data.confirmed === true && !!data.result && closeCompleted(data.result);
        };
        if ((command.action === 'close' || command.action === 'confirm') && closeCompleted(result)) {
          try { fs.rmSync(policyFile, { force: true }); }
          catch (err) { console.error('[cloak-agent] could not clear saved action controls:', err); }
          socket.write(serializeResponse(result) + '\n', () => gracefulShutdown(server, browserManager, streamServer, session));
        } else {
          socket.write(serializeResponse(result) + '\n');
        }
      }
    });

    socket.on('error', () => {
      // Client disconnected unexpectedly — nothing to do
    });
  });

  // Write PID file
  const pidFile = getPidFile(session);
  fs.writeFileSync(pidFile, String(process.pid), 'utf-8');

  // Listen
  const sockPath = getSocketPath(session);
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    if (typeof sockPath === 'number') {
      // Windows TCP
      server.listen(sockPath, '127.0.0.1', () => resolve());
    } else {
      // Unix socket
      server.listen(sockPath, () => {
        try {
          fs.chmodSync(sockPath, 0o600);
          resolve();
        } catch (error) { reject(error); }
      });
    }
  });

  // Signal handlers for graceful shutdown
  const onSignal = () => {
    gracefulShutdown(server, browserManager, streamServer, session);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  // Catch-all handlers
  process.on('uncaughtException', (err) => {
    console.error('[cloak-agent] uncaughtException:', err);
    browserManager.releaseProfileLockSync();
    cleanupSocket(session);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[cloak-agent] unhandledRejection:', reason);
    browserManager.releaseProfileLockSync();
    cleanupSocket(session);
    process.exit(1);
  });
}

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

let shutdownInProgress = false;

async function gracefulShutdown(
  server: net.Server,
  browserManager: BrowserManager,
  streamServer: StreamServer | null,
  session: string,
): Promise<void> {
  if (shutdownInProgress) return;
  shutdownInProgress = true;

  try {
    try { await streamServer?.stop(); } catch (error) {
      console.error('[cloak-agent] stream shutdown failed:', error);
    }

    // Close browser if running
    if (browserManager.isLaunched()) {
      try {
        await saveAutomaticRestore(browserManager).catch(() => {});
        await browserManager.close();
      } catch {
        // best-effort
      }
    }
  } finally {
    // Close server
    server.close();

    // Clean up files
    cleanupSocket(session);

    process.exit(0);
  }
}

// ---------------------------------------------------------------------------
// Auto-start when run directly
// ---------------------------------------------------------------------------

if (process.argv[1]?.endsWith('daemon.js') || process.env.CLOAK_AGENT_DAEMON === '1') {
  startDaemon().catch((err) => {
    console.error('[cloak-agent] daemon failed to start:', err);
    cleanupSocket();
    process.exit(1);
  });
}
