const fs = require('fs');
const { randomUUID } = require('crypto');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('../config/loader');
const { PATHS } = require('../config/paths');
const {
  findProcessByPort,
  isPortInUse,
  waitForPortRelease,
  getPortToolIssue,
  formatPortToolIssue
} = require('../utils/port-helper');
const { hasHostFlag } = require('../utils/cli-flags');
const { getPlatformRegistry, getPlatformRuntime } = require('../platforms/runtime');
const PM2_APP_NAME = 'cc-tool';
const ENTRY = path.join(__dirname, '../index.js');
let pm2;
const STARTUP_LOG_FILE = 'cc-tool-out.log';
const CURRENT_PM2_FORK_PATH = resolveCurrentPm2ForkPath();

function resolveCurrentPm2ForkPath() {
  try {
    return require.resolve('pm2/lib/ProcessContainerFork');
  } catch {
    return '';
  }
}

/**
 * 连接到 PM2
 */
function connectPM2() {
  pm2 = require('pm2');
  return new Promise((resolve, reject) => {
    pm2.connect((err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

/**
 * 断开 PM2 连接
 */
function disconnectPM2() {
  pm2.disconnect();
}

/**
 * 获取进程列表
 */
function getProcessList() {
  return new Promise((resolve, reject) => {
    pm2.list((err, list) => {
      if (err) {
        reject(err);
      } else {
        resolve(list);
      }
    });
  });
}

function pm2Action(action, target) {
  return new Promise((resolve, reject) => {
    pm2[action](target, err => err ? reject(err) : resolve());
  });
}

function instanceFile(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效的后台实例 ID');
  return path.join(PATHS.logs, `daemon-${id}.json`);
}

// PM2 的 online 早于 listen，stop 成功也不代表子进程完成了清理。
function recordDaemonState(state) {
  const id = process.env.CC_TOOL_INSTANCE_ID;
  if (!id || !process.argv.includes('--daemon')) return;
  const target = instanceFile(id);
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ pid: process.pid, state }), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, target);
}

function instanceId(proc) {
  return proc.pm2_env.CC_TOOL_INSTANCE_ID || proc.pm2_env.env?.CC_TOOL_INSTANCE_ID;
}

function readDaemonState(proc) {
  const id = instanceId(proc);
  if (!id) return null;
  try {
    const record = JSON.parse(fs.readFileSync(instanceFile(id), 'utf8'));
    return record.pid === proc.pid ? record.state : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function identityError() {
  return new Error('无法验证 cc-tool 的 PM2 实例归属，拒绝操作。请检查 pm2 list、ctx status 和 ctx port');
}

async function getCCToolProcess() {
  const list = await getProcessList();
  const matches = list.filter(proc => proc.name === PM2_APP_NAME);
  if (!matches.length) return null;
  const [proc] = matches;
  const { pm_exec_path: script, args, pm_id: envId } = proc.pm2_env || {};
  if (matches.length !== 1 || !Number.isSafeInteger(proc.pm_id) || proc.pm_id < 0 ||
      (envId != null && envId !== proc.pm_id) ||
      list.some(other => other !== proc && other.pm_id === proc.pm_id) ||
      !script || path.normalize(script) !== ENTRY || !Array.isArray(args) ||
      args[0] !== 'ui' || args[1] !== '--daemon' ||
      args.slice(2).some(arg => !['--host', '--hosts', '--https'].includes(arg))) {
    throw identityError();
  }
  return proc;
}

function processPort(proc, config) {
  const port = Number(proc.pm2_env.CC_TOOL_PORT ?? proc.pm2_env.env?.CC_TOOL_PORT ?? config.ports?.webUI ?? 19999);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw identityError();
  return port;
}

function verifiedOnline(proc, port) {
  if (proc.pm2_env.status !== 'online' || !Number.isSafeInteger(proc.pid) || proc.pid <= 0) return false;
  const ownsPort = isPortOwnedByPid(port, proc.pid);
  // 旧版本没有实例回执，只能在 PID 与端口明确匹配时操作。
  return instanceId(proc)
    ? readDaemonState(proc) === 'ready' && shouldTreatPortOwnershipAsReady(ownsPort)
    : ownsPort === true;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizePathForComparison(filePath) {
  return path.normalize(String(filePath || ''));
}

function getFileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function readLogChunkSince(filePath, startOffset = 0, maxBytes = 32768) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= startOffset) {
      return '';
    }

    const safeOffset = Math.max(0, startOffset);
    const readStart = Math.max(safeOffset, stat.size - maxBytes);
    const length = stat.size - readStart;
    if (length <= 0) {
      return '';
    }

    const fd = fs.openSync(filePath, 'r');
    try {
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, readStart);
      return buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function extractMissingPm2ForkScriptPath(logText = '') {
  const match = String(logText).match(/Cannot find module '([^']*ProcessContainerFork\.js)'/);
  return match ? match[1] : '';
}

function detectStalePm2RuntimeIssue(logText = '', currentForkPath = CURRENT_PM2_FORK_PATH) {
  const missingPath = extractMissingPm2ForkScriptPath(logText);
  if (!missingPath || !currentForkPath) {
    return null;
  }

  if (normalizePathForComparison(missingPath) === normalizePathForComparison(currentForkPath)) {
    return null;
  }

  return {
    missingPath,
    currentPath: currentForkPath
  };
}

function dumpPM2State(options = {}) {
  const timeoutMs = options.timeoutMs || 2000;
  const force = options.force === true;

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ timedOut: true, err: null });
    }, timeoutMs);

    pm2.dump(force, (err) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut: false, err: err || null });
    });
  });
}

