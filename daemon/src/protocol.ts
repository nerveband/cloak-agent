import { z } from 'zod';

// ---------------------------------------------------------------------------
// Base fields shared by every command
// ---------------------------------------------------------------------------
export const actionSettings = z.strictObject({
  allowedDomains: z.array(z.string()).optional(),
  actionPolicy: z.string().optional(),
  confirmActions: z.string().optional(),
  'allowed-domains': z.array(z.string()).optional(),
  'action-policy': z.string().optional(),
  'confirm-actions': z.string().optional(),
}).transform(values => ({
  ...(values['allowed-domains'] !== undefined || values.allowedDomains !== undefined
    ? { allowedDomains: values['allowed-domains'] ?? values.allowedDomains } : {}),
  ...(values['action-policy'] !== undefined || values.actionPolicy !== undefined
    ? { actionPolicy: values['action-policy'] ?? values.actionPolicy } : {}),
  ...(values['confirm-actions'] !== undefined || values.confirmActions !== undefined
    ? { confirmActions: values['confirm-actions'] ?? values.confirmActions } : {}),
}));

const base = {
  id: z.string(),
  dryRun: z.boolean().optional(),
  relaunch: z.boolean().optional(),
  captureFlow: z.boolean().optional(),
  settings: actionSettings.optional(),
  restore: z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]+$/).optional(), save: z.enum(['auto', 'always', 'never']).optional(),
    checkURL: z.string().optional(), checkText: z.string().optional(), checkFunction: z.string().optional() }).optional(),
};

// ---------------------------------------------------------------------------
// Reusable option enums / shapes
// ---------------------------------------------------------------------------
const enabledFeatures = z.array(z.enum(['react-devtools', 'react'])).optional();
const waitUntilEnum = z.enum(['load', 'domcontentloaded', 'networkidle']).optional();
const modifiers = z.array(z.enum(['Alt', 'Control', 'Meta', 'Shift'])).optional();
const buttonEnum = z.enum(['left', 'right', 'middle']).optional();
const positionObj = z.object({ x: z.number(), y: z.number() }).optional();
const viewportObj = z.object({ width: z.number(), height: z.number() });
const looseRecord = z.record(z.string(), z.unknown());
const semanticSubactionEnum = z.enum([
  'count',
  'text',
  'click',
  'dblclick',
  'fill',
  'type',
  'hover',
  'focus',
  'check',
  'uncheck',
  'select',
]).optional();

const proxySchema = z.union([
  z.string(),
  z.object({
    server: z.string(),
    bypass: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
  }),
]);

// ---------------------------------------------------------------------------
// Individual command schemas
// ---------------------------------------------------------------------------

// --- Core navigation ---
const backendEnum = z.enum(['cloakbrowser', 'aliasmode', 'apostate', 'auto']);

const launch = z.object({
  ...base,
  action: z.literal('launch'),
  backend: backendEnum.optional(),
  headless: z.boolean().optional(),
  enable: enabledFeatures,
  url: z.string().optional(),
  waitUntil: waitUntilEnum,
  // CloakBrowser stealth options
  geoip: z.boolean().optional(),
  stealthArgs: z.boolean().optional(),
  extensionPaths: z.array(z.string()).optional(),
  fingerprintSeed: z.number().optional(),
  timezone: z.string().optional(),
  timezoneId: z.string().optional(),
  locale: z.string().optional(),
  platform: z.enum(['windows', 'macos', 'linux']).optional(),
  gpuVendor: z.string().optional(),
  gpuRenderer: z.string().optional(),
  proxy: proxySchema.optional(),
  proxyBypass: z.string().optional(),
  profile: z.string().optional(),
  profileReadonly: z.boolean().optional(),
  waitLockMs: z.number().int().min(0).max(2147483647).optional(),
  userDataDir: z.string().min(1).optional(),
  licenseKey: z.string().min(1).optional(),
  licenseFile: z.string().min(1).optional(),
  browserVersion: z.string().regex(/^\d+(?:\.\d+){3,4}$/).optional(),
  releaseChannel: z.enum(['stable', 'preview']).optional(),
  colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
  launchOptions: z.strictObject({
    timeout: z.number().nonnegative().optional(), slowMo: z.number().nonnegative().optional(),
    handleSIGINT: z.boolean().optional(), handleSIGTERM: z.boolean().optional(), handleSIGHUP: z.boolean().optional(),
  }).optional(),
  initScripts: z.array(z.string().min(1)).optional(),
  humanize: z.boolean().optional(),
  humanPreset: z.enum(['default', 'careful']).optional(),
  humanConfig: looseRecord.optional(),
  userAgent: z.string().optional(),
  viewport: viewportObj.optional(),
  args: z.array(z.string()).optional(),
  executablePath: z.string().optional(),
  aliasmodePath: z.string().optional(),
  apostatePath: z.string().optional(),
  cloakbrowserPath: z.string().optional(),
  storageState: z.string().optional(),
  ignoreHTTPSErrors: z.boolean().optional(),
  contextOptions: looseRecord.optional(),
  caCert: z.string().min(1).optional(),
  clearCaCert: z.boolean().optional(),
  webmcp: z.boolean().optional(),
});

const navigate = z.object({
  ...base,
  action: z.literal('navigate'),
  backend: backendEnum.optional(),
  executablePath: z.string().optional(),
  aliasmodePath: z.string().optional(),
  apostatePath: z.string().optional(),
  cloakbrowserPath: z.string().optional(),
  headless: z.boolean().optional(),
  enable: enabledFeatures,
  url: z.string(),
  waitUntil: waitUntilEnum,
});

