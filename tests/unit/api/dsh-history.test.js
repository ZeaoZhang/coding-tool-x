'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { parse } = require('yaml');

const START = Date.parse('2026-12-11T15:59:00Z');
const NEXT_DAY = Date.parse('2026-12-11T16:01:00Z');
const ID = 'session-a31f';
const header = (id, cwd, extras) => ({
  type: 'session', version: 4, id, cwd, createdAt: START, delegationDepth: 0, isSeeded: false, ...extras
});
const event = (type, seq, time, data) => ({ type, seq, time, data });
const user = (seq, text, kind = 'user') => event('user/message', seq, START + seq, {
  id: `user-${seq}`, role: 'user', source: { kind }, content: [{ type: 'text', text }]
});
const assistant = (seq, time, model, text, usage) => event('assistant/message', seq, time, {
  message: { id: `assistant-${seq}`, role: 'assistant', source: { model, provider: 'deepseek' }, content: [{ type: 'text', text }] },
  usage
});
const jsonlines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

let home;
let homedir;
let restore;
let runtime;
let tmpDir;
let index;
let api;

// paths.js resolves CLI homes and migrates storage at require time. Isolate
// before loading any application module, not just the runtime path resolver.
beforeAll(async () => {
  home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'ctx-dsh-'));
  homedir = vi.spyOn(os, 'homedir').mockReturnValue(home);
  for (const [key, value] of Object.entries({
    HOME: home, USERPROFILE: home, DSH_HOME: path.join(home, '.dsh'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
    GEMINI_CLI_HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
    OMP_CONFIG_DIR: path.join(home, '.omp'), PI_CODING_AGENT_DIR: path.join(home, '.omp/agent'),
    OMP_CODING_AGENT_DIR: path.join(home, '.omp/agent'), OMP_COMMAND: path.join(home, 'no-omp'),
    DEEPSEEK_BASE_URL: undefined, DEEPSEEK_API_KEY: undefined, CTX_DSH_API_KEY: undefined
  })) vi.stubEnv(key, value);
  const { PATHS } = require('../../../src/config/paths');
  expect(PATHS.storage).toBe(path.join(home, '.cc-tool/storage'));
  restore = require('../../../src/server/services/restore-service');
});

afterAll(async () => {
  homedir?.mockRestore();
  vi.unstubAllEnvs();
  if (home) await fs.rm(home, { recursive: true, force: true });
});

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(home, 'profile-'));
  vi.stubEnv('DSH_HOME', tmpDir);
  const { createPlatformRegistry } = require('../../../src/platforms/registry');
  const { createPlatformRuntime } = require('../../../src/platforms/runtime');
  const { getDriverRegistry } = require('../../../src/platforms/driver-registry');
  const createRouteFactory = require('../../../src/server/api/platform-route-factory');
  const { createSessionHistoryIndex } = require('../../../src/server/services/session-history-index');
  const registry = createPlatformRegistry({ userFile: null });
  runtime = createPlatformRuntime({
    registry,
    driverRegistry: getDriverRegistry(),
    dependencies: {
      pathResolver: { env: { DSH_HOME: tmpDir } },
      sessionHistoryIndex: new Proxy({}, { get: (_, key) => index[key] })
    }
  });
  index = createSessionHistoryIndex({ dbPath: path.join(tmpDir, 'index.sqlite'), runtime });
  const manifest = registry.resolve('dsh');
  const routeFactory = createRouteFactory({ registry, runtime, config: { projectsDir: path.join(tmpDir, 'unused-claude') } });
  api = async (operation, { params, query, body } = {}) => {
    const descriptor = manifest.api.routes.find(route => route.operation === operation);
    let status;
    let payload;
    const response = {
      status(value) { status = value; return this; },
      json(value) { payload = value; }
    };
    await routeFactory.createHandler(manifest, descriptor)({ params: { ...params }, query, body }, response);
    return { status, payload };
  };
});

