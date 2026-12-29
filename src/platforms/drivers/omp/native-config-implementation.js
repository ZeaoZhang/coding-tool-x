const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { writeYamlFile } = require('../../../utils/native-config-patcher');
const ompConfig = require('./config');
const { prepareManagedOmpChannels } = require('./gateway-routing');
const { applyOmpPersistentThinking } = require('./model-thinking');
const { MODEL_METADATA, MODEL_ALIASES } = require('../../../config/model-metadata');
const {
  MODEL_METADATA_MODES,
  isPlainObject,
  normalizeProviderConfig,
  resolveModelDefinition,
  serializeModelSelector,
  splitModelSelector
} = require('../../../server/services/model-definition-schema');

const MANAGED_PROVIDER_PREFIX = 'ctx-';
const MODELS_BACKUP_MARKER = '.ctx-backup-';
const VISIBILITY_STATE_VERSION = 3;
const GENERATED_GATEWAY_BASE_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/omp\/[a-f0-9]{24}(?:\/|$)/i;
const GENERATED_GATEWAY_API_KEY_RE = /^ctx_[a-f0-9]{40}$/i;
const MANAGED_VISIBILITY_STATE_FILE = 'coding-tool-x-omp-managed-visibility.json';
const NO_MANAGED_MODELS_SELECTOR = `${MANAGED_PROVIDER_PREFIX}coding-tool-x/__no_models_configured__`;
let lastManagedOmpSyncResult = null;
const OMP_CATALOG_CACHE_TTL_MS = 10 * 60 * 1000;
const OMP_CATALOG_FAILURE_CACHE_TTL_MS = 30 * 1000;
const ompCatalogCache = new Map();

function getOmpPaths(env = process.env, options = {}) {
  // Channel CRUD only needs the native OMP file layout. Do not start OMP just
  // to discover a path: OMP_CONFIG_DIR, OMP_PROFILE and OMP_CODING_AGENT_DIR
  // are sufficient to derive it, and a blocked CLI must not block a save.
  return ompConfig.getOmpPaths(env, { ...options, resolveRuntime: false });
}

function ensureOmpDir(...args) {
  return ompConfig.ensureOmpDir(...args);
}

function normalizeProviderId(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    || 'coding-tool-x';
}

function getManagedProviderId(channel = {}) {
  const explicitId = normalizeProviderId(channel.managedProviderId || '');
  if (channel.managedProviderId) {
    return explicitId.startsWith(MANAGED_PROVIDER_PREFIX)
      ? explicitId
      : `${MANAGED_PROVIDER_PREFIX}${explicitId}`;
  }
  const baseId = normalizeProviderId(channel.providerKey || channel.provider || channel.name || channel.id);
  return baseId.startsWith(MANAGED_PROVIDER_PREFIX) ? baseId : `${MANAGED_PROVIDER_PREFIX}${baseId}`;
}

function isManagedProviderId(providerId = '') {
  return String(providerId || '').startsWith(MANAGED_PROVIDER_PREFIX);
}

function normalizeProviderApi(value = '', options = {}) {
  const normalized = String(value || '').trim();
  const gatewaySourceType = String(options.gatewaySourceType || '').trim().toLowerCase();

  const isGeneric = !normalized
    || normalized === 'openai'
    || normalized === 'chat'
    || normalized === 'chat.completions'
    || normalized === 'openai-completions';

  if (gatewaySourceType === 'codex' && (
    isGeneric
    || normalized === 'responses'
    || normalized === 'openai-responses'
  )) {
    return 'openai-codex-responses';
  }
  if (gatewaySourceType === 'claude' && isGeneric) {
    return 'anthropic-messages';
  }
  if (gatewaySourceType === 'gemini' && isGeneric) {
    return 'google-generative-ai';
  }
  if (isGeneric) {
    return 'openai-completions';
  }
  if (normalized === 'responses') {
    return 'openai-responses';
  }
  return normalized;
}

function compactObject(value = {}) {
  const next = { ...value };
  Object.keys(next).forEach((key) => {
    if (next[key] === undefined) delete next[key];
  });
  return next;
}

function resolveBuiltinOmpMetadata(modelId) {
  const id = String(modelId || '').trim().toLowerCase();
  if (!id) return null;
  const exactKey = Object.keys(MODEL_METADATA).find(key => key.toLowerCase() === id);
  if (exactKey) return MODEL_METADATA[exactKey];
  const aliasKey = Object.keys(MODEL_ALIASES).find(key => key.toLowerCase() === id);
  return aliasKey ? (MODEL_METADATA[MODEL_ALIASES[aliasKey]] || null) : null;
}

function uniqueStrings(values = []) {
  const seen = new Set();
  const result = [];
  (Array.isArray(values) ? values : []).forEach((value) => {
    const item = String(value || '').trim();
    if (!item || seen.has(item)) return;
    seen.add(item);
    result.push(item);
  });
  return result;
}

function pushUnique(values, value) {
  const item = String(value || '').trim();
  if (item && !values.includes(item)) {
    values.push(item);
  }
}

function sameStringSet(left = [], right = []) {
  const leftSet = new Set(uniqueStrings(left));
  const rightSet = new Set(uniqueStrings(right));
  if (leftSet.size !== rightSet.size) return false;
  for (const item of leftSet) {
    if (!rightSet.has(item)) return false;
  }
  return true;
}

function getOwnProperty(object, key) {
  return object && typeof object === 'object' && !Array.isArray(object)
    ? Object.prototype.hasOwnProperty.call(object, key)
    : false;
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function captureFileSnapshots(filePaths = []) {
  return filePaths.map((filePath) => ({
    filePath,
    existed: Boolean(filePath && fs.existsSync(filePath)),
    content: filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath) : null
  }));
}

function restoreFileSnapshots(snapshots = []) {
  snapshots.forEach((snapshot) => {
    if (!snapshot.filePath) return;
    if (snapshot.existed) {
      ensureOmpDir(path.dirname(snapshot.filePath));
      writeFileAtomic(snapshot.filePath, snapshot.content);
    } else if (fs.existsSync(snapshot.filePath)) {
      fs.unlinkSync(snapshot.filePath);
    }
  });
}

function writeFileAtomic(filePath, content) {
  ensureOmpDir(path.dirname(filePath));
  const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const mode = fs.existsSync(filePath)
    ? fs.statSync(filePath).mode & 0o777
    : 0o600;
  try {
    fs.writeFileSync(temporaryPath, content, { mode });
    fs.chmodSync(temporaryPath, mode);
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    if (fs.existsSync(temporaryPath)) {
      fs.unlinkSync(temporaryPath);
    }
    throw error;
  }
}

function channelProviderApi(channel) {
  return normalizeProviderApi(channel.providerApi || channel.api || channel.wireApi || channel.providerConfig?.api, {
    gatewaySourceType: channel.gatewaySourceType
  });
}

function normalizeModels(channel = {}, options = {}) {
  const models = [];
  const providerId = options.providerId || normalizeProviderId(channel.providerKey || channel.provider);
  const providerApi = channelProviderApi(channel);
  const catalogIndex = options.catalogIndex instanceof Map ? options.catalogIndex : new Map();
  const defaultMode = MODEL_METADATA_MODES.includes(channel.modelMetadataMode)
    ? channel.modelMetadataMode
    : 'auto';
  const add = (value) => {
    const raw = typeof value === 'string' ? { id: value } : value;
    if (!raw || typeof raw !== 'object') return;
    const selector = splitModelSelector(raw.id || raw.name || '');
    const id = selector.modelId;
    if (!id || models.some(model => model.id.toLowerCase() === id.toLowerCase())) return;
    const definition = {
      ...raw,
      id,
      metadataMode: MODEL_METADATA_MODES.includes(raw.metadataMode) ? raw.metadataMode : defaultMode
    };
    const resolved = resolveModelDefinition(definition, {
      // OMP provider limits are provider-specific. Use exact built-in metadata
      // only; prefix and generic-family fallbacks could silently invent limits.
      builtin: resolveBuiltinOmpMetadata(id) || {},
      catalog: catalogIndex.get(id.toLowerCase()) || {}
    });
    if (Array.isArray(options.warnings)) {
      options.warnings.push(...resolved.warnings.map(message => `${id}: ${message}`));
    }
    const entry = resolved.spec;
    if (entry) models.push(applyOmpPersistentThinking(entry, providerId, providerApi, resolved.metadataMode));
  };

  if (Array.isArray(channel.models)) {
    channel.models.forEach((model) => {
      if (typeof model === 'string') {
        add(model);
        return;
      }
      if (!model || typeof model !== 'object') return;
      add(model);
    });
  }

  add(channel.model);
  add(channel.speedTestModel);
  if (Array.isArray(channel.allowedModels)) {
    channel.allowedModels.forEach(add);
  }
  if (Array.isArray(channel.modelBindings)) {
    channel.modelBindings.forEach((binding) => add(binding?.modelId || binding?.id || binding));
  }

  return models.map(compactObject);
}

