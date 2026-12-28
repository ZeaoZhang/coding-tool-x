const fs = require('fs');
const { recorded, proxyOperations, stageNative, watchResource, afterWrite, afterCommit } = require('../../../server/services/restore-service');
const path = require('path');
const toml = require('toml');
const tomlStringify = require('@iarna/toml').stringify;
const { NATIVE_PATHS } = require('../../../config/paths');
const { syncCodexUserEnvironment } = require('./env-manager');

// Codex 配置文件路径
function getConfigPath() {
  return NATIVE_PATHS.codex.config;
}

function getAuthPath() {
  return NATIVE_PATHS.codex.auth;
}

// 备份文件路径
function getConfigBackupPath() {
  return NATIVE_PATHS.codex.configBackup;
}

function getAuthBackupPath() {
  return NATIVE_PATHS.codex.authBackup;
}

// 检查配置文件是否存在
function configExists() {
  return fs.existsSync(getConfigPath());
}

function authExists() {
  return fs.existsSync(getAuthPath());
}

// 检查是否已经有备份
function hasBackup() {
  return fs.existsSync(getConfigBackupPath()) || fs.existsSync(getAuthBackupPath());
}

function isRecoverableEnvSyncError(err) {
  const message = String(err?.message || '');
  return err?.code === 'ETIMEDOUT' ||
    /timed out|spawnSync (?:powershell|pwsh)|No PowerShell executable available/i.test(message);
}

function trySyncCodexUserEnvironment(envMap, options) {
  try {
    return {
      success: true,
      result: syncCodexUserEnvironment(envMap, options),
      warning: null
    };
  } catch (err) {
    if (!isRecoverableEnvSyncError(err)) {
      throw err;
    }

    console.warn(`[Codex Settings] 跳过持久化环境变量同步: ${err.message}`);
    return {
      success: false,
      result: null,
      warning: err.message
    };
  }
}

function stageProxyEnvironment(envMap, options, onSync) {
  if (process.platform === 'win32') {
    // PowerShell changes are not file replacements. Keep timeout handling
    // and never execute them during preview or a rejected confirmation.
    afterWrite(() => onSync(trySyncCodexUserEnvironment(envMap, options)));
    return;
  }
  const result = syncCodexUserEnvironment(envMap, {
    ...options,
    transaction: {
      read: file => watchResource('codex', file).bytes?.toString('utf8') ?? null,
      stage: (file, content, mode) => stageNative('codex', file, content, mode),
      afterCommit
    }
  });
  afterCommit(() => onSync({ success: true, result }));
}


// 读取 config.toml
function readConfig() {
  try {
    const content = fs.readFileSync(getConfigPath(), 'utf8');
    return toml.parse(content);
  } catch (err) {
    throw new Error('Failed to read config.toml: ' + err.message);
  }
}

// 将配置对象转换为 TOML 字符串
function configToToml(config) {
  let content = `# Codex Configuration
# Managed by Coding-Tool (Proxy Mode)

`;

  // 写入顶级字段
  for (const [key, value] of Object.entries(config)) {
    if (key === 'model_providers') continue; // 稍后处理
    if (typeof value === 'string') {
      content += `${key} = "${value}"\n`;
    } else if (typeof value === 'boolean') {
      content += `${key} = ${value}\n`;
    } else if (typeof value === 'number') {
      content += `${key} = ${value}\n`;
    }
  }

  content += '\n';

  // 写入 model_providers
  if (config.model_providers) {
    for (const [providerKey, providerConfig] of Object.entries(config.model_providers)) {
      content += `[model_providers.${providerKey}]\n`;
      for (const [key, value] of Object.entries(providerConfig)) {
        if (typeof value === 'string') {
          content += `${key} = "${value}"\n`;
        } else if (typeof value === 'boolean') {
          content += `${key} = ${value}\n`;
        } else if (typeof value === 'number') {
          content += `${key} = ${value}\n`;
        }
      }
      content += '\n';
    }
  }

  return content;
}

// 写入 config.toml
function writeConfig(config) {
  try {
    const safeConfig = JSON.parse(JSON.stringify(config || {}));
    const content = tomlStringify(safeConfig);
    stageNative('codex', getConfigPath(), content);
  } catch (err) {
    throw new Error('Failed to write config.toml: ' + err.message);
  }
}

// 读取 auth.json
function readAuth() {
  try {
    if (!authExists()) {
      return {};
    }
    const content = fs.readFileSync(getAuthPath(), 'utf8');
    return JSON.parse(content);
  } catch (err) {
    throw new Error('Failed to read auth.json: ' + err.message);
  }
}

// 写入 auth.json
function writeAuth(auth) {
  try {
    const content = JSON.stringify(auth, null, 2);
    stageNative('codex', getAuthPath(), content, 0o600);
  } catch (err) {
    throw new Error('Failed to write auth.json: ' + err.message);
  }
}

// 备份当前配置
function backupSettings() {
  try {
    if (!configExists()) {
      throw new Error('config.toml not found');
    }

    // 如果已经有备份，不覆盖
    if (hasBackup()) {
      return { success: true, alreadyExists: true };
    }

    // 备份 config.toml
    stageNative('codex', getConfigBackupPath(), watchResource('codex', getConfigPath()).bytes, 0o600);

    // 备份 auth.json (如果存在，主要用于 OAuth 状态回滚)
    if (authExists()) {
      stageNative('codex', getAuthBackupPath(), watchResource('codex', getAuthPath()).bytes, 0o600);
    }

    return { success: true, alreadyExists: false };
  } catch (err) {
    throw new Error('Failed to backup settings: ' + err.message);
  }
}