afterEach(async () => {
  index?.closeSessionHistoryIndex();
  index = undefined;
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  if (home) await fs.rm(path.join(home, '.cc-tool/storage/restore'), { recursive: true, force: true });
});

async function writeLog(id, fileName, contents, bucket = '--work-proj--') {
  const dir = path.join(tmpDir, 'sessions', bucket, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, fileName), contents);
}

describe('DSH native connection', () => {
  const params = { channelId: 'deepseek-official' };
  const update = body => api('update', { params, body });
  const remove = () => api('remove', { params });
  const patch = () => path.join(tmpDir, 'cordis.patch.yml');
  const credentials = () => path.join(tmpDir, '.credentials.yaml');
  const text = file => fs.readFile(file, 'utf8');
  const mode = async file => (await fs.stat(file)).mode & 0o777;

  it('removes a model-only override without claiming the existing provider or its credentials', async () => {
    const original = '- id: llm-deepseek\n  config: { apiKeyEnv: USER_KEY }\n' +
      '- id: agent-default-model\n  config: { provider: custom, model: original }\n';
    const keys = 'version: 1\r\nrefs:\r\n  USER_KEY: user-secret\r\n  CTX_DSH_API_KEY: existing-secret\r\n';
    await fs.writeFile(patch(), original);
    await fs.writeFile(credentials(), keys, { mode: 0o640 });
    const originalMode = await mode(credentials());
    expect(await update({ model: 'next', apiKey: '' })).toMatchObject({
      status: 200, payload: { managed: true, model: 'next' }
    });
    expect((await api('list')).payload.channels).toMatchObject([{ managed: true, model: 'next' }]);
    expect(await remove()).toMatchObject({ status: 200, payload: { success: true } });
    expect((await api('list')).payload.channels).toMatchObject([{ managed: false, model: 'original' }]);
    expect(parse(await text(patch()))).toEqual(parse(original));
    expect(await text(credentials())).toBe(keys);
    expect(await mode(credentials())).toBe(originalMode);
    for (const record of restore.listRecords()) {
      expect(restore.previewRestore(record.id).changes).toMatchObject([{ resource: 'patch' }]);
    }
  });

  it('leaves unmanaged rows and borrowed key references intact even after a URL override', async () => {
    const original = '- id: llm-deepseek\n  config: { apiKeyEnv: CTX_DSH_API_KEY, retries: 3 }\n' +
      '# Coding Tool X native DSH connection\n- insert: [{ id: user-plugin, name: local }]\n';
    const keys = 'version: 1\nrefs: { CTX_DSH_API_KEY: borrowed-secret }\n';
    await fs.writeFile(patch(), original);
    await fs.writeFile(credentials(), keys);
    expect((await remove()).status).toBe(200);
    expect(await text(patch())).toBe(original);
    expect(restore.listRecords()).toEqual([]);
    const baseUrl = 'https://upstream.example/anthropic';
    expect(await update({ baseUrl, apiKey: '   ' })).toMatchObject({ status: 200, payload: { baseUrl } });
    expect(parse(await text(patch())).at(-1).config).toEqual({ baseURL: baseUrl, apiKeyEnv: 'CTX_DSH_API_KEY', retries: 3 });
    expect((await remove()).status).toBe(200);
    expect(parse(await text(patch()))).toEqual(parse(original));
    expect((await update({ apiKey: 'replacement-secret' })).status).toBe(400);
    expect(await text(credentials())).toBe(keys);
  });

  it('preserves legacy refs across creation, empty updates, key rotation and removal', async () => {
    await fs.writeFile(credentials(), 'USER_KEY: unrelated-secret\n');
    const created = await api('create', { body: { apiKey: 'first-secret', model: 'custom' } });
    expect(created).toMatchObject({ status: 200, payload: { managed: true, model: 'custom' } });
    const first = await text(credentials());
    expect(parse(first)).toEqual({ version: 1, refs: { USER_KEY: 'unrelated-secret', CTX_DSH_API_KEY: 'first-secret' } });
    if (process.platform !== 'win32') expect(await mode(credentials())).toBe(0o600);
    expect((await update({ apiKey: '' })).status).toBe(200);
    expect(restore.listRecords()).toHaveLength(1);
    expect((await update({ baseUrl: 'https://example.org/messages', apiKey: '  ' })).status).toBe(200);
    expect(await text(credentials())).toBe(first);
    expect(parse(await text(patch())).find(row => row.id === 'llm-deepseek').config.apiKeyEnv).toBe('CTX_DSH_API_KEY');
    const rotated = await update({ apiKey: 'second-secret' });
    expect(rotated.status).toBe(200);
    expect(parse(await text(credentials())).refs.CTX_DSH_API_KEY).toBe('second-secret');
    expect(JSON.stringify([created, rotated, await api('list'), await text(patch()), restore.listRecords()])).not.toContain('-secret');
    expect((await remove()).status).toBe(200);
    expect(parse(await text(patch()))).toEqual([]);
    expect(parse(await text(credentials()))).toEqual({ version: 1, refs: { USER_KEY: 'unrelated-secret' } });
  });

  it('keeps notification and MCP inserts, distinguishing direct MCP sync from recorded changes', async () => {
    const hooks = require('../../../src/platforms/notification-hooks');
    const input = { platforms: { dsh: { enabled: true, type: 'dialog' } } };
    const { fingerprint } = hooks.previewNotificationSettings(input);
    expect(hooks.saveNotificationSettings({ ...input, fingerprint }).platforms.dsh.enabled).toBe(true);
    const mcp = runtime.getDriver('dsh', 'mcp');
    const server = { type: 'stdio', command: 'fixture-only', args: ['--offline'] };
    expect(mcp.sync({ id: 'docs', server }).status).toBe('ok');
    expect(restore.listRecords()).toMatchObject([{ operation: 'notification', platforms: ['dsh'] }]);
    const inserts = parse(await text(patch()));
    expect((await update({ apiKey: 'managed-secret', model: 'custom' })).status).toBe(200);
    expect(hooks.getNotificationSettings().platforms.dsh.enabled).toBe(true);
    expect(mcp.entries().data).toEqual({ docs: server });
    expect((await remove()).status).toBe(200);
    expect(parse(await text(patch()))).toEqual(inserts);
    expect(hooks.getNotificationSettings().platforms.dsh).toMatchObject({ enabled: true, type: 'dialog', external: false });
    expect(mcp.entries().data).toEqual({ docs: server });
    expect(restore.listRecords().map(record => record.operation).sort()).toEqual(['config', 'config', 'notification']);
  });

  it('backs up both native files privately and restores their original bytes and permissions together', async () => {
    const original = Buffer.from('# native settings\r\n- id: custom\r\n  disabled: true\r\n');
    const keys = Buffer.from('version: 1\r\nrefs: { USER_KEY: original-secret }\r\n');
    await fs.writeFile(patch(), original);
    await fs.writeFile(credentials(), keys);
    if (process.platform !== 'win32') {
      await fs.chmod(patch(), 0o640);
      await fs.chmod(credentials(), 0o400);
    }
    const modes = [await mode(patch()), await mode(credentials())];
    expect((await update({ model: 'custom', apiKey: 'new-secret' })).status).toBe(200);
    const records = restore.listRecords();
    expect(records).toMatchObject([{ operation: 'config', platforms: ['dsh'], status: 'succeeded', backupAvailable: true }]);
    const { id } = records[0];
    const preview = restore.previewRestore(id);
    expect(preview.canApply).toBe(true);
    expect(preview.changes.map(change => change.resource).sort()).toEqual(['credentials', 'patch']);
    expect(JSON.stringify([records, preview])).not.toContain('-secret');
    const dir = path.join(home, '.cc-tool/storage/restore', id);
    if (process.platform !== 'win32') {
      expect(await mode(dir)).toBe(0o700);
      for (const name of await fs.readdir(dir)) expect(await mode(path.join(dir, name))).toBe(0o600);
    }
    expect(restore.applyRestore(id, preview.fingerprint).status).toBe('restored');
    expect(await fs.readFile(patch())).toEqual(original);
    expect(await fs.readFile(credentials())).toEqual(keys);
    expect([await mode(patch()), await mode(credentials())]).toEqual(modes);
  });

  it('does not take over an unreferenced credential or partially write an invalid update', async () => {
    const keys = 'version: 1\nrefs: { CTX_DSH_API_KEY: existing-secret }\n';
    await fs.writeFile(credentials(), keys);
    const result = await update({ apiKey: 'new-secret', model: 'new-model' });
    expect(result.status).toBe(400);
    expect(JSON.stringify(result)).not.toContain('-secret');
    expect(await text(credentials())).toBe(keys);
    await expect(fs.stat(patch())).rejects.toMatchObject({ code: 'ENOENT' });
    expect(restore.listRecords()).toEqual([]);
  });

  it('does not read or rewrite an unsupported credential store for model-only edits or deletion', async () => {
    const keys = 'version: 2\nrefs: { CTX_DSH_API_KEY: existing-secret }\n';
    await fs.writeFile(credentials(), keys);
    expect((await update({ model: 'alternate' })).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect(parse(await text(patch()))).toEqual([]);
    expect(await text(credentials())).toBe(keys);
  });

  it.each(['credentials', 'patch'])('refuses the whole restore after an external edit to %s', async resource => {
    expect((await update({ apiKey: 'new-secret', model: 'next' })).status).toBe(200);
    const [{ id }] = restore.listRecords();
    const preview = restore.previewRestore(id);
    expect(preview.canApply).toBe(true);
    await fs.appendFile(resource === 'credentials' ? credentials() : patch(), '# external change\n');
    const before = [await text(patch()), await text(credentials())];
    expect(() => restore.applyRestore(id, preview.fingerprint)).toThrow(expect.objectContaining({ statusCode: 409 }));
    expect(restore.previewRestore(id)).toMatchObject({ canApply: false, status: 'conflict' });
    expect([await text(patch()), await text(credentials())]).toEqual(before);
  });
});

it('reads the newest native generation, scopes history and search by the exact originating folder, and copies the TUI resume command', async () => {
  await writeLog(ID, 'session.v4.jsonl', jsonlines([
    header(ID, '/work/proj'), user(1, 'hidden setup instructions', 'instructions'), user(2, 'Search literal [测试].'),
    event('session/title', 3, START + 3, { title: 'Preserved session title' }),
    assistant(4, START + 4000, 'deepseek-v4-pro', 'Look at the answer.')
  ]));
  await writeLog(ID, 'session.jsonl', jsonlines([header(ID, '/work/proj', { version: 0 }), user(1, 'stale generation')]));
  // The native filesystem key is lossy. Two exact cwds in one bucket stay separate in the API.
  await writeLog('session-b', 'session.v4.jsonl', jsonlines([header('session-b', '/work-proj'), user(1, 'Search literal [测试].')]));

  const projects = await api('listProjects', { query: { fresh: '1' } });
  expect(projects.status).toBe(200);
  expect(projects.payload.projects.map(p => p.fullPath).sort()).toEqual(['/work-proj', '/work/proj']);
  const projectName = projects.payload.projects.find(p => p.fullPath === '/work/proj').name;
  const pathParams = { projectName, sessionId: ID };
  expect(await api('listSessions', { params: { projectName } })).toMatchObject({
    status: 200, payload: { projectInfo: { fullPath: '/work/proj' }, sessions: [{ sessionId: ID, firstMessage: 'Search literal [测试].', extra: { title: 'Preserved session title' } }] }
  });
  expect(await api('recent')).toMatchObject({ status: 200, payload: { sessions: [{ sessionId: ID }, { sessionId: 'session-b' }] } });
  expect(await api('search', { params: { projectName }, body: { keyword: '[测试].' } })).toMatchObject({
    status: 200, payload: { totalMatches: 1, sessions: [{ sessionId: ID, matches: [{ ordinal: 0, role: 'user' }] }] }
  });
  expect((await api('searchAcrossProjects', { body: { keyword: '[测试].' } })).payload.totalMatches).toBe(2);
  expect((await api('searchAcrossProjects', { body: { keyword: 'hidden setup instructions' } })).payload.totalMatches).toBe(0);
  expect((await api('searchAcrossProjects', { body: { keyword: 'stale generation' } })).payload.totalMatches).toBe(0);
  expect(await api('messages', { params: pathParams, query: { page: '2', limit: '1', order: 'asc' } })).toMatchObject({
    status: 200, payload: { messages: [{ role: 'assistant', content: 'Look at the answer.' }], pagination: { total: 2, hasMore: false } }
  });
  expect(await api('outline', { params: pathParams })).toMatchObject({ status: 200, payload: { items: [{ userMessageNumber: 1, preview: 'Search literal [测试].' }] } });
  expect(await api('status', { params: pathParams })).toMatchObject({ status: 200, payload: { sessionId: ID, lastModified: expect.any(Number) } });
  for (const operation of ['messages', 'outline', 'status']) {
    expect((await api(operation, { params: { ...pathParams, projectName: 'elsewhere' } })).status).toBe(503);
  }
  expect(await api('launch', { params: pathParams })).toMatchObject({ status: 200, payload: { copyCommand: `dsh --profile tui --resume ${ID}` } });
  expect((await api('launch', { params: { ...pathParams, sessionId: '$(id)' } })).status).toBe(400);
});

it.skipIf(typeof zlib.zstdCompressSync !== 'function')('recovers complete compressed frames and attributes token usage to the model and day of each native request', async () => {
  const inherited = assistant(1, START + 1, 'deepseek-v4-pro', 'Old answer', { inputTokens: 999, outputTokens: 999 });
  const beforeMidnight = assistant(3, START + 10000, 'deepseek-v4-pro', 'First request', {
    inputTokens: 30, outputTokens: 20, reasoningTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 5
  });
  const afterMidnight = assistant(4, NEXT_DAY, 'deepseek-v4-flash', 'Second request', {
    inputTokens: 10, outputTokens: 5, cacheReadTokens: 15, totalTokens: 30
  });
  const frame = (...rows) => zlib.zstdCompressSync(jsonlines(rows));
  await writeLog(ID, 'session.v4.jsonl.zstd', Buffer.concat([
    frame(header(ID, '/work/proj', { isSeeded: true })),
    frame(inherited, event('session/end-seed', 2, START + 2, { inherited: true }), beforeMidnight),
    frame(afterMidnight),
    frame(user(5, 'torn tail')).subarray(0, 12)
  ]));

  const daily = date => api('daily', { params: { date } });
  expect(await daily('2026-12-11')).toMatchObject({ status: 200, payload: {
    date: '2026-12-11', summary: { requests: 1, tokens: 105 },
    byModel: { 'deepseek-v4-pro': { tokens: { input: 30, output: 20, cached: 50, cacheWrite: 5, reasoning: 10 } } }
  } });
  expect(await daily('2026-12-12')).toMatchObject({ status: 200, payload: {
    summary: { requests: 1, tokens: 30 }, byModel: { 'deepseek-v4-flash': { requests: 1 } }
  } });
  expect(await daily('2026-02-30')).toMatchObject({ status: 400 });
  expect(await api('summary')).toMatchObject({ status: 200, payload: {
    global: { totalRequests: 2, totalTokens: 135 }, byChannel: { deepseek: { requests: 2, tokens: { total: 135 } } }
  } });
  const projectName = (await api('listProjects')).payload.projects[0].name;
  expect(await api('messages', { params: { projectName, sessionId: ID }, query: { order: 'asc' } })).toMatchObject({
    status: 200, payload: {
      messages: [{ content: 'Old answer' }, { content: 'First request' }, { content: 'Second request' }],
      metadata: { usage: { total: 135 } }, pagination: { total: 3 }
    }
  });
});