function readOmpCatalogModels(command, providerId, options = {}) {
  const requestedModelIds = uniqueStrings(options.requestedModelIds)
    .map(modelId => splitModelSelector(modelId).modelId)
    .filter(Boolean);
  const requested = new Set(requestedModelIds.map(modelId => modelId.toLowerCase()));
  const useFullCatalog = requested.size > 0;
  const cacheKey = `${command}\u0000${useFullCatalog ? `requested:${providerId}:${[...requested].sort().join(',')}` : providerId}`;
  const cached = ompCatalogCache.get(cacheKey);
  const now = Date.now();
  const cacheTtl = cached?.failed ? OMP_CATALOG_FAILURE_CACHE_TTL_MS : OMP_CATALOG_CACHE_TTL_MS;
  if (options.forceCatalogRefresh !== true && cached && now - cached.cachedAt < cacheTtl) {
    return cached.models.map(model => ({ ...model }));
  }
  const runner = options.catalogRunner || options.modelsRunner || spawnSync;
  const args = useFullCatalog ? ['models', '--json'] : ['models', providerId, '--json'];
  const result = runner(command, args, {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...(options.env || {})
    },
    timeout: options.catalogTimeout || 5000,
    windowsHide: true
  });
  const status = result?.status === undefined || result?.status === null ? 0 : result.status;
  if (result?.error || status !== 0) {
    ompCatalogCache.set(cacheKey, { cachedAt: now, models: [], failed: true });
    return [];
  }
  try {
    const parsed = JSON.parse(normalizeCommandOutput(result?.stdout).trim() || '{}');
    const rawModels = Array.isArray(parsed.models) ? parsed.models : [];
    let models = rawModels;
    if (useFullCatalog) {
      const providerCandidates = new Set([providerId, `${MANAGED_PROVIDER_PREFIX}${providerId}`]);
      const selected = new Map();
      for (const model of rawModels) {
        const id = String(model?.id || '').trim().toLowerCase();
        if (!requested.has(id)) continue;
        const provider = normalizeProviderId(model?.provider || '');
        const previous = selected.get(id);
        if (!previous || (providerCandidates.has(provider) && !providerCandidates.has(normalizeProviderId(previous.provider || '')))) {
          selected.set(id, model);
        }
      }
      models = [...selected.values()];
    }
    ompCatalogCache.set(cacheKey, { cachedAt: now, models, failed: false });
    return models.map(model => ({ ...model }));
  } catch {
    ompCatalogCache.set(cacheKey, { cachedAt: now, models: [], failed: true });
    return [];
  }
}


function getOmpCatalogModels(providerId, options = {}) {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (!normalizedProviderId) return [];
  // Catalog sync is an explicit user action. Assume OMP is installed and call
  // it directly instead of paying for a separate `omp --version` probe.
  const command = options.command || options.runtime?.command || options.env?.OMP_COMMAND || process.env.OMP_COMMAND || 'omp';
  return readOmpCatalogModels(command, normalizedProviderId, options);
}

function buildCatalogIndex(channel = {}, options = {}) {
  if (options.catalogFromCli !== true) {
    return new Map();
  }

  const rawProviderId = normalizeProviderId(channel.providerKey || channel.provider || channel.name || '');
  const providerId = rawProviderId.startsWith(MANAGED_PROVIDER_PREFIX)
    ? rawProviderId.slice(MANAGED_PROVIDER_PREFIX.length)
    : rawProviderId;
  if (!providerId) return new Map();

  const index = new Map();
  getOmpCatalogModels(providerId, options).forEach((model) => {
    const id = String(model?.id || model?.name || '').trim();
    if (id) {
      index.set(id.toLowerCase(), model);
    }
  });
  return index;
}

function buildProviderEntry(channel = {}, options = {}) {
  const catalogIndex = options.catalogIndex instanceof Map
    ? options.catalogIndex
    : buildCatalogIndex(channel, options);
  const providerConfig = isPlainObject(channel.providerConfig) ? channel.providerConfig : {};
  const providerSource = { ...providerConfig };
  for (const key of [
    'headers',
    'compat',
    'remoteCompaction',
    'modelOverrides',
    'authHeader',
    'auth',
    'discovery',
    'disableStrictTools',
    'transport'
  ]) {
    if (channel[key] !== undefined) providerSource[key] = channel[key];
  }
  const normalizedProvider = normalizeProviderConfig(providerSource);
  if (Array.isArray(options.warnings)) {
    const providerName = channel.providerKey || channel.provider || channel.name || channel.id || 'provider';
    options.warnings.push(...normalizedProvider.warnings.map(message => `${providerName}: ${message}`));
  }
  let models = normalizeModels(channel, { catalogIndex, providerId: options.providerId, warnings: options.warnings });
  if (channel._ompGatewayRoute) {
    models = models.map((model) => {
      const sanitized = { ...model };
      delete sanitized.baseUrl;
      delete sanitized.headers;
      return sanitized;
    });
  }
  const entry = compactObject({
    ...normalizedProvider.config,
    baseUrl: String(channel.baseUrl || providerConfig.baseUrl || '').trim(),
    api: channelProviderApi(channel),
    models
  });

  if (channel._ompGatewayRoute) {
    delete entry.headers;
    delete entry.apiKey;
    if (channel.authMode === 'none') {
      entry.auth = 'none';
    } else {
      delete entry.auth;
    }
  }

  const apiKey = String(channel.apiKey || providerConfig.apiKey || '').trim();
  if (apiKey) {
    entry.apiKey = apiKey;
  }

  return entry;
}

function readModelsConfig(filePath = getOmpPaths().modelsYml) {
  try {
    if (!fs.existsSync(filePath)) {
      return { providers: {} };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return { providers: {} };
    }
    const parsed = yaml.load(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { providers: {} };
    }
    if (!parsed.providers || typeof parsed.providers !== 'object' || Array.isArray(parsed.providers)) {
      parsed.providers = {};
    }
    return parsed;
  } catch (error) {
    throw new Error(`Failed to read OMP models.yml: ${error.message}`);
  }
}

function writeModelsConfig(config, filePath = getOmpPaths().modelsYml) {
  writeYamlFile(filePath, config || { providers: {} }, { atomic: true });
}

function getOmpSettingsPath(paths = getOmpPaths()) {
  if (paths.settings || paths.config) {
    return paths.settings || paths.config;
  }
  const baseDir = paths.agentDir
    || path.dirname(paths.modelsYml || paths.models || process.cwd());
  return path.join(baseDir, 'config.yml');
}

function readOmpSettingsConfig(filePath = getOmpSettingsPath()) {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return {};
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return {};
    }
    const parsed = yaml.load(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed;
  } catch (error) {
    throw new Error(`Failed to read OMP config.yml: ${error.message}`);
  }
}

function writeOmpSettingsConfig(config, filePath = getOmpSettingsPath()) {
  writeYamlFile(filePath, config || {}, { atomic: true });
}

function getModelsBackupPrefix(filePath) {
  return `${path.basename(filePath)}${MODELS_BACKUP_MARKER}`;
}

function hasExistingModelsBackup(filePath) {
  const dirPath = path.dirname(filePath);
  if (!fs.existsSync(dirPath)) return false;
  const prefix = getModelsBackupPrefix(filePath);
  return fs.readdirSync(dirPath).some(entry => entry.startsWith(prefix));
}

function formatBackupTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function createModelsBackupIfNeeded(filePath, options = {}) {
  if (options.backup === false || !fs.existsSync(filePath) || hasExistingModelsBackup(filePath)) {
    return null;
  }

  const dirPath = path.dirname(filePath);
  const prefix = getModelsBackupPrefix(filePath);
  const timestamp = formatBackupTimestamp(options.now instanceof Date ? options.now : new Date());
  let backupPath = path.join(dirPath, `${prefix}${timestamp}`);
  let counter = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = path.join(dirPath, `${prefix}${timestamp}-${counter}`);
    counter += 1;
  }
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function getManagedVisibilityStatePath(paths = getOmpPaths()) {
  if (paths.managedVisibilityState) {
    return paths.managedVisibilityState;
  }
  const baseDir = paths.agentDir
    || path.dirname(paths.settings || paths.config || paths.modelsYml || paths.models || process.cwd());
  return path.join(baseDir, MANAGED_VISIBILITY_STATE_FILE);
}

