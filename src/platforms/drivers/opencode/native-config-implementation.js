const fs = require('fs');
const path = require('path');
const { readJsoncFile, writeJsoncFile } = require('../../../utils/native-config-patcher');
const { NATIVE_PATHS } = require('../../../config/paths');
const { resolveModelMetadata } = require('../../../config/model-metadata');
const { resolveModelPricing } = require('../../../server/utils/pricing');
const {
  normalizeChannelModelDefinitions,
  resolveChannelModelDefinition
} = require('../../../shared/channel-model-metadata');

/**
 * 根据模型 ID 查找定价信息
 * 委托给集中式定价解析器（modelMetadataOverrides -> model-metadata.json）
 */
function resolveModelCost(modelId) {
  const pricing = resolveModelPricing('opencode', modelId);
  return Object.keys(pricing).length > 0 ? pricing : null;
}

let CONFIG_DIR = NATIVE_PATHS.opencode.config;
const CONFIG_PATHS = {
  config: path.join(CONFIG_DIR, 'config.json'),
  opencode: path.join(CONFIG_DIR, 'opencode.json'),
  opencodec: path.join(CONFIG_DIR, 'opencode.jsonc')
};

function configure({ pathContext } = {}) {
  const configuredDir = pathContext?.customized ? pathContext.native?.config : null;
  if (!configuredDir) return;
  CONFIG_DIR = configuredDir;
  CONFIG_PATHS.config = path.join(CONFIG_DIR, 'config.json');
  CONFIG_PATHS.opencode = path.join(CONFIG_DIR, 'opencode.json');
  CONFIG_PATHS.opencodec = path.join(CONFIG_DIR, 'opencode.jsonc');
}
const BACKUP_SUFFIX = '.cc-tool-backup';
const EMPTY_SENTINEL = '__CC_TOOL_NO_FILE__';
const PROXY_PROVIDER_ID = 'ctx-proxy';
const LEGACY_PROVIDER_ID = 'openai';
const PROXY_API_KEY = 'PROXY_KEY';
const MANAGED_PROVIDER_MARKER = '__ctx_managed__';

function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

function getBackupPath(filePath) {
  return `${filePath}${BACKUP_SUFFIX}`;
}

function selectConfigPath() {
  if (fs.existsSync(CONFIG_PATHS.opencodec)) return CONFIG_PATHS.opencodec;
  if (fs.existsSync(CONFIG_PATHS.opencode)) return CONFIG_PATHS.opencode;
  if (fs.existsSync(CONFIG_PATHS.config)) return CONFIG_PATHS.config;
  return CONFIG_PATHS.opencode;
}

function readConfig(filePath) {
  if (!fs.existsSync(filePath)) return {};

  try {
    return readJsoncFile(filePath);
  } catch (err) {
    throw new Error(`Failed to parse ${path.basename(filePath)}: ${err.message}`);
  }
}

function writeConfig(filePath, config) {
  writeJsoncFile(filePath, config);
}

function normalizeOpenCodeModel(modelId, providerId) {
  const normalized = String(modelId || '').trim();
  if (!normalized) {
    return '';
  }

  const pid = String(providerId || PROXY_PROVIDER_ID).trim() || PROXY_PROVIDER_ID;

  // Already has a provider/ prefix - keep as-is only if it matches the expected provider
  if (normalized.includes('/')) {
    return normalized;
  }
  return `${pid}/${normalized}`;
}

function sanitizeProviderKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    || 'channel';
}

/**
 * 直连 provider 使用用户渠道的原始标识；旧版本写入的 ctx- 前缀是受管标记，
 * 迁移时去掉，但只作用于渠道自身的 providerKey，不碰用户原生 provider 名称。
 */
function stripManagedProviderPrefix(value) {
  return String(value || '').trim().replace(/^ctx-/i, '');
}

function sanitizeDirectProviderKey(name) {
  return sanitizeProviderKey(stripManagedProviderPrefix(name));
}

function splitModelReference(value) {
  const raw = String(value || '').trim();
  const slashIndex = raw.indexOf('/');
  if (slashIndex < 0) {
    return { providerId: '', modelId: raw, variant: '' };
  }
  const providerId = raw.slice(0, slashIndex).trim();
  const rest = raw.slice(slashIndex + 1).trim();
  const variantIndex = rest.indexOf('#');
  return {
    providerId,
    modelId: variantIndex >= 0 ? rest.slice(0, variantIndex) : rest,
    variant: variantIndex >= 0 ? rest.slice(variantIndex) : ''
  };
}