const back = z.object({ ...base, action: z.literal('back'), waitUntil: waitUntilEnum });
const forward = z.object({ ...base, action: z.literal('forward'), waitUntil: waitUntilEnum });
const reload = z.object({ ...base, action: z.literal('reload'), waitUntil: waitUntilEnum });
const pushstate = z.object({ ...base, action: z.literal('pushstate'), url: z.string() });
const close = z.object({ ...base, action: z.literal('close') });
const url = z.object({ ...base, action: z.literal('url') });
const title = z.object({ ...base, action: z.literal('title') });

// --- Interactions ---
const click = z.object({
  ...base,
  action: z.literal('click'),
  selector: z.string(),
  button: buttonEnum,
  clickCount: z.number().optional(),
  modifiers,
  position: positionObj,
  force: z.boolean().optional(),
});

const fill = z.object({ ...base, action: z.literal('fill'), selector: z.string(), value: z.string() });
const type_ = z.object({ ...base, action: z.literal('type'), selector: z.string(), text: z.string(), delay: z.number().optional() });
const check = z.object({ ...base, action: z.literal('check'), selector: z.string(), force: z.boolean().optional() });
const uncheck = z.object({ ...base, action: z.literal('uncheck'), selector: z.string(), force: z.boolean().optional() });
const hover = z.object({ ...base, action: z.literal('hover'), selector: z.string(), position: positionObj, modifiers, force: z.boolean().optional() });
const focus = z.object({ ...base, action: z.literal('focus'), selector: z.string() });
const dblclick = z.object({ ...base, action: z.literal('dblclick'), selector: z.string(), button: buttonEnum, modifiers, position: positionObj, force: z.boolean().optional() });
const tap = z.object({ ...base, action: z.literal('tap'), selector: z.string() });
const select = z.object({ ...base, action: z.literal('select'), selector: z.string(), values: z.union([z.string(), z.array(z.string()).min(1)]), by: z.enum(['value', 'label']).optional() });
const upload = z.object({ ...base, action: z.literal('upload'), selector: z.string(), files: z.array(z.string()) });
const drag = z.object({ ...base, action: z.literal('drag'), source: z.string(), target: z.string(), force: z.boolean().optional() });
const press = z.object({ ...base, action: z.literal('press'), key: z.string(), selector: z.string().optional(), delay: z.number().optional() });
const keydown = z.object({ ...base, action: z.literal('keydown'), key: z.string() });
const keyup = z.object({ ...base, action: z.literal('keyup'), key: z.string() });
const keyboard_type = z.object({ ...base, action: z.literal('keyboard_type'), text: z.string() });
const keyboard_inserttext = z.object({ ...base, action: z.literal('keyboard_inserttext'), text: z.string() });

// --- Snapshot ---
const snapshot = z.object({
  ...base,
  action: z.literal('snapshot'),
  textOnly: z.boolean().optional(),
  cursor: z.boolean().optional(),
  urls: z.boolean().optional(),
  interactive: z.boolean().optional(),
  maxDepth: z.number().int().nonnegative().optional(),
  delta: z.boolean().optional(),
  full: z.boolean().optional(),
  compact: z.boolean().optional(),
  selector: z.string().optional(),
});

// --- Screenshot / PDF ---
const screenshot = z.object({
  ...base,
  action: z.literal('screenshot'),
  annotate: z.boolean().optional(),
  screenshotDir: z.string().optional(),
  outputDir: z.string().optional(),
  format: z.enum(['png', 'jpeg']).optional(),
  ifChanged: z.boolean().optional(),
  threshold: z.number().min(0).max(1).optional(),
  selector: z.string().optional(),
  fullPage: z.boolean().optional(),
  path: z.string().optional(),
  quality: z.number().optional(),
  type: z.enum(['png', 'jpeg']).optional(),
});

const diffScope = { selector: z.string().optional(), compact: z.boolean().optional(), maxDepth: z.number().int().nonnegative().optional() };
const diff_snapshot = z.object({ ...base, action: z.literal('diff_snapshot'), ...diffScope, baseline: z.string().optional(),
  interactive: z.boolean().optional(), urls: z.boolean().optional() });
const diff_screenshot = z.object({ ...base, action: z.literal('diff_screenshot'), baseline: z.string().min(1),
  selector: z.string().optional(), fullPage: z.boolean().optional(), output: z.string().optional(),
  threshold: z.number().min(0).max(1).optional() });
const diff_url = z.object({ ...base, action: z.literal('diff_url'), ...diffScope,
  url1: z.string().min(1), url2: z.string().min(1), waitUntil: waitUntilEnum,
  screenshot: z.boolean().optional(), fullPage: z.boolean().optional() });

const pdf = z.object({
  ...base,
  action: z.literal('pdf'),
  path: z.string().optional(),
  format: z.string().optional(),
  landscape: z.boolean().optional(),
});

// --- Evaluate ---
const evaluate = z.object({
  ...base,
  action: z.literal('evaluate'),
  expression: z.string().optional(),
  script: z.string().optional(),
});
const read = z.object({ ...base, action: z.literal('read'), url: z.string().optional() });

const cdp = z.object({
  ...base,
  action: z.literal('cdp'),
  method: z.string().regex(/^[A-Za-z]+(?:\.[A-Za-z0-9_]+)+$/),
  params: looseRecord.optional(),
});