function readManagedVisibilityState(paths = getOmpPaths()) {
  const filePath = getManagedVisibilityStatePath(paths);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeManagedVisibilityState(state, paths = getOmpPaths()) {
  const filePath = getManagedVisibilityStatePath(paths);
  ensureOmpDir(path.dirname(filePath));
  writeFileAtomic(filePath, `${JSON.stringify(state, null, 2)}\n`);
  return filePath;
}

function removeManagedVisibilityState(paths = getOmpPaths()) {
  const filePath = getManagedVisibilityStatePath(paths);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}

function normalizeCommandOutput(value) {
  if (value === undefined || value === null) return '';
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

function pushUniqueWarning(warnings, value) {
  const warning = String(value || '').trim();
  if (warning && !warnings.includes(warning)) {
    warnings.push(warning);
  }
}

function collectValidationWarnings(stdout, stderr) {
  const warnings = [];
  normalizeCommandOutput(stderr)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .forEach(line => pushUniqueWarning(warnings, line));

  const rawStdout = normalizeCommandOutput(stdout).trim();
  if (rawStdout) {
    try {
      const parsed = JSON.parse(rawStdout);
      if (Array.isArray(parsed?.warnings)) {
        parsed.warnings.forEach(warning => pushUniqueWarning(warnings, warning));
      }
    } catch {
      // OMP's JSON payload is informational here; stderr carries schema warnings.
    }
  }
  return warnings;
}

function runModelsJson(command, env, options = {}) {
  const runner = options.modelsRunner || spawnSync;
  const result = runner(command, ['models', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...env
    },
    timeout: options.timeout || 5000,
    windowsHide: true
  });
  if (typeof result === 'string' || Buffer.isBuffer(result)) {
    return { status: 0, stdout: result, stderr: '' };
  }
  return result || { status: 0, stdout: '', stderr: '' };
}

function collectVisibleProviderIds(command, env, options = {}) {
  const runner = options.visibilityModelsRunner || options.modelsRunner || spawnSync;
  const result = runner(command, ['models', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...env
    },
    timeout: options.visibilityTimeout || options.timeout || 5000,
    windowsHide: true
  });
  const status = result?.status === undefined || result?.status === null ? 0 : result.status;
  if (result?.error || status !== 0) return [];
  try {
    const parsed = JSON.parse(normalizeCommandOutput(result?.stdout).trim() || '{}');
    const models = Array.isArray(parsed.models) ? parsed.models : [];
    return uniqueStrings(models.map(model => model?.provider));
  } catch {
    return [];
  }
}

function validateOmpModelsConfig(options = {}) {
  const env = options.env || process.env;
  const runtime = options.runtime
    || (typeof ompConfig.resolveOmpRuntime === 'function'
      ? ompConfig.resolveOmpRuntime(env, options.runtimeOptions || {})
      : null);

  if (!runtime || runtime.runtime !== 'omp' || !runtime.installed) {
    return {
      skipped: true,
      reason: 'omp-not-available',
      command: runtime?.command || 'omp',
      warnings: []
    };
  }

  const result = runModelsJson(runtime.command, env, options);
  if (result.error) {
    throw new Error(`Failed to validate OMP models.yml with "${runtime.command} models --json": ${result.error.message}`);
  }

  const status = result.status === undefined || result.status === null ? 0 : result.status;
  const stdout = normalizeCommandOutput(result.stdout);
  const stderr = normalizeCommandOutput(result.stderr);
  const warnings = collectValidationWarnings(stdout, stderr);
  if (status !== 0) {
    const details = stderr.trim() || stdout.trim() || `exit code ${status}`;
    throw new Error(`OMP models.yml validation failed: ${details}`);
  }

  return {
    skipped: false,
    command: runtime.command,
    warnings,
    validatedAt: new Date().toISOString()
  };
}

function recordManagedOmpSyncResult(result) {
  lastManagedOmpSyncResult = {
    success: true,
    warnings: [],
    ...result
  };
  return lastManagedOmpSyncResult;
}

function getLastManagedOmpSyncResult() {
  return lastManagedOmpSyncResult
    ? {
      ...lastManagedOmpSyncResult,
      warnings: [...(lastManagedOmpSyncResult.warnings || [])],
      validation: lastManagedOmpSyncResult.validation
        ? {
          ...lastManagedOmpSyncResult.validation,
          warnings: [...(lastManagedOmpSyncResult.validation.warnings || [])]
        }
        : lastManagedOmpSyncResult.validation
    }
    : null;
}