async function persistState(force) {
  const { err, timedOut } = await dumpPM2State({ force });
  if (err) throw err;
  if (timedOut) throw new Error('保存 PM2 状态超时');
}

function isPortOwnedByPid(port, pid) {
  if (!pid || pid <= 0) {
    return false;
  }
  const pids = findProcessByPort(port);
  if (getPortToolIssue()) {
    return null;
  }
  return pids.includes(String(pid));
}

function printPortToolIssue(issue = getPortToolIssue()) {
  const lines = formatPortToolIssue(issue);
  if (lines.length === 0) {
    return;
  }

  console.log(chalk.yellow(`\n[WARN]  ${lines[0]}`));
  lines.slice(1).forEach((line) => {
    console.log(chalk.gray(`   ${line}`));
  });
}

function shouldTreatPortOwnershipAsReady(ownsPort) {
  return ownsPort === true || ownsPort === null;
}

function shouldStopPM2Process(status) {
  return status === 'online';
}

function listProxyPlatforms(registry = getPlatformRegistry()) {
  if (!registry || typeof registry.list !== 'function') return [];
  return registry.list({ enabledOnly: true }).filter(platform => platform && platform.key);
}

function getPlatformPort(platform, config = {}) {
  const configured = platform.portKey && config.ports?.[platform.portKey];
  return configured || platform.defaultPort || null;
}

async function getProxyStatusEntries({ registry = getPlatformRegistry(), runtime, control, config = loadConfig() } = {}) {
  const entries = [];
  for (const platform of listProxyPlatforms(registry)) {
    const context = {
      platform: platform.key,
      capability: 'proxy',
      operation: 'status'
    };
    try {
      let state;
      if (control) {
        const capability = registry.getCapability(platform.key, 'proxy');
        if (capability && capability !== 'unsupported') {
          const { response } = await control.status(platform.key);
          state = response.data.proxy || response.data;
        }
      } else {
        const driver = (runtime || getPlatformRuntime()).getDriver(platform.key, 'proxy');
        if (typeof driver?.status === 'function') state = await driver.status();
      }
      entries.push({ platform, state: state || { status: 'unsupported', ...context }, port: getPlatformPort(platform, config) });
    } catch (error) {
      entries.push({
        platform,
        state: {
          status: 'failed',
          ...context,
          error: error && error.message ? error.message : String(error)
        },
        port: getPlatformPort(platform, config)
      });
    }
  }
  return entries;
}