const webmcp_list = z.object({ ...base, action: z.literal('webmcp_list'), tool: z.string().optional(), frameId: z.string().optional(), frame: z.string().optional(), timeout: z.number().int().min(1).max(60000).optional() });
const webmcp_call = z.object({ ...base, action: z.literal('webmcp_call'), name: z.string().min(1).max(256), arguments: looseRecord.optional(), frame: z.string().optional(), timeout: z.number().int().min(1).max(60000).optional() });

// --- Wait ---
const wait = z.object({ ...base, action: z.literal('wait'), timeout: z.number().optional(), selector: z.string().optional(), state: z.enum(['attached', 'detached', 'visible', 'hidden']).optional() });
const downloadTimeout = z.number().int().positive().optional();
const download = z.object({ ...base, action: z.literal('download'), selector: z.string(), path: z.string().min(1), timeout: downloadTimeout });
const waitfordownload = z.object({ ...base, action: z.literal('waitfordownload'), path: z.string().min(1).optional(), timeout: downloadTimeout });
const waitforurl = z.object({ ...base, action: z.literal('waitforurl'), url: z.string(), timeout: z.number().optional() });
const waitforloadstate = z.object({ ...base, action: z.literal('waitforloadstate'), state: z.enum(['load', 'domcontentloaded', 'networkidle']).optional(), timeout: z.number().optional() });
const waitforfunction = z.object({ ...base, action: z.literal('waitforfunction'), expression: z.string(), timeout: z.number().optional() });

// --- Scroll ---
const scroll = z.object({ ...base, action: z.literal('scroll'), x: z.number().optional(), y: z.number().optional(), selector: z.string().optional() });
const scrollintoview = z.object({ ...base, action: z.literal('scrollintoview'), selector: z.string() });

// --- Element info ---
const gettext = z.object({ ...base, action: z.literal('gettext'), selector: z.string() });
const innerhtml = z.object({ ...base, action: z.literal('innerhtml'), selector: z.string() });
const inputvalue = z.object({ ...base, action: z.literal('inputvalue'), selector: z.string() });
const getattribute = z.object({ ...base, action: z.literal('getattribute'), selector: z.string(), name: z.string() });
const isvisible = z.object({ ...base, action: z.literal('isvisible'), selector: z.string() });
const isenabled = z.object({ ...base, action: z.literal('isenabled'), selector: z.string() });
const ischecked = z.object({ ...base, action: z.literal('ischecked'), selector: z.string() });
const count = z.object({ ...base, action: z.literal('count'), selector: z.string() });
const boundingbox = z.object({ ...base, action: z.literal('boundingbox'), selector: z.string() });
const styles = z.object({ ...base, action: z.literal('styles'), selector: z.string() });

// --- Tabs ---
const tab_new = z.object({ ...base, action: z.literal('tab_new'), url: z.string().optional(), label: z.string().optional() });
const tab_keep = z.object({ ...base, action: z.literal('tab_keep'), tabId: z.string().optional(), keep: z.enum(['live', 'throttled', 'frozen']) });
const window_new = z.object({ ...base, action: z.literal('window_new'), viewport: viewportObj.optional() });
const clipboard = z.object({ ...base, action: z.literal('clipboard'), operation: z.enum(['read', 'write', 'copy', 'paste']).optional(),
  subAction: z.enum(['read', 'write', 'copy', 'paste']).optional(), text: z.string().optional(), value: z.string().optional() });
const permissions = z.object({ ...base, action: z.literal('permissions'), permissions: z.array(z.string()), origin: z.url().optional() });
const tab_list = z.object({ ...base, action: z.literal('tab_list') });
const tab_switch = z.object({ ...base, action: z.literal('tab_switch'), index: z.number().optional(), target: z.string().optional() });
const tab_close = z.object({ ...base, action: z.literal('tab_close'), index: z.number().optional(), target: z.string().optional() });
const frame = z.object({ ...base, action: z.literal('frame'), selector: z.string() });

// --- Cookies / Storage ---
const cookies_get = z.object({ ...base, action: z.literal('cookies_get'), urls: z.array(z.string()).optional() });
const cookies_set = z.object({
  ...base,
  action: z.literal('cookies_set'),
  cookies: z.array(z.object({
    name: z.string(), value: z.string(), url: z.string().optional(),
    domain: z.string().optional(), path: z.string().optional(), expires: z.number().optional(),
    httpOnly: z.boolean().optional(), secure: z.boolean().optional(),
    sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
  })),
});
const cookies_import = z.object({ ...base, action: z.literal('cookies_import'), path: z.string().min(1), url: z.string().optional(), domain: z.string().optional() });
const cookies_clear = z.object({ ...base, action: z.literal('cookies_clear') });
const storageType = z.enum(['local', 'session']).default('local');
const storage_get = z.object({ ...base, action: z.literal('storage_get'), type: storageType, key: z.string().optional() });
const storage_set = z.object({ ...base, action: z.literal('storage_set'), type: storageType, key: z.string(), value: z.string() });
const storage_clear = z.object({ ...base, action: z.literal('storage_clear'), type: storageType });

// --- Dialog ---
const dialog = z.object({ ...base, action: z.literal('dialog'), accept: z.boolean().optional(), promptText: z.string().optional() });
const dialog_status = z.object({ ...base, action: z.literal('dialog_status') });

// --- Network ---
const routeResponse = z.object({ status: z.int().min(100).max(599).optional(), body: z.string().optional(),
  contentType: z.string().optional(), headers: z.record(z.string(), z.string()).optional(), allowOrigin: z.string().optional() });