function removeLegacyManagedExtension(paths = getOmpPaths()) {
  const target = paths.managedProviderExtension;
  if (target && fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}

function pruneManagedProviders(providers = {}, knownProviderIds = null, options = {}) {
  const keep = knownProviderIds instanceof Set ? knownProviderIds : null;
  const owned = options.ownedProviderIds instanceof Set ? options.ownedProviderIds : new Set();
  const legacyIds = options.legacyProviderIds instanceof Set ? options.legacyProviderIds : null;
  Object.keys(providers).forEach((providerId) => {
    if (keep && keep.has(providerId)) return;
    if (!isManagedProviderId(providerId)) {
      // Unprefixed ids are only ever ours when a previous state file recorded
      // ownership for them. Otherwise they belong to the user.
      if (owned.has(providerId)) delete providers[providerId];
      return;
    }
    // Never delete every ctx-* provider blindly: require ownership, generated
    // gateway shape, or channel/legacy evidence before removing an entry.
    if (owned.has(providerId)
      || isGeneratedGatewayProviderEntry(providers[providerId])
      || (legacyIds && legacyIds.has(providerId)
        && (!options.legacyMatches || options.legacyMatches(providerId, providers[providerId])))) {
      delete providers[providerId];
    }
  });
}

function buildManagedModelsConfig(channels = [], baseConfig = readModelsConfig(), options = {}) {
  const next = {
    ...baseConfig,
    providers: {
      ...(baseConfig.providers || {})
    }
  };
  const previousState = options.previousState || null;
  const ownedProviderIds = getOwnedProviderIdsFromState(previousState);
  const direct = options.direct === true;
  const enabledChannels = (channels || []).filter(channel => (
    channel && channel.enabled !== false && String(channel.baseUrl || '').trim()
  ));
  const assignedProviderIds = options.providerIdsByChannelId instanceof Map
    ? new Set(options.providerIdsByChannelId.values())
    : new Set(enabledChannels.map(channel => getConfiguredProviderId(channel, options)));

  if (direct) {
    // Legacy direct writers stored ctx-<providerKey> entries. Only treat one as
    // ours for an enabled channel whose identity matches that exact key.
    const legacyProviderIds = new Set(enabledChannels.map(channel => (
      `${MANAGED_PROVIDER_PREFIX}${getDirectProviderBaseId(channel)}`
    )));
    const legacyMatches = (providerId, entry = {}) => enabledChannels.some((channel) => {
      if (`${MANAGED_PROVIDER_PREFIX}${getDirectProviderBaseId(channel)}` !== providerId) return false;
      const channelBaseUrl = String(channel.baseUrl || '').trim();
      const entryBaseUrl = String(entry.baseUrl || '').trim();
      const channelApiKey = String(channel.apiKey || '').trim();
      const entryApiKey = String(entry.apiKey || '').trim();
      return Boolean((channelBaseUrl && entryBaseUrl === channelBaseUrl)
        || (channelApiKey && entryApiKey === channelApiKey));
    });
    pruneManagedProviders(next.providers, assignedProviderIds, {
      ownedProviderIds,
      legacyProviderIds,
      legacyMatches
    });
  } else {
    pruneManagedProviders(next.providers, assignedProviderIds, { ownedProviderIds });
  }

  (direct ? sortChannelsStable(enabledChannels) : enabledChannels)
    .forEach((channel) => {
      const providerId = getConfiguredProviderId(channel, options);
      next.providers[providerId] = buildProviderEntry(channel, { ...options, providerId });
    });

  return next;
}

function isNativeOmpOAuthChannel(channel = {}) {
  return channel
    && channel.enabled !== false
    && channel.authMode === 'oauth'
    && !String(channel.baseUrl || '').trim();
}

function collectNativeOmpOAuthVisibility(channels = []) {
  const enabledModels = [];
  let defaultModel = null;

  (channels || []).filter(isNativeOmpOAuthChannel).forEach((channel) => {
    const rawProviderId = String(
      channel.oauthProviderId || channel.authRef?.providerId || ''
    ).trim();
    if (!rawProviderId) return;
    const providerId = normalizeProviderId(rawProviderId);

    const allowedModels = Array.isArray(channel.allowedModels) ? channel.allowedModels : [];
    const candidates = allowedModels.length > 0
      ? allowedModels
      : [
        ...(Array.isArray(channel.models) ? channel.models : []),
        channel.model
      ];
    const modelIds = [];
    candidates.forEach((value) => {
      const rawId = typeof value === 'object' && value !== null
        ? value.id || value.name
        : value;
      const selector = splitModelSelector(rawId || '');
      if (selector.modelId && !modelIds.some(id => id.toLowerCase() === selector.modelId.toLowerCase())) {
        modelIds.push(selector.modelId);
      }
    });

    modelIds.forEach((modelId) => {
      pushUnique(enabledModels, `${providerId}/${modelId}`);
    });

    if (!defaultModel) {
      const selected = splitModelSelector(channel.model || '');
      if (selected.modelId && modelIds.some(id => id.toLowerCase() === selected.modelId.toLowerCase())) {
        defaultModel = `${providerId}/${serializeModelSelector(selected.modelId, selected.thinkingLevel)}`;
      }
    }
  });

  return { enabledModels, defaultModel };
}

function getOriginalProviderId(channel = {}) {
  if (channel.originalProviderId) {
    return normalizeProviderId(channel.originalProviderId);
  }
  const providerId = normalizeProviderId(channel.providerKey || channel.provider || channel.name || channel.id);
  return isManagedProviderId(providerId)
    ? providerId.slice(MANAGED_PROVIDER_PREFIX.length)
    : providerId;
}

function getConfiguredProviderId(channel, options = {}) {
  const assignments = options.providerIdsByChannelId;
  const channelId = channel?.id;
  const assigned = assignments instanceof Map
    ? assignments.get(channelId)
    : assignments?.[channelId];
  if (assigned) return assigned;
  if (options.direct === true) {
    const assignedForOriginal = options.providerIdsByOriginalProviderId?.[getOriginalProviderId(channel)];
    return assignedForOriginal || getOriginalProviderId(channel);
  }
  return getManagedProviderId(channel);
}

function isGeneratedGatewayProviderEntry(entry = {}) {
  if (!entry || typeof entry !== 'object') return false;
  return GENERATED_GATEWAY_BASE_URL_RE.test(String(entry.baseUrl || '').trim())
    || GENERATED_GATEWAY_API_KEY_RE.test(String(entry.apiKey || '').trim());
}

function getChannelIdentityIds(channel = {}) {
  const routeIds = channel?._ompGatewayRoute?.channelIds;
  if (Array.isArray(routeIds) && routeIds.length > 0) {
    return routeIds.map(id => String(id || '').trim()).filter(Boolean);
  }
  const id = String(channel?.id || '').trim();
  return id ? [id] : [];
}

function getOwnedProviderIdsFromState(state = null) {
  const owned = new Set();
  if (!state || typeof state !== 'object') return owned;
  const version = Number(state.version) || 0;
  const ownership = state.providerOwnership && typeof state.providerOwnership === 'object'
    && !Array.isArray(state.providerOwnership)
    ? state.providerOwnership
    : {};
  Object.keys(ownership).forEach(providerId => owned.add(providerId));
  const stateProviderIds = Array.isArray(state.providerIds) ? state.providerIds : [];
  stateProviderIds.forEach((providerId) => {
    if (typeof providerId !== 'string' || !providerId) return;
    // Version 2 direct states could list native user provider ids even though
    // the writer never owned them. Only treat prefixed legacy ids as owned.
    if (version >= 3 || isManagedProviderId(providerId)) owned.add(providerId);
  });
  return owned;
}

function getDirectProviderBaseId(channel = {}) {
  return normalizeProviderId(getOriginalProviderId(channel));
}

function getDirectProviderSuffix(channel = {}) {
  const providerKey = String(channel.providerKey || channel.provider || channel.name || channel.id || '').trim();
  const providerApi = String(channel.providerApi || channel.api || channel.wireApi || 'openai-completions').trim();
  const routingGroup = String(channel.routingGroup || channel.id || '').trim();
  const groupKey = [providerKey, providerApi, routingGroup].join('\0');
  // Mirrors gateway-routing stablePublicId('provider', groupKey) so a legacy
  // managed id "ctx-<base>-<suffix>" maps to the same stable native id.
  return crypto.createHash('sha256').update(`provider\0${groupKey}`).digest('hex').slice(0, 8);
}

function sortChannelsStable(channels = []) {
  return [...channels].sort((left, right) => {
    const leftKey = `${String(left?.id || '')}\0${String(left?.routingGroup || '')}\0${getDirectProviderBaseId(left)}`;
    const rightKey = `${String(right?.id || '')}\0${String(right?.routingGroup || '')}\0${getDirectProviderBaseId(right)}`;
    if (leftKey === rightKey) return 0;
    return leftKey < rightKey ? -1 : 1;
  });
}

function resolveDirectProviderAssignments(channels = [], providers = {}, options = {}) {
  const previousState = options.previousState || null;
  const previousOwned = getOwnedProviderIdsFromState(previousState);
  const previousChannelProviderIds = previousState?.channelProviderIds
    && typeof previousState.channelProviderIds === 'object'
    && !Array.isArray(previousState.channelProviderIds)
    ? previousState.channelProviderIds
    : {};
  const disabled = new Set(uniqueStrings(options.effectiveDisabledProviders || []));
  const disabledNormalized = new Set([...disabled].map(providerId => normalizeProviderId(providerId)));
  const assignments = new Map();
  const ownership = {};
  const reserved = new Set();

  const isAvailable = (providerId) => {
    if (!providerId || reserved.has(providerId) || disabled.has(providerId)
      || disabledNormalized.has(normalizeProviderId(providerId))) return false;
    const entry = providers?.[providerId];
    if (entry === undefined) return true;
    return previousOwned.has(providerId) || isGeneratedGatewayProviderEntry(entry);
  };

  const eligible = sortChannelsStable((channels || []).filter(channel => (
    channel && channel.enabled !== false && String(channel.baseUrl || '').trim()
  )));

  eligible.forEach((channel) => {
    const previousProviderId = previousChannelProviderIds[channel.id];
    if (!previousProviderId || isManagedProviderId(previousProviderId)) return;
    if (!isAvailable(previousProviderId)) return;
    assignments.set(channel.id, previousProviderId);
    reserved.add(previousProviderId);
  });

  eligible.forEach((channel) => {
    if (assignments.has(channel.id)) return;
    const baseId = getDirectProviderBaseId(channel);
    const suffixId = `${baseId}-${getDirectProviderSuffix(channel)}`;
    const candidates = [baseId, suffixId];
    let chosen = null;
    for (const candidate of candidates) {
      if (isAvailable(candidate)) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      let counter = 2;
      while (!chosen) {
        const candidate = `${suffixId}-${counter}`;
        if (isAvailable(candidate)) chosen = candidate;
        counter += 1;
      }
    }
    assignments.set(channel.id, chosen);
    reserved.add(chosen);
  });

  eligible.forEach((channel) => {
    const providerId = assignments.get(channel.id);
    if (!providerId) return;
    ownership[providerId] = {
      channelId: channel.id,
      originalProviderId: getOriginalProviderId(channel),
      providerKey: String(channel.providerKey || channel.provider || '').trim(),
      routingGroup: String(channel.routingGroup || '').trim(),
      kind: 'direct'
    };
  });

  return { assignments, ownership };
}

function buildGatewayProviderAssignments(channels = []) {
  const assignments = new Map();
  const ownership = {};
  const gatewayRouteChannels = {};
  (channels || []).forEach((channel) => {
    if (!channel?.baseUrl) return;
    const providerId = getManagedProviderId(channel);
    if (!providerId) return;
    const identityIds = getChannelIdentityIds(channel);
    identityIds.forEach((channelId) => assignments.set(channelId, providerId));
    if (channel.id) assignments.set(channel.id, providerId);
    if (channel._ompGatewayRoute) {
      const routeChannelIds = Array.isArray(channel._ompGatewayRoute.channelIds)
        ? channel._ompGatewayRoute.channelIds
        : [];
      gatewayRouteChannels[providerId] = uniqueStrings(routeChannelIds);
    }
    ownership[providerId] = {
      channelId: getChannelIdentityIds(channel)[0] || channel.id,
      originalProviderId: getOriginalProviderId(channel),
      providerKey: String(channel.providerKey || channel.provider || '').trim(),
      routingGroup: String(channel.routingGroup || '').trim(),
      kind: 'gateway'
    };
  });
  return { assignments, ownership, gatewayRouteChannels };
}

function collectDirectAssignmentsForChannels(channels = [], options = {}, previousState = null) {
  const providers = options.providers && typeof options.providers === 'object' ? options.providers : {};
  return resolveDirectProviderAssignments(channels, providers, {
    ...options,
    previousState
  });
}

function collectManagedVisibility(channels = [], modelsConfig = { providers: {} }, options = {}) {
  const managedEnabledModels = [];
  const managedDisabledProviders = [];
  const warnings = [];
  const providers = modelsConfig.providers || {};
  let managedDefaultModel = null;
  const nativeOAuthVisibility = collectNativeOmpOAuthVisibility([
    ...(Array.isArray(channels) ? channels : []),
    ...(Array.isArray(options.nativeOAuthChannels) ? options.nativeOAuthChannels : [])
  ]);

  (channels || [])
    .filter(channel => channel && channel.enabled !== false && channel.baseUrl)
    .forEach((channel) => {
      const managedProviderId = getConfiguredProviderId(channel, options);
      const providerEntry = providers[managedProviderId] || {};
      const models = Array.isArray(providerEntry.models) ? providerEntry.models : [];
      models.forEach((model) => {
        const modelId = String(model?.id || model?.name || '').trim();
        if (modelId) {
          pushUnique(managedEnabledModels, `${managedProviderId}/${modelId}`);
        }
      });

      const defaultSelection = splitModelSelector(channel.model || '');
      if (!managedDefaultModel && defaultSelection.modelId) {
        const hasDefaultModel = models.some((model) => {
          const modelId = String(model?.id || model?.name || '').trim();
          return modelId.toLowerCase() === defaultSelection.modelId.toLowerCase();
        });
        if (hasDefaultModel) {
          managedDefaultModel = `${managedProviderId}/${serializeModelSelector(
            defaultSelection.modelId,
            defaultSelection.thinkingLevel
          )}`;
        }
      }

      const originalProviderId = getOriginalProviderId(channel);
      if (options.direct !== true && originalProviderId && !isManagedProviderId(originalProviderId)) {
        pushUnique(managedDisabledProviders, originalProviderId);
      }
      if (models.length === 0) {
        warnings.push(`OMP channel "${channel.name || channel.id || managedProviderId}" has no configured models; OMP model scope will resolve to no usable managed models.`);
      }
    });

  if (options.discoverDisabledProviders === true) {
    const env = options.env || process.env;
    const runtime = options.runtime
      || (typeof ompConfig.resolveOmpRuntime === 'function'
        ? ompConfig.resolveOmpRuntime(env, options.runtimeOptions || {})
        : null);
    if (runtime && runtime.runtime === 'omp' && runtime.installed) {
      collectVisibleProviderIds(runtime.command, env, options)
        .filter(providerId => providerId && !isManagedProviderId(providerId))
        .forEach(providerId => pushUnique(managedDisabledProviders, providerId));
    }
  }

  const visibleModels = uniqueStrings([
    ...managedEnabledModels,
    ...nativeOAuthVisibility.enabledModels
  ]);

  return {
    managedEnabledModels: visibleModels,
    managedEnabledModelsForSettings: visibleModels.length > 0
      ? visibleModels
      : [options.direct === true ? NO_MANAGED_MODELS_SELECTOR.slice(MANAGED_PROVIDER_PREFIX.length) : NO_MANAGED_MODELS_SELECTOR],
    managedDisabledProviders,
    managedDefaultModel: managedDefaultModel
      || nativeOAuthVisibility.defaultModel
      || visibleModels[0]
      || null,
    warnings
  };
}

function captureOriginalVisibility(settings = {}) {
  const modelRoles = settings.modelRoles && typeof settings.modelRoles === 'object' && !Array.isArray(settings.modelRoles)
    ? settings.modelRoles
    : {};
  const fallbackChains = settings.retry && typeof settings.retry === 'object' && !Array.isArray(settings.retry)
    ? settings.retry.fallbackChains
    : undefined;
  return {
    enabledModels: getOwnProperty(settings, 'enabledModels') ? uniqueStrings(settings.enabledModels) : null,
    disabledProviders: getOwnProperty(settings, 'disabledProviders') ? uniqueStrings(settings.disabledProviders) : null,
    modelRolesHadDefault: getOwnProperty(modelRoles, 'default'),
    modelRolesDefault: getOwnProperty(modelRoles, 'default') ? String(modelRoles.default || '') : null,
    modelRolesHadValue: getOwnProperty(settings, 'modelRoles'),
    modelRoles: getOwnProperty(settings, 'modelRoles') ? cloneJson(modelRoles) : null,
    retryFallbackChainsHadValue: fallbackChains !== undefined,
    retryFallbackChains: fallbackChains !== undefined ? cloneJson(fallbackChains) : null
  };
}

function collectUserDisabledProviders(settings = {}, previousState = null) {
  const currentDisabled = uniqueStrings(settings.disabledProviders);
  if (!previousState?.active || !previousState.original) {
    return currentDisabled;
  }
  const originalDisabled = Array.isArray(previousState.original.disabledProviders)
    ? previousState.original.disabledProviders
    : [];
  const previousManagedDisabled = uniqueStrings(previousState.managedDisabledProviders);
  const userAddedDuringManagedMode = currentDisabled
    .filter(providerId => !previousManagedDisabled.includes(providerId) && !originalDisabled.includes(providerId));
  return uniqueStrings([...originalDisabled, ...userAddedDuringManagedMode]);
}

function buildProviderMappings(channels = [], options = {}, previousState = null) {
  const originalToManaged = {};
  const managedToOriginal = {};
  const currentProviderIdByChannelId = {};
  const currentProviderIdByOriginal = {};
  const previousOwnedIds = getOwnedProviderIdsFromState(previousState);
  const originalProviders = options.originalProviders
    && typeof options.originalProviders === 'object'
    && !Array.isArray(options.originalProviders)
    ? options.originalProviders
    : null;
  const isUnownedNativeProvider = (providerId) => Boolean(
    originalProviders
    && Object.prototype.hasOwnProperty.call(originalProviders, providerId)
    && !previousOwnedIds.has(providerId)
    && !isGeneratedGatewayProviderEntry(originalProviders[providerId])
  );

  sortChannelsStable(channels).forEach((channel) => {
    const original = getOriginalProviderId(channel);
    const configured = getConfiguredProviderId(channel, options);
    if (!original || !configured) return;
    getChannelIdentityIds(channel).forEach((channelId) => {
      currentProviderIdByChannelId[channelId] = configured;
    });
    if (isUnownedNativeProvider(original) && original !== configured) {
      // A manual provider already owns this native id; leave selectors that
      // reference it alone instead of pointing them at a tool-owned id.
    } else if (options.direct === true) {
      // In direct mode a native id that belongs to the user must not be
      // rewritten to a tool-owned collision suffix.
      if (configured === original && !originalToManaged[original]) {
        originalToManaged[original] = configured;
      }
    } else if (!originalToManaged[original]) {
      originalToManaged[original] = configured;
    }
    const legacyManagedId = getManagedProviderId(channel);
    if (!originalToManaged[legacyManagedId]) originalToManaged[legacyManagedId] = configured;
    if (!currentProviderIdByOriginal[original]) currentProviderIdByOriginal[original] = configured;
    managedToOriginal[configured] = original;
  });

  const resolveChannelProviderId = (channelId) => (
    currentProviderIdByChannelId[channelId] || null
  );

  // Direct ids from the previous state follow the same channel to its new id.
  const previousChannelProviderIds = previousState?.channelProviderIds
    && typeof previousState.channelProviderIds === 'object'
    && !Array.isArray(previousState.channelProviderIds)
    ? previousState.channelProviderIds
    : {};
  Object.entries(previousChannelProviderIds).forEach(([channelId, previousProviderId]) => {
    const nextProviderId = resolveChannelProviderId(channelId);
    // Persisted channel identity outranks a bare provider-key alias shared by several routes.
    if (nextProviderId && previousProviderId && previousProviderId !== nextProviderId
      && !isUnownedNativeProvider(previousProviderId)) {
      originalToManaged[previousProviderId] = nextProviderId;
    }
  });

  // A gateway route covers every channel in its routing group. Point its
  // selectors at one deterministic member of that group after handoff.
  const gatewayRouteChannels = previousState?.gatewayRouteChannels
    && typeof previousState.gatewayRouteChannels === 'object'
    && !Array.isArray(previousState.gatewayRouteChannels)
    ? previousState.gatewayRouteChannels
    : {};
  Object.entries(gatewayRouteChannels).forEach(([managedProviderId, channelIds]) => {
    const sorted = uniqueStrings(channelIds).sort();
    const target = sorted.map(resolveChannelProviderId).find(Boolean);
    if (target && !originalToManaged[managedProviderId]) {
      originalToManaged[managedProviderId] = target;
    }
  });

  Object.entries(previousState?.providerOwnership || {}).forEach(([previousProviderId, ownership]) => {
    const target = resolveChannelProviderId(ownership?.channelId);
    if (target && !originalToManaged[previousProviderId]) {
      originalToManaged[previousProviderId] = target;
    }
  });

  // Legacy states only persisted managed -> original mappings.
  const providerIdByDirectSuffix = {};
  sortChannelsStable(channels).forEach((channel) => {
    const suffix = getDirectProviderSuffix(channel);
    if (suffix && !providerIdByDirectSuffix[suffix]) {
      providerIdByDirectSuffix[suffix] = getConfiguredProviderId(channel, options);
    }
  });
  for (const [previous, original] of Object.entries(previousState?.providerMappings?.managedToOriginal || {})) {
    let target = null;
    const hashed = /^ctx-.+-([a-f0-9]{8})$/i.exec(String(previous || ''));
    if (hashed && providerIdByDirectSuffix[hashed[1]]) {
      target = providerIdByDirectSuffix[hashed[1]];
    }
    if (!target) target = currentProviderIdByOriginal[original];
    if (target && !originalToManaged[previous]) {
      originalToManaged[previous] = target;
    }
  }
  return { originalToManaged, managedToOriginal };
}

function rewriteModelSelector(value, providerMap = {}) {
  if (typeof value !== 'string') return value;
  const index = value.indexOf('/');
  if (index <= 0) return value;
  const providerId = value.slice(0, index);
  const replacement = providerMap[providerId];
  return replacement ? `${replacement}${value.slice(index)}` : value;
}

function rewriteSelectorTree(value, providerMap = {}) {
  if (typeof value === 'string') return rewriteModelSelector(value, providerMap);
  if (Array.isArray(value)) return value.map(item => rewriteSelectorTree(item, providerMap));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [rewriteModelSelector(key, providerMap), rewriteSelectorTree(item, providerMap)])
    );
  }
  return value;
}

