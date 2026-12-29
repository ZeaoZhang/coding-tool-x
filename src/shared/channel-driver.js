'use strict';

const { ok, unsupported, invalid, failed } = require('./driver-result');

const SECRET_KEYS = new Set(['key', 'token', 'secret', 'password', 'accessToken', 'refreshToken', 'idToken', 'credential', 'raw']);
const COMMON_KEYS = new Set([
  'id', 'name', 'baseUrl', 'enabled', 'weight', 'maxConcurrency',
  'routingGroup', 'providerKey', 'providerApi', 'model', 'wireApi',
  'gatewaySourceType', 'websiteUrl', 'createdAt', 'updatedAt',
  'authMode', 'authRef', 'authSource', 'authStatus', 'oauthProviderId', 'apiKey',
  'transport', 'providerConfig',
  // Channel model settings are part of the persisted public DTO. Keeping them
  // in `extra` makes the editor lose redirect rules when it loads and saves a
  // channel through the descriptor API.
  'presetId', 'modelConfig', 'modelRedirects', 'speedTestModel', 'allowedModels',
  'models', 'modelMetadataMode', 'modelBindings'
]);

const MODEL_TYPE_ALIASES = Object.freeze({
  claude: 'claude',
  anthropic: 'claude',
  codex: 'codex',
  openai: 'codex',
  openai_compatible: 'openai_compatible',
  'openai-compatible': 'openai_compatible',
  openai_compatible_api: 'openai_compatible',
  gemini: 'gemini',
  google: 'gemini'
});

function resolveModelListType(channel = {}, configuredType = '') {
  const explicitType = String(configuredType || channel?.gatewaySourceType || '').trim().toLowerCase();
  return MODEL_TYPE_ALIASES[explicitType] || 'openai_compatible';
}

function isSecretKey(key) {
  return SECRET_KEYS.has(key) || /token|secret|password|credential/i.test(key);
}

// Model token limits and wire-format flags are public metadata. Only allow
// their exact names and value types through the credential filter.
function isModelTokenField(key, value) {
  if (key === 'maxTokens' || key === 'max_tokens') return Number.isSafeInteger(value) && value > 0;
  if (key === 'omitMaxOutputTokens' || key === 'alwaysSendMaxTokens') return typeof value === 'boolean';
  return key === 'maxTokensField' && (value === 'max_tokens' || value === 'max_completion_tokens');
}

function sanitizeValue(value, modelConfig = false) {
  if (Array.isArray(value)) return value.map(item => sanitizeValue(item, modelConfig));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, child]) => !isSecretKey(key) || (modelConfig && isModelTokenField(key, child)))
    .map(([key, child]) => [key, sanitizeValue(child, modelConfig)]));
}

function sanitizeChannel(channel) {
  if (!channel || typeof channel !== 'object' || Array.isArray(channel)) return channel;
  const common = {};
  const extra = {};
  for (const [key, value] of Object.entries(channel)) {
    if (isSecretKey(key)) continue;
    if (COMMON_KEYS.has(key)) common[key] = sanitizeValue(value, key === 'models' || key === 'providerConfig');
    else extra[key] = sanitizeValue(value);
  }
  if (Object.keys(extra).length) common.extra = extra;
  if (common.authRef) {
    const ref = common.authRef;
    common.authRef = Object.fromEntries(['credentialId', 'providerId', 'accountId', 'identityKey', 'accountEmail']
      .map(key => [key, String(ref[key] || '')]));
  }
  return common;
}

function sanitizeChannels(value) {
  const channels = Array.isArray(value) ? value : value?.channels;
  return { channels: Array.isArray(channels) ? channels.map(sanitizeChannel) : [] };
}

function isInvalidError(error) {
  return /invalid|required|not found|must be|unknown channel/i.test(String(error?.message || error));
}

