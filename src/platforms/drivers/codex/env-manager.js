const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { PATHS, HOME_DIR } = require('../../../config/paths');

const PROFILE_MARKER_START = '# >>> coding-tool codex env >>>';
const PROFILE_MARKER_END = '# <<< coding-tool codex env <<<';
const WINDOWS_ENV_COMMAND_TIMEOUT_MS = 15000;
const WINDOWS_SETTING_CHANGE_TIMEOUT_MS = 1000;
const WINDOWS_SETTING_CHANGE_COMMAND_TIMEOUT_MS = 7000;

function defaultEnvFilePath(configDir) {
  return path.join(configDir, 'codex-env.sh');
}

function defaultStateFilePath(configDir) {
  return path.join(configDir, 'codex-env-state.json');
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function hasValue(value) {
  return String(value || '').trim() !== '';
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

function powershellQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildWindowsSettingChangeScript(timeoutMs = WINDOWS_SETTING_CHANGE_TIMEOUT_MS) {
  return [
    'Add-Type -Namespace Win32 -Name NativeMethods -MemberDefinition @"',
    '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]',
    'public static extern IntPtr SendMessageTimeout(',
    '    IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam,',
    '    uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);',
    '"@',
    '$HWND_BROADCAST = [IntPtr]0xffff',
    '$WM_SETTINGCHANGE = 0x1a',
    '$SMTO_ABORTIFHUNG = 0x0002',
    '$result = [UIntPtr]::Zero',
    '[Win32.NativeMethods]::SendMessageTimeout($HWND_BROADCAST, $WM_SETTINGCHANGE,',
    `    [UIntPtr]::Zero, "Environment", $SMTO_ABORTIFHUNG, ${timeoutMs}, [ref]$result) | Out-Null`
  ].join('\n');
}

function buildWindowsEnvBatchScript(operations = [], { includeSettingChangeBroadcast = true } = {}) {
  const normalizedOperations = Array.isArray(operations) ? operations.filter(Boolean) : [];
  const lines = normalizedOperations.map((operation) => {
    const key = powershellQuote(operation.key || '');
    if (operation.remove) {
      return `[Environment]::SetEnvironmentVariable(${key}, $null, 'User')`;
    }
    return `[Environment]::SetEnvironmentVariable(${key}, ${powershellQuote(operation.value || '')}, 'User')`;
  });

  if (includeSettingChangeBroadcast && lines.length > 0) {
    lines.push(buildWindowsSettingChangeScript());
  }

  return lines.join('\n');
}

function buildHomeRelativeShellPath(filePath, homeDir) {
  const normalizedHome = path.resolve(homeDir);
  const normalizedFilePath = path.resolve(filePath);
  if (normalizedFilePath === normalizedHome) {
    return '$HOME';
  }
  if (normalizedFilePath.startsWith(`${normalizedHome}${path.sep}`)) {
    const relativePath = normalizedFilePath.slice(normalizedHome.length).replace(/\\/g, '/');
    return `$HOME${relativePath}`;
  }
  return normalizedFilePath.replace(/\\/g, '/');
}

function buildSourceSnippet(envFilePath, homeDir) {
  const shellPath = buildHomeRelativeShellPath(envFilePath, homeDir);
  return [
    PROFILE_MARKER_START,
    `[ -f "${shellPath}" ] && . "${shellPath}"`,
    PROFILE_MARKER_END
  ].join('\n');
}

function stripManagedBlock(content = '') {
  if (!content.includes(PROFILE_MARKER_START)) {
    return content;
  }
  const pattern = new RegExp(
    `\\n?${escapeRegex(PROFILE_MARKER_START)}[\\s\\S]*?${escapeRegex(PROFILE_MARKER_END)}\\n?`,
    'g'
  );
  return content.replace(pattern, '\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function upsertManagedBlock(content, snippet) {
  const stripped = stripManagedBlock(content);
  if (!stripped.trim()) {
    return `${snippet}\n`;
  }
  return `${stripped.trimEnd()}\n\n${snippet}\n`;
}

function buildExportCommand(envFilePath, homeDir) {
  return `. "${buildHomeRelativeShellPath(envFilePath, homeDir)}"`;
}

function buildPosixEnvFileContent(nextValues) {
  const keys = Object.keys(nextValues).sort();
  if (!keys.length) {
    return '';
  }
  return [
    '# Managed by Coding-Tool',
    ...keys.map((key) => `export ${key}=${shellQuote(nextValues[key])}`),
    ''
  ].join('\n');
}

function readJsonFile(filePath, fallbackValue) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallbackValue;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallbackValue;
  }
}

function writeJsonFile(filePath, payload) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

function readState(stateFilePath) {
  const state = readJsonFile(stateFilePath, {
    version: 1,
    values: {},
    profiles: []
  });
  return {
    version: 1,
    values: state && typeof state.values === 'object' ? state.values : {},
    profiles: Array.isArray(state?.profiles) ? state.profiles : []
  };
}

function normalizeEnvMap(envMap = {}) {
  const normalized = {};
  for (const [key, value] of Object.entries(envMap || {})) {
    if (!key || !hasValue(value)) continue;
    normalized[String(key).trim()] = String(value);
  }
  return normalized;
}

function buildNextEnvValues(previousValues, envMap, { replace = true, removeKeys = [] } = {}) {
  const nextValues = replace
    ? {}
    : { ...previousValues };

  if (replace) {
    Object.assign(nextValues, normalizeEnvMap(envMap));
  } else {
    const normalizedIncoming = normalizeEnvMap(envMap);
    for (const [key, value] of Object.entries(normalizedIncoming)) {
      nextValues[key] = value;
    }
  }

  for (const key of removeKeys || []) {
    delete nextValues[key];
  }

  for (const [key, value] of Object.entries(nextValues)) {
    if (!hasValue(value)) {
      delete nextValues[key];
    }
  }

  return nextValues;
}

function getPosixProfileCandidates(homeDir, shellEnv = process.env) {
  const candidates = [
    '.bashrc',
    '.bash_profile',
    '.bash_login',
    '.zshrc',
    '.zshenv',
    '.zprofile',
    '.zlogin',
    '.profile'
  ].map(fileName => path.join(homeDir, fileName));

  const shell = String(shellEnv.SHELL || '').toLowerCase();
  const preferred = shell.includes('zsh')
    ? path.join(homeDir, '.zshrc')
    : shell.includes('bash')
      ? path.join(homeDir, '.bashrc')
      : path.join(homeDir, '.profile');

  return {
    preferred,
    candidates
  };
}

function linuxEnvFile(homeDir) {
  return path.join(homeDir, '.config', 'environment.d', 'codex-env.conf');
}

// Recovery may only resolve fixed names under the current user's home. The
// profiles in codex-env-state.json are historical metadata, not destinations.
function getPosixEnvironmentResources(homeDir, configDir, runtime) {
  const resources = {
    envScript: defaultEnvFilePath(configDir),
    envState: defaultStateFilePath(configDir)
  };
  if (runtime === 'linux') resources.environmentD = linuxEnvFile(homeDir);
  for (const file of getPosixProfileCandidates(homeDir).candidates) {
    resources[path.basename(file)] = file;
  }
  return resources;
}

function readManagedState(content) {
  if (content === null) return { values: {} };
  let state;
  try { state = JSON.parse(content); } catch { /* reject without logging credentials */ }
  if (!state?.values || typeof state.values !== 'object' || Array.isArray(state.values)) {
    throw new Error('Codex 环境变量状态文件无效，未修改配置。');
  }
  return state;
}

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function syncPosixEnvironment(nextValues, previousState, options) {
  const {
    runtime,
    homeDir,
    envFilePath,
    stateFilePath,
    shellEnv,
    execSync,
    transaction
  } = options;
  const nextKeys = Object.keys(nextValues).sort();
  let changed = false;
  const { preferred, candidates } = getPosixProfileCandidates(homeDir, shellEnv);
  const read = transaction ? transaction.read : readText;
  function update(file, content, previous, mode) {
    if (transaction) {
      transaction.stage(file, content, mode);
    } else if (previous !== content) {
      if (content === null) fs.unlinkSync(file);
      else {
        ensureDir(path.dirname(file));
        fs.writeFileSync(file, content, 'utf8');
      }
    }
    if (previous !== content) changed = true;
  }

  const active = nextKeys.length > 0;
  update(envFilePath, active ? buildPosixEnvFileContent(nextValues) : null, read(envFilePath), 0o600);

  // Compute each final profile once: on Linux the preferred profile may
  // itself be .profile, where login-shell exports take precedence.
  const loginProfile = runtime === 'linux' ? path.join(homeDir, '.profile') : null;
  const snippets = new Map();
  if (active) snippets.set(preferred, buildSourceSnippet(envFilePath, homeDir));
  if (runtime === 'linux') {
    const envdFile = linuxEnvFile(homeDir);
    const content = active
      ? ['# Managed by Coding-Tool', ...nextKeys.map(key => `${key}=${nextValues[key]}`), ''].join('\n')
      : null;
    update(envdFile, content, read(envdFile), 0o600);
    if (active) {
      const exportLines = nextKeys.map(key => `export ${key}=${shellQuote(nextValues[key])}`);
      snippets.set(loginProfile, [PROFILE_MARKER_START, ...exportLines, PROFILE_MARKER_END].join('\n'));
    }
  }
  for (const profile of candidates) {
    const current = read(profile);
    const snippet = snippets.get(profile);
    if (snippet) {
      // Linux login exports contain the actual values, not just a source path.
      update(profile, upsertManagedBlock(current || '', snippet), current, profile === loginProfile ? 0o600 : undefined);
    } else if (current?.includes(PROFILE_MARKER_START)) {
      const stripped = stripManagedBlock(current);
      update(profile, stripped ? `${stripped}\n` : '', current);
    }
  }

  const state = active ? JSON.stringify({ version: 1, values: nextValues, profiles: [preferred] }, null, 2) : null;
  update(stateFilePath, state, read(stateFilePath), 0o600);

  // macOS：用 launchctl 写入全局环境变量，新开终端/进程即生效
  if (runtime === 'darwin') {
    const apply = () => applyLaunchctlEnvironment(previousState.values || {}, nextValues, execSync);
    if (transaction) transaction.afterCommit(apply);
    else apply();
    const prevValues = previousState.values || {};
    const keysChanged =
      Object.keys(nextValues).length !== Object.keys(prevValues).length ||
      Object.entries(nextValues).some(([k, v]) => prevValues[k] !== v);
    changed = changed || keysChanged;
  }

  return {
    changed,
    reloadRequired: changed,
    isFirstTime: Object.keys(previousState.values || {}).length === 0 && nextKeys.length > 0,
    sourceCommand: active ? buildExportCommand(envFilePath, homeDir) : null,
    shellConfigPath: nextKeys.length > 0 ? preferred : null,
    shellConfigPaths: nextKeys.length > 0 ? [preferred] : [],
    envFilePath: nextKeys.length > 0 ? envFilePath : null,
    managedKeys: nextKeys
  };
}

function applyLaunchctlEnvironment(previousValues, nextValues, execSync) {
  const previousKeys = new Set(Object.keys(previousValues || {}));
  for (const [key, value] of Object.entries(nextValues || {})) {
    if (previousValues[key] === value) {
      previousKeys.delete(key);
      continue;
    }
    runLaunchctlCommand(['setenv', key, value], execSync);
    previousKeys.delete(key);
  }
  for (const key of previousKeys) {
    runLaunchctlCommand(['unsetenv', key], execSync);
  }
}

function runLaunchctlCommand(args, execSync) {
  try {
    execSync('launchctl', args, {
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 3000,
      windowsHide: true
    });
  } catch {
    // ignore launchctl failures; shell profile remains the durable source
  }
}

function broadcastWindowsSettingChange(execSync) {
  // WM_SETTINGCHANGE 只是帮助已运行的 GUI/终端尽快感知环境变化。
  // 用户级环境变量已经写入注册表，即使这里超时，新开进程仍然能读到。
  runWindowsEnvCommand(buildWindowsSettingChangeScript(), execSync, {
    timeout: WINDOWS_SETTING_CHANGE_COMMAND_TIMEOUT_MS,
    ignoreErrors: true
  });
}

function syncWindowsEnvironment(nextValues, previousState, options) {
  const { stateFilePath, execSync } = options;
  const nextKeys = Object.keys(nextValues).sort();
  const previousValues = previousState.values || {};
  const operations = [];

  for (const [key, value] of Object.entries(nextValues)) {
    if (previousValues[key] === value) continue;
    operations.push({ key, value });
  }

  for (const key of Object.keys(previousValues)) {
    if (Object.prototype.hasOwnProperty.call(nextValues, key)) continue;
    operations.push({ key, remove: true });
  }

  const changed = operations.length > 0;
  if (changed) {
    runWindowsEnvCommand(
      buildWindowsEnvBatchScript(operations, { includeSettingChangeBroadcast: false }),
      execSync,
      { timeout: WINDOWS_ENV_COMMAND_TIMEOUT_MS }
    );
    broadcastWindowsSettingChange(execSync);
  }

  if (nextKeys.length > 0) {
    writeJsonFile(stateFilePath, {
      version: 1,
      values: nextValues,
      profiles: []
    });
  } else if (fs.existsSync(stateFilePath)) {
    fs.unlinkSync(stateFilePath);
  }

  return {
    changed,
    reloadRequired: changed,
    isFirstTime: Object.keys(previousValues).length === 0 && nextKeys.length > 0,
    sourceCommand: null,
    shellConfigPath: null,
    shellConfigPaths: [],
    envFilePath: null,
    managedKeys: nextKeys
  };
}

function runWindowsEnvCommand(script, execSync, options = {}) {
  const timeout = Number(options.timeout) > 0
    ? Number(options.timeout)
    : WINDOWS_ENV_COMMAND_TIMEOUT_MS;
  const ignoreErrors = options.ignoreErrors === true;
  const candidates = ['powershell', 'pwsh'];
  let lastError = null;
  for (const command of candidates) {
    try {
      execSync(command, ['-NoProfile', '-NonInteractive', '-Command', script], {
        stdio: ['ignore', 'ignore', 'ignore'],
        timeout,
        windowsHide: true
      });
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  if (ignoreErrors) {
    return false;
  }
  throw lastError || new Error('No PowerShell executable available');
}

function setWindowsUserEnv(key, value, execSync) {
  runWindowsEnvCommand(
    buildWindowsEnvBatchScript([{ key, value }], { includeSettingChangeBroadcast: false }),
    execSync
  );
}

function removeWindowsUserEnv(key, execSync) {
  runWindowsEnvCommand(
    buildWindowsEnvBatchScript([{ key, remove: true }], { includeSettingChangeBroadcast: false }),
    execSync
  );
}

function syncCodexUserEnvironment(envMap = {}, options = {}) {
  const configDir = options.configDir || PATHS.config;
  const homeDir = options.homeDir || HOME_DIR;
  const envFilePath = options.envFilePath || defaultEnvFilePath(configDir);
  const stateFilePath = options.stateFilePath || defaultStateFilePath(configDir);
  const runtime = options.runtime || process.platform;
  const shellEnv = options.shellEnv || process.env;
  const execSync = options.execFileSync || execFileSync;
  const previousState = options.transaction
    ? readManagedState(options.transaction.read(stateFilePath))
    : readState(stateFilePath);
  const nextValues = buildNextEnvValues(previousState.values, envMap, {
    replace: options.replace !== false,
    removeKeys: options.removeKeys || []
  });

  const syncOptions = {
    runtime,
    homeDir,
    envFilePath,
    stateFilePath,
    shellEnv,
    execSync,
    transaction: options.transaction
  };

  if (runtime === 'win32') {
    return syncWindowsEnvironment(nextValues, previousState, syncOptions);
  }

  return syncPosixEnvironment(nextValues, previousState, syncOptions);
}

module.exports = {
  getPosixEnvironmentResources,
  syncCodexUserEnvironment,
  _test: {
    broadcastWindowsSettingChange,
    buildWindowsEnvBatchScript,
    buildHomeRelativeShellPath,
    buildNextEnvValues,
    buildWindowsSettingChangeScript,
    buildSourceSnippet,
    getPosixProfileCandidates,
    readState,
    shellQuote,
    stripManagedBlock,
    syncCodexUserEnvironment,
    upsertManagedBlock
  }
};