function getManagedPorts(config = loadConfig(), registry = getPlatformRegistry()) {
  const ports = [config.ports?.webUI || 19999];
  for (const platform of listProxyPlatforms(registry)) {
    const port = getPlatformPort(platform, config);
    if (port) ports.push(port);
  }
  return ports.filter((port, index, list) => Number.isInteger(port) && port > 0 && list.indexOf(port) === index);
}

async function removeManagedProcess(proc, config) {
  const id = proc.pm_id;
  const token = instanceId(proc);
  const online = shouldStopPM2Process(proc.pm2_env.status);
  if (online) {
    if (!verifiedOnline(proc, processPort(proc, config))) throw identityError();
    await pm2Action('stop', id);
    if (token && readDaemonState(proc) !== 'stopped') {
      throw new Error('后台进程未确认安全退出，请检查 ctx logs ui 和 ctx restore --list');
    }
  }

  const stopped = await getCCToolProcess();
  if (!stopped || stopped.pm_id !== id || instanceId(stopped) !== token ||
      !['stopped', 'errored'].includes(stopped.pm2_env.status) ||
      (stopped.pid != null && stopped.pid !== 0)) {
    throw identityError();
  }
  if (online && (stopped.pm2_env.status !== 'stopped' || Number(stopped.pm2_env.exit_code || 0) !== 0)) {
    throw new Error('后台进程异常退出，请检查 ctx logs ui');
  }
  await pm2Action('delete', id);
  if (await getCCToolProcess()) throw new Error('PM2 实例仍存在，停止失败');
  if (token) fs.rmSync(instanceFile(token), { force: true });
  await persistState(true);
}

async function waitForServiceReady(port, token, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const proc = await getCCToolProcess();
    if (!proc || instanceId(proc) !== token) throw identityError();
    if (['stopped', 'errored'].includes(proc.pm2_env.status)) return false;
    if (readDaemonState(proc) === 'ready' && verifiedOnline(proc, port)) return true;
    await sleep(300);
  }
  return false;
}

function buildStartOptions(port, enableHost, enableHttps) {
  const pmArgs = ['ui', '--daemon'];
  if (enableHost) {
    pmArgs.push('--host');
  }
  if (enableHttps) {
    pmArgs.push('--https');
  }

  return {
    name: PM2_APP_NAME,
    script: ENTRY,
    args: pmArgs,
    interpreter: 'node',
    autorestart: true,
    treekill: false,
    shutdown_with_message: true,
    kill_timeout: 15000,
    max_memory_restart: '500M',
    env: {
      NODE_ENV: 'production',
      CC_TOOL_INSTANCE_ID: randomUUID(),
      CC_TOOL_PORT: port
    },
    output: path.join(PATHS.logs, STARTUP_LOG_FILE),
    error: path.join(PATHS.logs, STARTUP_LOG_FILE),
    merge_logs: true,
    log_date_format: 'YYYY-MM-DD HH:mm:ss'
  };
}

