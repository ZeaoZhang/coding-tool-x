/**
 * Prompts 管理服务
 *
 * 负责系统提示词预设的管理和多平台同步
 */

const fs = require('fs');
const path = require('path');
const { PATHS } = require('../../config/paths');

// Prompts 配置文件路径
const PROMPTS_FILE = PATHS.prompts;


function normalizePlatformKey(platform) {
  return String(platform || '').trim().toLowerCase();
}

function getPlatformServices() {
  const { registry, runtime } = require('../platform-context').getPlatformContext();
  return {
    registry,
    runtime
  };
}

function getPromptPlatformKeys() {
  const { registry } = getPlatformServices();
  const keys = [];
  const seen = new Set();

  for (const platform of registry.list()) {
    const key = normalizePlatformKey(platform.key);
    if (!key || seen.has(key)) continue;
    const driverId = registry.getCapability(key, 'prompts');
    if (!driverId || driverId === 'unsupported') continue;
    seen.add(key);
    keys.push(key);
  }

  return keys;
}

function createPlatformCapabilityError(platform, capability, code) {
  const key = normalizePlatformKey(platform);
  const error = new Error(code === 'not_found'
    ? `无效的平台: ${key}`
    : `平台 ${key} 未声明 ${capability} capability`);
  error.status = 404;
  error.code = code;
  error.platform = key;
  error.capability = capability;
  return error;
}

function requirePromptCapability(platform) {
  const key = normalizePlatformKey(platform);
  const { registry, runtime } = getPlatformServices();
  if (!registry.resolve(key)) {
    throw createPlatformCapabilityError(key, 'prompts', 'not_found');
  }
  const driverId = registry.getCapability(key, 'prompts');
  if (!driverId || driverId === 'unsupported') {
    throw createPlatformCapabilityError(key, 'prompts', 'unsupported');
  }
  const driver = runtime.getDriver(key, 'prompts');
  if (!driver) {
    throw createPlatformCapabilityError(key, 'prompts', 'unsupported');
  }
  return { platform: key, driver, driverId };
}

function getDriverFailure(result, platform, operation) {
  if (!result || result.status !== 'failed' || result.capability !== 'prompts') return null;
  if (result.cause instanceof Error) return result.cause;
  return new Error(result.error || `Prompt ${operation} failed for ${platform}`);
}

function assertPromptReadResult(result, platform) {
  const failure = getDriverFailure(result, platform, 'read');
  if (failure) throw failure;
  const content = result?.status === 'ok' ? result.data : result;
  if (typeof content !== 'string') throw new Error(`平台 ${platform} 的提示词内容无效`);
  return content;
}


function normalizeApps(apps = {}, defaults = {
  claude: true,
  codex: true,
  gemini: true,
  opencode: false,
  omp: false
}) {
  const source = apps && typeof apps === 'object' && !Array.isArray(apps) ? apps : {};
  const fallback = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? defaults : {};
  const platformKeys = new Set(getPromptPlatformKeys());
  const normalized = {};

  for (const platform of platformKeys) {
    normalized[platform] = source[platform] !== undefined
      ? !!source[platform]
      : !!fallback[platform];
  }

  // Preserve historical flags for platforms absent from the current registry.
  for (const [platform, enabled] of Object.entries(source)) {
    if (!platformKeys.has(platform)) normalized[platform] = !!enabled;
  }
  return normalized;
}


/**
 * 确保目录存在
 */
function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * 安全读取 JSON 文件
 */
function readJsonFile(filePath, defaultValue = {}) {
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(content);
    }
  } catch (err) {
    console.error(`[Prompts] Failed to read ${filePath}:`, err.message);
  }
  return defaultValue;
}

/**
 * 安全写入 JSON 文件（原子写入）
 */
function writeJsonFile(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tempPath = filePath + '.tmp';
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tempPath, filePath);
}


// ============================================================================
// Prompts 数据管理
// ============================================================================

/**
 * 初始化 Prompts 数据
 * 如果用户已有提示词文件，自动导入为"当前使用"
 */