function removeManagedSelectorTree(value, managedProviderIds = null) {
  if (typeof value === 'string') {
    const providerId = String(value).split('/')[0];
    if (managedProviderIds instanceof Set) {
      return managedProviderIds.has(providerId) ? undefined : value;
    }
    return isManagedProviderId(providerId) ? undefined : value;
  }
  if (Array.isArray(value)) {
    return value
      .map(item => removeManagedSelectorTree(item, managedProviderIds))
      .filter(item => item !== undefined);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, item]) => [key, removeManagedSelectorTree(item, managedProviderIds)])
        .filter(([, item]) => item !== undefined)
    );
  }
  return value;
}

function splitManagedModelRef(ref) {
  const raw = String(ref || '').trim();
  const slash = raw.indexOf('/');
  if (slash <= 0) return null;
  const providerId = raw.slice(0, slash).trim();
  const { modelId } = splitModelSelector(raw.slice(slash + 1));
  if (!providerId || !modelId) return null;
  return { providerId, modelId };
}

function isVisibleManagedModel(ref, visibility = {}) {
  const selected = splitManagedModelRef(ref);
  if (!selected) return false;
  const expected = `${selected.providerId}/${selected.modelId}`.toLowerCase();
  return (visibility.managedEnabledModels || []).some((item) => {
    const candidate = splitManagedModelRef(item);
    return Boolean(candidate)
      && `${candidate.providerId}/${candidate.modelId}`.toLowerCase() === expected;
  });
}

