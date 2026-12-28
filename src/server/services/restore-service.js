'use strict';

const fs = require('fs');
const path = require('path');
const { randomUUID, createHash } = require('crypto');

const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = data => createHash('sha256').update(data).digest('hex');
const fingerprint = data => digest(JSON.stringify(data));
const isWindows = process.platform === 'win32';
const root = () => path.join(require('../../config/paths').PATHS.storage, 'restore');
const conflict = () => failure('目标或备份已变化，请重新预览。', 409);
function failure(message, statusCode = 500) {
  return Object.assign(new Error(message), { statusCode });
}

// Records identify resources, never supply destinations. Re-derive paths for every
// invocation (including profile/CLI home changes between a server and a CLI).
function resources(platform) {
  const { PATHS, NATIVE_PATHS = {}, HOME_DIR } = require('../../config/paths');
  const native = NATIVE_PATHS[platform];
  switch (platform) {
    case 'ctx': return { ui: PATHS.uiConfig, notify: PATHS.notifyHook };
    case 'claude': return { settings: native.settings, backup: native.settingsBackup, active: PATHS.activeChannel?.claude };
    case 'codex': {
      const files = { config: native.config, auth: native.auth, backup: native.configBackup, authBackup: native.authBackup };
      if (!isWindows) {
        const { getPosixEnvironmentResources } = require('../../platforms/drivers/codex/env-manager');
        Object.assign(files, getPosixEnvironmentResources(HOME_DIR, PATHS.config, process.platform));
      }
      return files;
    }
    case 'gemini': {
      const settings = path.join(path.dirname(native.env), 'settings.json');
      return { env: native.env, settings, backup: native.envBackup, settingsBackup: `${settings}.cc-tool-backup` };
    }
    case 'opencode': {
      const entries = { plugin: path.join(native.config, 'plugins', 'coding-tool-notify.js') };
      for (const name of ['opencode.json', 'opencode.jsonc', 'config.json']) {
        entries[name] = path.join(native.config, name);
        entries[`${name}Backup`] = `${entries[name]}.cc-tool-backup`;
      }
      return entries;
    }
    case 'omp': {
      const omp = require('../../platforms/drivers/omp/config').getOmpPaths(process.env, { resolveRuntime: false });
      return {
        models: omp.modelsYml, settings: omp.settings, visibility: omp.managedVisibilityState,
        legacy: omp.managedProviderExtension,
        notify: path.join(native?.extensions || path.join(omp.agentDir, 'extensions'), 'coding-tool-notify.ts')
      };
    }
    case 'dsh': {
      const { getDshHome } = require('../../config/paths');
      const { PATCH_FILE } = require('../../platforms/drivers/dsh/config');
      const { CREDENTIALS_FILE } = require('../../platforms/drivers/dsh/channels');
      const home = getDshHome();
      const { NOTIFY_FILE } = require('../../platforms/drivers/dsh/notification');
      return { patch: path.join(home, PATCH_FILE), credentials: path.join(home, CREDENTIALS_FILE), notify: path.join(home, NOTIFY_FILE) };
    }
    default: throw failure('不支持的配置资源', 400);
  }
}

function resolveResource(platform, file) {
  const targets = resources(platform);
  const key = Object.keys(targets).find(name => targets[name] === file);
  if (!key || !path.isAbsolute(file)) throw failure('不支持的配置路径', 400);
  return { platform, key, path: file };
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function checkParents(file) {
  // Resolve OS-level aliases such as /var on macOS but not redirected profiles.
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir)) {
    const info = stat(dir);
    if (info && !info.isDirectory() && !(process.platform === 'darwin' && ['/var', '/tmp', '/etc'].includes(dir))) {
      throw failure('配置目录不是普通目录，请检查链接。', 409);
    }
    dir = path.dirname(dir);
  }
}

function checkPrivate(info) {
  if (!isWindows && (info.uid !== process.getuid() || (info.mode & 0o077))) {
    throw failure('恢复目录或备份权限不安全。', 409);
  }
}

function inspect(file, privateFile = false) {
  checkParents(file);
  const info = stat(file);
  if (!info) return { bytes: null, state: null };
  if (!info.isFile() || info.nlink !== 1) throw failure('不支持链接或特殊文件。', 409);
  if (privateFile) checkPrivate(info);
  const bytes = fs.readFileSync(file, fs.constants.O_NOFOLLOW ? { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW } : undefined);
  return { bytes, state: { hash: digest(bytes), mode: info.mode & 0o777 } };
}