// 只删除备份文件，不恢复（保留当前配置）
function deleteBackup() {
  try {
    if (fs.existsSync(getConfigBackupPath())) {
      fs.unlinkSync(getConfigBackupPath());
    }
    if (fs.existsSync(getAuthBackupPath())) {
      fs.unlinkSync(getAuthBackupPath());
    }
    console.log('Codex backup files deleted');
    return { success: true };
  } catch (err) {
    console.warn('Failed to delete backup files:', err.message);
    return { success: false, error: err.message };
  }
}

// 恢复配置
function restoreSettings() {
  try {
    if (!hasBackup()) {
      throw new Error('No backup found');
    }

    // 恢复 config.toml
    if (fs.existsSync(getConfigBackupPath())) {
      stageNative('codex', getConfigPath(), watchResource('codex', getConfigBackupPath()).bytes);
      stageNative('codex', getConfigBackupPath(), null);
    }

    // 恢复 auth.json
    if (fs.existsSync(getAuthBackupPath())) {
      stageNative('codex', getAuthPath(), watchResource('codex', getAuthBackupPath()).bytes, 0o600);
      stageNative('codex', getAuthBackupPath(), null);
    }

    const result = { success: true };
    stageProxyEnvironment({}, { replace: false, removeKeys: ['CC_PROXY_KEY'] }, envSync => {
      delete process.env.CC_PROXY_KEY;
      if (envSync.warning) result.envSyncWarning = envSync.warning;
    });
    return result;
  } catch (err) {
    throw new Error('Failed to restore settings: ' + err.message);
  }
}

// 设置代理配置
function setProxyConfig(proxyPort) {
  try {
    watchResource('codex', getConfigPath());
    // 先备份（config.toml 不存在时跳过备份）
    if (configExists()) {
      backupSettings();
    }

    // 读取当前配置（不存在时使用空配置）
    const config = configExists() ? readConfig() : {};

    // 设置 model_provider 为 proxy
    config.model_provider = 'cc-proxy';

    // 确保 model_providers 对象存在
    if (!config.model_providers) {
      config.model_providers = {};
    }

    // 添加代理 provider
    config.model_providers['cc-proxy'] = {
      name: 'cc-proxy',
      base_url: `http://127.0.0.1:${proxyPort}/v1`,
      wire_api: 'responses',
      env_key: 'CC_PROXY_KEY',
      requires_openai_auth: false
    };

    // 写入配置
    writeConfig(config);

    const result = { success: true, port: proxyPort };
    stageProxyEnvironment({ CC_PROXY_KEY: 'PROXY_KEY' }, { replace: false }, envSync => {
      process.env.CC_PROXY_KEY = 'PROXY_KEY';
      const env = envSync.result;
      Object.assign(result, {
        envInjected: envSync.success,
        isFirstTime: env?.isFirstTime || false,
        shellConfigPath: env?.shellConfigPath || null,
        sourceCommand: env?.sourceCommand || null,
        reloadRequired: env?.reloadRequired || false
      });
      if (envSync.warning) result.envSyncWarning = envSync.warning;
    });
    return result;
  } catch (err) {
    throw new Error('Failed to set proxy config: ' + err.message);
  }
}

// 检查当前是否是代理配置
function isProxyConfig() {
  try {
    if (!configExists()) {
      return false;
    }

    const config = readConfig();

    // 检查是否使用 cc-proxy provider
    if (config.model_provider === 'cc-proxy') {
      return true;
    }

    // 检查当前 provider 的 base_url 是否指向本地代理
    const currentProvider = config.model_provider;
    if (currentProvider && config.model_providers && config.model_providers[currentProvider]) {
      const baseUrl = config.model_providers[currentProvider].base_url || '';
      if (baseUrl.includes('127.0.0.1') || baseUrl.includes('localhost')) {
        return true;
      }
    }

    return false;
  } catch (err) {
    return false;
  }
}

// 获取当前代理端口（如果是代理配置）
function getCurrentProxyPort() {
  try {
    if (!isProxyConfig()) {
      return null;
    }

    const config = readConfig();
    const proxyProvider = config.model_providers?.['cc-proxy'];
    if (proxyProvider) {
      const baseUrl = proxyProvider.base_url || '';
      const match = baseUrl.match(/:(\d+)/);
      return match ? parseInt(match[1]) : null;
    }

    return null;
  } catch (err) {
    return null;
  }
}

module.exports = {
  getConfigPath,
  getAuthPath,
  getConfigBackupPath,
  getAuthBackupPath,
  configExists,
  authExists,
  hasBackup,
  readConfig,
  writeConfig,
  readAuth,
  writeAuth,
  backupSettings: recorded('backup', backupSettings),
  restoreSettings: recorded('legacy-restore', restoreSettings),
  deleteBackup,
  ...proxyOperations(setProxyConfig),
  isProxyConfig,
  getCurrentProxyPort,
  _test: {
    isRecoverableEnvSyncError
  }
};