function applyManagedModelRoles(settings, visibility, mappings, _previousState = null, options = {}) {
  const currentRoles = settings.modelRoles && typeof settings.modelRoles === 'object' && !Array.isArray(settings.modelRoles)
    ? settings.modelRoles
    : {};
  const roles = rewriteSelectorTree(cloneJson(currentRoles), mappings.originalToManaged);
  if (visibility.managedDefaultModel && (
    options.forceManagedDefault === true
    || !roles.default
    || !isVisibleManagedModel(roles.default, visibility)
  )) {
    roles.default = visibility.managedDefaultModel;
  }
  return roles;
}

function applyManagedFallbackChains(settings, mappings) {
  const source = settings.retry?.fallbackChains;
  if (source === undefined) return undefined;
  return rewriteSelectorTree(cloneJson(source), mappings.originalToManaged);
}

function syncManagedOmpVisibility(channels = [], modelsConfig = { providers: {} }, options = {}) {
  const paths = getOmpPaths();
  const settingsPath = getOmpSettingsPath(paths);
  const statePath = getManagedVisibilityStatePath(paths);
  const settings = readOmpSettingsConfig(settingsPath);
  const previousState = readManagedVisibilityState(paths);
  const visibility = collectManagedVisibility(channels, modelsConfig, options);
  const mappings = buildProviderMappings(channels, options, previousState);
  const original = previousState?.active && previousState.original
    ? previousState.original
    : captureOriginalVisibility(settings);
  const before = JSON.stringify(settings);
  const settingsBackupPath = createModelsBackupIfNeeded(settingsPath, options);
  settings.enabledModels = visibility.managedEnabledModelsForSettings;
  settings.disabledProviders = uniqueStrings([
    ...collectUserDisabledProviders(settings, previousState),
    ...visibility.managedDisabledProviders
  ]);
  settings.modelRoles = applyManagedModelRoles(settings, visibility, mappings, previousState, options);
  const fallbackChains = applyManagedFallbackChains(settings, mappings);
  if (fallbackChains !== undefined) {
    settings.retry = settings.retry && typeof settings.retry === 'object' && !Array.isArray(settings.retry)
      ? { ...settings.retry, fallbackChains }
      : { fallbackChains };
  }

  const after = JSON.stringify(settings);
  if (before !== after) {
    writeOmpSettingsConfig(settings, settingsPath);
  }

  const channelProviderIds = {};
  const providerOwnership = {};
  const gatewayRouteChannels = {};
  channels.filter(channel => channel?.baseUrl).forEach((channel) => {
    const providerId = getConfiguredProviderId(channel, options);
    if (!providerId) return;
    getChannelIdentityIds(channel).forEach((channelId) => {
      channelProviderIds[channelId] = providerId;
    });
    providerOwnership[providerId] = {
      channelId: getChannelIdentityIds(channel)[0] || channel.id || null,
      originalProviderId: getOriginalProviderId(channel),
      providerKey: String(channel.providerKey || channel.provider || '').trim(),
      routingGroup: String(channel.routingGroup || '').trim(),
      kind: options.direct === true ? 'direct' : 'gateway'
    };
    const routeChannelIds = channel?._ompGatewayRoute?.channelIds;
    if (Array.isArray(routeChannelIds) && routeChannelIds.length > 0) {
      gatewayRouteChannels[providerId] = uniqueStrings(routeChannelIds);
    }
  });

  const state = {
    version: VISIBILITY_STATE_VERSION,
    active: true,
    providerIds: uniqueStrings(Object.keys(providerOwnership)),
    channelProviderIds,
    providerOwnership,
    gatewayRouteChannels,
    originalProviderIds: uniqueStrings(
      Array.isArray(options.originalProviderIds)
        ? options.originalProviderIds
        : previousState?.originalProviderIds || []
    ),
    settingsPath,
    managedEnabledModels: visibility.managedEnabledModels,
    managedEnabledModelsForSettings: visibility.managedEnabledModelsForSettings,
    managedDisabledProviders: visibility.managedDisabledProviders,
    managedDefaultModel: visibility.managedDefaultModel,
    providerMappings: mappings,
    original,
    applied: {
      modelRoles: cloneJson(settings.modelRoles),
      retryFallbackChains: cloneJson(settings.retry?.fallbackChains)
    },
    updatedAt: new Date().toISOString()
  };
  writeManagedVisibilityState(state, paths);

  return {
    settingsPath,
    statePath,
    settingsBackupPath,
    changed: before !== after,
    managedEnabledModels: visibility.managedEnabledModels,
    managedEnabledModelsForSettings: visibility.managedEnabledModelsForSettings,
    managedDisabledProviders: visibility.managedDisabledProviders,
    managedDefaultModel: visibility.managedDefaultModel,
    warnings: visibility.warnings
  };
}