const routeTypes = z.union([z.string(), z.array(z.string())]).optional();
const route = z.object({ ...base, ...routeResponse.shape, action: z.literal('route'), url: z.string().min(1),
  handler: z.enum(['abort', 'continue', 'fulfill']).optional(), abort: z.boolean().optional(),
  response: routeResponse.optional(), resourceTypes: routeTypes, resourceType: routeTypes });
const responsebody = z.object({ ...base, action: z.literal('responsebody'), url: z.string().min(1),
  timeout: z.number().positive().optional() });
const unroute = z.object({ ...base, action: z.literal('unroute'), url: z.string().optional() });
const requests = z.object({ ...base, action: z.literal('requests'), clear: z.boolean().optional(), filter: z.string().optional(), resourceTypes: z.array(z.string()).optional(), method: z.string().optional(), status: z.string().optional(), limit: z.number().optional() });
const request_detail = z.object({ ...base, action: z.literal('request_detail'), requestId: z.string() });

// --- Settings ---
const viewport = z.object({ ...base, action: z.literal('viewport'), width: z.number().int().positive(), height: z.number().int().positive(), deviceScaleFactor: z.number().positive().optional() });
const device = z.object({ ...base, action: z.literal('device'), name: z.string().optional(), device: z.string().optional() });
const geolocation = z.object({ ...base, action: z.literal('geolocation'), latitude: z.number(), longitude: z.number(), accuracy: z.number().optional() });
const headers = z.object({ ...base, action: z.literal('headers'), headers: z.record(z.string(), z.string()) });
const credentials = z.object({ ...base, action: z.literal('credentials'), username: z.string(), password: z.string() });
const offline = z.object({ ...base, action: z.literal('offline'), enabled: z.boolean().optional(), offline: z.boolean().optional() });
const emulatemedia = z.object({ ...base, action: z.literal('emulatemedia'), media: z.enum(['screen', 'print', 'null']).optional(), colorScheme: z.enum(['light', 'dark', 'no-preference', 'null']).optional(), reducedMotion: z.enum(['reduce', 'no-preference', 'null']).optional() });

// --- State ---
const stateName = z.string().regex(/^[a-zA-Z0-9_-]+(?:\.json(?:\.enc)?)?$/);
const stateTarget = { path: z.string().min(1).optional(), sessionName: stateName.optional() };
const state_save = z.object({ ...base, action: z.literal('state_save'), ...stateTarget });
const state_load = z.object({ ...base, action: z.literal('state_load'), ...stateTarget });
const state_list = z.object({ ...base, action: z.literal('state_list') });
const state_show = z.object({ ...base, action: z.literal('state_show'), ...stateTarget });
const state_rename = z.object({ ...base, action: z.literal('state_rename'), sessionName: stateName, newName: stateName });
const state_clear = z.object({ ...base, action: z.literal('state_clear'), sessionName: stateName.optional(), all: z.boolean().optional() });
const state_clean = z.object({ ...base, action: z.literal('state_clean'), days: z.number().int().nonnegative() });

const har_start = z.object({ ...base, action: z.literal('har_start'), content: z.enum(['all', 'text', 'none']).optional() });
const har_stop = z.object({ ...base, action: z.literal('har_stop'), path: z.string().min(1).optional() });

const profileName = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const authIdentity = { name: profileName };
const authSelectors = { usernameSelector: z.string().optional(), passwordSelector: z.string().optional(), submitSelector: z.string().optional() };
const authDetails = { ...authIdentity, ...authSelectors, url: z.string().optional(), username: z.string(), password: z.string() };
const auth_save = z.object({ ...base, action: z.literal('auth_save'), ...authDetails, url: z.string().min(1) });
const auth_login = z.object({ ...base, action: z.literal('auth_login'), ...authIdentity, ...authSelectors, url: z.string().optional(), noNavigate: z.boolean().optional() });
const auth_list = z.object({ ...base, action: z.literal('auth_list') });
const auth_show = z.object({ ...base, action: z.literal('auth_show'), ...authIdentity });
const auth_delete = z.object({ ...base, action: z.literal('auth_delete'), ...authIdentity });
const credentials_set = z.object({ ...base, action: z.literal('credentials_set'), ...authDetails });
const credentials_get = z.object({ ...base, action: z.literal('credentials_get'), ...authIdentity });
const credentials_list = z.object({ ...base, action: z.literal('credentials_list') });
const credentials_delete = z.object({ ...base, action: z.literal('credentials_delete'), ...authIdentity });

// --- Debug ---
const console_ = z.object({ ...base, action: z.literal('console'), limit: z.number().optional(), level: z.string().optional(), clear: z.boolean().optional() });
const errors = z.object({ ...base, action: z.literal('errors'), limit: z.number().optional(), clear: z.boolean().optional() });
const react_tree = z.object({ ...base, action: z.literal('react_tree'), json: z.boolean().optional() });
const react_inspect = z.object({ ...base, action: z.literal('react_inspect'), fiberId: z.int().positive() });
const react_renders_start = z.object({ ...base, action: z.literal('react_renders_start') });
const react_renders_stop = z.object({ ...base, action: z.literal('react_renders_stop'), json: z.boolean().optional() });
const react_suspense = z.object({ ...base, action: z.literal('react_suspense'), json: z.boolean().optional(), onlyDynamic: z.boolean().optional() });
const vitals = z.object({ ...base, action: z.literal('vitals'), url: z.string().optional(), json: z.boolean().optional() });
const a11y = z.object({ ...base, action: z.literal('a11y'), url: z.string().optional(), json: z.boolean().optional(),
  tags: z.string().optional(), selector: z.string().optional() });