function createChannelDriver({
  platform,
  servicePath,
  localServicePath,
  createArgs,
  listMethod = 'getChannels',
  syncMethod,
  requireImpl,
  capability = 'channels',
  cliMetadata = {},
  formatCliChannelDetails,
  dashboardChannelShape = 'object',
  modelListType,
  schedulerStateProvider,
  ...context
} = {}) {
  let service;
  const loadService = () => {
    if (!service) {
      service = requireImpl ? requireImpl(servicePath) : require(localServicePath);
      if (typeof service?.configure === 'function') {
        service.configure({ ...context, platform, capability });
      }
    }
    return service;
  };

  const call = (operation, method, args = [], transform = value => value) => {
    const target = loadService();
    if (!target || typeof target[method] !== 'function') {
      return unsupported(platform, capability, operation);
    }
    const wrap = value => {
      if (value && typeof value === 'object' && typeof value.status === 'string') return value;
      return ok(platform, capability, operation, transform(value));
    };
    try {
      const value = target[method](...args);
      if (value && typeof value.then === 'function') {
        return value.then(wrap)
          .catch(error => isInvalidError(error)
            ? invalid(platform, capability, operation, error)
            : failed(platform, capability, operation, error));
      }
      return wrap(value);
    } catch (error) {
      return isInvalidError(error)
        ? invalid(platform, capability, operation, error)
        : failed(platform, capability, operation, error);
    }
  };
  const driver = { platform, capability };
  driver.getCliMetadata = () => ({
    supportsCliCreate: false,
    supportsCliToggle: false,
    ...(context.manifest?.channelCli || {}),
    ...cliMetadata
  });
  driver.formatCliChannelDetails = typeof formatCliChannelDetails === 'function'
    ? channel => formatCliChannelDetails(channel)
    : () => [];
  driver.normalizeDashboardChannels = value => {
    if (value && typeof value === 'object' && typeof value.status === 'string') return value;
    const channels = Array.isArray(value) ? value : value?.channels;
    if (dashboardChannelShape === 'array') {
      return Array.isArray(channels) ? channels : [];
    }
    if (Array.isArray(channels)) return { channels };
    return value == null ? { channels: [] } : value;
  };
  Object.defineProperty(driver, '_service', { value: loadService, enumerable: false });
  const findChannelById = async channelId => {
    const target = loadService();
    if (!target || typeof target[listMethod] !== 'function') {
      throw new Error(`Channel list operation is unavailable for ${platform}`);
    }
    const value = await target[listMethod]();
    const channels = Array.isArray(value) ? value : value?.channels;
    return Array.isArray(channels)
      ? channels.find(channel => String(channel?.id || '') === String(channelId))
      : undefined;
  };
  driver.listModels = async (channel, options = {}) => {
    try {
      const { fetchModelsFromProvider } = require('../server/services/model-detector');
      const channelType = resolveModelListType(channel, modelListType);
      const data = await fetchModelsFromProvider(channel, channelType, options);
      return ok(platform, capability, 'listModels', data);
    } catch (error) {
      return failed(platform, capability, 'listModels', error);
    }
  };
  driver.models = async (channelId, options = {}) => {
    const operation = 'models';
    if (!channelId) return invalid(platform, capability, operation, new Error('Channel id is required'));
    try {
      const channel = await findChannelById(channelId);
      if (!channel) return invalid(platform, capability, operation, new Error(`Channel not found: ${channelId}`));
      const { fetchModelsFromProvider } = require('../server/services/model-detector');
      const channelType = resolveModelListType(channel, modelListType);
      const data = await fetchModelsFromProvider(channel, channelType, options);
      return ok(platform, capability, operation, data);
    } catch (error) {
      return failed(platform, capability, operation, error);
    }
  };
  driver.probeModels = async (input = {}) => {
    const operation = 'probeModels';
    const channel = input && typeof input === 'object' ? input : {};
    try {
      const { probeModelAvailability, getModelPriority } = require('../server/services/model-detector');
      const channelType = resolveModelListType(channel, modelListType);
      const probe = await probeModelAvailability(channel, channelType, {
        forceRefresh: channel.forceRefresh === true || channel.force === true,
        preferredModels: Array.isArray(channel.preferredModels) ? channel.preferredModels : [],
        stopOnFirstAvailable: channel.stopOnFirstAvailable === true,
        toolType: channel.toolType || platform
      });
      const models = Array.isArray(probe?.availableModels) ? probe.availableModels : [];
      return ok(platform, capability, operation, {
        ...probe,
        models,
        modelType: channelType,
        fallbackModels: getModelPriority(channelType, { toolType: channel.toolType || platform })
      });
    } catch (error) {
      return failed(platform, capability, operation, error);
    }
  };
  driver.speedTest = async (request = {}) => {
    const operation = 'speedTest';
    const channelId = request?.params?.channelId || request?.channelId;
    const body = request?.body && typeof request.body === 'object' ? request.body : request;
    if (!channelId) return invalid(platform, capability, operation, new Error('Channel id is required'));
    try {
      const channel = await findChannelById(channelId);
      if (!channel) return invalid(platform, capability, operation, new Error(`Channel not found: ${channelId}`));
      const { testChannelSpeed } = require('../server/services/speed-test');
      const channelType = resolveModelListType(channel, modelListType);
      const data = await testChannelSpeed(channel, body?.timeout, channelType, { authSourceType: platform });
      return ok(platform, capability, operation, data);
    } catch (error) {
      return failed(platform, capability, operation, error);
    }
  };
  driver.list = (...args) => call('list', listMethod, args, sanitizeChannels);
  driver.getEnabled = (...args) => call('getEnabled', 'getEnabledChannels', args, channels => sanitizeChannels(channels).channels);
  driver.create = (input, ...rest) => {
    if (input == null && rest.length === 0) return invalid(platform, capability, 'create', new Error('Channel input is required'));
    const args = createArgs ? createArgs(input, rest) : [input, ...rest];
    return call('create', 'createChannel', args, sanitizeChannel);
  };
  driver.update = (id, patch) => {
    if (!id || !patch || typeof patch !== 'object') return invalid(platform, capability, 'update', new Error('Channel id and patch are required'));
    return call('update', 'updateChannel', [id, patch], sanitizeChannel);
  };
  driver.remove = id => {
    if (!id) return invalid(platform, capability, 'remove', new Error('Channel id is required'));
    return call('remove', 'deleteChannel', [id]);
  };
  driver.syncCurrent = (...args) => syncMethod
    ? call('syncCurrent', syncMethod, args)
    : unsupported(platform, capability, 'syncCurrent');
  driver.applyNativeConfig = id => id
    ? call('applyNativeConfig', 'applyChannelToSettings', [id], sanitizeChannel)
    : invalid(platform, capability, 'applyNativeConfig', new Error('Channel id is required'));
  driver.getEffectiveApiKey = channel => call('getEffectiveApiKey', 'getEffectiveApiKey', [channel]);
  driver.disableAll = (...args) => call('disableAll', 'disableAllChannels', args);
  driver.markRecentlyUsed = id => id
    ? call('markRecentlyUsed', 'markChannelAsRecentlyUsed', [id], sanitizeChannel)
    : invalid(platform, capability, 'markRecentlyUsed', new Error('Channel id is required'));
  driver.saveOrder = order => call('saveOrder', 'saveChannelOrder', [order]);
  driver.poolStatus = () => {
    try {
      const readSchedulerState = schedulerStateProvider
        || require('../server/services/channel-scheduler').getSchedulerState;
      return ok(platform, capability, 'poolStatus', {
        scheduler: readSchedulerState(platform)
      });
    } catch (error) {
      return failed(platform, capability, 'poolStatus', error);
    }
  };

  return driver;
}

module.exports = { createChannelDriver, sanitizeChannel, sanitizeChannels };