async function handleStart() {
  const config = loadConfig();
  const port = config.ports?.webUI || 19999;
  const enableHost = hasHostFlag();
  const enableHttps = process.argv.includes('--https');
  fs.mkdirSync(PATHS.logs, { recursive: true });
  await connectPM2();
  try {
    const existing = await getCCToolProcess();
    if (existing && shouldStopPM2Process(existing.pm2_env.status)) {
      if (!verifiedOnline(existing, processPort(existing, config))) throw identityError();
      console.log(chalk.yellow(`服务已在运行中 (PID ${existing.pid})，使用 ctx restart 重启`));
      return;
    }
    if (await isPortInUse(port, enableHost ? '0.0.0.0' : '127.0.0.1')) {
      throw new Error(`端口 ${port} 已被占用，未结束任何进程。请使用 ctx port 修改端口`);
    }
    if (existing) await removeManagedProcess(existing, config);
    const options = buildStartOptions(port, enableHost, enableHttps);
    const token = options.env.CC_TOOL_INSTANCE_ID;
    const logPath = path.join(PATHS.logs, STARTUP_LOG_FILE);
    const offset = getFileSize(logPath);
    // pm2.start 对同名应用执行 restart；不要对未知记录调用它。
    if (await getCCToolProcess()) throw identityError();
    await pm2Action('start', options);
    if (!await waitForServiceReady(port, token)) {
      const stale = detectStalePm2RuntimeIssue(readLogChunkSince(logPath, offset));
      const failed = await getCCToolProcess();
      if (failed && instanceId(failed) === token && ['stopped', 'errored'].includes(failed.pm2_env.status)) {
        await removeManagedProcess(failed, config);
      }
      throw new Error(stale
        ? 'PM2 运行时路径已过期，请检查 PM2（未自动重启其他应用）'
        : '后台进程未就绪，请检查 ctx logs ui 和 ctx port');
    }
    await persistState(false);
    console.log(chalk.green('\n[OK] Coding-Tool 服务已启动（后台运行）\n'));
    console.log(chalk.gray(`Web UI: ${enableHttps ? 'https' : 'http'}://localhost:${port}`));
    printPortToolIssue();
    if (enableHost) {
      console.log(chalk.yellow(`[WARN]  LAN 访问已启用 (${enableHttps ? 'https' : 'http'}://<your-ip>:${port})`));
    }
    console.log(chalk.gray('\n可以安全关闭此终端窗口'));
    console.log(chalk.gray('\n常用命令:'));
    console.log(chalk.gray('  ') + chalk.cyan('ctx status') + chalk.gray('   - 查看服务状态'));
    console.log(chalk.gray('  ') + chalk.cyan('ctx logs') + chalk.gray('      - 查看实时日志'));
    console.log(chalk.gray('  ') + chalk.cyan('ctx stop') + chalk.gray('      - 停止服务\n'));

  } finally {
    disconnectPM2();
  }
}

/**
 * 停止服务
 */
async function handleStop() {
  await connectPM2();
  try {
    const config = loadConfig();
    const existing = await getCCToolProcess();
    const ports = new Set(getManagedPorts(config));
    if (existing) {
      ports.add(processPort(existing, config));
      await removeManagedProcess(existing, config);
    }
    const released = await Promise.all([...ports].map(port => waitForPortRelease(port, existing ? 3000 : 100)));
    const busy = [...ports].filter((_, i) => !released[i]);
    if (busy.length) {
      throw new Error(`端口 ${busy.join(', ')} 仍被占用，未结束未知进程。请检查 ctx port`);
    }
    console.log(existing ? chalk.green('[OK] Coding-Tool 服务已停止') : chalk.yellow('后台服务未在运行'));
  } finally {
    disconnectPM2();
  }
}

/**
 * 重启服务
 */
async function handleRestart() {
  await handleStop();
  await handleStart();
}

/**
 * 查看服务状态
 */