function privateDir(dir, create = false) {
  checkParents(dir);
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = stat(dir);
  if (!info) return false;
  if (!info.isDirectory()) throw conflict();
  checkPrivate(info);
  return true;
}

// SQLite's process lock is automatically released on a crash. No config data
// goes in the lock file. All participating synchronous writers share the lock.
function locked(run) {
  privateDir(root(), true);
  const file = path.join(root(), 'lock.sqlite');
  const info = stat(file);
  if (info && (!info.isFile() || info.nlink !== 1)) throw conflict();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  try {
    try { db.exec('PRAGMA busy_timeout=2000; BEGIN IMMEDIATE'); }
    catch { throw failure('其他操作正在写入配置，请稍后重试。', 409); }
    return run();
  } finally {
    db.close();
  }
}

function replace(file, bytes, mode, verify) {
  checkParents(file);
  if (bytes === null) {
    verify();
    fs.unlinkSync(file);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      if (!isWindows) fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    verify();
    fs.renameSync(temp, file);
  } finally {
    if (stat(temp)) fs.unlinkSync(temp);
  }
}

const equal = (left, right) => left?.hash === right?.hash && left?.mode === right?.mode;
function checkState(file, expected) {
  if (!equal(inspect(file).state, expected)) throw conflict();
}

function saveRecord(record, status) {
  const file = path.join(root(), record.id, 'record.json');
  record.status = status;
  replace(file, JSON.stringify(record), 0o600, () => privateDir(path.dirname(file)));
}

function backupPath(id, index) {
  return path.join(root(), id, `${index}.bak`);
}

function writeBatch(record, changes, restoring, verify) {
  const done = [];
  const previousStatus = record.status;
  saveRecord(record, restoring ? 'restoring' : 'writing');
  try {
    for (const change of changes) {
      const { path: file, before, after, bytes } = change;
      replace(file, bytes, after?.mode, () => checkState(file, before));
      done.push(change);
    }
    verify?.();
    for (const change of changes) checkState(change.path, change.after);
    saveRecord(record, restoring ? 'restored' : 'succeeded');
  } catch (error) {
    let manual = false;
    for (const { path: file, before, after, original } of done.reverse()) {
      try {
        replace(file, original, before?.mode, () => checkState(file, after));
        checkState(file, before);
      } catch { manual = true; }
    }
    saveRecord(record, manual ? 'manual' : restoring ? previousStatus : done.length ? 'rolled_back' : 'failed');
    if (manual) throw failure('写入未完成，部分文件需人工恢复。');
    throw error;
  } finally {
    if (changes.some(c => c.platform === 'ctx' && c.key === 'ui')) {
      require('./ui-config').invalidateUIConfigCache();
    }
  }
}

function description(change) {
  const { platform, key, path: file, before, after } = change;
  const action = equal(before, after) ? 'skip' : !before ? 'create' : !after ? 'delete' : 'modify';
  const format = state => state ? `${state.mode.toString(8)} · ${state.hash.slice(0, 10)}` : '不存在';
  return { platform, resource: key, path: file, action, diff: `${format(before)} → ${format(after)}`,
    reason: action === 'skip' ? '内容与权限无变化' : null };
}

function rollbackLimit(operation, entries) {
  if (!['proxy', 'legacy-restore'].includes(operation) || !entries.some(entry => entry.platform === 'codex')) return '';
  return isWindows
    ? ' 不会还原 Windows 用户环境变量、环境同步状态或已运行的进程。'
    : ' 不会还原已加载的进程环境或 macOS launchctl 环境变量，请手动检查并重启相关终端。';
}