const highlight = z.object({ ...base, action: z.literal('highlight'), selector: z.string(), color: z.string().optional(), duration: z.number().optional() });

// --- Trace / Recording ---
const trace_start = z.object({ ...base, action: z.literal('trace_start'), path: z.string().optional(), screenshots: z.boolean().optional(), snapshots: z.boolean().optional() });
const trace_stop = z.object({ ...base, action: z.literal('trace_stop'), path: z.string().optional() });
const recordingFps = z.number().int().min(1).max(60).optional();
const recordingOptions = { url: z.string().optional(), cursor: z.boolean().optional(),
  contactSheet: z.boolean().optional(), contactSheetThreshold: z.number().min(0).max(1).optional() };
const recording_start = z.object({ ...base, action: z.literal('recording_start'), path: z.string().min(1), fps: recordingFps, ...recordingOptions });
const recording_restart = z.object({ ...base, action: z.literal('recording_restart'), path: z.string().min(1), fps: recordingFps, ...recordingOptions });
const recording_stop = z.object({ ...base, action: z.literal('recording_stop') });
const profiler_start = z.object({ ...base, action: z.literal('profiler_start') });
const profiler_stop = z.object({ ...base, action: z.literal('profiler_stop'), path: z.string().optional() });

// --- Semantic locators ---
const getbyrole = z.object({ ...base, action: z.literal('getbyrole'), role: z.string(), name: z.string().optional(), exact: z.boolean().optional(), subaction: semanticSubactionEnum, value: z.string().optional() });
const getbytext = z.object({ ...base, action: z.literal('getbytext'), text: z.string(), exact: z.boolean().optional(), subaction: semanticSubactionEnum, value: z.string().optional() });
const getbylabel = z.object({ ...base, action: z.literal('getbylabel'), text: z.string(), exact: z.boolean().optional(), subaction: semanticSubactionEnum, value: z.string().optional() });

const semanticFields = { subaction: semanticSubactionEnum, value: z.string().optional() };
const exactMatch = z.boolean().optional();
const getbyplaceholder = z.object({ ...base, action: z.literal('getbyplaceholder'), placeholder: z.string(), exact: exactMatch, ...semanticFields });
const getbyalttext = z.object({ ...base, action: z.literal('getbyalttext'), text: z.string(), exact: exactMatch, ...semanticFields });
const getbytitle = z.object({ ...base, action: z.literal('getbytitle'), text: z.string(), exact: exactMatch, ...semanticFields });
const getbytestid = z.object({ ...base, action: z.literal('getbytestid'), testId: z.string(), ...semanticFields });
const nth = z.object({ ...base, action: z.literal('nth'), selector: z.string(), index: z.number().int(), ...semanticFields });

// --- Mouse ---
const mousemove = z.object({ ...base, action: z.literal('mousemove'), x: z.number(), y: z.number(), steps: z.number().optional() });
const mousedown = z.object({ ...base, action: z.literal('mousedown'), button: buttonEnum });
const mouseup = z.object({ ...base, action: z.literal('mouseup'), button: buttonEnum });
const wheel = z.object({ ...base, action: z.literal('wheel'), deltaX: z.number().optional(), deltaY: z.number() });

// --- Schema introspection ---
const schema = z.object({ ...base, action: z.literal('schema'), command: z.string().optional(), all: z.boolean().optional() });
const runtime_status = z.object({ ...base, action: z.literal('runtime_status') });

// --- Cloak-Agent exclusive ---
const stealth_status = z.object({ ...base, action: z.literal('stealth_status') });
const stealth_binary = z.object({ ...base, action: z.literal('stealth_binary'), executablePath: z.string().optional() });
const stealth_license = z.object({ ...base, action: z.literal('stealth_license'), licenseFile: z.string().optional() });
const fingerprint_rotate = z.object({ ...base, action: z.literal('fingerprint_rotate'), seed: z.number().optional() });
const profile_create = z.object({
  ...base,
  action: z.literal('profile_create'),
  name: z.string(),
  backend: backendEnum.optional(),
  aliasmodePath: z.string().optional(),
});
const profile_list = z.object({ ...base, action: z.literal('profile_list') });