/**
 * 解析受管模型引用。仅改写指向受管 provider 的引用：
 * - 旧 ctx-* 受管 provider 映射到新的原生 provider；
 * - provider 仍在写入列表中时保留模型（模型失效则回退默认模型）；
 * - provider 已被移除时删除该引用，避免悬空 selector；
 * - 非受管 provider 的引用原样保留。
 */
function resolveManagedModelReference(value, context = {}) {
  const raw = String(value || '').trim();
  const { providerId, modelId, variant } = splitModelReference(raw);
  if (!providerId) {
    return { value: raw, changed: false, remove: false };
  }

  const writtenByKey = context.writtenByKey || new Map();
  const providerKeyMap = context.providerKeyMap || new Map();
  const removedProviderKeys = context.removedProviderKeys || [];
  const normalizedProviderId = providerId.toLowerCase();
  const targetProviderId = providerKeyMap.get(providerId)
    || providerKeyMap.get(normalizedProviderId)
    || providerId;
  const written = writtenByKey.get(targetProviderId)
    || writtenByKey.get(targetProviderId.toLowerCase());

  if (written) {
    const outputProviderId = written.providerKey || targetProviderId;
    const modelIds = Array.isArray(written.modelIds) ? written.modelIds : [];
    const matched = modelIds.find(id => String(id).toLowerCase() === modelId.toLowerCase());
    const targetModelId = matched || written.defaultModel || modelIds[0] || '';
    if (!targetModelId) {
      return { value: raw, changed: false, remove: true };
    }
    const nextValue = `${outputProviderId}/${targetModelId}${variant}`;
    return { value: nextValue, changed: nextValue !== raw, remove: false };
  }

  if (removedProviderKeys.includes(providerId)
    || removedProviderKeys.includes(normalizedProviderId)) {
    return { value: raw, changed: true, remove: true };
  }

  return { value: raw, changed: false, remove: false };
}

function applyManagedModelReferences(config, context = {}) {
  if (!config || typeof config !== 'object') return;

  if (Object.prototype.hasOwnProperty.call(config, 'small_model')) {
    const resolved = resolveManagedModelReference(config.small_model, context);
    if (resolved.remove) {
      delete config.small_model;
    } else if (resolved.changed) {
      config.small_model = resolved.value;
    }
  }

  ['agent', 'agents', 'command', 'commands'].forEach((key) => {
    const group = config[key];
    if (!group || typeof group !== 'object' || Array.isArray(group)) return;
    Object.values(group).forEach((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
      if (!Object.prototype.hasOwnProperty.call(entry, 'model')) return;
      const resolved = resolveManagedModelReference(entry.model, context);
      if (resolved.remove) {
        delete entry.model;
      } else if (resolved.changed) {
        entry.model = resolved.value;
      }
    });
  });

  applyManagedProviderLists(config, context);
}