function commit(operation, changes, options, verify) {
  const entries = changes.map(({ bytes, original, ...entry }) => entry);
  const plan = {
    operation, scope: 'user', fingerprint: fingerprint({ operation, entries, intent: options.intent }),
    changes: changes.map(description),
    rollback: '在恢复中心按记录还原原件与权限，删除本次新建的文件。' + rollbackLimit(operation, entries)
  };
  if (options.preview) return plan;
  if (options.fingerprint !== undefined && options.fingerprint !== plan.fingerprint) throw conflict();
  const writes = changes.filter(change => !equal(change.before, change.after));
  if (!writes.length) {
    verify();
    return { ...plan, status: 'skipped' };
  }
  const record = {
    id: randomUUID(), createdAt: new Date().toISOString(), operation,
    source: options.source || 'driver', entries: entries.filter(entry => !equal(entry.before, entry.after))
  };
  privateDir(path.join(root(), record.id), true);
  saveRecord(record, 'preparing');
  try {
    writes.forEach(({ original, before, path: file }, index) => {
      checkState(file, before);
      if (original === null) return;
      const backup = backupPath(record.id, index);
      fs.writeFileSync(backup, original, { mode: 0o600, flag: 'wx', flush: true });
      if (inspect(backup, true).state?.hash !== before.hash) throw conflict();
    });
  } catch {
    saveRecord(record, 'failed');
    throw failure('原件备份或校验失败，未写入配置。', 409);
  }
  writeBatch(record, writes, false, verify);
  return { ...plan, id: record.id, status: record.status };
}

// Native drivers are synchronous. Nested calls (e.g. hooks -> Codex) stage in
// the outer operation so a single confirmation/undo covers every resource.
let pending;
function recordChange(operation, build, options = {}) {
  if (pending) throw failure('不能嵌套配置事务');
  const run = () => {
    const batch = { changes: new Map(), originals: new Map(), verify: [], afterCommit: [] };
    pending = batch;
    let result;
    try { result = build(); } finally { pending = null; }
    const plan = commit(operation, [...batch.changes.values()], options, () => batch.verify.forEach(fn => fn()));
    if (!options.preview) batch.afterCommit.forEach(fn => fn());
    return { result, plan };
  };
  return options.preview ? run() : locked(run);
}

function watchResource(platform, file) {
  resolveResource(platform, file);
  if (!pending.originals.has(file)) pending.originals.set(file, inspect(file));
  return pending.originals.get(file);
}

function stageNative(platform, file, content, mode) {
  if (!pending) {
    recordChange('config', () => stageNative(platform, file, content, mode));
    return;
  }
  const resource = resolveResource(platform, file);
  const { bytes: original, state: before } = watchResource(platform, file);
  const bytes = content === null ? null : Buffer.from(content);
  const after = bytes === null ? null : { hash: digest(bytes), mode: isWindows ? 0o666 : mode ?? before?.mode ?? 0o600 };
  pending.changes.set(file, { ...resource, before, after, original, bytes });
}

function recorded(operation, fn) {
  return (...args) => {
    if (pending) return fn(...args);
    return recordChange(operation, () => fn(...args)).result;
  };
}

// Preview and stale confirmations never run external side effects or write files.
function proxyOperations(build) {
  return {
    setProxyConfig: recorded('proxy', build),
    previewProxyConfig(...args) {
      return recordChange('proxy', () => build(...args), { preview: true }).plan;
    },
    applyProxyConfig(expected, ...args) {
      if (typeof expected !== 'string') throw failure('请先预览代理变更。', 400);
      return recordChange('proxy', () => build(...args), { fingerprint: expected }).result;
    }
  };
}

function afterWrite(fn) {
  pending.verify.push(fn);
}

// Non-reversible process/session updates must wait for verified file writes
// and a durable success record, not merely the last rename.
function afterCommit(fn) {
  pending.afterCommit.push(fn);
}

function loadRecord(id) {
  if (typeof id !== 'string' || !idPattern.test(id)) throw failure('记录 ID 无效。', 400);
  const dir = path.join(root(), id);
  if (!privateDir(root()) || !privateDir(dir)) throw failure('未找到恢复记录。', 404);
  try {
    const record = JSON.parse(inspect(path.join(dir, 'record.json'), true).bytes);
    if (record.id !== id || !record.entries.length || !Array.isArray(record.entries)) throw conflict();
    for (const entry of record.entries) {
      const targets = resources(entry.platform);
      if (!Object.hasOwn(targets, entry.key) || targets[entry.key] !== entry.path || !path.isAbsolute(entry.path)) throw conflict();
      for (const state of [entry.before, entry.after]) {
        if (state !== null && (!/^[0-9a-f]{64}$/.test(state.hash) || !Number.isInteger(state.mode) || state.mode < 0 || state.mode > 0o777)) throw conflict();
      }
    }
    return record;
  } catch { throw failure('记录损坏或配置目录已变化，需人工检查。', 409); }
}

