const fs = require('fs');
const { recorded, proxyOperations, stageNative, watchResource } = require('../../../server/services/restore-service');
const { NATIVE_PATHS } = require('../../../config/paths');
const { isWindowsLikePlatform } = require('../../../utils/home-dir');

function buildEchoCommand(value) {
  if (isWindowsLikePlatform(process.platform, process.env)) {
    return `cmd /c echo ${value}`;
  }
  return `echo '${value}'`;
}

// Claude Code 配置文件路径
function getSettingsPath() {
  return NATIVE_PATHS.claude.settings;
}

// 备份文件路径
function getBackupPath() {
  return NATIVE_PATHS.claude.settingsBackup;
}

// 检查配置文件是否存在
function settingsExists() {
  return fs.existsSync(getSettingsPath());
}

// 检查是否已经有备份
function hasBackup() {
  return fs.existsSync(getBackupPath());
}

// 读取配置文件
function readSettings() {
  try {
    const content = fs.readFileSync(getSettingsPath(), 'utf8');
    return JSON.parse(content);
  } catch (err) {
    throw new Error('Failed to read settings.json: ' + err.message);
  }
}

// 写入配置文件
function writeSettings(settings) {
  try {
    const content = JSON.stringify(settings, null, 2);
    stageNative('claude', getSettingsPath(), content);
  } catch (err) {
    throw new Error('Failed to write settings.json: ' + err.message);
  }
}

// 备份当前配置
function backupSettings() {
  try {
    if (!settingsExists()) {
      throw new Error('settings.json not found');
    }

    // 如果已经有备份，不覆盖
    if (hasBackup()) {
      return { success: true, alreadyExists: true };
    }

    const { bytes } = watchResource('claude', getSettingsPath());
    stageNative('claude', getBackupPath(), bytes, 0o600);

    return { success: true, alreadyExists: false };
  } catch (err) {
    throw new Error('Failed to backup settings: ' + err.message);
  }
}

// 恢复配置
function restoreSettings() {
  try {
    if (!hasBackup()) {
      throw new Error('No backup found');
    }

    const { bytes } = watchResource('claude', getBackupPath());
    stageNative('claude', getSettingsPath(), bytes);
    stageNative('claude', getBackupPath(), null);

    return { success: true };
  } catch (err) {
    throw new Error('Failed to restore settings: ' + err.message);
  }
}

function deleteBackup() {
  try {
    if (fs.existsSync(getBackupPath())) {
      fs.unlinkSync(getBackupPath());
    }
    return { success: true };
  } catch (err) {
    console.warn('Failed to delete Claude backup file:', err.message);
    return { success: false, error: err.message };
  }
}

// 设置代理配置
function setProxyConfig(proxyPort) {
  try {
    watchResource('claude', getSettingsPath());
    // 先备份
    backupSettings();

    // 读取当前配置
    const settings = readSettings();

    // 确保 env 对象存在
    if (!settings.env) {
      settings.env = {};
    }

    // 修改为代理配置（使用 Claude Code 的标准格式）
    settings.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${proxyPort}`;
    settings.env.ANTHROPIC_API_KEY = 'PROXY_KEY';
    settings.apiKeyHelper = buildEchoCommand('PROXY_KEY');

    // 写入
    writeSettings(settings);

    return { success: true, port: proxyPort };
  } catch (err) {
    throw new Error('Failed to set proxy config: ' + err.message);
  }
}

// 检查当前是否是代理配置
function isProxyConfig() {
  try {
    if (!settingsExists()) {
      return false;
    }

    const settings = readSettings();
    const baseUrl = settings?.env?.ANTHROPIC_BASE_URL || '';
    const apiKey = settings?.env?.ANTHROPIC_API_KEY || '';

    return baseUrl.includes('127.0.0.1') || apiKey === 'PROXY_KEY';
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

    const settings = readSettings();
    const baseUrl = settings?.env?.ANTHROPIC_BASE_URL || '';
    const match = baseUrl.match(/:(\d+)/);

    return match ? parseInt(match[1]) : null;
  } catch (err) {
    return null;
  }
}

module.exports = {
  getSettingsPath,
  getBackupPath,
  settingsExists,
  hasBackup,
  readSettings,
  writeSettings,
  backupSettings: recorded('backup', backupSettings),
  restoreSettings: recorded('legacy-restore', restoreSettings),
  deleteBackup,
  ...proxyOperations(setProxyConfig),
  isProxyConfig,
  getCurrentProxyPort
};