async function handleStatus() {
  await connectPM2();
  try {

    const existing = await getCCToolProcess();
    const config = loadConfig();

    console.log(chalk.bold.cyan('\n╔======================================╗'));
    console.log(chalk.bold.cyan('║        Coding-Tool 服务状态         ║'));
    console.log(chalk.bold.cyan('╚======================================╝\n'));

    // UI 服务状态
    console.log(chalk.bold('[UI] Web UI 服务:'));
    if (existing && existing.pm2_env.status === 'online') {
      if (!verifiedOnline(existing, processPort(existing, config))) throw identityError();
      console.log(chalk.green('  [OK] 状态: 运行中'));
      const protocol = existing.pm2_env.args.includes('--https') ? 'https' : 'http';
      console.log(chalk.gray(`  [NET] 地址: ${protocol}://localhost:${processPort(existing, config)}`));
      console.log(chalk.gray(`  [KEY] 进程 ID: ${existing.pid}`));
      console.log(chalk.gray(`  [TIMER]  运行时长: ${formatUptime(existing.pm2_env.pm_uptime)}`));
      console.log(chalk.gray(`  [SAVE] 内存使用: ${formatMemory(existing.monit?.memory)}`));
      console.log(chalk.gray(`  [SYNC] 重启次数: ${existing.pm2_env.restart_time}`));
    } else {
      console.log(chalk.gray('  [ERROR] 状态: 未运行'));
    }

    // CLI 与后台服务不共享内存，不能用本进程的 driver.status() 推断后台代理状态。
    const registry = getPlatformRegistry();
    const { createProxyControl } = require('./proxy-control');
    const control = createProxyControl({
      registry,
      loadConfig: () => ({
        ports: { webUI: processPort(existing, config) },
        useHttps: existing.pm2_env.args.includes('--https')
      })
    });
    const proxyStatuses = existing?.pm2_env.status === 'online'
      ? await getProxyStatusEntries({ registry, config, control })
      : [];

    console.log(chalk.bold('\n[PROXY] 代理服务:'));
    if (!proxyStatuses.length) console.log(chalk.gray('  后台代理状态不可用'));
    for (const entry of proxyStatuses) {
      const label = `${entry.platform.label || entry.platform.key}:`.padEnd(10);
      const state = entry.state || {};
      const port = state.port || entry.port || '-';
      if (state.status === 'unsupported') {
        console.log(chalk.gray(`  ${label}${chalk.gray('[N/A]  不支持')}`));
        continue;
      }
      if (state.status === 'failed') {
        console.log(chalk.red(`  ${label}${chalk.red('[ERROR] 查询失败')}`) +
          chalk.gray(` (${state.error || 'unknown error'})`));
        continue;
      }
      console.log(chalk.gray(`  ${label}`) + (state.running
        ? chalk.green('[OK] 运行中')
        : chalk.gray('[STOP]  未启动')) +
        chalk.gray(` (http://localhost:${port})`));
    }

    console.log(chalk.bold('\n[TIP] 提示:'));
    console.log(chalk.gray('  • 代理服务通过 Web UI 界面控制'));
    console.log(chalk.gray('  • 使用 ') + chalk.cyan('ctx logs [type]') + chalk.gray(' 查看日志'));
    console.log(chalk.gray('  • 使用 ') + chalk.cyan('ctx stats [type]') + chalk.gray(' 查看统计信息\n'));

    if (proxyStatuses.some(entry => entry.state.status === 'failed')) {
      throw new Error('部分代理状态查询失败');
    }
  } finally {
    disconnectPM2();
  }
}

/**
 * 格式化运行时长
 */
function formatUptime(startTime) {
  const uptime = Date.now() - startTime;
  const seconds = Math.floor(uptime / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `${days}天 ${hours % 24}小时`;
  } else if (hours > 0) {
    return `${hours}小时 ${minutes % 60}分钟`;
  } else if (minutes > 0) {
    return `${minutes}分钟`;
  } else {
    return `${seconds}秒`;
  }
}

/**
 * 格式化内存使用
 */
function formatMemory(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / 1024 / 1024;
  return `${mb.toFixed(2)} MB`;
}

module.exports = {
  recordDaemonState,
  handleStart,
  handleStop,
  handleRestart,
  handleStatus,
  _test: {
    detectStalePm2RuntimeIssue,
    extractMissingPm2ForkScriptPath,
    buildStartOptions,
    shouldTreatPortOwnershipAsReady,
    getManagedPorts,
    getProxyStatusEntries,
    listProxyPlatforms,
    shouldStopPM2Process
  }
};