// ---------------------------------------------------------------------------
// Discriminated union of ALL commands
// ---------------------------------------------------------------------------
const mouseType = z.enum(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel']);
const keyType = z.enum(['keyDown', 'keyUp', 'rawKeyDown', 'char']);
const rawMouse = {
  x: z.number().optional(), y: z.number().optional(), button: z.enum(['none', 'left', 'right', 'middle', 'back', 'forward']).optional(),
  buttons: z.int().min(0).max(31).optional(), clickCount: z.int().nonnegative().optional(),
  deltaX: z.number().optional(), deltaY: z.number().optional(), modifiers: z.int().min(0).max(15).optional(),
};
const rawKeyboard = {
  text: z.string().optional(), key: z.string().optional(), code: z.string().optional(),
  modifiers: z.int().min(0).max(15).optional(), windowsVirtualKeyCode: z.int().optional(),
  nativeVirtualKeyCode: z.int().optional(), unmodifiedText: z.string().optional(),
  autoRepeat: z.boolean().optional(), isKeypad: z.boolean().optional(), location: z.int().optional(),
};

const content = z.object({ ...base, action: z.literal('content') });
const setcontent = z.object({ ...base, action: z.literal('setcontent'), html: z.string() });
const clear = z.object({ ...base, action: z.literal('clear'), selector: z.string() });
const selectall = z.object({ ...base, action: z.literal('selectall'), selector: z.string() });
const innertext = z.object({ ...base, action: z.literal('innertext'), selector: z.string() });
const dispatch = z.object({ ...base, action: z.literal('dispatch'), selector: z.string(), event: z.string().optional(), eventType: z.string().optional(), eventInit: looseRecord.optional() });
const setvalue = z.object({ ...base, action: z.literal('setvalue'), selector: z.string(), value: z.string() });
const bringtofront = z.object({ ...base, action: z.literal('bringtofront') });
const mainframe = z.object({ ...base, action: z.literal('mainframe') });
const find = z.object({ ...base, action: z.literal('find'), selector: z.string() });
const addscript = z.object({ ...base, action: z.literal('addscript'), content: z.string().optional(), source: z.string().optional(), script: z.string().optional(), url: z.string().optional() });
const addstyle = z.object({ ...base, action: z.literal('addstyle'), content: z.string().optional(), css: z.string().optional(), url: z.string().optional() });
const addinitscript = z.object({ ...base, action: z.literal('addinitscript'), script: z.string().optional(), source: z.string().optional(), content: z.string().optional() });
const removeinitscript = z.object({ ...base, action: z.literal('removeinitscript'), identifier: z.string() });
const evalhandle = z.object({ ...base, action: z.literal('evalhandle'), script: z.string() });
const expose = z.object({ ...base, action: z.literal('expose'), name: z.string() });
const pause = z.object({ ...base, action: z.literal('pause') });
const inspect = z.object({ ...base, action: z.literal('inspect'), noOpen: z.boolean().optional() });
const timezone = z.object({ ...base, action: z.literal('timezone'), timezoneId: z.string().optional(), timezone: z.string().optional() });
const locale = z.object({ ...base, action: z.literal('locale'), locale: z.string() });
const user_agent = z.object({ ...base, action: z.literal('user_agent'), userAgent: z.string() });
const useragent = z.object({ ...base, action: z.literal('useragent'), userAgent: z.string() });
const inserttext = z.object({ ...base, action: z.literal('inserttext'), text: z.string() });
const set_media = z.object({ ...base, action: z.literal('set_media'), ...emulatemedia.omit({action: true}).shape });
const multiselect = z.object({ ...base, action: z.literal('multiselect'), selector: z.string(), values: z.array(z.string()) });
const video_start = z.object({ ...base, action: z.literal('video_start'), ...recording_start.omit({action: true}).shape });
const video_stop = z.object({ ...base, action: z.literal('video_stop') });
const keyboard = z.object({ ...base, action: z.literal('keyboard'), ...rawKeyboard, eventType: keyType.optional(), subaction: z.enum(['type', 'insertText']).optional() });
const mouse = z.object({ ...base, action: z.literal('mouse'), ...rawMouse, eventType: mouseType.optional() });
const input_keyboard = z.object({ ...base, action: z.literal('input_keyboard'), ...rawKeyboard, type: keyType.optional() });
const input_mouse = z.object({ ...base, action: z.literal('input_mouse'), ...rawMouse, type: mouseType.optional() });
const input_touch = z.object({ ...base, action: z.literal('input_touch'), type: z.enum(['touchStart', 'touchMove', 'touchEnd', 'touchCancel']).optional(), touchPoints: z.array(looseRecord).optional() });
const swipe = z.object({ ...base, action: z.literal('swipe'), direction: z.enum(['up', 'down', 'left', 'right']).optional(), startX: z.number().optional(), startY: z.number().optional(), endX: z.number().optional(), endY: z.number().optional(), distance: z.number().positive().optional() });
const screencast_start = z.object({ ...base, action: z.literal('screencast_start'), format: z.enum(['jpeg', 'png']).optional(), quality: z.int().min(0).max(100).optional(), maxWidth: z.int().positive().optional(), maxHeight: z.int().positive().optional() });
const screencast_stop = z.object({ ...base, action: z.literal('screencast_stop') });
const session_info = z.object({ ...base, action: z.literal('session_info') });
const stream_enable = z.object({ ...base, action: z.literal('stream_enable'), port: z.int().min(0).max(65535).optional() });
const stream_disable = z.object({ ...base, action: z.literal('stream_disable') });
const stream_status = z.object({ ...base, action: z.literal('stream_status') });
const webmcp_invoke = z.object({ ...base, action: z.literal('webmcp_invoke'), ...webmcp_call.omit({ action: true, name: true }).shape, name: z.string().optional(), tool: z.string().optional(), args: looseRecord.optional(), params: looseRecord.optional(), frameId: z.string().optional(), detach: z.boolean().optional() });
const webmcp_result = z.object({ ...base, action: z.literal('webmcp_result'), invocationId: z.string(), timeout: z.number().positive().optional() });
const webmcp_cancel = z.object({ ...base, action: z.literal('webmcp_cancel'), invocationId: z.string() });

const confirm = z.object({ ...base, action: z.literal('confirm'), confirmationId: z.string() });
const deny = z.object({ ...base, action: z.literal('deny'), confirmationId: z.string() });
const flow_steps = z.object({ ...base, action: z.literal('flow_steps') });
const flow_list = z.object({ ...base, action: z.literal('flow_list'), origin: z.string().optional() });
const flowName = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const flowParams = z.record(z.string(), z.string()).optional();
const flow_save = z.object({ ...base, action: z.literal('flow_save'), name: flowName, from: z.int().nonnegative().optional(),
  to: z.int().nonnegative().optional(), description: z.string().optional(), output: z.string().optional(),
  params: flowParams, timeout: z.int().positive().optional() });
const flow_run = z.object({ ...base, action: z.literal('flow_run'), name: flowName, params: flowParams,
  origin: z.string().optional(), allowWrite: z.string().optional(), where: flowParams,
  fields: z.string().optional(), limit: z.int().nonnegative().optional(), timeout: z.int().positive().optional() });
const batch = z.object({ ...base, action: z.literal('batch'),
  commands: z.array(z.object({ args: z.array(z.string()).nullable(), command: looseRecord.optional(), error: z.string().optional() })).min(1).max(256),
  bail: z.boolean().optional(), omitCommand: z.boolean().optional(),
});

const allSchemas = [
  batch, confirm, deny, flow_steps, flow_list, flow_save, flow_run,
  content, setcontent, clear, selectall, innertext, dispatch,
  setvalue, bringtofront, mainframe, find, addscript, addstyle,
  addinitscript, removeinitscript, evalhandle, expose, pause, inspect,
  timezone, locale, user_agent, useragent, inserttext, set_media,
  multiselect, video_start, video_stop, keyboard, mouse, input_keyboard,
  input_mouse, input_touch, swipe, screencast_start, screencast_stop, session_info,
  stream_enable, stream_disable, stream_status, webmcp_invoke, webmcp_result, webmcp_cancel,

  // Core navigation
  launch, navigate, back, forward, reload, pushstate, close, url, title,
  // Interactions
  click, fill, type_, check, uncheck, hover, focus, dblclick, tap, select, upload, drag, press, keydown, keyup, keyboard_type, keyboard_inserttext,
  // Snapshot
  snapshot,
  // Screenshot / PDF
  screenshot, diff_snapshot, diff_screenshot, diff_url, pdf,
  // Evaluate / CDP
  evaluate, read, cdp,
  // Wait
  wait, waitforurl, waitforloadstate, waitforfunction, download, waitfordownload,
  // Scroll
  scroll, scrollintoview,
  // Element info
  gettext, innerhtml, inputvalue, getattribute, isvisible, isenabled, ischecked, count, boundingbox, styles,
  // Tabs
  tab_new, tab_list, tab_switch, tab_close, tab_keep, window_new, clipboard, frame,
  // Cookies / Storage
  cookies_get, cookies_set, cookies_clear, cookies_import, storage_get, storage_set, storage_clear,
  // Dialog
  dialog, dialog_status,
  // Network
  route, unroute, requests, request_detail, responsebody, har_start, har_stop,
  // Settings
  viewport, device, geolocation, headers, credentials, offline, emulatemedia, permissions,
  // State
  state_save, state_load, state_list, state_show, state_rename, state_clear, state_clean,
  auth_save, auth_login, auth_list, auth_show, auth_delete, credentials_set, credentials_get, credentials_list, credentials_delete,
  // Debug
  console_, errors, highlight, react_tree, react_inspect, react_renders_start, react_renders_stop, react_suspense, vitals, a11y,
  // Trace / Recording
  trace_start, trace_stop, recording_start, recording_restart, recording_stop, profiler_start, profiler_stop,
  // Semantic locators
  getbyrole, getbytext, getbylabel, getbyplaceholder, getbyalttext, getbytitle, getbytestid, nth,
  // Mouse
  mousemove, mousedown, mouseup, wheel,
  // Schema introspection / runtime diagnostics
  schema, runtime_status,
  webmcp_list, webmcp_call,
  // Cloak-Agent exclusive
  stealth_status, stealth_binary, stealth_license, fingerprint_rotate, profile_create, profile_list,
] as const;

export const CommandSchema = z.discriminatedUnion('action', [...allSchemas]);

// ---------------------------------------------------------------------------
// Lookup map: action name -> individual Zod schema
// ---------------------------------------------------------------------------
const schemaMap: Record<string, z.ZodObject<any>> = {};
for (const s of allSchemas) {
  const actionLiteral = (s.shape as any).action;
  schemaMap[actionLiteral.value] = s as z.ZodObject<any>;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type Command = z.infer<typeof CommandSchema>;

export interface SuccessResponse {
  id: string;
  ok: true;
  data: unknown;
}

export interface ErrorResponse {
  id: string;
  ok: false;
  error: string;
  code?: string;
  retryable?: boolean;
  details?: unknown;
}

export type Response = SuccessResponse | ErrorResponse;

export interface ParseSuccess {
  ok: true;
  command: Command;
}

export interface ParseFailure {
  ok: false;
  id?: string;
  error: string;
}

export type ParseResult = ParseSuccess | ParseFailure;

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

/**
 * Parse a raw JSON string into a validated Command.
 */
export function parseCommand(input: string): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return { ok: false, error: 'Invalid JSON' };
  }

  const result = CommandSchema.safeParse(parsed);
  if (result.success) {
    const cmd = result.data;
    if (cmd.action === 'launch') {
      if (cmd.profileReadonly && (!cmd.profile || cmd.userDataDir || cmd.waitLockMs !== undefined)) {
        return { ok: false, id: cmd.id, error: '--readonly requires a named profile without --wait-lock or --user-data-dir' };
      }
      if (cmd.waitLockMs !== undefined && !cmd.profile && !cmd.userDataDir) {
        return { ok: false, id: cmd.id, error: '--wait-lock requires a persistent profile' };
      }
    }
    return { ok: true, command: cmd };
  }

  // Build a human-friendly error string from Zod issues
  const messages = result.error.issues.map((i) => {
    const path = i.path.length > 0 ? i.path.join('.') + ': ' : '';
    return path + i.message;
  });
  const id = parsed && typeof parsed === 'object' && 'id' in parsed && typeof parsed.id === 'string' ? parsed.id : undefined;
  return { ok: false, ...(id !== undefined && { id }), error: messages.join('; ') };
}

