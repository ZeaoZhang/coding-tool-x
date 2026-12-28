'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { once } = require('events');
const { spawnSync, spawn } = require('child_process');
const entry = require.resolve('../../src/index');
let home, env, settings, backup, marker, channels;

function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data), { mode: 0o600 });
}

function cli(...args) {
  const result = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return result;
}

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-cli-life-'));
  env = {
    ...process.env, HOME: home, USERPROFILE: home, PM2_HOME: path.join(home, '.pm2'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
    OMP_COMMAND: path.join(home, 'no-omp'), PI_CODING_AGENT_DIR: path.join(home, '.omp', 'agent'),
    OMP_CONFIG_DIR: path.join(home, '.omp'), OMP_PROFILE: '', NO_COLOR: '1', CC_TOOL_INSTANCE_ID: ''
  };
  settings = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  backup = `${settings}.cc-tool-backup`;
  marker = path.join(home, '.cc-tool/storage/channels/active/claude.json');
  channels = path.join(home, '.cc-tool/storage/channels/claude.json');
  env.CC_TOOL_PORT = String(await freePort());
  const proxy = await freePort();
  save(path.join(home, '.cc-tool/config/config.json'), { ports: { webUI: Number(env.CC_TOOL_PORT), proxy } });
  save(settings, { env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy}`, ANTHROPIC_API_KEY: 'PROXY_KEY' } });
});

afterEach(() => fs.rmSync(home, { force: true, recursive: true }));

test('help describes the scope of reset and the three restore modes', () => {
  const { stdout } = cli('--help');
  expect(stdout).toMatch(/ctx reset[^\n]*Claude/);
  expect(stdout).toContain('ctx restore --list');
  expect(stdout).toMatch(/ctx restore \S+ --preview/);
  expect(stdout).toMatch(/ctx restore \S+ --apply/);
});

test('reset reports an unresolved Claude proxy without modifying settings or claiming success', () => {
  const before = fs.readFileSync(settings);
  const result = cli('reset');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Claude');
  expect(result.stdout).not.toMatch(/已清除|恢复完成|\[OK\]/);
  expect(fs.readFileSync(settings)).toEqual(before);
});

test('reset refuses to replace a user endpoint with a stale backup', () => {
  save(settings, { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:5555', ANTHROPIC_API_KEY: 'external' } });
  save(backup, { env: { ANTHROPIC_API_KEY: 'prior' } });
  const before = fs.readFileSync(settings);
  expect(cli('reset').status).toBe(1);
  expect(fs.readFileSync(settings)).toEqual(before);
  expect(fs.existsSync(backup)).toBe(true);
});

test('reset leaves unreadable backup content in place without leaking it', () => {
  save(backup, 'invalid-secret');
  const before = fs.readFileSync(settings);
  const result = cli('reset');
  expect(result.status).toBe(1);
  expect(result.stderr).not.toContain('invalid-secret');
  expect(fs.readFileSync(settings)).toEqual(before);
  expect(fs.readFileSync(backup, 'utf8')).toBe('invalid-secret');
});

test('reset restores Claude proxy fields without reverting subsequent unrelated edits', () => {
  save(settings, { ...JSON.parse(fs.readFileSync(settings)), language: 'zh' });
  save(backup, { env: { ANTHROPIC_API_KEY: 'prior' }, language: 'en' });
  save(marker, { activeChannelId: 'a' });
  const result = cli('reset');
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(fs.readFileSync(settings))).toEqual({ language: 'zh', env: { ANTHROPIC_API_KEY: 'prior' } });
  expect(fs.existsSync(marker)).toBe(false);
  expect(fs.existsSync(backup)).toBe(false);
  const list = cli('restore', '--list').stdout;
  expect(list).not.toContain('prior');
  const [{ id }] = JSON.parse(list);
  const preview = cli('restore', id, '--preview');
  expect(preview.status, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).canApply).toBe(true);
  const applied = cli('restore', id, '--apply');
  expect(applied.status, applied.stderr).toBe(0);
  expect(JSON.parse(fs.readFileSync(settings)).env.ANTHROPIC_API_KEY).toBe('PROXY_KEY');
  expect(JSON.parse(fs.readFileSync(backup)).env.ANTHROPIC_API_KEY).toBe('prior');
  expect(JSON.parse(fs.readFileSync(marker)).activeChannelId).toBe('a');
});

test('reset with only a matching active channel reports a direct switch rather than a backup restore', () => {
  save(marker, { activeChannelId: 'a' });
  save(channels, { channels: [{ id: 'a', baseUrl: 'https://direct.example', apiKey: 'provider-key' }] });
  const result = cli('reset');
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('直连');
  expect(result.stdout).not.toContain('provider-key');
  expect(JSON.parse(fs.readFileSync(settings)).env.ANTHROPIC_API_KEY).toBe('provider-key');
  expect(fs.existsSync(marker)).toBe(false);
});

test('restore lists records, returns nonzero for invalid IDs and never falls through to the interactive menu', () => {
  const list = cli('restore', '--list');
  expect(list.status, list.stderr).toBe(0);
  expect(JSON.parse(list.stdout)).toBeDefined();
  expect(cli('restore', 'not-an-id', '--apply').status).toBe(1);
});

test('reset never reports a different process as stopped or overwrites its configuration', async () => {
  const { ports } = JSON.parse(fs.readFileSync(path.join(home, '.cc-tool/config/config.json')));
  const server = net.createServer().listen(ports.proxy, '127.0.0.1');
  await once(server, 'listening');
  try {
    save(backup, { env: { ANTHROPIC_API_KEY: 'prior' } });
    const before = fs.readFileSync(settings);
    expect(cli('reset').status).toBe(1);
    expect(fs.readFileSync(settings)).toEqual(before);
    expect(server.listening).toBe(true);
  } finally {
    server.close();
  }
});

test('an occupied UI port belongs to its existing listener, never to the new daemon', async () => {
  const server = net.createServer().listen(Number(env.CC_TOOL_PORT), '127.0.0.1');
  await once(server, 'listening');
  try {
    const result = cli('ui', '--daemon');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ctx port');
    expect(server.listening).toBe(true);
  } finally {
    server.close();
  }
});

async function withUi(run, { foreground = false } = {}) {
  // Stub external build/browser launch; exercise the real CLI, HTTP server and drivers.
  const bootstrap = `
    require(${JSON.stringify(require.resolve('../../src/server/services/web-build'))}).inspectWebBuildState = () => ({ needsBuild: false });
    process.argv = ['node', ${JSON.stringify(entry)}, 'ui'];
    if (${foreground}) {
      const open = ${JSON.stringify(require.resolve('open'))};
      require.cache[open] = { loaded: true, exports: () => process.send('ready') };
    } else {
      process.argv.push('--daemon');
    }
    require(process.argv[1]);
  `;
  const child = spawn(process.execPath, ['-e', bootstrap], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 8000);
  try {
    await Promise.race([
      once(child, 'message'),
      closed.then(() => { throw new Error(output); })
    ]);
    await run(`http://127.0.0.1:${env.CC_TOOL_PORT}`);
    if (foreground) child.kill('SIGINT');
    else child.send('shutdown');
    const [code] = await closed;
    expect(code, output).toBe(0);
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  return output;
}

test('clean UI startup leaves native directories absent and guards the restore API', async () => {
  fs.rmSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const output = await withUi(async url => {
    const discovery = await fetch(`${url}/api/discovery`);
    expect(discovery.status).toBe(200);
    expect((await discovery.json()).platforms).toBeDefined();
    const restore = await fetch(`${url}/api/restore`);
    expect(await restore.json()).toMatchObject({ records: [], canWrite: true });
    const crossSite = await fetch(`${url}/api/restore`, { headers: { Origin: 'https://other.example' } });
    expect(crossSite.status).toBe(403);
  });
  expect(fs.existsSync(env.CLAUDE_CONFIG_DIR), output).toBe(false);
  expect(fs.existsSync(env.CODEX_HOME)).toBe(false);
  expect(fs.existsSync(path.join(home, '.gemini'))).toBe(false);
});

test.each([true, false])('UI restores a recorded Claude proxy only with a matching native target: %s', async matches => {
  save(channels, { channels: [{ id: 'a', baseUrl: 'https://direct.example', apiKey: 'test-key' }] });
  save(marker, { activeChannelId: 'a' });
  if (!matches) save(settings, { env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_API_KEY: 'PROXY_KEY' } });
  const before = fs.readFileSync(settings);
  const output = await withUi(async url => {
    const response = await fetch(`${url}/api/proxy/status`);
    expect((await response.json()).running).toBe(matches);
  });
  expect(fs.readFileSync(settings)).toEqual(before);
  if (matches) expect(output).toContain('Proxy server stopped');
  else expect(output).toContain('ctx restore --list');
});

