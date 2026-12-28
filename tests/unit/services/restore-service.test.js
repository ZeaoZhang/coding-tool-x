'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

let home;
beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'restore-'))); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

// Run each operation as a new client, without shared caches or a real CLI profile.
function client(code) {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const fs = require('fs');
    const { NATIVE_PATHS: native, PATHS } = require('./src/config/paths');
    const driver = name => require('./src/platforms/drivers/' + name + '/native-config-implementation');
    const restore = require('./src/server/services/restore-service');
    console.log = () => {};
    (async () => { ${code} })().then(result => process.stdout.write(JSON.stringify(result)));
  `], { encoding: 'utf8', env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, OMP_COMMAND: path.join(home, 'no-omp') } }));
}

it('records one Claude proxy change and restores exact bytes and permissions without exposing secrets', () => {
  const dir = path.join(home, '.claude');
  fs.mkdirSync(dir);
  const target = path.join(dir, 'settings.json');
  const original = '{ "env": {"ANTHROPIC_API_KEY":"not-for-logs"} }\r\n';
  fs.writeFileSync(target, original, { mode: 0o640 });
  const mode = fs.statSync(target).mode;
  const { records, preview } = client(`
    driver('claude').setProxyConfig(9988);
    const records = restore.listRecords();
    return { records, preview: restore.previewRestore(records[0].id) };
  `);
  expect(records).toMatchObject([{ status: 'succeeded', platforms: ['claude'], operation: 'proxy', backupAvailable: true }]);
  expect(preview.canApply).toBe(true);
  expect(JSON.stringify({ records, preview })).not.toContain('not-for-logs');
  expect(fs.readFileSync(target, 'utf8')).toContain('127.0.0.1:9988');
  const storage = path.join(home, '.cc-tool/storage/restore', records[0].id);
  if (process.platform !== 'win32') {
    expect(fs.statSync(storage).mode & 0o077).toBe(0);
    for (const file of fs.readdirSync(storage)) expect(fs.statSync(path.join(storage, file)).mode & 0o077).toBe(0);
  }
  expect(client(`return restore.applyRestore('${records[0].id}', '${preview.fingerprint}')`)).toMatchObject({ status: 'restored' });
  expect(fs.readFileSync(target, 'utf8')).toBe(original);
  expect(fs.statSync(target).mode).toBe(mode);
  expect(fs.existsSync(target + '.cc-tool-backup')).toBe(false);
});

it('rejects stale approvals and keeps all user files when one changed', () => {
  const result = client(`
    fs.mkdirSync(native.gemini.dir);
    fs.writeFileSync(native.gemini.env, 'GEMINI_API_KEY=secret');
    driver('gemini').setProxyConfig(4567);
    const [record] = restore.listRecords();
    const preview = restore.previewRestore(record.id);
    fs.writeFileSync(native.gemini.settings, '{"manual":1}');
    let status;
    try { restore.applyRestore(record.id, preview.fingerprint); } catch (error) { status = error.statusCode; }
    return { status, current: restore.previewRestore(record.id), proxy: driver('gemini').isProxyConfig() };
  `);
  expect(result.status).toBe(409);
  expect(result.current).toMatchObject({ canApply: false, status: 'conflict' });
  expect(result.proxy).toBe(true);
  expect(fs.readFileSync(path.join(home, '.gemini/settings.json'), 'utf8')).toBe('{"manual":1}');
});

it('rejects symlinks, unregistered paths and damaged backups', () => {
  const result = client(`
    const other = PATHS.base + '/other';
    fs.mkdirSync(native.claude.dir);
    fs.writeFileSync(other, 'do not touch');
    const errors = [];
    try { driver('opencode').writeConfig(other, {}); } catch { errors.push('path'); }
    if (process.platform !== 'win32') {
      fs.symlinkSync(other, native.claude.settings);
      try { driver('claude').writeSettings({}); } catch { errors.push('link'); }
      fs.unlinkSync(native.claude.settings);
    }
    fs.writeFileSync(native.claude.settings, '{}');
    driver('claude').writeSettings({ model: 'x' });
    const [record] = restore.listRecords();
    const preview = restore.previewRestore(record.id);
    fs.writeFileSync(PATHS.storage + '/restore/' + record.id + '/0.bak', 'tampered');
    try { restore.applyRestore(record.id, preview.fingerprint); } catch { errors.push('backup'); }
    return { errors, preview: restore.previewRestore(record.id), other: fs.readFileSync(other, 'utf8') };
  `);
  expect(result.other).toBe('do not touch');
  expect(result.errors).toEqual(process.platform === 'win32' ? ['path', 'backup'] : ['path', 'link', 'backup']);
  expect(result.preview).toMatchObject({ backupAvailable: false, canApply: false });
});

it('rolls back earlier replacements when a later rename fails', () => {
  const result = client(`
    fs.mkdirSync(native.gemini.dir);
    fs.writeFileSync(native.gemini.env, 'CUSTOM=original');
    const rename = fs.renameSync;
    fs.renameSync = (src, dest) => {
      if (dest === native.gemini.settings) throw new Error('disk full');
      return rename(src, dest);
    };
    let failed = false;
    try { driver('gemini').setProxyConfig(8765); } catch { failed = true; }
    return { failed, records: restore.listRecords(), env: fs.readFileSync(native.gemini.env, 'utf8') };
  `);
  expect(result).toMatchObject({ failed: true, records: [{ status: 'rolled_back' }], env: 'CUSTOM=original' });
});

// Override OS integration before loading the driver: changing HOME alone
// does not isolate launchctl from the user's actual macOS login session.
function posixClient(runtime, code) {
  return client(`
    Object.defineProperty(process, 'platform', { value: '${runtime}' });
    process.env.SHELL = '/bin/bash';
    const commands = [];
    require('child_process').execFileSync = (cmd, args) => commands.push([cmd, ...args]);
    const codex = driver('codex');
    const profile = process.env.HOME + '/.bashrc';
    const script = PATHS.config + '/codex-env.sh';
    const state = PATHS.config + '/codex-env-state.json';
    ${code}
  `);
}

it.skipIf(process.platform === 'win32')('previews and restores Codex proxy shell, managed environment and config files together', () => {
  const profile = path.join(home, '.bashrc');
  const original = '# user shell\r\nalias x=true';
  fs.writeFileSync(profile, original, { mode: 0o640 });
  const mode = fs.statSync(profile).mode;
  const result = posixClient('linux', `
    const plan = codex.previewProxyConfig(8765);
    const clean = !fs.existsSync(native.codex.config) && !fs.existsSync(PATHS.config + '/codex-env.sh')
      && !process.env.CC_PROXY_KEY && !restore.listRecords().length;
    codex.applyProxyConfig(plan.fingerprint, 8765);
    const records = restore.listRecords();
    const preview = restore.previewRestore(records[0].id);
    return { plan, clean, records, preview };
  `);
  expect(result.clean).toBe(true);
  expect(result.records).toMatchObject([{ operation: 'proxy', status: 'succeeded', platforms: ['codex'] }]);
  expect(fs.readFileSync(profile, 'utf8')).toContain('codex-env.sh');
  const created = ['.codex/config.toml', '.cc-tool/config/codex-env.sh', '.cc-tool/config/codex-env-state.json',
    '.profile', '.config/environment.d/codex-env.conf'];
  const paths = created.map(name => path.join(home, name));
  const { id, fingerprint } = result.preview;
  expect(posixClient('linux', `return restore.applyRestore('${id}', '${fingerprint}')`).status).toBe('restored');
  expect(fs.readFileSync(profile, 'utf8')).toBe(original);
  expect(fs.statSync(profile).mode).toBe(mode);
  for (const file of paths) expect(fs.existsSync(file)).toBe(false);
  for (const plan of [result.plan, result.preview]) {
    expect(plan.changes.map(change => change.path)).toEqual(expect.arrayContaining([profile, ...paths]));
  }
});

it.skipIf(process.platform === 'win32')('rolls back Codex env files and config if profile replacement fails before launchctl', () => {
  expect(posixClient('darwin', `
    fs.mkdirSync(native.codex.dir);
    fs.writeFileSync(native.codex.config, '# before');
    fs.writeFileSync(profile, '# original');
    const rename = fs.renameSync;
    fs.renameSync = (src, dest) => {
      if (dest === profile) throw new Error('profile write failed');
      return rename(src, dest);
    };
    let error;
    try { codex.setProxyConfig(4567); } catch (e) { error = e.message; }
    return [error, restore.listRecords()[0].status, fs.readFileSync(native.codex.config, 'utf8'),
      fs.readFileSync(profile, 'utf8'), fs.existsSync(native.codex.configBackup),
      fs.existsSync(script), fs.existsSync(state), !!process.env.CC_PROXY_KEY, commands];
  `)).toEqual(['profile write failed', 'rolled_back', '# before', '# original', false, false, false, false, []]);
});

it.skipIf(process.platform === 'win32')('rejects stale Codex profile approval and refuses undo after a user edit', () => {
  const result = posixClient('darwin', `
    const plan = codex.previewProxyConfig(8765);
    fs.writeFileSync(profile, '# before');
    let rejected;
    try { codex.applyProxyConfig(plan.fingerprint, 8765); } catch (e) { rejected = e.statusCode; }
    const clean = !fs.existsSync(script) && !fs.existsSync(native.codex.config) && !process.env.CC_PROXY_KEY
      && !commands.length && !restore.listRecords().length;
    codex.setProxyConfig(8765);
    const [record] = restore.listRecords();
    const preview = restore.previewRestore(record.id);
    fs.appendFileSync(profile, '# manual');
    let blocked;
    try { restore.applyRestore(record.id, preview.fingerprint); } catch (e) { blocked = e.statusCode; }
    return { rejected, clean, blocked, commands, active: codex.isProxyConfig() && fs.existsSync(script),
      conflict: restore.previewRestore(record.id).status, rollback: [plan.rollback, preview.rollback] };
  `);
  expect(result).toMatchObject({ rejected: 409, clean: true, blocked: 409, active: true, conflict: 'conflict',
    commands: [['launchctl', 'setenv', 'CC_PROXY_KEY', 'PROXY_KEY']] });
  for (const note of result.rollback) expect(note).toContain('launchctl');
});

it.skipIf(process.platform === 'win32')('protects Codex legacy restore deletions, including Linux login exports', () => {
  expect(posixClient('linux', `
    process.env.SHELL = '/bin/sh';
    fs.mkdirSync(native.codex.dir);
    fs.writeFileSync(native.codex.config, '# original');
    codex.setProxyConfig(4567);
    const login = process.env.HOME + '/.profile';
    const files = [login, script, state, process.env.HOME + '/.config/environment.d/codex-env.conf'];
    const before = files.map(file => fs.readFileSync(file, 'utf8'));
    codex.restoreSettings();
    const clean = !fs.readFileSync(login, 'utf8').includes('CC_PROXY_KEY')
      && files.slice(1).every(file => !fs.existsSync(file));
    const record = restore.listRecords().find(item => item.operation === 'legacy-restore');
    restore.applyRestore(record.id, restore.previewRestore(record.id).fingerprint);
    return [before[0].includes("export CC_PROXY_KEY='PROXY_KEY'"), clean, codex.isProxyConfig(),
      files.every((file, i) => fs.readFileSync(file, 'utf8') === before[i])];
  `)).toEqual([true, true, true, true]);
});

it.skipIf(process.platform === 'win32')('protects existing managed secrets without trusting profile paths in Codex state', () => {
  expect(posixClient('linux', `
    const other = process.env.HOME + '/other';
    const login = process.env.HOME + '/.profile';
    const legacy = process.env.HOME + '/.zshrc';
    const block = '# >>> coding-tool codex env >>>\\n# secret-before\\n# <<< coding-tool codex env <<<\\n';
    fs.mkdirSync(PATHS.config, { recursive: true });
    fs.writeFileSync(other, block);
    fs.writeFileSync(legacy, block);
    fs.writeFileSync(login, '# login', { mode: 0o644 });
    fs.chmodSync(login, 0o644);
    const saved = JSON.stringify({ version: 1, values: { CHANNEL_KEY: 'secret-before' }, profiles: [other, legacy] });
    fs.writeFileSync(state, saved);
    const plan = codex.previewProxyConfig(1234);
    codex.applyProxyConfig(plan.fingerprint, 1234);
    const records = restore.listRecords();
    const preview = restore.previewRestore(records[0].id);
    const history = fs.readFileSync(PATHS.storage + '/restore/' + preview.id + '/record.json', 'utf8');
    const privateFiles = [script, state, login].every(file => (fs.statSync(file).mode & 0o077) === 0);
    const migrated = fs.readFileSync(legacy, 'utf8') === '' && fs.readFileSync(other, 'utf8') === block;
    const retained = fs.readFileSync(script, 'utf8').includes('secret-before');
    restore.applyRestore(preview.id, preview.fingerprint);
    return [privateFiles, migrated, retained, JSON.stringify([plan, preview, records, history]).includes('secret-before'),
      fs.readFileSync(legacy, 'utf8') === block, fs.readFileSync(state, 'utf8') === saved,
      fs.readFileSync(login, 'utf8'), fs.statSync(login).mode & 0o777];
  `)).toEqual([true, true, true, false, true, true, '# login', 0o644]);
});

it('groups managed OMP files, restores Codex TOML, and rejects writes after a malformed config read', () => {
  expect(client(`
    fs.mkdirSync(native.codex.dir);
    fs.writeFileSync(native.codex.config, '# original\\nmodel = \"gpt\"');
    driver('codex').writeConfig({ model: 'new' });
    const [codex] = restore.listRecords();
    restore.applyRestore(codex.id, restore.previewRestore(codex.id).fingerprint);
    driver('omp').writeManagedOmpProviders([{id: 'one', name: 'one', model: 'test', baseUrl: 'https://example.org', apiKey: 'secret'}]);
    const omp = restore.listRecords().find(r => r.platforms.includes('omp'));
    restore.applyRestore(omp.id, restore.previewRestore(omp.id).fingerprint);
    const original = fs.readFileSync(native.codex.config, 'utf8');
    fs.writeFileSync(native.codex.config, 'invalid @');
    let failed = false;
    try { driver('codex').setProxyConfig(8999); } catch { failed = true; }
    return { original, failed, models: fs.existsSync(native.omp.models), settings: fs.existsSync(native.omp.settings) };
  `)).toEqual({ original: '# original\nmodel = "gpt"', failed: true, models: false, settings: false });
});

it('keeps notification preview and initialization read-only, writes only selected platforms, and undoes newly created files', () => {
  const result = client(`
    const hooks = require('./src/platforms/notification-hooks');
    hooks.initDefaultHooks();
    hooks.syncManagedNotificationAssets();
    const input = { platforms: { claude: { enabled: true, type: 'dialog' } } };
    const preview = hooks.previewNotificationSettings(input);
    const untouched = !fs.existsSync(native.claude.dir) && !fs.existsSync(PATHS.notifyHook);
    const saved = hooks.saveNotificationSettings({ ...input, fingerprint: preview.fingerprint });
    const untouchedOthers = [native.gemini.dir, native.codex.dir, native.omp.dir, native.opencode.config].every(dir => !fs.existsSync(dir));
    const [record] = restore.listRecords();
    restore.applyRestore(record.id, restore.previewRestore(record.id).fingerprint);
    return { untouched, untouchedOthers, enabled: saved.platforms.claude.enabled, record, script: fs.existsSync(PATHS.notifyHook), settings: fs.existsSync(native.claude.settings) };
  `);
  expect(result).toMatchObject({ untouched: true, untouchedOthers: true, enabled: true, script: false, settings: false, record: { operation: 'notification', platforms: ['claude'] } });
});

it('rejects stale notification writes and protects malformed settings and third-party hooks', () => {
  const result = client(`
    const hooks = require('./src/platforms/notification-hooks');
    const input = { platforms: { codex: { enabled: true } } };
    const preview = hooks.previewNotificationSettings(input);
    fs.mkdirSync(native.codex.dir);
    fs.writeFileSync(native.codex.config, 'model = "external"');
    const failures = [];
    try { hooks.saveNotificationSettings({ ...input, fingerprint: preview.fingerprint }); } catch { failures.push('stale'); }
    for (const text of ['notify = ["node", "/other/notify-hook.js"]', 'broken @']) {
      fs.writeFileSync(native.codex.config, text);
      try { hooks.previewNotificationSettings(input); } catch { failures.push('unsafe'); }
    }
    return { failures, script: fs.existsSync(PATHS.notifyHook), records: restore.listRecords() };
  `);
  expect(result).toEqual({ failures: ['stale', 'unsafe', 'unsafe'], script: false, records: [] });
});

it('serves immutable preview, guards remote and stale requests and accepts only the reviewed restore', () => {
  const result = client(`
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/api/restore', require('./src/server/api/restore'));
    app.use('/api/hooks', require('./src/server/api/hooks'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const request = (route, body, headers = {}) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }
    });
    try {
      const input = { platforms: { claude: { enabled: true } } };
      const { fingerprint } = await (await request('hooks/preview', input)).json();
      const blocked = await request('hooks', input);
      const saved = await request('hooks', { ...input, fingerprint });
      const [record] = (await (await request('restore')).json()).records;
      const route = 'restore/' + record.id;
      const preview = await (await request(route + '/preview')).json();
      const apply = body => request(route + '/apply', body);
      const body = { fingerprint: preview.fingerprint };
      const remote = await request(route + '/apply', body, { 'x-forwarded-for': '192.0.2.1' });
      const cross = await request(route + '/apply', body, { origin: 'https://example.org' });
      const extra = await apply({ ...body, path: PATHS.uiConfig });
      const stale = await apply({ fingerprint: '0'.repeat(64) });
      const restored = await apply(body);
      return [blocked.status, saved.status, remote.status, cross.status, extra.status, stale.status, restored.status, fs.existsSync(native.claude.settings)];
    } finally { server.close(); }
  `);
  expect(result).toEqual([400, 200, 403, 403, 400, 409, 200, false]);
});

it('CLI rejects ambiguous invocations and never silently succeeds on conflicts', () => {
  const result = client(`
    const { handleRestore } = require('./src/commands/restore');
    driver('claude').writeSettings({ model: 'first' });
    const [record] = handleRestore(['--list']);
    const preview = handleRestore([record.id, '--preview']);
    fs.writeFileSync(native.claude.settings, 'external');
    const errors = [];
    for (const args of [[], ['--list', 'extra'], [record.id], [record.id, '--apply', '--preview'], [record.id, '--apply']]) {
      try { handleRestore(args); } catch { errors.push(args); }
    }
    return { errors: errors.length, canApply: preview.canApply, current: fs.readFileSync(native.claude.settings, 'utf8') };
  `);
  expect(result).toEqual({ errors: 5, canApply: true, current: 'external' });
});

it('retains completed resources after an interrupted process and restores only verified writes', () => {
  expect(() => client(`
    fs.mkdirSync(native.gemini.dir);
    fs.writeFileSync(native.gemini.env, 'CUSTOM=before');
    const rename = fs.renameSync;
    fs.renameSync = (src, dest) => {
      rename(src, dest);
      if (dest === native.gemini.env) process.exit(31);
    };
    driver('gemini').setProxyConfig(1234);
  `)).toThrow()
  expect(client(`
    const [record] = restore.listRecords();
    const plan = restore.previewRestore(record.id);
    const restored = restore.applyRestore(record.id, plan.fingerprint);
    return [record.status, restored.status, fs.readFileSync(native.gemini.env, 'utf8'), fs.existsSync(native.gemini.settings)];
  `)).toEqual(['incomplete', 'restored', 'CUSTOM=before', false]);
});

it('does not remove a shared script while another platform uses it and rejects unowned scripts', () => {
  expect(client(`
    const hooks = require('./src/platforms/notification-hooks');
    function save(platforms) {
      const { fingerprint } = hooks.previewNotificationSettings({ platforms });
      return hooks.saveNotificationSettings({ platforms, fingerprint });
    }
    save({ claude: { enabled: true }, omp: { enabled: true } });
    save({ claude: { enabled: false } });
    const retained = fs.existsSync(PATHS.notifyHook);
    fs.writeFileSync(PATHS.notifyHook, 'user script');
    let blocked = false;
    try { save({ omp: { enabled: false } }); } catch { blocked = true; }
    return [retained, blocked, fs.readFileSync(PATHS.notifyHook, 'utf8'), fs.existsSync(hooks.getOmpManagedExtensionPath())];
  `)).toEqual([true, true, 'user script', true]);
});

it('reports pre-write backup failure and leaves the original and mode unchanged', () => {
  expect(client(`
    fs.mkdirSync(native.claude.dir);
    fs.writeFileSync(native.claude.settings, '{}');
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, ...args) => {
      if (String(file).endsWith('.bak')) throw new Error('disk full');
      return write(file, ...args);
    };
    let blocked = false;
    try { driver('claude').writeSettings({ model: 'changed' }); } catch { blocked = true; }
    const [record] = restore.listRecords();
    return [blocked, record.status, record.backupAvailable, fs.readFileSync(native.claude.settings, 'utf8')];
  `)).toEqual([true, 'failed', false, '{}']);
});

it('previews proxy plans without touching native backups and refuses a changed target', () => {
  expect(client(`
    const claude = driver('claude');
    fs.mkdirSync(native.claude.dir);
    fs.writeFileSync(native.claude.settings, '{}');
    const plan = claude.previewProxyConfig(8765);
    const clean = !fs.existsSync(native.claude.settingsBackup) && restore.listRecords().length === 0;
    fs.writeFileSync(native.claude.settings, '{"changed":true}');
    let rejected = false;
    try { claude.applyProxyConfig(plan.fingerprint, 8765); } catch (error) { rejected = error.statusCode === 409; }
    const next = claude.previewProxyConfig(8765);
    const applied = claude.applyProxyConfig(next.fingerprint, 8765);
    return [clean, rejected, applied.port, claude.readSettings().changed, claude.getCurrentProxyPort()];
  `)).toEqual([true, true, 8765, true, 8765]);
});

it('does not remove a shared script needed by another later notification change', () => {
  expect(client(`
    const hooks = require('./src/platforms/notification-hooks');
    function enable(platform) {
      const input = { platforms: { [platform]: { enabled: true } } };
      return hooks.saveNotificationSettings({ ...input, fingerprint: hooks.previewNotificationSettings(input).fingerprint }).change.id;
    }
    const first = enable('claude');
    const second = enable('gemini');
    const conflict = restore.previewRestore(first);
    restore.applyRestore(second, restore.previewRestore(second).fingerprint);
    return [conflict.canApply, conflict.status, restore.previewRestore(first).canApply];
  `)).toEqual([false, 'conflict', true]);
});

it('preserves a malformed notification configuration and rejects unsupported save fields', () => {
  expect(client(`
    const hooks = require('./src/platforms/notification-hooks');
    const failures = [];
    for (const input of [{ platforms: { claude: { enabled: true } }, path: '/tmp/other' }, { remoteNotifications: null }]) {
      try { hooks.previewNotificationSettings(input); } catch (e) { failures.push(e.statusCode); }
    }
    return failures;
  `)).toEqual([400, 400]);
});

it('does not disclose saved provider secrets in plans or history and preserves unrelated preferences', () => {
  expect(client(`
    const hooks = require('./src/platforms/notification-hooks');
    fs.mkdirSync(PATHS.config, { recursive: true });
    fs.writeFileSync(PATHS.uiConfig, JSON.stringify({ theme: 'dark', otherSetting: 'keep' }));
    const input = { remoteNotifications: { providers: [
      { type: 'telegramBot', enabled: true, config: { botToken: 'token-for-local-use', chatId: '1' } }
    ] } };
    const preview = hooks.previewNotificationSettings(input);
    const { change } = hooks.saveNotificationSettings({ ...input, fingerprint: preview.fingerprint });
    const history = [preview, change, restore.listRecords(), restore.previewRestore(change.id)];
    const saved = JSON.parse(fs.readFileSync(PATHS.uiConfig));
    return [JSON.stringify(history).includes('token-for-local-use'), saved.otherSetting, saved.theme, fs.existsSync(PATHS.notifyHook)];
  `)).toEqual([false, 'keep', 'dark', false]);
});

it('rejects redirected history and identifies unreadable records without breaking the list', () => {
  expect(client(`
    driver('claude').writeSettings({ model: 'first' });
    const [record] = restore.listRecords();
    const file = PATHS.storage + '/restore/' + record.id + '/record.json';
    const data = JSON.parse(fs.readFileSync(file));
    data.entries[0].path = PATHS.base + '/untrusted';
    fs.writeFileSync(file, JSON.stringify(data));
    let error;
    try { restore.previewRestore(record.id); } catch (e) { error = e.statusCode; }
    return [restore.listRecords()[0].status, error, fs.existsSync(data.entries[0].path)];
  `)).toEqual(['manual', 409, false]);
});

it('refuses config-shaped writes to OpenCode plugin and OMP extension paths', () => {
  expect(client(`
    const hooks = require('./src/platforms/notification-hooks');
    const denied = [];
    try { driver('opencode').writeConfig(hooks.getOpenCodeManagedPluginPath(), {x: 1}); } catch { denied.push('opencode'); }
    try { driver('omp').writeModelsConfig({}, hooks.getOmpManagedExtensionPath()); } catch { denied.push('omp'); }
    return denied;
  `)).toEqual(['opencode', 'omp']);
});

it('restores the Claude active channel marker with the reset settings as a single CLI operation', () => {
  expect(client(`
    fs.mkdirSync(native.claude.dir);
    fs.mkdirSync(PATHS.activeChannelDir, { recursive: true });
    fs.writeFileSync(native.claude.settings, '{"model":"before"}');
    fs.writeFileSync(PATHS.activeChannel.claude, '{"id":"channel"}');
    restore.recordChange('reset', () => {
      driver('claude').writeSettings({});
      restore.stageNative('claude', PATHS.activeChannel.claude, null);
    }, { source: 'cli' });
    const [record] = restore.listRecords();
    const removed = !fs.existsSync(PATHS.activeChannel.claude);
    const { handleRestore } = require('./src/commands/restore');
    const result = handleRestore([record.id, '--apply']);
    return [removed, result.status, result.source, driver('claude').readSettings().model, JSON.parse(fs.readFileSync(PATHS.activeChannel.claude)).id];
  `)).toEqual([true, 'restored', 'cli', 'before', 'channel']);
});