function restoreOriginalList(settings, key, originalValue) {
  if (Array.isArray(originalValue)) {
    settings[key] = uniqueStrings(originalValue);
    return;
  }
  delete settings[key];
}

function removeManagedOmpVisibility(options = {}) {
  const paths = getOmpPaths();
  const settingsPath = getOmpSettingsPath(paths);
  const state = readManagedVisibilityState(paths);
  const settings = readOmpSettingsConfig(settingsPath);
  const before = JSON.stringify(settings);
  const warnings = [];
  let settingsBackupPath = null;

  if (state?.active) {
    settingsBackupPath = createModelsBackupIfNeeded(settingsPath, options);
    const managedEnabled = uniqueStrings(state.managedEnabledModelsForSettings || state.managedEnabledModels);
    const currentEnabled = uniqueStrings(settings.enabledModels);
    if (sameStringSet(currentEnabled, managedEnabled)) {
      restoreOriginalList(settings, 'enabledModels', state.original?.enabledModels);
    } else if (managedEnabled.length > 0) {
      const nextEnabled = currentEnabled.filter(model => !managedEnabled.includes(model));
      if (nextEnabled.length > 0) {
        settings.enabledModels = nextEnabled;
      } else {
        restoreOriginalList(settings, 'enabledModels', state.original?.enabledModels);
      }
      warnings.push('OMP enabledModels was changed while coding-tool-x managed visibility was active; preserved non-managed entries during cleanup.');
    }

    const managedDisabled = uniqueStrings(state.managedDisabledProviders);
    const originalDisabled = Array.isArray(state.original?.disabledProviders)
      ? state.original.disabledProviders
      : [];
    const currentDisabled = uniqueStrings(settings.disabledProviders);
    const expectedDisabled = uniqueStrings([...originalDisabled, ...managedDisabled]);
    if (sameStringSet(currentDisabled, expectedDisabled)) {
      restoreOriginalList(settings, 'disabledProviders', state.original?.disabledProviders);
    } else if (managedDisabled.length > 0) {
      const nextDisabled = currentDisabled.filter(providerId => !managedDisabled.includes(providerId));
      if (nextDisabled.length > 0) {
        settings.disabledProviders = nextDisabled;
      } else {
        restoreOriginalList(settings, 'disabledProviders', state.original?.disabledProviders);
      }
      warnings.push('OMP disabledProviders was changed while coding-tool-x managed visibility was active; removed only managed provider entries.');
    }

    if (state.version >= 2 && state.original) {
      const currentRoles = settings.modelRoles && typeof settings.modelRoles === 'object' && !Array.isArray(settings.modelRoles)
        ? settings.modelRoles
        : undefined;
      if (JSON.stringify(currentRoles) === JSON.stringify(state.applied?.modelRoles)) {
        if (state.original.modelRolesHadValue) {
          settings.modelRoles = cloneJson(state.original.modelRoles);
        } else {
          delete settings.modelRoles;
        }
      } else if (currentRoles) {
        settings.modelRoles = rewriteSelectorTree(currentRoles, state.providerMappings?.managedToOriginal || {});
        warnings.push('OMP modelRoles was changed while coding-tool-x managed visibility was active; restored managed provider references only.');
      }

      const currentFallback = settings.retry?.fallbackChains;
      if (JSON.stringify(currentFallback) === JSON.stringify(state.applied?.retryFallbackChains)) {
        if (state.original.retryFallbackChainsHadValue) {
          settings.retry = settings.retry && typeof settings.retry === 'object' && !Array.isArray(settings.retry)
            ? { ...settings.retry, fallbackChains: cloneJson(state.original.retryFallbackChains) }
            : { fallbackChains: cloneJson(state.original.retryFallbackChains) };
        } else if (settings.retry && typeof settings.retry === 'object' && !Array.isArray(settings.retry)) {
          delete settings.retry.fallbackChains;
          if (Object.keys(settings.retry).length === 0) delete settings.retry;
        }
      } else if (currentFallback !== undefined) {
        settings.retry.fallbackChains = rewriteSelectorTree(
          currentFallback,
          state.providerMappings?.managedToOriginal || {}
        );
        warnings.push('OMP retry.fallbackChains was changed while coding-tool-x managed visibility was active; restored managed provider references only.');
      }
    } else if (settings.modelRoles && typeof settings.modelRoles === 'object' && !Array.isArray(settings.modelRoles)) {
      const roles = { ...settings.modelRoles };
      if (roles.default === state.managedDefaultModel) {
        if (state.original?.modelRolesHadDefault) {
          roles.default = state.original.modelRolesDefault;
        } else {
          delete roles.default;
        }
        settings.modelRoles = roles;
      }
      if (Object.keys(settings.modelRoles).length === 0) {
        delete settings.modelRoles;
      }
    }
  } else {
    const legacyProviders = readModelsConfig(paths.modelsYml).providers || {};
    const legacyManagedProviderIds = new Set(
      Object.keys(legacyProviders).filter(providerId => (
        isManagedProviderId(providerId) && isGeneratedGatewayProviderEntry(legacyProviders[providerId])
      ))
    );
    const isLegacyManagedProvider = providerId => legacyManagedProviderIds.has(providerId);
    const managedEnabled = uniqueStrings(settings.enabledModels)
      .filter(model => isLegacyManagedProvider(String(model).split('/')[0]));
    if (managedEnabled.length > 0) {
      settingsBackupPath = createModelsBackupIfNeeded(settingsPath, options);
      settings.enabledModels = uniqueStrings(settings.enabledModels)
        .filter(model => !managedEnabled.includes(model));
      if (settings.enabledModels.length === 0) {
        delete settings.enabledModels;
      }
      warnings.push('Removed stale coding-tool-x managed OMP enabledModels entries without a visibility state file.');
    }

    if (settings.modelRoles && typeof settings.modelRoles === 'object' && !Array.isArray(settings.modelRoles)) {
      const roles = Object.fromEntries(
        Object.entries(settings.modelRoles).filter(([, model]) => {
          const providerId = String(model || '').split('/')[0];
          return !isLegacyManagedProvider(providerId);
        })
      );
      if (Object.keys(roles).length !== Object.keys(settings.modelRoles).length) {
        settingsBackupPath = settingsBackupPath || createModelsBackupIfNeeded(settingsPath, options);
        if (Object.keys(roles).length > 0) {
          settings.modelRoles = roles;
        } else {
          delete settings.modelRoles;
        }
        warnings.push('Removed stale coding-tool-x managed OMP modelRoles entries without a visibility state file.');
      }
    }

    const currentFallback = settings.retry?.fallbackChains;
    if (currentFallback !== undefined) {
      const fallbackChains = removeManagedSelectorTree(currentFallback, legacyManagedProviderIds);
      if (JSON.stringify(fallbackChains) !== JSON.stringify(currentFallback)) {
        settingsBackupPath = settingsBackupPath || createModelsBackupIfNeeded(settingsPath, options);
        if (fallbackChains && typeof fallbackChains === 'object' && Object.keys(fallbackChains).length > 0) {
          settings.retry.fallbackChains = fallbackChains;
        } else {
          delete settings.retry.fallbackChains;
          if (Object.keys(settings.retry).length === 0) delete settings.retry;
        }
        warnings.push('Removed stale coding-tool-x managed OMP retry.fallbackChains entries without a visibility state file.');
      }
    }
  }

  const after = JSON.stringify(settings);
  if (before !== after) {
    writeOmpSettingsConfig(settings, settingsPath);
  }
  const stateRemoved = removeManagedVisibilityState(paths);

  return {
    settingsPath,
    statePath: getManagedVisibilityStatePath(paths),
    settingsBackupPath,
    changed: before !== after || stateRemoved,
    stateRemoved,
    warnings
  };
}