test('PM2 shutdown preserves the managed OMP gateway and restart validates its native routes', async () => {
  const configPath = path.join(home, '.cc-tool/config/config.json');
  const config = JSON.parse(fs.readFileSync(configPath));
  config.ports.ompProxy = await freePort();
  save(configPath, config);
  save(path.join(home, '.cc-tool/storage/channels/omp.json'), {
    channels: [{
      id: 'example', providerKey: 'example', name: 'Example', enabled: true,
      baseUrl: 'https://example.invalid', apiKey: 'unused', model: 'example-model'
    }]
  });
  const models = path.join(env.PI_CODING_AGENT_DIR, 'models.yml');
  const persisted = path.join(home, '.cc-tool/storage/channels/active/omp.json');
  await withUi(async url => {
    const response = await fetch(`${url}/api/omp/proxy/start`, { method: 'POST' });
    expect(await response.json()).toMatchObject({ success: true, port: config.ports.ompProxy });
  });
  expect(fs.existsSync(persisted)).toBe(true);
  expect(fs.readFileSync(models, 'utf8')).toContain(`/omp/`);
  await withUi(async url => {
    const response = await fetch(`${url}/api/omp/proxy/status`);
    expect(await response.json()).toMatchObject({ running: true, port: config.ports.ompProxy });
  });
  const managedModels = fs.readFileSync(models, 'utf8');
  const editedModels = managedModels.replace('baseUrl:', 'customField: user\n    baseUrl:');
  save(models, editedModels);
  await withUi(async url => {
    expect((await (await fetch(`${url}/api/omp/proxy/status`)).json()).running).toBe(false);
  });
  expect(fs.readFileSync(models, 'utf8')).toBe(editedModels);
  const userModels = 'providers:\n  ctx-example:\n    baseUrl: https://user.invalid\n';
  save(models, userModels);
  await withUi(async url => {
    const response = await fetch(`${url}/api/omp/proxy/status`);
    expect(await response.json()).toMatchObject({ running: false });
  });
  expect(fs.readFileSync(models, 'utf8')).toBe(userModels);
});

test.skipIf(process.platform === 'win32')('foreground Ctrl+C drains active listeners before exit', async () => {
  const output = await withUi(async url => {
    const response = await fetch(`${url}/api/proxy/start`, { method: 'POST' });
    expect((await response.json()).success).toBe(true);
  }, { foreground: true });
  expect(output).toContain('WebSocket server stopped');
  expect(output).toContain('Proxy server stopped');
});

test.skipIf(process.platform === 'win32')('standalone Claude proxy needs no UI and drains on SIGTERM', async () => {
  save(settings, { env: { ANTHROPIC_API_KEY: 'prior' } });
  const child = spawn(process.execPath, [entry, 'proxy', 'start'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  try {
    await vi.waitFor(() => {
      expect(JSON.parse(fs.readFileSync(settings)).env.ANTHROPIC_API_KEY, output).toBe('PROXY_KEY');
    }, { timeout: 3000 });
    child.kill('SIGTERM');
    expect((await closed)[0], output).toBe(0);
    expect(output).toContain('Proxy server stopped');
    expect(cli('proxy', 'stop').status).toBe(0);
    expect(JSON.parse(fs.readFileSync(settings)).env.ANTHROPIC_API_KEY).toBe('prior');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
});