function applyManagedProviderLists(config, context = {}) {
  const providerKeyMap = context.providerKeyMap || new Map();
  const removedProviderKeys = context.removedProviderKeys || [];
  if (providerKeyMap.size === 0 && removedProviderKeys.length === 0) return;

  ['enabled_providers', 'disabled_providers'].forEach((key) => {
    const list = config[key];
    if (!Array.isArray(list)) return;
    const nextList = [];
    list.forEach((value) => {
      const id = String(value || '').trim();
      if (!id) return;
      const normalized = id.toLowerCase();
      const mapped = providerKeyMap.get(id) || providerKeyMap.get(normalized);
      if (mapped) {
        if (!nextList.includes(mapped)) nextList.push(mapped);
        return;
      }
      if (context.writtenByKey?.has(id) || context.writtenByKey?.has(normalized)) {
        if (!nextList.includes(id)) nextList.push(id);
        return;
      }
      if (removedProviderKeys.includes(id) || removedProviderKeys.includes(normalized)) return;
      if (!nextList.includes(id)) nextList.push(id);
    });
    if (nextList.length === 0) {
      delete config[key];
    } else {
      config[key] = nextList;
    }
  });
}

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isLocalProxyBaseUrl(url) {
  const value = String(url || '').trim();
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function isLegacyProxyProvider(provider) {
  if (!provider || typeof provider !== 'object') return false;
  const apiKey = provider?.options?.apiKey;
  const baseUrl = provider?.options?.baseURL;
  return apiKey === PROXY_API_KEY && isLocalProxyBaseUrl(baseUrl);
}

function isManagedProxyProvider(provider) {
  if (!provider || typeof provider !== 'object') return false;
  const apiKey = provider?.options?.apiKey;
  const baseUrl = provider?.options?.baseURL;
  return apiKey === PROXY_API_KEY && isLocalProxyBaseUrl(baseUrl);
}

function isManagedChannelProvider(provider) {
  if (!provider || typeof provider !== 'object') return false;
  return provider?.[MANAGED_PROVIDER_MARKER] === true;
}

function isManagedProxyConfig(config) {
  if (!config || typeof config !== 'object') return false;
  // Check legacy single-provider format
  if (isManagedProxyProvider(config?.provider?.[PROXY_PROVIDER_ID])
    || isLegacyProxyProvider(config?.provider?.[LEGACY_PROVIDER_ID])) {
    return true;
  }
  // Check per-channel provider format (any provider with PROXY_API_KEY + local baseURL)
  if (config?.provider && typeof config.provider === 'object') {
    return Object.values(config.provider).some(p => isManagedProxyProvider(p));
  }
  return false;
}

function buildModelsMap(models = [], fallbackModel = '') {
  const map = {};
  const seen = new Set();

  const add = (value) => {
    const catalog = resolveModelMetadata(typeof value === 'string' ? value : value?.id);
    const resolved = resolveChannelModelDefinition(value, catalog || {});
    if (!resolved?.id) return;
    const key = resolved.id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    const entry = { name: resolved.name || resolved.id };

    // 注入 limit（context + output），供 OpenCode 显示 "X% used"
    // OpenCode schema 要求 limit 必须同时包含 context 和 output
    if (resolved.contextWindow && resolved.maxTokens) {
      entry.limit = { context: resolved.contextWindow, output: resolved.maxTokens };
    }

    // 注入推理能力与输入模态；值来自渠道模型定义，缺省回退 Models.dev 目录
    if (typeof resolved.reasoning === 'boolean') {
      entry.reasoning = resolved.reasoning;
    }
    if (resolved.input?.length) {
      entry.modalities = { input: [...resolved.input] };
    }

    // 注入定价信息，供 OpenCode 计算 cost
    if (resolved.cost) {
      entry.cost = {
        input: resolved.cost.input,
        output: resolved.cost.output,
        cache_read: resolved.cost.cacheRead,
        cache_write: resolved.cost.cacheWrite
      };
    } else {
      const pricing = resolveModelCost(resolved.id);
      if (pricing) {
        entry.cost = {
          input: pricing.input,
          output: pricing.output,
          cache_read: pricing.cacheRead,
          cache_write: pricing.cacheCreation
        };
      }
    }

    map[resolved.id] = entry;
  };

  if (Array.isArray(models)) {
    models.forEach(add);
  }
  add(fallbackModel);

  return map;
}

function resolveProxyBaseUrl(config) {
  if (!config?.provider || typeof config.provider !== 'object') {
    return '';
  }

  const currentProviderId = splitModelReference(config.model).providerId;
  const candidates = [];
  if (currentProviderId && config.provider[currentProviderId]) {
    candidates.push(config.provider[currentProviderId]);
  }
  candidates.push(...Object.values(config.provider));

  for (const provider of candidates) {
    if (isManagedProxyProvider(provider) && provider?.options?.baseURL) {
      return provider.options.baseURL;
    }
  }
  return '';
}

function collectChannelModelCandidates(channel = {}) {
  const values = [];
  if (Array.isArray(channel.models)) values.push(...channel.models);
  values.push(channel.model, channel.speedTestModel);

  if (Array.isArray(channel.allowedModels)) {
    values.push(...channel.allowedModels);
  }

  if (channel.modelConfig && typeof channel.modelConfig === 'object') {
    values.push(
      channel.modelConfig.model,
      channel.modelConfig.opusModel,
      channel.modelConfig.sonnetModel,
      channel.modelConfig.haikuModel
    );
  }

  if (Array.isArray(channel.modelRedirects)) {
    channel.modelRedirects.forEach((rule) => {
      values.push(rule?.from, rule?.to);
    });
  }

  return normalizeChannelModelDefinitions(values);
}

function clearManagedProviders(config) {
  const removedProviderKeys = [];

  if (!config?.provider || typeof config.provider !== 'object') {
    return removedProviderKeys;
  }

  if (isLegacyProxyProvider(config.provider[LEGACY_PROVIDER_ID])) {
    delete config.provider[LEGACY_PROVIDER_ID];
    removedProviderKeys.push(LEGACY_PROVIDER_ID);
  }

  if (isManagedProxyProvider(config.provider[PROXY_PROVIDER_ID])) {
    delete config.provider[PROXY_PROVIDER_ID];
    removedProviderKeys.push(PROXY_PROVIDER_ID);
  }

  Object.keys(config.provider).forEach((key) => {
    const provider = config.provider[key];
    if (isManagedProxyProvider(provider) || isManagedChannelProvider(provider)) {
      delete config.provider[key];
      removedProviderKeys.push(key);
    }
  });

  if (Object.keys(config.provider).length === 0) {
    delete config.provider;
  }

  return removedProviderKeys;
}

function clearManagedModelRef(config, removedProviderKeys = []) {
  const modelRef = String(config?.model || '').trim();
  if (!modelRef) {
    return;
  }

  const { providerId } = splitModelReference(modelRef);
  if (!providerId) {
    return;
  }

  if (removedProviderKeys.includes(providerId)
    || removedProviderKeys.includes(providerId.toLowerCase())) {
    delete config.model;
    return;
  }

  // 仅在没有对应 provider 定义时把旧代理前缀视为悬空引用；用户自建的
  // ctx-proxy/openai provider 仍然存在时必须保留其顶层模型选择。
  if (isOldManagedModelRef(modelRef) && !config?.provider?.[providerId]) {
    delete config.model;
  }
}

function backupConfig(filePath) {
  ensureConfigDir();
  const backupPath = getBackupPath(filePath);

  if (fs.existsSync(backupPath)) {
    // 防止历史残留备份误伤：若当前配置已回到“非代理托管态”，刷新备份为当前真实配置。
    // 这样 stop/restore 不会把用户配置恢复成陈旧快照（或空文件哨兵）。
    try {
      const backupContent = fs.readFileSync(backupPath, 'utf8');
      if (backupContent === EMPTY_SENTINEL && fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf8');
        fs.writeFileSync(backupPath, content, 'utf8');
        return { success: true, alreadyExists: true };
      }

      const current = readConfig(filePath);
      if (!isManagedProxyConfig(current)) {
        if (fs.existsSync(filePath)) {
          const content = fs.readFileSync(filePath, 'utf8');
          fs.writeFileSync(backupPath, content, 'utf8');
        } else {
          fs.writeFileSync(backupPath, EMPTY_SENTINEL, 'utf8');
        }
      }
    } catch (error) {
      // ignore backup refresh errors, fallback to existing backup
    }
    return { success: true, alreadyExists: true };
  }

  if (fs.existsSync(filePath)) {
    const content = fs.readFileSync(filePath, 'utf8');
    fs.writeFileSync(backupPath, content, 'utf8');
  } else {
    fs.writeFileSync(backupPath, EMPTY_SENTINEL, 'utf8');
  }

  return { success: true, alreadyExists: false };
}

function restoreConfig(filePath) {
  const backupPath = getBackupPath(filePath);
  if (!fs.existsSync(backupPath)) return false;

  const content = fs.readFileSync(backupPath, 'utf8');
  if (content === EMPTY_SENTINEL) {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } else {
    ensureConfigDir();
    fs.writeFileSync(filePath, content, 'utf8');
  }

  fs.unlinkSync(backupPath);
  return true;
}

function configExists() {
  return fs.existsSync(CONFIG_PATHS.opencodec)
    || fs.existsSync(CONFIG_PATHS.opencode)
    || fs.existsSync(CONFIG_PATHS.config);
}

function hasBackup() {
  return fs.existsSync(getBackupPath(CONFIG_PATHS.opencodec))
    || fs.existsSync(getBackupPath(CONFIG_PATHS.opencode))
    || fs.existsSync(getBackupPath(CONFIG_PATHS.config));
}

function setProxyConfig(proxyPort, options = {}) {
  const filePath = selectConfigPath();
  backupConfig(filePath);

  const config = readConfig(filePath);
  const next = (config && typeof config === 'object') ? config : {};

  if (!next.provider || typeof next.provider !== 'object') {
    next.provider = {};
  }
  const removedProviderKeys = clearManagedProviders(next);
  clearManagedModelRef(next, removedProviderKeys);

  // clearManagedProviders 可能在清空所有 provider 后 delete next.provider，重新确保存在
  if (!next.provider || typeof next.provider !== 'object') {
    next.provider = {};
  }

  const channels = Array.isArray(options.channels) ? options.channels : null;

  if (channels && channels.length > 0) {
    // Per-channel mode: write one provider entry per channel
    const usedKeys = new Set();
    let firstProviderId = null;
    let firstModelId = null;

    channels.forEach((ch) => {
      const rawKey = sanitizeProviderKey(ch.providerKey || ch.name || '');
      // Ensure uniqueness
      let key = rawKey;
      let suffix = 2;
      while (usedKeys.has(key)) {
        key = `${rawKey}-${suffix}`;
        suffix += 1;
      }
      usedKeys.add(key);

      const modelCandidates = collectChannelModelCandidates(ch);
      const modelsMap = buildModelsMap(modelCandidates, ch.model);
      const modelIds = Object.keys(modelsMap);

      if (modelIds.length > 0) {
        next.provider[key] = {
          npm: '@ai-sdk/openai-compatible',
          name: ch.name || key,
          options: {
            baseURL: `http://127.0.0.1:${proxyPort}/v1`,
            apiKey: PROXY_API_KEY
          },
          models: modelsMap
        };

        if (firstProviderId === null) {
          firstProviderId = key;
          firstModelId = ch.model || modelIds[0] || null;
        }
      }
    });

    // Write top-level model pointing to first channel's first model
    const topModel = options.model || (firstProviderId && firstModelId
      ? `${firstProviderId}/${firstModelId}`
      : null);
    if (topModel) {
      const resolved = normalizeOpenCodeModel(topModel, firstProviderId || PROXY_PROVIDER_ID);
      if (resolved) {
        next.model = resolved;
      }
    } else if (isOldManagedModelRef(next.model)) {
      delete next.model;
    }
  } else {
    // Fallback: legacy flat-model mode (single ctx-proxy provider)
    const modelsMap = buildModelsMap(options.models, options.model);
    const modelIds = Object.keys(modelsMap);

    if (modelIds.length > 0) {
      next.provider[PROXY_PROVIDER_ID] = {
        npm: '@ai-sdk/openai-compatible',
        name: 'CTX Proxy',
        options: {
          baseURL: `http://127.0.0.1:${proxyPort}/v1`,
          apiKey: PROXY_API_KEY
        },
        models: modelsMap
      };
    }

    const fallbackModel = options.model || modelIds[0] || '';
    if (fallbackModel) {
      const resolvedModel = normalizeOpenCodeModel(fallbackModel, PROXY_PROVIDER_ID);
      if (resolvedModel) {
        next.model = resolvedModel;
      }
    } else if (isOldManagedModelRef(next.model)) {
      delete next.model;
    }
  }

  writeConfig(filePath, next);

  return { success: true, port: proxyPort, path: filePath };
}

function resolveManagedProviderKey(providers = {}, channel = {}) {
  const baseProviderKey = sanitizeDirectProviderKey(channel.providerKey || channel.name || 'ctx-channel');
  let providerKey = baseProviderKey;
  let suffix = 2;
  while (providers[providerKey] && !isManagedChannelProvider(providers[providerKey])) {
    providerKey = `${baseProviderKey}-${suffix}`;
    suffix += 1;
  }
  return providerKey;
}

function buildManagedChannelModels(channel = {}) {
  const modelCandidates = collectChannelModelCandidates(channel);
  const fallbackModel = String(channel.model || channel.speedTestModel || modelCandidates[0]?.id || '').trim();
  const modelsMap = buildModelsMap(modelCandidates, fallbackModel);
  const modelIds = Object.keys(modelsMap);
  if (modelIds.length === 0) {
    throw new Error('OpenCode 渠道缺少可写入的模型，请至少配置默认模型或可用模型。');
  }
  return { modelsMap, modelIds, defaultModel: fallbackModel || modelIds[0] };
}

function buildManagedProviderEntry(channel = {}, providerKey = '', models = { modelsMap: {} }) {
  return {
    [MANAGED_PROVIDER_MARKER]: true,
    npm: '@ai-sdk/openai-compatible',
    name: channel.name || providerKey,
    options: {
      baseURL: String(channel.baseUrl || '').trim(),
      apiKey: String(channel.apiKey || '').trim()
    },
    models: models.modelsMap
  };
}

function setChannelConfig(channel = {}) {
  const filePath = selectConfigPath();

  const current = readConfig(filePath);
  const next = (current && typeof current === 'object') ? current : {};

  if (!next.provider || typeof next.provider !== 'object') {
    next.provider = {};
  }

  const rawProviderKey = sanitizeProviderKey(channel.providerKey || channel.name || '');
  const providerKey = resolveManagedProviderKey(next.provider, channel);
  const { modelsMap, modelIds, defaultModel } = buildManagedChannelModels(channel);

  const removedProviderKeys = [];
  for (const legacyKey of new Set([rawProviderKey, `ctx-${sanitizeDirectProviderKey(channel.providerKey || channel.name || '')}`])) {
    if (legacyKey !== providerKey && isManagedChannelProvider(next.provider[legacyKey])) {
      delete next.provider[legacyKey];
      removedProviderKeys.push(legacyKey);
    }
  }

  next.provider[providerKey] = buildManagedProviderEntry(channel, providerKey, { modelsMap });

  const topModel = normalizeOpenCodeModel(defaultModel || modelIds[0], providerKey);
  if (topModel) {
    next.model = topModel;
  } else {
    clearManagedModelRef(next, [providerKey]);
  }

  const providerKeyMap = new Map();
  for (const legacyKey of removedProviderKeys) {
    if (!next.providers?.[legacyKey]) providerKeyMap.set(legacyKey, providerKey);
  }
  applyManagedModelReferences(next, {
    writtenByKey: new Map([[providerKey, { modelIds, defaultModel }]]),
    providerKeyMap,
    removedProviderKeys
  });

  writeConfig(filePath, next);
  return { success: true, path: filePath, providerKey, model: next.model || null };
}

/**
 * 直连模式写入全部已启用渠道，每个渠道一个原生 provider；
 * CLI 可在这些 provider 的模型之间直接切换。
 */
function setChannelsConfig(channels = [], options = {}) {
  const filePath = selectConfigPath();
  const current = readConfig(filePath);
  const next = (current && typeof current === 'object') ? current : {};

  if (!next.provider || typeof next.provider !== 'object') {
    next.provider = {};
  }
  const removedProviderKeys = clearManagedProviders(next);
  if (!next.provider || typeof next.provider !== 'object') {
    next.provider = {};
  }

  const written = [];
  const skipped = [];
  const usedProviderKeys = new Set();
  const legacyProviderKeyMap = new Map();
  (Array.isArray(channels) ? channels : []).forEach((channel) => {
    if (!channel || channel.enabled === false) return;
    const baseUrl = String(channel.baseUrl || '').trim();
    if (!baseUrl) {
      skipped.push({
        id: channel.id || null,
        name: channel.name || '',
        reason: 'missing-base-url'
      });
      return;
    }

    let models = null;
    try {
      models = buildManagedChannelModels(channel);
    } catch (error) {
      skipped.push({
        id: channel.id || null,
        name: channel.name || '',
        reason: error.message
      });
      return;
    }

    const rawProviderKey = sanitizeProviderKey(channel.providerKey || channel.name || '');
    const baseProviderKey = sanitizeDirectProviderKey(channel.providerKey || channel.name || '');
    let providerKey = baseProviderKey;
    let suffix = 2;
    while (next.provider[providerKey] || usedProviderKeys.has(providerKey)) {
      providerKey = `${baseProviderKey}-${suffix}`;
      suffix += 1;
    }
    usedProviderKeys.add(providerKey);

    next.provider[providerKey] = buildManagedProviderEntry(channel, providerKey, models);
    written.push({
      providerKey,
      channelId: channel.id || null,
      name: channel.name || providerKey,
      defaultModel: models.defaultModel,
      modelIds: models.modelIds
    });

    // Only aliases removed as managed providers may be migrated; user-owned ids stay intact.
    for (const legacyKey of new Set([rawProviderKey, `ctx-${baseProviderKey}`])) {
      if (legacyKey !== providerKey && removedProviderKeys.includes(legacyKey)
        && !next.provider[legacyKey] && !next.providers?.[legacyKey]) {
        legacyProviderKeyMap.set(legacyKey, providerKey);
      }
    }
  });

  const writtenByKey = new Map(written.map(item => [item.providerKey, item]));
  const referenceContext = {
    writtenByKey,
    providerKeyMap: legacyProviderKeyMap,
    removedProviderKeys
  };
  const preferred = options.preferredChannelId
    ? written.find(item => item.channelId === options.preferredChannelId)
    : null;
  const currentModel = String(next.model || '').trim();

  if (preferred) {
    next.model = normalizeOpenCodeModel(preferred.defaultModel, preferred.providerKey);
  } else if (!currentModel) {
    if (written.length > 0) {
      next.model = normalizeOpenCodeModel(written[0].defaultModel, written[0].providerKey);
    } else {
      clearManagedModelRef(next, removedProviderKeys);
    }
  } else {
    const resolved = resolveManagedModelReference(currentModel, referenceContext);
    if (resolved.remove) {
      if (written.length > 0) {
        next.model = normalizeOpenCodeModel(written[0].defaultModel, written[0].providerKey);
      } else {
        clearManagedModelRef(next, removedProviderKeys);
      }
    } else if (resolved.changed) {
      next.model = resolved.value;
    } else {
      const currentProviderId = splitModelReference(currentModel).providerId;
      if (!currentProviderId && written.length > 0) {
        next.model = normalizeOpenCodeModel(written[0].defaultModel, written[0].providerKey);
      } else if (!currentProviderId) {
        clearManagedModelRef(next, removedProviderKeys);
      }
    }
  }

  applyManagedModelReferences(next, referenceContext);

  writeConfig(filePath, next);
  return {
    success: true,
    path: filePath,
    providers: written.map(({ providerKey, channelId, name }) => ({ providerKey, channelId, name })),
    skipped,
    model: next.model || null
  };
}

function clearManagedChannelConfig() {
  const filePath = selectConfigPath();
  if (!fs.existsSync(filePath)) {
    return { success: true, path: filePath };
  }

  const current = readConfig(filePath);
  const next = (current && typeof current === 'object') ? current : {};
  const removedProviderKeys = clearManagedProviders(next);
  clearManagedModelRef(next, removedProviderKeys);
  applyManagedModelReferences(next, {
    writtenByKey: new Map(),
    providerKeyMap: new Map(),
    removedProviderKeys
  });
  writeConfig(filePath, next);
  return { success: true, path: filePath };
}

function isOldManagedModelRef(modelRef) {
  const s = String(modelRef || '');
  return s.startsWith(`${PROXY_PROVIDER_ID}/`) || s.startsWith(`${LEGACY_PROVIDER_ID}/`);
}

function restoreSettings() {
  const restored = [
    restoreConfig(CONFIG_PATHS.opencodec),
    restoreConfig(CONFIG_PATHS.opencode),
    restoreConfig(CONFIG_PATHS.config)
  ].some(Boolean);

  return { success: restored };
}

// 只删除备份文件，不恢复（保留当前配置中用户对 MCP 等的修改）
function deleteBackup() {
  try {
    [CONFIG_PATHS.opencodec, CONFIG_PATHS.opencode, CONFIG_PATHS.config].forEach(p => {
      const bp = getBackupPath(p);
      if (fs.existsSync(bp)) fs.unlinkSync(bp);
    });
    console.log('[OpenCode] Backup files deleted');
    return { success: true };
  } catch (err) {
    console.warn('[OpenCode] Failed to delete backup files:', err.message);
    return { success: false, error: err.message };
  }
}

function isProxyConfig() {
  try {
    const filePath = selectConfigPath();
    if (!fs.existsSync(filePath)) return false;
    const config = readConfig(filePath);
    return isManagedProxyConfig(config);
  } catch (err) {
    return false;
  }
}

function getCurrentProxyPort() {
  try {
    if (!isProxyConfig()) return null;
    const filePath = selectConfigPath();
    const config = readConfig(filePath);
    const baseUrl = resolveProxyBaseUrl(config);
    const match = baseUrl.match(/:(\d+)/);
    return match ? parseInt(match[1], 10) : null;
  } catch (err) {
    return null;
  }
}

module.exports = {
  configure,
  configExists,
  hasBackup,
  readConfig,
  writeConfig,
  selectConfigPath,
  setProxyConfig,
  setChannelConfig,
  setChannelsConfig,
  clearManagedChannelConfig,
  restoreSettings,
  deleteBackup,
  isProxyConfig,
  getCurrentProxyPort,
  CONFIG_PATHS
};