function initPromptsData() {
  const data = readJsonFile(PROMPTS_FILE, null);

  if (!data) {
    // 首次使用，创建初始数据
    const initialData = {
      presets: {},
      activePresetId: null // 没有默认激活的预设
    };

    const existingContent = getPromptPlatformKeys().includes('claude')
      ? readPlatformPrompt('claude')
      : '';
    if (existingContent.trim()) {
      const currentPreset = {
        id: 'current',
        name: '当前使用',
        description: '从现有配置导入',
        content: existingContent,
        apps: normalizeApps({ claude: true, codex: false, gemini: false, opencode: false, omp: false }),
        isImported: true,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      initialData.presets['current'] = currentPreset;
      initialData.activePresetId = 'current';
    }

    writeJsonFile(PROMPTS_FILE, initialData);
    return initialData;
  }

  let updated = false;
  if (!data.presets || typeof data.presets !== 'object' || Array.isArray(data.presets)) {
    data.presets = {};
    updated = true;
  }

  for (const [id, preset] of Object.entries(data.presets)) {
    if (!preset || typeof preset !== 'object') {
      delete data.presets[id];
      updated = true;
      continue;
    }
    if (preset.isBuiltin) {
      delete data.presets[id];
      if (data.activePresetId === id) data.activePresetId = null;
      updated = true;
      continue;
    }
  }

  for (const preset of Object.values(data.presets)) {
    const normalizedApps = normalizeApps(preset.apps);
    const sourceApps = preset.apps && typeof preset.apps === 'object' && !Array.isArray(preset.apps)
      ? preset.apps
      : {};
    const needsNormalization = Object.entries(normalizedApps).some(
      ([platform, enabled]) => sourceApps[platform] !== enabled
    );
    if (needsNormalization) {
      preset.apps = normalizedApps;
      updated = true;
    }
  }

  if (updated) {
    writeJsonFile(PROMPTS_FILE, data);
  }

  return data;
}

/**
 * 获取所有预设
 */
function getAllPresets() {
  const data = initPromptsData();

  const presets = Object.values(data.presets)
    .filter(preset => preset && typeof preset === 'object');
  presets.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const sortedPresets = {};
  presets.forEach(preset => {
    sortedPresets[preset.id] = preset;
  });

  return {
    presets: sortedPresets,
    activePresetId: data.activePresetId
  };
}

/**
 * 获取单个预设
 */
function getPreset(id) {
  const data = initPromptsData();
  return data.presets[id] || null;
}

/**
 * 获取当前激活的预设
 */
function getActivePreset() {
  const data = initPromptsData();
  const activeId = data.activePresetId;
  return {
    preset: activeId ? data.presets[activeId] : null,
    activePresetId: activeId
  };
}

/**
 * 保存预设（添加或更新）
 */
function savePreset(preset) {
  if (!preset.id || !preset.id.trim()) {
    throw new Error('预设 ID 不能为空');
  }

  if (!preset.name || !preset.name.trim()) {
    throw new Error('预设名称不能为空');
  }

  const data = initPromptsData();
  const existing = data.presets[preset.id];
  const wasActive = data.activePresetId === preset.id;

  // 设置时间戳
  if (!existing) {
    preset.createdAt = Date.now();
  }
  preset.updatedAt = Date.now();
  delete preset.isBuiltin;

  // 确保 apps 字段存在
  preset.apps = normalizeApps(preset.apps);

  data.presets[preset.id] = preset;
  writeJsonFile(PROMPTS_FILE, data);

  if (wasActive) {
    const syncResult = syncPresetToAllPlatforms(preset);
    if (syncResult && typeof syncResult.then === 'function') {
      return syncResult.then(() => preset);
    }
  }

  return preset;
}

/**
 * 删除预设
 */
function deletePreset(id) {
  const data = initPromptsData();
  const preset = data.presets[id];

  if (!preset) {
    return false;
  }

  // 如果删除的是当前激活的预设，清空激活状态
  if (data.activePresetId === id) {
    data.activePresetId = null;
  }

  delete data.presets[id];
  writeJsonFile(PROMPTS_FILE, data);

  return true;
}

/**
 * 激活预设（将内容写入各平台文件）
 */
async function activatePreset(id) {
  const data = initPromptsData();
  const preset = data.presets[id];

  if (!preset) {
    throw new Error(`预设 "${id}" 不存在`);
  }

  // 更新激活状态
  data.activePresetId = id;
  writeJsonFile(PROMPTS_FILE, data);

  // 同步到各平台
  await syncPresetToAllPlatforms(preset);

  return preset;
}

/**
 * 停用/移除提示词（删除各平台文件）
 */
async function deactivatePrompt() {
  const data = initPromptsData();

  // Clear active state.
  data.activePresetId = null;
  writeJsonFile(PROMPTS_FILE, data);

  const results = {};
  const pending = [];
  for (const platform of getPromptPlatformKeys()) {
    const { driver } = requirePromptCapability(platform);
    if (typeof driver.remove !== 'function') {
      const error = createPlatformCapabilityError(platform, 'prompts', 'unsupported');
      error.operation = 'remove';
      throw error;
    }
    const result = driver.remove();
    if (result && typeof result.then === 'function') {
      pending.push(result.then(value => {
        const failure = getDriverFailure(value, platform, 'remove');
        if (failure) throw failure;
        results[platform] = true;
      }));
    } else {
      const failure = getDriverFailure(result, platform, 'remove');
      if (failure) throw failure;
      results[platform] = true;
    }
  }

  await Promise.all(pending);
  console.log('[Prompts] Deactivated and removed prompt files:', results);
  return results;
}

// ============================================================================
// 平台同步
// ============================================================================

/**
 * 同步预设到所有已启用的平台
 */
function syncPromptToPlatform(platform, content) {
  const { driver } = requirePromptCapability(platform);
  if (typeof driver.write !== 'function') {
    const error = createPlatformCapabilityError(platform, 'prompts', 'unsupported');
    error.operation = 'write';
    throw error;
  }

  const result = driver.write(content);
  if (result && typeof result.then === 'function') {
    return result.then(value => {
      const failure = getDriverFailure(value, platform, 'write');
      if (failure) throw failure;
      return value;
    });
  }
  return result;
}

/**
 * 同步预设到所有已启用的平台
 */
function syncPresetToAllPlatforms(preset) {
  const apps = normalizeApps(preset.apps);
  const { content } = preset;
  const pending = [];

  for (const platform of getPromptPlatformKeys()) {
    if (!apps[platform]) continue;
    const result = syncPromptToPlatform(platform, content);
    if (result && typeof result.then === 'function') {
      pending.push(result.then(() => {
        console.log(`[Prompts] Synced to ${platform}`);
      }));
    } else {
      console.log(`[Prompts] Synced to ${platform}`);
    }
  }


  return pending.length ? Promise.all(pending) : undefined;
}


/**
 * 从平台读取当前提示词
 */
function readPlatformPrompt(platform) {
  const { platform: normalizedPlatform, driver } = requirePromptCapability(platform);
  if (typeof driver.read !== 'function') {
    const error = createPlatformCapabilityError(normalizedPlatform, 'prompts', 'unsupported');
    error.operation = 'read';
    throw error;
  }

  const result = driver.read();
  if (result && typeof result.then === 'function') {
    return result.then(value => assertPromptReadResult(value, normalizedPlatform));
  }
  return assertPromptReadResult(result, normalizedPlatform);
}

function writePlatformPrompt(platform, content) {
  if (typeof content !== 'string') {
    throw new Error('提示词内容必须是字符串');
  }

  const { platform: normalizedPlatform, driver } = requirePromptCapability(platform);
  if (typeof driver.write !== 'function') {
    const error = createPlatformCapabilityError(normalizedPlatform, 'prompts', 'unsupported');
    error.operation = 'write';
    throw error;
  }

  const result = driver.write(content);
  if (result && typeof result.then === 'function') {
    return result.then(value => {
      const failure = getDriverFailure(value, normalizedPlatform, 'write');
      if (failure) throw failure;
      return content;
    });
  }
  return result;
}

function removePlatformPrompt(platform) {
  const { platform: normalizedPlatform, driver } = requirePromptCapability(platform);
  if (typeof driver.remove !== 'function') {
    const error = createPlatformCapabilityError(normalizedPlatform, 'prompts', 'unsupported');
    error.operation = 'remove';
    throw error;
  }

  const result = driver.remove();
  if (result && typeof result.then === 'function') {
    return result.then(value => {
      const failure = getDriverFailure(value, normalizedPlatform, 'remove');
      if (failure) throw failure;
      return true;
    });
  }
  return result;
}


/**
 * 获取各平台当前的提示词状态
 */
function getPlatformStatus() {
  const statuses = {};
  const pending = [];

  for (const platform of getPromptPlatformKeys()) {
    const { driver } = requirePromptCapability(platform);
    if (typeof driver.read !== 'function') {
      const error = createPlatformCapabilityError(platform, 'prompts', 'unsupported');
      error.operation = 'read';
      throw error;
    }
    const pathValue = typeof driver.path === 'string' ? driver.path : null;
    const result = driver.read();
    const apply = value => {
      const failure = getDriverFailure(value, platform, 'read');
      if (failure) throw failure;
      const content = assertPromptReadResult(value, platform);
      statuses[platform] = {
        ...(pathValue ? { path: pathValue } : {}),
        exists: pathValue ? fs.existsSync(pathValue) : Boolean(content),
        content
      };
    };
    if (result && typeof result.then === 'function') pending.push(result.then(apply));
    else apply(result);
  }

  return pending.length ? Promise.all(pending).then(() => statuses) : statuses;
}

/**
 * 从平台导入提示词作为新预设
 */
function createPromptImportError(platform, driver) {
  const pathValue = typeof driver?.path === 'string' ? driver.path : null;
  const exists = pathValue ? fs.existsSync(pathValue) : false;
  const missing = Boolean(pathValue && !exists);
  const error = new Error(pathValue
    ? `${platform} 的提示词文件${missing ? '不存在' : '为空'}: ${pathValue}`
    : `${platform} 的提示词文件为空`);
  error.status = missing ? 404 : 400;
  error.code = missing ? 'prompt_file_missing' : 'prompt_empty';
  error.platform = platform;
  error.capability = 'prompts';
  return error;
}

function importFromPlatform(platform, presetName) {
  const { platform: normalizedPlatform, driver } = requirePromptCapability(platform);
  const contentResult = readPlatformPrompt(normalizedPlatform);

  const createPreset = content => {
    if (!content.trim()) {
      throw createPromptImportError(normalizedPlatform, driver);
    }

    const id = `imported-${normalizedPlatform}-${Date.now()}`;
    const emptyApps = Object.fromEntries(getPromptPlatformKeys().map(key => [key, false]));
    const preset = {
      id,
      name: presetName || `从 ${normalizedPlatform} 导入`,
      description: `从 ${normalizedPlatform} 导入的提示词`,
      content,
      apps: normalizeApps(emptyApps),
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    preset.apps[normalizedPlatform] = true;
    return savePreset(preset);
  };

  return contentResult && typeof contentResult.then === 'function'
    ? contentResult.then(createPreset)
    : createPreset(contentResult);
}

/**
 * 获取统计信息
 */
function getStats() {
  const data = initPromptsData();
  const presets = Object.values(data.presets).filter(preset => preset && typeof preset === 'object');

  return {
    total: presets.length,
    builtin: 0,
    custom: presets.length,
    activePresetId: data.activePresetId
  };
}

module.exports = {
  getAllPresets,
  getPreset,
  getActivePreset,
  savePreset,
  deletePreset,
  activatePreset,
  deactivatePrompt,
  readPlatformPrompt,
  writePlatformPrompt,
  removePlatformPrompt,
  getPlatformStatus,
  importFromPlatform,
  getStats
};