/**
 * Build a success response envelope.
 */
export function successResponse(id: string, data: unknown): SuccessResponse {
  return { id, ok: true, data };
}

/**
 * Build an error response envelope.
 */
export function errorResponse(id: string, error: string): ErrorResponse {
  return { id, ok: false, error };
}

/**
 * Serialize a Response to a JSON string (one line, for socket transport).
 */
export function serializeResponse(response: Response): string {
  return JSON.stringify(response);
}

// ---------------------------------------------------------------------------
// Schema introspection helpers
// ---------------------------------------------------------------------------

/**
 * Simplify a single ZodType into a { type, required?, values? } descriptor.
 */
function describeType(zodType: z.ZodTypeAny): { type: string; values?: string[] } {
  // Unwrap optionals / defaults
  if (zodType instanceof z.ZodOptional || zodType instanceof z.ZodDefault) {
    return describeType(zodType.unwrap() as z.ZodType);
  }
  if (zodType instanceof z.ZodNullable) {
    return describeType(zodType.unwrap() as z.ZodType);
  }

  if (zodType instanceof z.ZodString) return { type: 'string' };
  if (zodType instanceof z.ZodNumber) return { type: 'number' };
  if (zodType instanceof z.ZodBoolean) return { type: 'boolean' };
  if (zodType instanceof z.ZodLiteral) return { type: 'string' }; // action literals
  if (zodType instanceof z.ZodEnum) {
    return { type: 'enum', values: zodType.options as string[] };
  }
  if (zodType instanceof z.ZodArray) return { type: 'array' };
  if (zodType instanceof z.ZodObject) return { type: 'object' };
  if (zodType instanceof z.ZodRecord) return { type: 'record' };
  if (zodType instanceof z.ZodUnion || zodType instanceof z.ZodDiscriminatedUnion) return { type: 'union' };

  return { type: 'unknown' };
}