function writeManagedOmpProviders(channels = [], options = {}) {
  const paths = getOmpPaths();
  const settingsPath = getOmpSettingsPath(paths);
  const statePath = getManagedVisibilityStatePath(paths);
  const snapshots = captureFileSnapshots([paths.modelsYml, settingsPath, statePath]);
  const buildWarnings = [];
  const orderedChannels = options.activeChannelId
    ? [
      ...channels.filter(channel => channel?.id === options.activeChannelId),
      ...channels.filter(channel => channel?.id !== options.activeChannelId)
    ]
    : channels;
  const prepared = options.gateway
    ? prepareManagedOmpChannels(orderedChannels, options.gateway)
    : { managedChannels: orderedChannels, unsupportedChannels: [] };
  const effectiveChannels = prepared.managedChannels;
  prepared.unsupportedChannels.forEach((channel) => {
    buildWarnings.push(`OMP channel "${channel.name || channel.id}" was not managed: ${channel.reason}.`);
  });
  try {
    const baseConfig = readModelsConfig(paths.modelsYml);
    const previousState = readManagedVisibilityState(paths);
    const settingsSnapshot = readOmpSettingsConfig(settingsPath);
    const originalProviderIds = previousState && Array.isArray(previousState.originalProviderIds)
      ? previousState.originalProviderIds
      : Object.keys(baseConfig.providers || {});
    const effectiveDisabledProviders = collectUserDisabledProviders(settingsSnapshot, previousState);
    const directAssignments = options.direct === true
      ? collectDirectAssignmentsForChannels(effectiveChannels, {
        providers: baseConfig.providers || {},
        effectiveDisabledProviders
      }, previousState)
      : null;
    const providerIdsByChannelId = directAssignments
      ? directAssignments.assignments
      : buildGatewayProviderAssignments(effectiveChannels).assignments;
    const planOptions = {
      ...options,
      previousState,
      originalProviderIds,
      originalProviders: baseConfig.providers || {},
      providerIdsByChannelId
    };
    const config = buildManagedModelsConfig(effectiveChannels, baseConfig, {
      ...planOptions,
      warnings: buildWarnings
    });
    const backupPath = createModelsBackupIfNeeded(paths.modelsYml, options);
    writeModelsConfig(config, paths.modelsYml);
    const visibility = syncManagedOmpVisibility(effectiveChannels, config, {
      ...planOptions,
      nativeOAuthChannels: channels.filter(isNativeOmpOAuthChannel)
    });
    const validation = options.validateWithCli === true
      ? validateOmpModelsConfig(options)
      : { skipped: true, reason: 'cli-validation-disabled', warnings: [] };
    const warnings = [
      ...buildWarnings,
      ...(visibility.warnings || []),
      ...(validation.warnings || [])
    ];
    recordManagedOmpSyncResult({
      path: paths.modelsYml,
      modelsPath: paths.modelsYml,
      settingsPath: visibility.settingsPath,
      statePath: visibility.statePath,
      backupPath,
      modelsBackupPath: backupPath,
      settingsBackupPath: visibility.settingsBackupPath,
      changed: true,
      visibilityChanged: visibility.changed,
      managedEnabledModels: visibility.managedEnabledModels,
      managedEnabledModelsForSettings: visibility.managedEnabledModelsForSettings,
      managedDisabledProviders: visibility.managedDisabledProviders,
      managedDefaultModel: visibility.managedDefaultModel,
      validation,
      warnings
    });
    removeLegacyManagedExtension(paths);
    return paths.modelsYml;
  } catch (error) {
    restoreFileSnapshots(snapshots);
    throw error;
  }
}

function removeManagedOmpProviders(options = {}) {
  const paths = getOmpPaths();
  const settingsPath = getOmpSettingsPath(paths);
  const statePath = getManagedVisibilityStatePath(paths);
  const snapshots = captureFileSnapshots([paths.modelsYml, settingsPath, statePath]);
  try {
    const config = readModelsConfig(paths.modelsYml);
    const state = readManagedVisibilityState(paths);
    const originalProviderIds = new Set(
      Array.isArray(state?.originalProviderIds) ? state.originalProviderIds : []
    );
    const removableProviderIds = new Set(
      [...getOwnedProviderIdsFromState(state)].filter(providerId => !originalProviderIds.has(providerId))
    );
    const visibility = removeManagedOmpVisibility(options);
    const before = Object.keys(config.providers || {}).length;
    pruneManagedProviders(config.providers, null, { ownedProviderIds: removableProviderIds });
    const after = Object.keys(config.providers || {}).length;
    let backupPath = null;
    let validation = {
      skipped: true,
      reason: before === after ? 'no-managed-providers' : 'not-run',
      warnings: []
    };
    if (before !== after) {
      backupPath = createModelsBackupIfNeeded(paths.modelsYml, options);
      writeModelsConfig(config, paths.modelsYml);
      validation = options.validateWithCli === true
        ? validateOmpModelsConfig(options)
        : { skipped: true, reason: 'cli-validation-disabled', warnings: [] };
    }
    recordManagedOmpSyncResult({
      path: paths.modelsYml,
      modelsPath: paths.modelsYml,
      settingsPath: visibility.settingsPath,
      statePath: visibility.statePath,
      backupPath,
      modelsBackupPath: backupPath,
      settingsBackupPath: visibility.settingsBackupPath,
      changed: before !== after,
      visibilityChanged: visibility.changed,
      stateRemoved: visibility.stateRemoved,
      validation,
      warnings: [
        ...(visibility.warnings || []),
        ...(validation.warnings || [])
      ]
    });
    removeLegacyManagedExtension(paths);
  } catch (error) {
    restoreFileSnapshots(snapshots);
    throw error;
  }
}

function getChannelConfiguredProviderId(channel = {}, providers = null) {
  const state = readManagedVisibilityState();
  const mapped = state?.channelProviderIds?.[channel?.id];
  if (mapped) return mapped;
  const ownership = state?.providerOwnership && typeof state.providerOwnership === 'object'
    ? state.providerOwnership
    : {};
  const ownedId = Object.keys(ownership).find(providerId => (
    ownership[providerId]?.channelId === channel?.id
  ));
  if (ownedId) return ownedId;
  const managed = getManagedProviderId(channel);
  if (providers && typeof providers === 'object' && !Array.isArray(providers)) {
    if (Object.prototype.hasOwnProperty.call(providers, managed)) return managed;
    const original = getOriginalProviderId(channel);
    if (Object.prototype.hasOwnProperty.call(providers, original)) return original;
  }
  return managed;
}

function isManagedOmpProvidersActive() {
  const paths = getOmpPaths();
  if (!fs.existsSync(paths.modelsYml)) {
    return false;
  }
  const config = readModelsConfig(paths.modelsYml);
  return Object.keys(config.providers || {}).some(isManagedProviderId)
    || (readManagedVisibilityState(paths)?.providerIds || []).some(providerId => config.providers?.[providerId]);
}

function buildManagedExtensionSource(channels = []) {
  return yaml.dump(buildManagedModelsConfig(channels, { providers: {} }), {
    lineWidth: 120,
    noRefs: true,
    sortKeys: false
  });
}

module.exports = {
  MANAGED_PROVIDER_PREFIX,
  buildManagedExtensionSource,
  buildManagedModelsConfig,
  buildProviderEntry,
  getChannelConfiguredProviderId,
  getOmpCatalogModels,
  getManagedProviderId,
  getLastManagedOmpSyncResult,
  isManagedProviderId,
  isProviderEntryGeneratedGateway: isGeneratedGatewayProviderEntry,
  readManagedVisibilityState,
  isManagedOmpProvidersActive,
  isManagedProviderExtensionActive: isManagedOmpProvidersActive,
  isManagedProviderId,
  normalizeProviderId,
  normalizeProviderApi,
  normalizeModels,
  readOmpSettingsConfig,
  readModelsConfig,
  removeManagedOmpProviders,
  removeManagedProviderExtension: removeManagedOmpProviders,
  validateOmpModelsConfig,
  writeManagedOmpProviders,
  writeManagedProviderExtension: writeManagedOmpProviders,
  writeModelsConfig
};