function backup(record, index) {
  const { before } = record.entries[index];
  if (!before) return null;
  const snapshot = inspect(backupPath(record.id, index), true);
  if (snapshot.state?.hash !== before.hash) throw conflict();
  return snapshot.bytes;
}

function summary(record) {
  const { id, createdAt, operation, source, status, entries } = record;
  const platforms = [...new Set(entries.map(entry => entry.platform).filter(p => p !== 'ctx'))];
  let backupAvailable = true;
  try { entries.forEach((_, i) => backup(record, i)); } catch { backupAvailable = false; }
  return {
    id, createdAt, operation, source, scope: 'user', platforms, backupAvailable,
    status: ['preparing', 'writing', 'restoring'].includes(status) ? 'incomplete' : status
  };
}

function listRecords() {
  if (!privateDir(root())) return [];
  return fs.readdirSync(root()).filter(id => idPattern.test(id)).map(id => {
    try { return summary(loadRecord(id)); }
    catch { return { id, status: 'manual', backupAvailable: false, platforms: [] }; }
  }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

function restorePlan(record) {
  const info = summary(record);
  const changes = [];
  let blocked = false;
  const details = record.entries.map((entry, index) => {
    const target = { ...entry, before: entry.after, after: entry.before };
    try {
      const current = inspect(entry.path);
      if (entry.platform === 'ctx' && entry.key === 'notify' && !entry.before && current.state) {
        const status = require('../../platforms/notification-hooks').getNotificationSettings().platforms;
        const dependent = Object.keys(status).some(platform => status[platform].enabled && !info.platforms.includes(platform));
        if (dependent) {
          blocked = true;
          return { ...description(target), action: 'conflict', reason: '其他平台仍在使用此通知脚本。' };
        }
      }
      const matches = equal(current.state, entry.after);
      if (!matches && !(info.status === 'incomplete' && equal(current.state, entry.before))) {
        blocked = true;
        return { ...description({ ...target, before: current.state }), action: 'conflict', reason: '与 CTX 写入结果不符，保留当前文件。' };
      }
      if (matches && info.backupAvailable) changes.push({ ...target, original: current.bytes, bytes: backup(record, index) });
      return description({ ...target, before: current.state });
    } catch {
      blocked = true;
      return { ...description(target), action: 'conflict', reason: '无法安全读取文件或备份。' };
    }
  });
  const eligible = ['succeeded', 'incomplete'].includes(info.status);
  const canApply = eligible && !blocked && info.backupAvailable && changes.length > 0;
  const reason = !eligible ? '该操作不可自动恢复。' : !info.backupAvailable ? '备份缺失或校验失败。'
    : blocked ? '存在冲突，未改动任何文件。' : !changes.length ? '没有待还原的文件。' : null;
  return {
    changes,
    preview: {
      ...info, status: blocked && eligible ? 'conflict' : info.status, changes: details, reason, canApply,
      fingerprint: fingerprint({ record, details, canApply }),
      rollback: '仅恢复列出的文件和权限，不改变进程、环境变量或运行中的代理。' + rollbackLimit(record.operation, record.entries)
    }
  };
}

function previewRestore(id) {
  return restorePlan(loadRecord(id)).preview;
}

function applyRestore(id, expected, source = 'cli') {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) throw failure('请先预览恢复操作。', 400);
  return locked(() => {
    const record = loadRecord(id);
    const { preview, changes } = restorePlan(record);
    if (!preview.canApply || preview.fingerprint !== expected) throw conflict();
    changes.forEach(({ original, before }, i) => {
      if (!original) return;
      const file = path.join(root(), id, `${randomUUID()}-${i}.undo`);
      fs.writeFileSync(file, original, { mode: 0o600, flag: 'wx', flush: true });
      if (inspect(file, true).state?.hash !== before.hash) throw conflict();
    });
    record.restoredBy = source;
    writeBatch(record, changes, true);
    return summary(record);
  });
}

module.exports = {
  listRecords, previewRestore, applyRestore,
  recordChange, recorded, proxyOperations, stageNative, watchResource, afterWrite, afterCommit
};