function isOptional(zodType: z.ZodTypeAny): boolean {
  if (zodType instanceof z.ZodOptional || zodType instanceof z.ZodDefault) return true;
  return false;
}

/**
 * Return a simplified JSON representation of a single action's schema shape.
 * Returns null if the action is unknown.
 */
export function dumpSchema(action: string): Record<string, any> | null {
  const s = schemaMap[action];
  if (!s) return null;

  const shape = s.shape as Record<string, z.ZodTypeAny>;
  const result: Record<string, any> = {};

  for (const [key, zodType] of Object.entries(shape)) {
    const desc = describeType(zodType);
    const entry: Record<string, any> = {
      type: desc.type,
      required: !isOptional(zodType),
    };
    if (desc.values) {
      entry.values = desc.values;
    }
    result[key] = entry;
  }
  result._meta = safetyMetadata(action);

  return result;
}

function safetyMetadata(action: string): Record<string, boolean | string> {
  const mutating = new Set([
    'launch', 'navigate', 'back', 'forward', 'reload', 'close',
    'click', 'fill', 'type', 'check', 'uncheck', 'hover', 'focus', 'dblclick', 'tap',
    'select', 'upload', 'drag', 'press', 'keydown', 'keyup', 'scroll',
    'scrollintoview', 'tab_new', 'tab_switch', 'tab_close', 'tab_keep', 'window_new', 'clipboard', 'permissions', 'cookies_set',
    'cookies_clear', 'storage_set', 'storage_clear', 'dialog', 'route',
    'unroute', 'viewport', 'device', 'geolocation', 'headers', 'credentials',
    'offline', 'emulatemedia', 'state_load', 'highlight', 'trace_start',
    'trace_stop', 'recording_start', 'recording_restart', 'recording_stop', 'fingerprint_rotate',
    'profile_create', 'cdp', 'webmcp_call', 'evaluate', 'pushstate',
    'keyboard_type', 'keyboard_inserttext', 'frame', 'state_save', 'download', 'waitfordownload',
    'state_rename', 'state_clear', 'state_clean', 'auth_save', 'auth_login', 'auth_delete', 'credentials_set', 'credentials_delete', 'cookies_import', 'har_start', 'har_stop', 'nth',
    'profiler_start', 'profiler_stop', 'screenshot', 'diff_url', 'diff_snapshot', 'diff_screenshot', 'pdf', 'read', 'console', 'errors',
  ]);
  const destructive = new Set(['close', 'tab_close', 'cookies_clear', 'storage_clear', 'unroute', 'fingerprint_rotate', 'state_clear', 'state_clean']);
  const idempotent = new Set(['profile_create', 'profile_list', 'schema', 'url', 'title', 'snapshot', 'requests', 'console', 'errors']);
  return {
    readonly: !mutating.has(action) && !action.startsWith('getby'),
    mutating: mutating.has(action) || action.startsWith('getby'),
    destructive: destructive.has(action),
    idempotent: idempotent.has(action) || (!mutating.has(action) && !action.startsWith('getby')),
    supportsDryRun: true,
  };
}

/**
 * Return simplified schema representations for ALL actions.
 */
export function dumpAllSchemas(): Record<string, Record<string, any>> {
  const result: Record<string, Record<string, any>> = {};
  for (const action of Object.keys(schemaMap)) {
    const d = dumpSchema(action);
    if (d) result[action] = d;
  }
  return result;
}
