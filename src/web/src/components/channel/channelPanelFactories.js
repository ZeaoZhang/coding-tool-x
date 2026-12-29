import {
  getChannels as fetchClaudeChannels,
  createChannel as createClaudeChannel,
  updateChannel as updateClaudeChannel,
  deleteChannel as deleteClaudeChannel,
  applyChannelToSettings,
  syncCurrentClaudeChannel,
  resetChannelHealth,
  testClaudeChannelSpeed,
  testCodexChannelSpeed,
  testGeminiChannelSpeed,
  fetchChannelModels,
  fetchChannelCatalogMetadata
} from '../../api/channels'
import { opencodePresets, opencodePresetCategories, getOpenCodePresetById } from '../../config/opencodePresets'
import {
  getCodexChannels,
  createCodexChannel,
  updateCodexChannel,
  deleteCodexChannel,
  applyCodexChannelToSettings,
  syncCurrentCodexChannel,
  resetCodexChannelHealth,
  fetchCodexChannelModels
} from '../../api/channels'
import {
  getGeminiChannels,
  createGeminiChannel,
  updateGeminiChannel,
  deleteGeminiChannel,
  syncCurrentGeminiChannel,
  resetGeminiChannelHealth,
  fetchGeminiChannelModels
} from '../../api/channels'
import {
  getOpenCodeChannels,
  createOpenCodeChannel,
  updateOpenCodeChannel,
  deleteOpenCodeChannel,
  syncCurrentOpenCodeChannel,
  resetOpenCodeChannelHealth,
  fetchOpenCodeChannelModels,
  probeOpenCodeChannelModels,
  testOpenCodeChannelSpeed
} from '../../api/channels'
import {
  getOmpChannels,
  createOmpChannel,
  updateOmpChannel,
  deleteOmpChannel,
  syncCurrentOmpChannel,
  resetOmpChannelHealth,
  fetchOmpChannelModels,
  probeOmpChannelModels,
  fetchOmpCatalogMetadata,
  testOmpChannelSpeed
} from '../../api/channels'
import {
  getDshChannels,
  createDshChannel,
  updateDshChannel,
  deleteDshChannel,
  applyDshChannelToSettings,
  syncCurrentDshChannel,
  fetchDshChannelModels,
  fetchDshModelsFromConfig,
  testDshChannelSpeed
} from '../../api/channels'
import { useDefaultModels } from '../../composables/useDefaultModels.js'
import { resolveErrorMessage } from '../../utils/error-message'

const { getAllModelsByToolType, loadDefaultModels } = useDefaultModels()

const URL_REQUIRE_HTTP = /^https?:\/\//i
const PROVIDER_KEY_PATTERN = /^[a-z0-9_-]+$/i
const MANUAL_BALANCE_CREDENTIAL_PLATFORMS = new Set(['anyrouter', 'newcli'])
const CHANNEL_EXTENSION_FIELDS = [
  'model',
  'allowedModels',
  'speedTestModel',
  'presetId',
  'modelConfig',
  'models',
  'modelMetadataMode',
  'modelBindings',
  'modelRedirects',
  'targetApi',
  'apiFormat',
  'proxyUrl'
]
const MODEL_INPUT_TYPES = ['text', 'image']
const REASONING_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const OMP_EFFORT_LEVELS = [...REASONING_EFFORT_LEVELS.filter(level => level !== 'off'), 'persistent']
const MODEL_METADATA_HINT = '留空的字段写入时回退 Models.dev 离线快照；普通保存不会启动网络或模型命令。'

function normalizeChannel(channel) {
  const extra = channel?.extra
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return channel
  const normalized = { ...channel }
  CHANNEL_EXTENSION_FIELDS.forEach(key => {
    if ((normalized[key] === undefined || normalized[key] === null) && extra[key] !== undefined) {
      normalized[key] = extra[key]
    }
  })
  return normalized
}

function normalizeChannelList(data) {
  const channels = Array.isArray(data) ? data : (data?.channels || [])
  return Array.isArray(channels) ? channels.map(normalizeChannel) : []
}

function normalizeOmpChannelList(data) {
  return normalizeChannelList(data)
}

function normalizeConcurrency(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return null
  return Math.round(num)
}

function normalizeWeight(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 1) return 1
  return Math.min(100, Math.round(num))
}

function validateRequired(label, value) {
  if (value === null || value === undefined || value === '') {
    return `${label}不能为空`
  }
}

function validateHttpUrl(label, value, { required } = {}) {
  if (!value) {
    return required ? `${label}不能为空` : ''
  }
  if (!URL_REQUIRE_HTTP.test(value)) {
    return `${label}必须以 http:// 或 https:// 开头`
  }
  try {
    new URL(value)
  } catch (err) {
    return `${label}不是合法的链接`
  }
  return ''
}

function validateProviderKey(value) {
  const normalized = String(value || '').trim()
  if (!normalized) {
    return 'Provider Key 不能为空'
  }
  if (!PROVIDER_KEY_PATTERN.test(normalized)) {
    return '只能包含字母、数字、下划线和中划线，例如 openai-official'
  }
  if (normalized.toLowerCase() === 'openai') {
    return 'Provider Key 不能使用保留值 openai，请改成 openai-official 之类的自定义标识'
  }
  return ''
}

function formatJson(value, fallback) {
  try {
    return JSON.stringify(value ?? fallback, null, 2)
  } catch {
    return JSON.stringify(fallback, null, 2)
  }
}

function parseJsonField(value, label, fallback) {
  const raw = String(value || '').trim()
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${error.message}`)
  }
}

function parseModelDefinitions(value) {
  const parsed = parseJsonField(value, '模型定义', [])
  if (!Array.isArray(parsed)) throw new Error('模型定义必须是 JSON 数组')
  return parsed
}

function readModelLimitFields(model = {}) {
  const limit = model.limit && typeof model.limit === 'object' ? model.limit : {}
  return {
    contextWindow: model.contextWindow ?? model.context_window ?? limit.context,
    maxTokens: model.maxTokens ?? model.max_tokens ?? limit.output
  }
}

// Older channel forms saved entire Models.dev records. Convert their aliases
// before merging so an edited limit or effort list still wins on refresh.
function ompEditorModel(value) {
  if (typeof value === 'string') return { id: value }
  const { provider, sourceId, toolTypes, limit, pricing, reasoningLevels, ...model } = value || {}
  if (limit) {
    const { contextWindow, maxTokens } = readModelLimitFields(value)
    if (contextWindow !== undefined) model.contextWindow = contextWindow
    if (maxTokens !== undefined) model.maxTokens = maxTokens
  }
  if (pricing && !model.cost) {
    model.cost = {
      input: pricing.input ?? 0,
      output: pricing.output ?? 0,
      cacheRead: pricing.cacheRead ?? pricing.cache_read ?? 0,
      cacheWrite: pricing.cacheWrite ?? pricing.cache_write ?? pricing.cacheCreation ?? 0
    }
  }
  if (!model.thinking && Array.isArray(reasoningLevels)) {
    const levels = reasoningLevels.map(level => String(level).trim().toLowerCase())
    const efforts = OMP_EFFORT_LEVELS.filter(level => levels.includes(level))
    if (efforts.length) {
      model.reasoning ??= true
      model.thinking = { mode: 'effort', efforts }
    }
  }
  if (model.reasoning === false) delete model.thinking
  return model
}

function validateModelDefinitionsJson(value) {
  try {
    const parsed = parseModelDefinitions(value)
    const seen = new Set()
    for (const model of parsed) {
      if (!model || typeof model !== 'object' || Array.isArray(model)) return '每个模型定义必须是对象'
      const id = String(model.id || '').trim()
      if (!id) return '每个模型定义都必须包含 id'
      const key = id.toLowerCase()
      if (seen.has(key)) return `模型 ID 重复：${id}`
      seen.add(key)
      const limits = readModelLimitFields(model)
      for (const [field, value] of Object.entries(limits)) {
        if (value === undefined) continue
        const num = Number(value)
        if (!Number.isInteger(num) || num <= 0) return `${id}: ${field} 必须是正整数`
      }
      if (model.reasoning !== undefined && typeof model.reasoning !== 'boolean') {
        return `${id}: reasoning 必须是布尔值`
      }
      if (model.input !== undefined) {
        if (!Array.isArray(model.input) || model.input.some(item => !MODEL_INPUT_TYPES.includes(item))) {
          return `${id}: input 仅支持 ${MODEL_INPUT_TYPES.join(' / ')}`
        }
      }
      if (model.reasoningEfforts !== undefined && model.reasoningEfforts !== false) {
        if (!model.reasoningEfforts || typeof model.reasoningEfforts !== 'object' || Array.isArray(model.reasoningEfforts)) {
          return `${id}: reasoningEfforts 必须是对象或 false`
        }
        const efforts = Object.entries(model.reasoningEfforts)
        const unknownLevel = efforts.find(([level]) => !REASONING_EFFORT_LEVELS.includes(level))
        if (unknownLevel) return `${id}: reasoningEfforts 不支持档位 ${unknownLevel[0]}`
        const invalidWire = efforts.find(([level, wire]) => (
          level === 'off'
            ? wire !== null && (typeof wire !== 'string')
            : typeof wire !== 'string' || !wire.trim()
        ))
        if (invalidWire) return `${id}: reasoningEfforts.${invalidWire[0]} 必须是字符串`
        if (!efforts.some(([level]) => level !== 'off')) {
          return `${id}: reasoningEfforts 至少需要一个 Off 以外的档位`
        }
      }
    }
  } catch (error) {
    return error.message
  }
  return ''
}

function validateOpenCodeModelDefinitionsJson(value) {
  const error = validateModelDefinitionsJson(value)
  if (error) return error
  try {
    const parsed = parseModelDefinitions(value)
    const partial = parsed.find(model => {
      const limits = readModelLimitFields(model)
      return (limits.contextWindow === undefined) !== (limits.maxTokens === undefined)
    })
    if (partial) {
      return `${partial.id}: OpenCode 的 limit 需要同时配置 contextWindow 与 maxTokens`
    }
  } catch (parseError) {
    return parseError.message
  }
  return ''
}

function validateOmpModelDefinitionsJson(value) {
  const error = validateModelDefinitionsJson(value)
  if (error) return error
  const invalid = parseModelDefinitions(value).find(model => model.thinking?.defaultLevel === 'persistent')
  return invalid ? `${invalid.id} 的 defaultLevel 不能为 persistent，请在模型角色中选择持久模式` : ''
}

function mergeModelDefinitions(definitions = [], modelIds = []) {
  const byId = new Map()
  for (const definition of definitions) {
    const id = String(definition?.id || '').trim()
    if (!id) continue
    byId.set(id.toLowerCase(), { ...definition, id })
  }
  const merged = []
  const seen = new Set()
  for (const value of modelIds) {
    const id = typeof value === 'string'
      ? value.trim()
      : String(value?.id || value?.name || '').trim()
    if (!id) continue
    const key = id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(byId.get(key) || id)
  }
  for (const [key, definition] of byId) {
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(definition)
  }
  return merged
}

function buildModelMetadataSection({ description, placeholder, validate = validateModelDefinitionsJson } = {}) {
  return {
    title: '模型 Metadata',
    ...(description ? { description } : {}),
    collapsible: true,
    fields: [
      {
        key: 'modelDefinitionsJson',
        label: '模型定义',
        type: 'model-definitions',
        fullWidth: true,
        placeholder,
        validate
      }
    ]
  }
}

function buildCatalogMetadataRequest(form, { models = [] } = {}) {
  const selectedModels = (Array.isArray(models) ? models : [])
    .map(item => (item && typeof item === 'object' ? item.id || item.name || item.value : item))
    .map(item => String(item || '').trim())
    .filter(Boolean)
  return {
    providerKey: form.providerKey || '',
    model: form.model || '',
    speedTestModel: form.speedTestModel || '',
    models: parseModelDefinitions(form.modelDefinitionsJson),
    allowedModels: selectedModels,
    availableModels: selectedModels.length > 0
      ? []
      : (Array.isArray(form.availableModels) ? form.availableModels : [])
        .map(item => (item && typeof item === 'object' ? item.value || item.id || item.name : item))
        .filter(Boolean)
  }
}

async function fetchCatalogMetadataForChannel(platform, form, { models = [] } = {}) {
  const result = await fetchChannelCatalogMetadata(
    platform,
    buildCatalogMetadataRequest(form, { models })
  )
  const byId = new Map()
  for (const model of result?.models || []) {
    const id = String(model?.id || model?.name || '').trim()
    if (!id) continue
    byId.set(id.toLowerCase(), { ...model, id })
  }
  for (const value of parseModelDefinitions(form.modelDefinitionsJson)) {
    const id = String(typeof value === 'string' ? value : (value?.id || value?.name || '')).trim()
    if (!id) continue
    const definition = typeof value === 'string' ? { id } : { ...value, id }
    const key = id.toLowerCase()
    byId.set(key, { ...(byId.get(key) || {}), ...definition })
  }
  form.modelDefinitionsJson = formatJson([...byId.values()], [])
  const warningCount = Array.isArray(result?.warnings) ? result.warnings.length : 0
  const sourceName = result?.source?.name === 'models.dev'
    ? 'Models.dev'
    : (result?.source?.name || 'Models.dev')
  form.modelMetadataStatus = `已读取 ${result?.models?.length || 0} 个模型（${sourceName} 离线快照）${warningCount ? `，${warningCount} 条兼容提示` : ''}`
}

function parseProviderConfig(value) {
  const parsed = parseJsonField(value, 'Provider 高级配置', {})
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Provider 高级配置必须是 JSON 对象')
  }
  return parsed
}

function buildAuthPayload(form) {
  const shouldKeepManualBalanceCredential = form._showChannelBalance !== true || shouldShowManualBalanceCredential(form)
  const authMode = ['api_key', 'oauth', 'none'].includes(form.authMode) ? form.authMode : 'api_key'
  const authRef = authMode === 'oauth'
    ? Object.fromEntries(['credentialId', 'providerId', 'accountId', 'identityKey', 'accountEmail']
      .map(key => [key, String(form.authRef?.[key] || '').trim()]))
    : undefined
  return {
    apiKey: authMode === 'oauth' || authMode === 'none' ? '' : (form.apiKey || ''),
    authMode,
    ...(authRef ? { authRef, authSource: 'synced-local', authStatus: form.authStatus || 'available' } : {}),
    oauthProviderId: authMode === 'oauth' ? (form.oauthProviderId || form.providerKey || '') : '',
    balanceToken: shouldKeepManualBalanceCredential ? (form.balanceToken || '') : '',
    balanceUserId: shouldKeepManualBalanceCredential ? (form.balanceUserId || null) : null
  }
}

function buildOmpAuthPayload(form) {
  const payload = buildAuthPayload(form)
  if (payload.authMode !== 'oauth') return payload
  if (!isOmpOAuthGatewayForm(form)) return { ...payload, transport: '' }
  return {
    ...payload,
    apiKey: String(form.apiKey || '').trim(),
    transport: 'pi-native'
  }
}

function buildAuthRequestFields(authPayload) {
  return {
    authMode: authPayload.authMode,
    ...(authPayload.authRef
      ? {
          authRef: authPayload.authRef,
          authSource: authPayload.authSource,
          authStatus: authPayload.authStatus
        }
      : {}),
    ...(authPayload.oauthProviderId ? { oauthProviderId: authPayload.oauthProviderId } : {}),
    ...(Object.prototype.hasOwnProperty.call(authPayload, 'transport')
      ? { transport: authPayload.transport }
      : {})
  }
}

function isOAuthForm(form = {}) {
  return form.authMode === 'oauth'
}

function usesNativeOAuthChannel(channel = {}) {
  return channel.authMode === 'oauth' && channel.transport !== 'pi-native'
}

function showApiCredentialField(form) {
  return !isOAuthForm(form)
}

function buildAuthModeField() {
  return {
    key: 'authMode',
    label: '认证方式',
    type: 'select',
    disabledOnEdit: true,
    options: [
      { label: 'API Key', value: 'api_key' },
      { label: '本地 OAuth', value: 'oauth' }
    ]
  }
}

function getOmpGatewaySourceType(api) {
  if (api === 'openai-codex-responses') return 'codex'
  if (api === 'anthropic-messages') return 'claude'
  if (['google-generative-ai', 'google-gemini-cli', 'google-vertex'].includes(api)) return 'gemini'
  return 'openai_compatible'
}

function resolveOmpProviderApi(channel) {
  const api = channel.providerApi || channel.api || channel.providerConfig?.api || channel.wireApi
  const generic = !api || ['openai', 'chat', 'chat.completions', 'openai-completions'].includes(api)
  if (channel.gatewaySourceType === 'codex' && (generic || ['responses', 'openai-responses'].includes(api))) {
    return 'openai-codex-responses'
  }
  if (generic && channel.gatewaySourceType === 'claude') return 'anthropic-messages'
  if (generic && channel.gatewaySourceType === 'gemini') return 'google-generative-ai'
  if (api === 'responses') return 'openai-responses'
  return generic ? 'openai-completions' : api
}

function buildOAuthAuthField() {
  return {
    key: 'authMode',
    label: '本地登录',
    type: 'channel-auth',
    showWhen: isOAuthForm
  }
}

function isOmpOAuthGatewayForm(form = {}) {
  return isOAuthForm(form) && form.oauthGatewayMode === true
}


function showOmpAuthField(form = {}) {
  return !isOAuthForm(form) || isOmpOAuthGatewayForm(form)
}

function showOmpNonAuthField(form = {}) {
  return !isOAuthForm(form)
}

function detectBalancePlatform(form = {}) {
  const text = [
    form.presetId,
    form.providerKey,
    form.name,
    form.websiteUrl,
    form.baseUrl
  ].map(value => String(value || '').trim().toLowerCase()).join(' ')
  if (text.includes('anyrouter')) return 'anyrouter'
  if (text.includes('code.newcli.com') || text.includes('newcli') || text.includes('new-cli')) return 'newcli'
  return null
}

function shouldShowManualBalanceCredential(form = {}) {
  if (form._showChannelBalance !== true) return false
  return MANUAL_BALANCE_CREDENTIAL_PLATFORMS.has(detectBalancePlatform(form))
}

function buildBalanceCredentialField(label = '余额凭据') {
  return {
    key: 'balanceToken',
    label,
    type: 'password',
    showWhen: (form) => showApiCredentialField(form) && shouldShowManualBalanceCredential(form),
    placeholder: '选填：余额接口需要的会话 Token / Cookie（NewCLI 可填完整 Cookie）'
  }
}

function buildBalanceUserIdField() {
  return {
    key: 'balanceUserId',
    label: '余额用户 ID',
    type: 'number',
    min: 1,
    clearable: true,
    showWhen: (form) => showApiCredentialField(form) && shouldShowManualBalanceCredential(form),
    placeholder: '选填：New API / AnyRouter 需要 New-Api-User 时填写'
  }
}

function formatAllowedModels(channel = {}) {
  const models = Array.isArray(channel.allowedModels)
    ? channel.allowedModels.map(model => String(model || '').trim()).filter(Boolean)
    : []
  if (models.length === 0) return '(默认/测速模型)'
  if (models.length <= 3) return models.join(', ')
  return `${models.slice(0, 3).join(', ')} +${models.length - 3}`
}

function formatOpenCodeGatewaySourceType(value) {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'claude') return 'Claude Code'
  if (normalized === 'gemini') return 'Gemini'
  return 'Codex'
}
function applyPresetAuth(form, preset) {
  if (preset?.authMode === 'oauth') {
    return {
      ...form,
      authMode: 'oauth',
      baseUrl: '',
      apiKey: '',
      websiteUrl: '',
      oauthProviderId: preset.oauthProviderId || form.providerKey || ''
    }
  }

  return {
    ...form,
    authMode: 'api_key',
    authRef: undefined,
    authSource: undefined,
    authStatus: undefined,
    oauthProviderId: ''
  }
}

function buildModelOptions(models = []) {
  return models.map((model) => ({ label: model, value: model }))
}

function mergeModelOptions(...optionGroups) {
  const seen = new Set()
  const merged = []
  for (const options of optionGroups) {
    for (const option of options || []) {
      const value = String(option?.value || '').trim()
      if (!value) continue
      const key = value.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      merged.push({
        label: option?.label || value,
        value
      })
    }
  }
  return merged
}

function getToolModelOptions(toolType) {
  return buildModelOptions(getAllModelsByToolType(toolType))
}

function getOfflineModelOptions(toolType, form = {}) {
  if (toolType === 'omp') {
    return getToolModelOptions('omp');
  }

  if (toolType === 'opencode') {
    const nativeToolType = ['claude', 'codex', 'gemini'].includes(form.gatewaySourceType)
      ? form.gatewaySourceType
      : '';
    return mergeModelOptions(
      getToolModelOptions('opencode'),
      nativeToolType ? getToolModelOptions(nativeToolType) : []
    );
  }

  return getToolModelOptions(toolType);
}

function resolveClaudeModelToolType(apiFormat) {
  return ['openai-responses', 'openai-completions'].includes(apiFormat)
    ? 'codex'
    : 'claude'
}

function formatGeminiApiFormat(value) {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'vertex_ai_v1') return 'Vertex AI v1'
  return 'Gemini API'
}

const baseSections = {
  schedule: [
    {
      key: 'maxConcurrency',
      label: '最大并发',
      type: 'number',
      placeholder: '留空表示不限',
      clearable: true,
      validate: (value) => {
        if (value === null || value === undefined || value === '') return ''
        const num = Number(value)
        if (!Number.isFinite(num) || num <= 0) return '并发需为大于 0 的数字'
        if (num > 100) return '并发最多 100'
        return ''
      }
    },
    {
      key: 'weight',
      label: '调度权重',
      type: 'number',
      placeholder: '默认 1',
      min: 1,
      max: 100,
      validate: (value) => {
        const num = Number(value)
        if (!Number.isFinite(num) || num < 1) return '调度权重至少为 1'
        return ''
      }
    },
    {
      key: 'enabled',
      label: '渠道状态',
      type: 'switch',
      checkedText: '启用',
      uncheckedText: '停用'
    }
  ]
}

const channelPanelFactories = {
  dsh: () => ({
    type: 'dsh',
    displayName: 'DSH',
    storageKeys: {
      localCollapse: 'dshChannelCollapse',
      collapseConfigKey: 'dsh',
      orderConfigKey: 'dsh'
    },
    emptyDescription: '暂无 DSH 渠道',
    showEmptyAction: true,
    emptyActionText: '添加 DSH 渠道',
    modelMetadataHint: MODEL_METADATA_HINT,
    addTitle: '添加 DSH 渠道',
    editTitle: '编辑 DSH 渠道',
    modalWidth: 600,
    formLabelWidth: 95,
    showApplyButton: true,
    applyConfirmContent: '将把该渠道设为默认模型，其他已启用渠道保持可用，是否继续？',
    formSections: [
      {
        title: '基本信息',
        fields: [
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '显示名称' },
          {
            key: 'providerKey',
            label: 'Provider Key',
            type: 'text',
            required: true,
            disabledOnEdit: true,
            placeholder: '英文标识，如 deepseek-official',
            validate: validateProviderKey
          },
          {
            key: 'providerApi',
            label: 'API 格式',
            type: 'select',
            options: [
              { label: 'OpenAI Chat Completions', value: 'openai-completions' },
              { label: 'OpenAI Responses', value: 'openai-responses' },
              { label: 'Anthropic Messages', value: 'anthropic-messages' }
            ]
          },
          {
            key: 'baseUrl',
            label: 'Base URL',
            type: 'text',
            required: true,
            placeholder: 'https://api.example.com/v1',
            validate: value => validateHttpUrl('Base URL', value, { required: true })
          },
          {
            key: 'apiKey',
            label: 'API Key',
            type: 'password',
            required: true,
            placeholder: 'sk-...'
          },
          {
            key: 'model',
            label: '默认模型',
            type: 'select',
            required: true,
            placeholder: '输入或选择默认模型'
          },
          {
            key: 'models',
            label: '可用模型',
            type: 'model-multi-select',
            required: true,
            placeholder: '输入模型名称后回车，可多选'
          },
          {
            key: 'speedTestModel',
            label: '测速模型',
            type: 'select',
            placeholder: '留空则使用默认模型',
            options: getToolModelOptions('dsh'),
            clearable: true
          }
        ]
      },
      buildModelMetadataSection({
        description: '可覆盖上下文窗口、推理等级与输入类型（text / image）；保存时写入 DSH settings.yaml 的 llm-pi-ai provider models。',
        placeholder: '[\n  {\n    "id": "deepseek/deepseek-v4-pro",\n    "contextWindow": 1048576,\n    "maxTokens": 393216,\n    "reasoning": true,\n    "input": ["text"],\n    "reasoningEfforts": { "low": "low", "high": "high" }\n  }\n]'
      }),
      {
        title: '模型重定向',
        description: '将代理收到的模型名重定向到该渠道的实际模型。',
        collapsible: true,
        fields: [{ key: 'modelRedirects', type: 'model-redirect', fullWidth: true }]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      }
    ],
    getInitialForm: () => ({
      name: 'DSH 渠道',
      providerKey: '',
      providerApi: 'openai-completions',
      baseUrl: '',
      apiKey: '',
      model: '',
      models: [],
      modelDefinitionsJson: '[]',
      speedTestModel: '',
      modelRedirects: [],
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelMetadataFetching: false,
      modelMetadataStatus: ''
    }),
    mapChannelToForm: channel => ({
      name: channel.name || '',
      providerKey: channel.providerKey || '',
      providerApi: channel.providerApi || 'openai-completions',
      baseUrl: channel.baseUrl || '',
      apiKey: channel.apiKey || '',
      model: channel.model || channel.models?.[0]?.id || '',
      models: Array.isArray(channel.models)
        ? channel.models.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean)
        : [],
      modelDefinitionsJson: formatJson(Array.isArray(channel.models) ? channel.models : [], []),
      speedTestModel: channel.speedTestModel || '',
      modelRedirects: channel.modelRedirects || [],
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelMetadataFetching: false,
      modelMetadataStatus: ''
    }),
    fetchModelsForChannel: async (channelId, form, { forceRefresh = false } = {}) => {
      await loadDefaultModels()
      const defaultOptions = getToolModelOptions('dsh')
      const result = channelId
        ? await fetchDshChannelModels(channelId, { forceRefresh })
        : form.baseUrl
          ? await fetchDshModelsFromConfig(form, { forceRefresh })
          : null
      const models = Array.isArray(result?.models)
        ? result.models.map(model => typeof model === 'string' ? model : model?.id).filter(Boolean)
        : []
      form.availableModels = mergeModelOptions(buildModelOptions(models), defaultOptions)
      if (result?.fallbackUsed || result?.disabledByConfig) {
        form.modelsFetchError = result.error || '无法自动获取模型列表'
        form.modelsFetchErrorHint = result.errorHint || '已使用本地默认模型列表，也可以手动填写模型名称'
      }
    },
    fetchModelMetadataForChannel: form => fetchCatalogMetadataForChannel('dsh', form, {
      models: form.models
    }),
    testFn: testDshChannelSpeed,
    api: {
      fetch: async () => normalizeChannelList(await getDshChannels()),
      syncCurrent: syncCurrentDshChannel,
      create: form => createDshChannel({
        name: form.name,
        providerKey: form.providerKey,
        providerApi: form.providerApi,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
        model: form.model,
        models: mergeModelDefinitions(parseModelDefinitions(form.modelDefinitionsJson), form.models),
        speedTestModel: form.speedTestModel || null,
        modelRedirects: form.modelRedirects || [],
        maxConcurrency: normalizeConcurrency(form.maxConcurrency),
        weight: normalizeWeight(form.weight),
        enabled: form.enabled
      }),
      update: (channel, form) => updateDshChannel(channel.id, {
        name: form.name,
        providerApi: form.providerApi,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
        model: form.model,
        models: mergeModelDefinitions(parseModelDefinitions(form.modelDefinitionsJson), form.models),
        speedTestModel: form.speedTestModel || null,
        modelRedirects: form.modelRedirects || [],
        maxConcurrency: normalizeConcurrency(form.maxConcurrency),
        weight: normalizeWeight(form.weight),
        enabled: form.enabled
      }),
      toggle: (channel, enabled) => updateDshChannel(channel.id, { enabled }),
      remove: deleteDshChannel,
      applyToSettings: channel => applyDshChannelToSettings(channel.id)
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'checking') tags.push({ text: '检测中', type: 'warning' })
      if (channel.proxy) tags.push({ text: '代理中', type: 'info' })
      return tags
    },
    buildInfoRows: (channel, helpers) => [
      { label: 'Provider', value: channel.providerKey || '(未设置)', mono: true },
      { label: 'API 格式', value: channel.providerApi || 'openai-completions', mono: true },
      { label: 'Model', value: channel.model || '(未设置)', mono: true },
      { label: 'URL', value: channel.baseUrl, mono: true },
      { label: 'Key', value: helpers.maskApiKey(channel.apiKey), mono: true }
    ]
  }),
  claude: () => ({
    type: 'claude',
    displayName: 'Claude',
    storageKeys: {
      localCollapse: 'claudeChannelCollapse',
      collapseConfigKey: 'claude',
      orderConfigKey: 'claude'
    },
    emptyDescription: '暂无渠道',
    showEmptyAction: false,
    emptyActionText: '',
    modalWidth: 520,
    formLabelWidth: 95,
    showApplyButton: true,
    formSections: [
      {
        title: '基本信息',
        fields: [
          buildOAuthAuthField(),
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '输入渠道名称' },
          buildAuthModeField(),
          {
            key: 'apiFormat',
            label: 'API 格式',
            type: 'select',
            showWhen: showApiCredentialField,
            options: [
              { label: 'Anthropic Messages', value: 'anthropic-messages' },
              { label: 'OpenAI Responses', value: 'openai-responses' },
              { label: 'OpenAI Chat Completions', value: 'openai-completions' }
            ]
          },
          {
            key: 'baseUrl',
            showWhen: showApiCredentialField,
            label: '接口地址',
            type: 'text',
            required: true,
            placeholder: 'https://api.example.com',
            validate: (value) => validateHttpUrl('接口地址', value, { required: true })
          },
          {
            key: 'apiKey',
            showWhen: showApiCredentialField,
            label: '接口密钥',
            type: 'password',
            required: true,
            placeholder: 'sk-...'
          },
          buildBalanceCredentialField(),
          buildBalanceUserIdField(),
          {
            key: 'websiteUrl',
            showWhen: showApiCredentialField,
            label: '官网链接',
            type: 'text',
            placeholder: 'https://（选填）',
            validate: (value) => validateHttpUrl('官网链接', value, { required: false })
          },
          {
            key: 'speedTestModel',
            showWhen: showApiCredentialField,
            label: '测速模型',
            type: 'select',
            placeholder: '选择用于测速的模型（留空则自动检测）',
            description: '指定用于速度测试的模型，留空则使用自动检测',
            options: getToolModelOptions('claude'),
            clearable: true
          }
        ]
      },
      {
        title: '模型重定向',
        description: '仅在代理开启时生效，将请求的模型重定向到指定模型',
        collapsible: true,
        showWhen: showApiCredentialField,
        fields: [
          {
            key: 'modelRedirects',
            type: 'model-redirect',
            fullWidth: true
          }
        ]
      },
      {
        title: '模型配置',
        description: '代理关闭时：模型映射（写入 settings.json）；代理开启时：模型重定向（如 opus → sonnet 节省 token）',
        collapsible: true,
        showWhen: showApiCredentialField,
        fields: [
          {
            key: 'modelConfig.model',
            label: '主模型',
            type: 'autocomplete',
            placeholder: '如 glm-4.6'
          },
          {
            key: 'modelConfig.haikuModel',
            label: 'Haiku 模型',
            type: 'autocomplete',
            placeholder: '如 glm-4.5-air'
          },
          {
            key: 'modelConfig.sonnetModel',
            label: 'Sonnet 模型',
            type: 'autocomplete',
            placeholder: '如 glm-4.6'
          },
          {
            key: 'modelConfig.opusModel',
            label: 'Opus 模型',
            type: 'autocomplete',
            placeholder: '如 glm-4.6'
          }
        ]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      },
      {
        title: '网络代理',
        description: '部分渠道可能需要代理才能访问',
        collapsible: true,
        fields: [
          {
            key: 'proxyUrl',
            label: '代理地址',
            type: 'text',
            placeholder: 'http://127.0.0.1:7890（选填）'
          }
        ]
      }
    ],
    getInitialForm: () => ({
      name: '',
      baseUrl: '',
      authMode: 'api_key',
      apiFormat: 'anthropic-messages',
      apiKey: '',
      balanceToken: '',
      balanceUserId: null,
      websiteUrl: '',
      speedTestModel: '',
      modelConfig: {
        model: '',
        haikuModel: '',
        sonnetModel: '',
        opusModel: ''
      },
      modelRedirects: [],
      proxyUrl: '',
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null
    }),
    mapChannelToForm: (channel) => ({
      name: channel.name || '',
      baseUrl: channel.baseUrl || '',
      apiKey: channel.apiKey || '',
      authMode: channel.authMode || 'api_key',
      apiFormat: channel.gatewaySourceType === 'openai_compatible'
        ? (channel.targetApi === 'chat.completions' ? 'openai-completions' : 'openai-responses')
        : 'anthropic-messages',
      balanceToken: channel.balanceToken || '',
      balanceUserId: channel.balanceUserId ?? null,
      websiteUrl: channel.websiteUrl || '',
      speedTestModel: channel.speedTestModel || '',
      modelConfig: {
        model: channel.modelConfig?.model || '',
        haikuModel: channel.modelConfig?.haikuModel || '',
        sonnetModel: channel.modelConfig?.sonnetModel || '',
        opusModel: channel.modelConfig?.opusModel || ''
      },
      modelRedirects: channel.modelRedirects || [],
      proxyUrl: channel.proxyUrl || '',
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null
    }),
    fetchModelsForChannel: async (channelId, form) => {
      await loadDefaultModels()
      const toolType = resolveClaudeModelToolType(form.apiFormat)
      const defaultOptions = getToolModelOptions(toolType)
      form.modelsFetching = true
      form.modelsFetchError = null
      form.modelsFetchErrorHint = null
      if (!channelId) {
        form.availableModels = defaultOptions
        form.modelsFetching = false
        return
      }
      try {
        const result = await fetchChannelModels(channelId, form.apiFormat === 'anthropic-messages' ? 'claude' : 'openai_compatible')
        if (result.models && result.models.length > 0) {
          form.availableModels = mergeModelOptions(
            buildModelOptions(result.models),
            defaultOptions
          )

          // Show info message if using fallback default model
          if (result.fallbackUsed) {
            form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表（API 端点受保护）')
            form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表，您也可以手动输入模型名称'
          }
        } else if (result.fallbackUsed || !result.supported) {
          form.availableModels = defaultOptions
          form.modelsFetchError = resolveErrorMessage(result?.error, '该供应商不支持模型列表接口')
          form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表'
        }
      } catch (error) {
        form.availableModels = defaultOptions
        // Try to extract error details from response
        const errorData = error.response?.data
        if (errorData) {
          form.modelsFetchError = resolveErrorMessage(errorData?.error || error, '获取模型列表失败')
          form.modelsFetchErrorHint = errorData.errorHint || '已使用默认模型列表'
        } else {
          form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
          form.modelsFetchErrorHint = '已使用默认模型列表'
        }
      } finally {
        form.modelsFetching = false
      }
    },
    testFn: testClaudeChannelSpeed,
    api: {
      fetch: async () => {
        const data = await fetchClaudeChannels()
        return normalizeChannelList(data)
      },
      syncCurrent: syncCurrentClaudeChannel,
      create: async (form) => {
        const authPayload = buildAuthPayload(form)
        return await createClaudeChannel(
          form.name,
          form.baseUrl,
          authPayload.apiKey,
          form.websiteUrl || undefined,
          {
            maxConcurrency: normalizeConcurrency(form.maxConcurrency),
            weight: normalizeWeight(form.weight),
            enabled: form.enabled,
            modelConfig: form.modelConfig,
            modelRedirects: form.modelRedirects || [],
            proxyUrl: form.proxyUrl || '',
            speedTestModel: form.speedTestModel || null,
            gatewaySourceType: isOAuthForm(form) || form.apiFormat === 'anthropic-messages' ? 'claude' : 'openai_compatible',
            targetApi: form.apiFormat === 'openai-completions' ? 'chat.completions' : 'responses',
            ...buildAuthRequestFields(authPayload),
            balanceToken: authPayload.balanceToken,
            balanceUserId: authPayload.balanceUserId
          }
        )
      },
      update: async (channel, form) => {
        const authPayload = buildAuthPayload(form)
        return await updateClaudeChannel(channel.id, {
          name: form.name,
          baseUrl: form.baseUrl,
          apiKey: authPayload.apiKey,
          websiteUrl: form.websiteUrl,
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          modelConfig: form.modelConfig,
          modelRedirects: form.modelRedirects || [],
          proxyUrl: form.proxyUrl || '',
          speedTestModel: form.speedTestModel || null,
          gatewaySourceType: isOAuthForm(form) || form.apiFormat === 'anthropic-messages' ? 'claude' : 'openai_compatible',
          targetApi: form.apiFormat === 'openai-completions' ? 'chat.completions' : 'responses',
          ...buildAuthRequestFields(authPayload),
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId
        })
      },
      toggle: (channel, enabled) => updateClaudeChannel(channel.id, { enabled }),
      remove: deleteClaudeChannel,
      applyToSettings: async (channel) => {
        return applyChannelToSettings(channel.id)
      },
      resetHealth: async (channel) => {
        return resetChannelHealth(channel.id)
      }
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'frozen') {
        tags.push({ text: helpers.formatFreeze(channel.health.freezeRemaining), type: 'error' })
      } else if (channel.health?.status === 'checking') {
        tags.push({ text: '检测中', type: 'warning' })
      }
      return tags
    },
    buildInfoRows: (channel, helpers) => {
      const rows = [
        { label: 'URL', value: channel.baseUrl },
        {
          label: 'Key',
          value: helpers.maskApiKey(channel.apiKey),
          mono: true,
          action: channel.health?.status !== 'healthy'
            ? () => helpers.handleResetHealth(channel)
            : null,
          actionLabel: '重置状态'
        }
      ]
      return rows
    }
  }),
  codex: () => ({
    type: 'codex',
    displayName: 'Codex',
    storageKeys: {
      localCollapse: 'codexChannelCollapse',
      collapseConfigKey: 'codex',
      orderConfigKey: 'codex'
    },
    emptyDescription: '暂无渠道',
    showEmptyAction: true,
    emptyActionText: '添加 Codex 渠道',
    modalWidth: 600,
    formLabelWidth: 90,
    showApplyButton: true,
    formSections: [
      {
        title: '基本信息',
        fields: [
          buildOAuthAuthField(),
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '显示名称' },
          buildAuthModeField(),
          {
            key: 'wireApi',
            label: 'API 格式',
            type: 'select',
            showWhen: showApiCredentialField,
            options: [{ label: 'OpenAI Responses', value: 'responses' }]
          },
          {
            key: 'providerKey',
            showWhen: showApiCredentialField,
            label: 'Provider Key',
            type: 'text',
            required: true,
            placeholder: '英文标识，如 openai-official',
            disabledOnEdit: true,
            validate: validateProviderKey
          },
          {
            key: 'baseUrl',
            showWhen: showApiCredentialField,
            label: 'Base URL',
            type: 'text',
            required: true,
            placeholder: 'https://api.example.com',
            validate: (value) => validateHttpUrl('Base URL', value, { required: true })
          },
          {
            key: 'apiKey',
            showWhen: showApiCredentialField,
            label: 'API Key',
            type: 'password',
            required: true,
            placeholder: 'sk-...'
          },
          buildBalanceCredentialField(),
          buildBalanceUserIdField(),
          {
            key: 'websiteUrl',
            showWhen: showApiCredentialField,
            label: '官网链接',
            type: 'text',
            placeholder: 'https://（选填）',
            validate: (value) => validateHttpUrl('官网链接', value, { required: false })
          },
          {
            key: 'speedTestModel',
            showWhen: showApiCredentialField,
            label: '测速模型',
            type: 'select',
            placeholder: '选择用于测速的模型（留空则使用默认）',
            description: '指定用于速度测试的模型，留空则使用默认模型',
            options: getToolModelOptions('codex'),
            clearable: true
          }
        ]
      },
      {
        title: '模型重定向',
        description: '仅在代理开启时生效，将请求的模型重定向到指定模型',
        collapsible: true,
        fields: [
          {
            key: 'modelRedirects',
            type: 'model-redirect',
            fullWidth: true
          }
        ]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      }
    ],
    getInitialForm: () => ({
      name: '',
      providerKey: '',
      baseUrl: '',
      authMode: 'api_key',
      wireApi: 'responses',
      apiKey: '',
      balanceToken: '',
      balanceUserId: null,
      websiteUrl: '',
      gatewaySourceType: 'codex',
      speedTestModel: '',
      modelRedirects: [],
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }),
    mapChannelToForm: (channel) => ({
      name: channel.name || '',
      providerKey: channel.providerKey || '',
      baseUrl: channel.baseUrl || '',
      apiKey: channel.apiKey || '',
      authMode: channel.authMode || 'api_key',
      wireApi: channel.wireApi || 'responses',
      balanceToken: channel.balanceToken || '',
      balanceUserId: channel.balanceUserId ?? null,
      websiteUrl: channel.websiteUrl || '',
      gatewaySourceType: channel.gatewaySourceType || 'codex',
      speedTestModel: channel.speedTestModel || '',
      modelRedirects: channel.modelRedirects || [],
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }),
    fetchModelsForChannel: async (channelId, form) => {
      await loadDefaultModels()
      form.modelsFetching = true
      form.modelsFetchError = null
      form.modelsFetchErrorHint = null
      if (!channelId) {
        form.availableModels = getToolModelOptions('codex')
        form.modelsFetching = false
        return
      }
      try {
        const result = await fetchCodexChannelModels(channelId)
        if (result.models && result.models.length > 0) {
          form.availableModels = mergeModelOptions(
            buildModelOptions(result.models),
            getToolModelOptions('codex')
          )
          // 如果使用了回退，显示提示
          if (result.fallbackUsed) {
            form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
            form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表，您也可以手动输入模型名称'
          }
        } else if (result.fallbackUsed || !result.supported) {
          // 获取失败，使用默认列表
          form.availableModels = getToolModelOptions('codex')
          form.modelsFetchError = resolveErrorMessage(result?.error, '该供应商不支持模型列表接口')
          form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表'
        }
      } catch (error) {
        // 出错时使用默认列表
        form.availableModels = getToolModelOptions('codex')
        form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
        form.modelsFetchErrorHint = '已使用默认模型列表'
      } finally {
        form.modelsFetching = false
      }
    },
    testFn: testCodexChannelSpeed,
    api: {
      fetch: async () => {
        const data = await getCodexChannels()
        return normalizeChannelList(data)
      },
      syncCurrent: syncCurrentCodexChannel,
      create: async (form) => {
        const authPayload = buildAuthPayload(form)
        return await createCodexChannel(
          form.name,
          form.providerKey,
          form.baseUrl,
          authPayload.apiKey,
          form.websiteUrl || '',
          {
            maxConcurrency: normalizeConcurrency(form.maxConcurrency),
            weight: normalizeWeight(form.weight),
            enabled: form.enabled,
            modelRedirects: form.modelRedirects || [],
            speedTestModel: form.speedTestModel || null,
            gatewaySourceType: form.gatewaySourceType || 'codex',
            wireApi: form.wireApi || 'responses',
            ...buildAuthRequestFields(authPayload),
            balanceToken: authPayload.balanceToken,
            balanceUserId: authPayload.balanceUserId
          }
        )
      },
      update: async (channel, form) => {
        const authPayload = buildAuthPayload(form)
        return await updateCodexChannel(channel.id, {
          name: form.name,
          baseUrl: form.baseUrl,
          apiKey: authPayload.apiKey,
          websiteUrl: form.websiteUrl,
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          modelRedirects: form.modelRedirects || [],
          speedTestModel: form.speedTestModel || null,
          gatewaySourceType: form.gatewaySourceType || 'codex',
          wireApi: form.wireApi || 'responses',
          ...buildAuthRequestFields(authPayload),
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId
        })
      },
      toggle: async (channel, enabled) => updateCodexChannel(channel.id, { enabled }),
      remove: deleteCodexChannel,
      applyToSettings: async (channel) => {
        return applyCodexChannelToSettings(channel.id)
      },
      resetHealth: async (channel) => {
        return resetCodexChannelHealth(channel.id)
      }
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'frozen') {
        tags.push({ text: helpers.formatFreeze(channel.health.freezeRemaining), type: 'error' })
      } else if (channel.health?.status === 'checking') {
        tags.push({ text: '检测中', type: 'warning' })
      }
      return tags
    },
    buildInfoRows: (channel, helpers) => ([
      { label: 'Provider', value: channel.providerKey, mono: true },
      { label: 'Auth', value: channel.authMode === 'oauth' ? 'OAuth' : 'API Key', mono: true },
      { label: 'URL', value: usesNativeOAuthChannel(channel) ? '本地 OAuth' : channel.baseUrl },
      {
        label: 'Key',
        value: usesNativeOAuthChannel(channel) ? '本地凭据' : helpers.maskApiKey(channel.apiKey),
        mono: true,
        action: channel.health?.status !== 'healthy'
          ? () => helpers.handleResetHealth(channel)
          : null,
        actionLabel: '重置状态'
      }
    ])
  }),
  gemini: () => ({
    type: 'gemini',
    displayName: 'Gemini',
    storageKeys: {
      localCollapse: 'geminiChannelCollapse',
      collapseConfigKey: 'gemini',
      orderConfigKey: 'gemini'
    },
    emptyDescription: '暂无渠道',
    showEmptyAction: true,
    emptyActionText: '添加 Gemini 渠道',
    modalWidth: 520,
    formLabelWidth: 90,
    showApplyButton: false,
    formSections: [
      {
        title: '基本信息',
        fields: [
          buildOAuthAuthField(),
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '显示名称' },
          buildAuthModeField(),
          {
            key: 'apiFormat',
            label: 'API 格式',
            type: 'select',
            showWhen: showApiCredentialField,
            options: [
              { label: 'Gemini API', value: 'gemini_api' },
              { label: 'Vertex AI v1', value: 'vertex_ai_v1' }
            ]
          },
          { key: 'model', label: 'Model', type: 'text', required: true, placeholder: '例如 gemini-2.5-pro' },
          {
            key: 'baseUrl',
            showWhen: showApiCredentialField,
            label: 'Base URL',
            type: 'text',
            required: true,
            placeholder: 'https://generativelanguage.googleapis.com/v1beta',
            validate: (value) => validateHttpUrl('Base URL', value, { required: true })
          },
          {
            key: 'apiKey',
            showWhen: showApiCredentialField,
            label: 'API Key',
            type: 'password',
            required: true,
            placeholder: 'AIza...'
          },
          buildBalanceCredentialField(),
          buildBalanceUserIdField(),
          {
            key: 'websiteUrl',
            showWhen: showApiCredentialField,
            label: '官网链接',
            type: 'text',
            placeholder: 'https://（选填）',
            validate: (value) => validateHttpUrl('官网链接', value, { required: false })
          },
          {
            key: 'speedTestModel',
            showWhen: showApiCredentialField,
            label: '测速模型',
            type: 'select',
            placeholder: '选择用于测速的模型（留空则使用 model 字段）',
            description: '指定用于速度测试的模型，留空则使用上方配置的 Model',
            options: getToolModelOptions('gemini'),
            clearable: true
          }
        ]
      },
      {
        title: '模型重定向',
        description: '仅在代理开启时生效，将请求的模型重定向到指定模型',
        collapsible: true,
        fields: [
          {
            key: 'modelRedirects',
            type: 'model-redirect',
            fullWidth: true
          }
        ]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      }
    ],
    getInitialForm: () => ({
      name: '',
      authMode: 'api_key',
      model: 'gemini-2.5-pro',
      baseUrl: '',
      apiKey: '',
      apiFormat: 'gemini_api',
      balanceToken: '',
      balanceUserId: null,
      websiteUrl: '',
      gatewaySourceType: 'gemini',
      speedTestModel: '',
      modelRedirects: [],
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }),
    mapChannelToForm: (channel) => ({
      name: channel.name || '',
      model: channel.model || '',
      baseUrl: channel.baseUrl || '',
      apiKey: channel.apiKey || '',
      authMode: channel.authMode || 'api_key',
      apiFormat: channel.apiFormat || 'gemini_api',
      balanceToken: channel.balanceToken || '',
      balanceUserId: channel.balanceUserId ?? null,
      websiteUrl: channel.websiteUrl || '',
      gatewaySourceType: channel.gatewaySourceType || 'gemini',
      speedTestModel: channel.speedTestModel || '',
      modelRedirects: channel.modelRedirects || [],
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }),
    fetchModelsForChannel: async (channelId, form) => {
      await loadDefaultModels()
      form.modelsFetching = true
      form.modelsFetchError = null
      form.modelsFetchErrorHint = null
      if (!channelId) {
        form.availableModels = getToolModelOptions('gemini')
        form.modelsFetching = false
        return
      }
      try {
        const result = await fetchGeminiChannelModels(channelId)
        if (result.models && result.models.length > 0) {
          form.availableModels = mergeModelOptions(
            buildModelOptions(result.models),
            getToolModelOptions('gemini')
          )
          // 如果使用了回退，显示提示
          if (result.fallbackUsed) {
            form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
            form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表，您也可以手动输入模型名称'
          }
        } else if (result.fallbackUsed || !result.supported) {
          // 获取失败，使用默认列表
          form.availableModels = getToolModelOptions('gemini')
          form.modelsFetchError = resolveErrorMessage(result?.error, '该供应商不支持模型列表接口')
          form.modelsFetchErrorHint = result.errorHint || '已使用默认模型列表'
        }
      } catch (error) {
        // 出错时使用默认列表
        form.availableModels = getToolModelOptions('gemini')
        form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
        form.modelsFetchErrorHint = '已使用默认模型列表'
      } finally {
        form.modelsFetching = false
      }
    },
    testFn: testGeminiChannelSpeed,
    api: {
      fetch: async () => {
        const data = await getGeminiChannels()
        return normalizeChannelList(data)
      },
      syncCurrent: syncCurrentGeminiChannel,
      create: async (form) => {
        const authPayload = buildAuthPayload(form)
        return await createGeminiChannel(
          form.name,
          form.baseUrl,
          authPayload.apiKey,
          form.model,
          form.websiteUrl || '',
          {
            maxConcurrency: normalizeConcurrency(form.maxConcurrency),
            weight: normalizeWeight(form.weight),
            enabled: form.enabled,
            modelRedirects: form.modelRedirects || [],
            speedTestModel: form.speedTestModel || null,
            apiFormat: isOAuthForm(form) ? 'gemini_api' : (form.apiFormat || 'gemini_api'),
            gatewaySourceType: form.gatewaySourceType || 'gemini',
            ...buildAuthRequestFields(authPayload),
            balanceToken: authPayload.balanceToken,
            balanceUserId: authPayload.balanceUserId
          }
        )
      },
      update: async (channel, form) => {
        const authPayload = buildAuthPayload(form)
        return await updateGeminiChannel(channel.id, {
          name: form.name,
          model: form.model,
          baseUrl: form.baseUrl,
          apiKey: authPayload.apiKey,
          websiteUrl: form.websiteUrl,
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          modelRedirects: form.modelRedirects || [],
          speedTestModel: form.speedTestModel || null,
          apiFormat: isOAuthForm(form) ? 'gemini_api' : (form.apiFormat || 'gemini_api'),
          gatewaySourceType: form.gatewaySourceType || 'gemini',
          ...buildAuthRequestFields(authPayload),
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId
        })
      },
      toggle: async (channel, enabled) => updateGeminiChannel(channel.id, { enabled }),
      remove: deleteGeminiChannel,
      resetHealth: async (channel) => {
        return resetGeminiChannelHealth(channel.id)
      }
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'frozen') {
        tags.push({ text: helpers.formatFreeze(channel.health.freezeRemaining), type: 'error' })
      } else if (channel.health?.status === 'checking') {
        tags.push({ text: '检测中', type: 'warning' })
      }
      return tags
    },
    buildInfoRows: (channel, helpers) => ([
      { label: 'Model', value: channel.model, mono: true },
      { label: 'API', value: formatGeminiApiFormat(channel.apiFormat) },
      { label: 'URL', value: usesNativeOAuthChannel(channel) ? '本地 OAuth' : channel.baseUrl },
      {
        label: 'Key',
        value: usesNativeOAuthChannel(channel) ? '本地凭据' : helpers.maskApiKey(channel.apiKey),
        mono: true,
        action: channel.health?.status !== 'healthy'
          ? () => helpers.handleResetHealth(channel)
          : null,
        actionLabel: '重置状态'
      }
    ])
  }),
  opencode: () => ({
    type: 'opencode',
    displayName: 'OpenCode',
    storageKeys: {
      localCollapse: 'opencodeChannelCollapse',
      collapseConfigKey: 'opencode',
      orderConfigKey: 'opencode'
    },
    emptyDescription: '暂无渠道',
    showEmptyAction: true,
    emptyActionText: '添加 OpenCode 渠道',
    modelMetadataHint: MODEL_METADATA_HINT,
    modalWidth: 600,
    formLabelWidth: 95,
    showApplyButton: false,
    presets: opencodePresets,
    presetCategories: opencodePresetCategories,
    getPresetById: getOpenCodePresetById,
    formSections: [
      {
        title: '供应商预设',
        fields: [
          {
            key: 'presetId',
            label: '选择预设',
            type: 'preset',
            placeholder: '选择供应商预设'
          }
        ]
      },
      {
        title: '基本信息',
        fields: [
          buildOAuthAuthField(),
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '显示名称' },
          {
            key: 'baseUrl',
            label: 'Base URL',
            type: 'text',
            required: true,
            showWhen: showApiCredentialField,
            placeholder: 'https://api.example.com/v1',
            validate: (value) => validateHttpUrl('Base URL', value, { required: true })
          },
          {
            key: 'apiKey',
            label: 'API Key',
            type: 'password',
            required: true,
            showWhen: showApiCredentialField,
            placeholder: 'sk-...'
          },
          buildBalanceCredentialField(),
          buildBalanceUserIdField(),
          {
            key: 'websiteUrl',
            label: '官网链接',
            type: 'text',
            showWhen: showApiCredentialField,
            placeholder: 'https://（选填）',
            validate: (value) => validateHttpUrl('官网链接', value, { required: false })
          },
          {
            key: 'model',
            label: '默认模型',
            type: 'select',
            placeholder: '选择或输入默认模型（留空则由调度器决定）',
            options: [],
            clearable: true
          },
          {
            key: 'speedTestModel',
            label: '测速模型',
            type: 'select',
            showWhen: showApiCredentialField,
            placeholder: '选择用于测速的模型（留空则使用默认模型）',
            description: '指定用于速度测试的模型，留空则自动检测',
            options: [],
            clearable: true
          },
          {
            key: 'allowedModels',
            label: '可用模型',
            type: 'model-multi-select',
            placeholder: '选择注册到 OpenCode 的模型（留空则使用检测到的所有模型）',
            description: '选择哪些模型注册到 opencode.json 的 provider 配置中'
          }
        ]
      },
      buildModelMetadataSection({
        description: '可覆盖上下文窗口、推理能力（OpenCode 仅支持布尔值）与输入类型（text / image）；保存时写入 opencode.json 的 provider models。',
        placeholder: '[\n  {\n    "id": "gpt-5.5",\n    "contextWindow": 1050000,\n    "maxTokens": 128000,\n    "reasoning": true,\n    "input": ["text", "image"]\n  }\n]',
        validate: validateOpenCodeModelDefinitionsJson
      }),
      {
        title: '模型重定向',
        description: '仅在代理开启时生效，将请求的模型重定向到指定模型',
        collapsible: true,
        fields: [
          {
            key: 'modelRedirects',
            type: 'model-redirect',
            fullWidth: true
          }
        ]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      }
    ],
    getInitialForm: () => ({
      presetId: 'openrouter',
      name: 'OpenRouter',
      providerKey: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      wireApi: 'openai',
      apiKey: '',
      authMode: 'api_key',
      authRef: { credentialId: '', providerId: '', accountId: '', identityKey: '', accountEmail: '' },
      authSource: undefined,
      authStatus: undefined,
      oauthProviderId: '',
      balanceToken: '',
      balanceUserId: null,
      websiteUrl: 'https://openrouter.ai',
      model: '',
      gatewaySourceType: 'codex',
      modelDefinitionsJson: '[]',
      speedTestModel: '',
      modelRedirects: [],
      allowedModels: [],
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelMetadataFetching: false,
      modelMetadataStatus: ''
    }),
    mapChannelToForm: (channel) => ({
      presetId: channel.presetId || 'custom',
      name: channel.name || '',
      providerKey: channel.providerKey || '',
      baseUrl: channel.baseUrl || '',
      wireApi: channel.wireApi || 'openai',
      apiKey: channel.apiKey || '',
      authMode: channel.authMode || 'api_key',
      authRef: channel.authRef
        ? { credentialId: '', providerId: '', accountId: '', identityKey: '', accountEmail: '', ...channel.authRef }
        : { credentialId: '', providerId: '', accountId: '', identityKey: '', accountEmail: '' },
      authSource: channel.authSource,
      authStatus: channel.authStatus,
      oauthProviderId: channel.oauthProviderId || '',
      balanceToken: channel.balanceToken || '',
      balanceUserId: channel.balanceUserId ?? null,
      websiteUrl: channel.websiteUrl || '',
      model: channel.model || '',
      gatewaySourceType: channel.gatewaySourceType || 'codex',
      modelDefinitionsJson: formatJson(Array.isArray(channel.models) ? channel.models : [], []),
      speedTestModel: channel.speedTestModel || '',
      modelRedirects: channel.modelRedirects || [],
      allowedModels: channel.allowedModels || [],
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelMetadataFetching: false,
      modelMetadataStatus: ''
    }),
    onPresetChange: (presetId, form) => {
      const preset = getOpenCodePresetById(presetId)
      if (!preset) return form
      const newForm = { ...form, presetId }
      newForm.name = preset.name
      newForm.websiteUrl = preset.websiteUrl || ''
      newForm.baseUrl = preset.baseUrl
      newForm.wireApi = preset.wireApi || 'openai'
      newForm.gatewaySourceType = preset.gatewaySourceType || newForm.gatewaySourceType || 'codex'
      return applyPresetAuth(newForm, preset)
    },
    fetchModelsForChannel: async (channelId, form, { forceRefresh = false } = {}) => {
      await loadDefaultModels()
      form.modelsFetching = true
      form.modelsFetchError = null
      form.modelsFetchErrorHint = null

      const presetId = form.presetId || ''
      const isEntryChannel = ['entry_claude', 'entry_codex', 'entry_gemini'].includes(presetId)

      if (isEntryChannel) {
        const sourceType = form.gatewaySourceType || 'codex'
        const modelType = sourceType === 'claude' ? 'claude' : sourceType === 'gemini' ? 'gemini' : 'codex'
        form.availableModels = getToolModelOptions(modelType)
        form.modelsFetching = false
        return
      }

      if (!channelId) {
        const offlineOptions = getOfflineModelOptions('opencode', form)
        if (!form.baseUrl) {
          form.availableModels = offlineOptions
          form.modelsFetchMeta = { offline: true, source: 'Models.dev' }
          form.modelsFetching = false
          return
        }
        try {
          const result = await probeOpenCodeChannelModels({
            baseUrl: form.baseUrl,
            apiKey: form.apiKey || '',
            gatewaySourceType: form.gatewaySourceType || 'codex'
          })
          form.availableModels = mergeModelOptions(
            buildModelOptions(result.models || []),
            offlineOptions
          )
          if (result.error) {
            form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
            form.modelsFetchErrorHint = result.errorHint
              || (offlineOptions.length ? '已使用 Models.dev 离线模型列表' : '请手动填写模型名称')
          }
        } catch (error) {
          form.availableModels = offlineOptions
          form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
          form.modelsFetchErrorHint = offlineOptions.length
            ? '已使用 Models.dev 离线模型列表'
            : '请手动填写模型名称'
        } finally {
          form.modelsFetching = false
        }
        return
      }

      const offlineOptions = getOfflineModelOptions('opencode', form)
      try {
        const result = await fetchOpenCodeChannelModels(channelId, { forceRefresh })
        const liveOptions = buildModelOptions(result.models || [])
        form.availableModels = mergeModelOptions(liveOptions, offlineOptions)
        if (result.fallbackUsed || (liveOptions.length === 0 && offlineOptions.length > 0)) {
          form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
          form.modelsFetchErrorHint = result.errorHint || '已使用 Models.dev 离线模型列表'
        }
      } catch (error) {
        form.availableModels = offlineOptions
        form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
        form.modelsFetchErrorHint = offlineOptions.length
          ? '已使用 Models.dev 离线模型列表'
          : '请手动填写模型名称'
      } finally {
        form.modelsFetching = false
      }
    },
    fetchModelMetadataForChannel: form => fetchCatalogMetadataForChannel('opencode', form, {
      models: form.allowedModels
    }),
    testFn: testOpenCodeChannelSpeed,
    api: {
      fetch: async () => {
        const data = await getOpenCodeChannels()
        return normalizeChannelList(data)
      },
      syncCurrent: syncCurrentOpenCodeChannel,
      create: async (form) => {
        const authPayload = buildAuthPayload(form)
        return await createOpenCodeChannel(
          form.name,
          form.baseUrl,
          authPayload.apiKey,
          {
            wireApi: form.wireApi || 'openai',
            providerKey: form.providerKey || '',
            maxConcurrency: normalizeConcurrency(form.maxConcurrency),
            weight: normalizeWeight(form.weight),
            enabled: form.enabled,
            model: form.model || null,
            gatewaySourceType: form.gatewaySourceType || 'codex',
            modelRedirects: form.modelRedirects || [],
            speedTestModel: form.speedTestModel || null,
            presetId: form.presetId || null,
            websiteUrl: form.websiteUrl || '',
            allowedModels: form.allowedModels || [],
            models: parseModelDefinitions(form.modelDefinitionsJson),
            ...buildAuthRequestFields(authPayload),
            balanceToken: authPayload.balanceToken,
            balanceUserId: authPayload.balanceUserId
          }
        )
      },
      update: async (channel, form) => {
        const authPayload = buildAuthPayload(form)
        return await updateOpenCodeChannel(channel.id, {
          name: form.name,
          baseUrl: form.baseUrl,
          apiKey: authPayload.apiKey,
          wireApi: form.wireApi || 'openai',
          websiteUrl: form.websiteUrl,
          model: form.model || null,
          gatewaySourceType: form.gatewaySourceType || 'codex',
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          modelRedirects: form.modelRedirects || [],
          speedTestModel: form.speedTestModel || null,
          presetId: form.presetId || null,
          allowedModels: form.allowedModels || [],
          models: parseModelDefinitions(form.modelDefinitionsJson),
          ...buildAuthRequestFields(authPayload),
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId
        })
      },
      toggle: async (channel, enabled) => updateOpenCodeChannel(channel.id, { enabled }),
      remove: deleteOpenCodeChannel,
      resetHealth: async (channel) => {
        return resetOpenCodeChannelHealth(channel.id)
      }
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'frozen') {
        tags.push({ text: helpers.formatFreeze(channel.health.freezeRemaining), type: 'error' })
      } else if (channel.health?.status === 'checking') {
        tags.push({ text: '检测中', type: 'warning' })
      }
      return tags
    },
    buildInfoRows: (channel, helpers) => ([
      { label: '入口协议', value: formatOpenCodeGatewaySourceType(channel.gatewaySourceType), mono: true },
      { label: 'Wire API', value: channel.wireApi || 'openai', mono: true },
      { label: 'Provider Key', value: channel.providerKey || '(未设置)', mono: true },
      { label: 'Auth', value: channel.authMode || 'api_key', mono: true },
      { label: 'Model', value: channel.model || '(默认)', mono: true },
      { label: 'URL', value: usesNativeOAuthChannel(channel) ? '本地 OAuth' : channel.baseUrl },
      {
        label: 'Key',
        value: usesNativeOAuthChannel(channel) ? '本地凭据' : helpers.maskApiKey(channel.apiKey),
        mono: true,
        action: channel.health?.status !== 'healthy'
          ? () => helpers.handleResetHealth(channel)
          : null,
        actionLabel: '重置状态'
      }
    ])
  }),
  omp: () => ({
    type: 'omp',
    displayName: 'OMP',
    storageKeys: {
      localCollapse: 'ompChannelCollapse',
      collapseConfigKey: 'omp',
      orderConfigKey: 'omp'
    },
    emptyDescription: '暂无 OMP 渠道',
    showEmptyAction: true,
    emptyActionText: '添加 OMP 渠道',
    modalWidth: 600,
    formLabelWidth: 95,
    showApplyButton: false,
    formSections: [
      {
        title: '基本信息',
        fields: [
          buildOAuthAuthField(),
          { key: 'name', label: '渠道名称', type: 'text', required: true, placeholder: '显示名称' },
          buildAuthModeField(),
          {
            key: 'oauthGatewayMode',
            label: 'Auth Gateway',
            type: 'switch',
            showWhen: isOAuthForm,
            checkedText: '启用',
            uncheckedText: '停用'
          },
          {
            key: 'providerApi',
            label: 'API 格式',
            type: 'select',
            showWhen: showOmpAuthField,
            options: [
              { label: 'OpenAI Chat Completions', value: 'openai-completions' },
              { label: 'OpenAI Responses', value: 'openai-responses' },
              { label: 'Codex Responses', value: 'openai-codex-responses' },
              { label: 'Azure OpenAI Responses', value: 'azure-openai-responses' },
              { label: 'Anthropic Messages', value: 'anthropic-messages' },
              { label: 'Gemini API', value: 'google-generative-ai' },
              { label: 'Gemini CLI', value: 'google-gemini-cli' },
              { label: 'Google Vertex', value: 'google-vertex' }
            ]
          },
          {
            key: 'providerKey',
            showWhen: showOmpAuthField,
            label: 'Provider Key',
            type: 'text',
            required: true,
            placeholder: 'openai-official',
            validate: validateProviderKey
          },
          {
            key: 'baseUrl',
            showWhen: showOmpAuthField,
            label: form => isOAuthForm(form) ? 'Auth Gateway URL' : 'Base URL',
            type: 'text',
            required: true,
            skipOnOAuth: false,
            placeholder: 'https://api.example.com/v1',
            validate: (value, form) => validateHttpUrl(
              isOAuthForm(form) ? 'Auth Gateway URL' : 'Base URL',
              value,
              { required: true }
            )
          },
          {
            key: 'apiKey',
            showWhen: showOmpAuthField,
            label: form => isOAuthForm(form) ? 'Gateway Token' : 'API Key',
            type: 'password',
            required: true,
            skipOnOAuth: false,
            placeholder: 'sk-...',
            validate: (value, form) => validateRequired(
              isOAuthForm(form) ? 'Gateway Token' : 'API Key',
              value
            )
          },
          {
            key: 'routingGroup',
            showWhen: showOmpAuthField,
            label: '路由组',
            type: 'text',
            placeholder: '相同路由组的兼容渠道可动态切换',
            description: '相同 Provider、API 协议和认证方式的渠道填写相同路由组后共用一个入口；需保持模型映射兼容。留空时按渠道 ID 隔离。'
          },
          buildBalanceCredentialField(),
          buildBalanceUserIdField(),
          {
            key: 'websiteUrl',
            showWhen: showOmpNonAuthField,
            label: '官网链接',
            type: 'text',
            placeholder: 'https://（选填）',
            validate: (value) => validateHttpUrl('官网链接', value, { required: false })
          },
          {
            key: 'model',
            label: '默认模型',
            type: 'select',
            placeholder: '选择或输入默认模型（留空则由 OMP 决定）',
            options: [],
            clearable: true
          },
          {
            key: 'speedTestModel',
            showWhen: showOmpNonAuthField,
            label: '测速模型',
            type: 'select',
            placeholder: '选择用于测速的模型（留空则使用默认模型）',
            options: [],
            clearable: true
          },
          {
            key: 'allowedModels',
            label: '可用模型',
            type: 'model-multi-select',
            placeholder: '选择注册到 OMP models.yml 的模型',
            description: '仅选中的模型会暴露给 OMP；留空时仅使用默认模型/测速模型，不回退到 provider 全量目录'
          }
        ]
      },
      buildModelMetadataSection({
        description: '用 thinking.efforts 声明可选档位。GPT-6.3 Astra 在 openai-codex 的 Codex Responses 渠道可选 persistent，defaultLevel 仍用普通档位。',
        validate: validateOmpModelDefinitionsJson,
        placeholder: '[\n  {\n    "id": "gpt-6.3-astra",\n    "reasoning": true,\n    "thinking": {\n      "mode": "effort",\n      "efforts": ["low", "medium", "high", "xhigh", "max"],\n      "defaultLevel": "high"\n    }\n  }\n]'
      }),
      {
        title: '模型重定向',
        description: '仅在 coding-tool-x 托管 OMP models.yml provider 启用时用于模型选择提示',
        collapsible: true,
        fields: [
          {
            key: 'modelRedirects',
            type: 'model-redirect',
            fullWidth: true
          }
        ]
      },
      {
        title: '调度配置',
        fields: baseSections.schedule
      }
    ],
    getInitialForm: () => ({
      name: '',
      providerKey: '',
      baseUrl: '',
      wireApi: 'openai',
      providerApi: 'openai-completions',
      apiKey: '',
      authMode: 'api_key',
      oauthGatewayMode: false,
      authSource: undefined,
      authStatus: undefined,
      oauthProviderId: '',
      transport: '',
      routingGroup: '',
      balanceToken: '',
      balanceUserId: null,
      websiteUrl: '',
      model: '',
      gatewaySourceType: 'openai_compatible',
      speedTestModel: '',
      modelRedirects: [],
      allowedModels: [],
      modelMetadataMode: 'hybrid',
      modelDefinitionsJson: '[]',
      providerConfigJson: '{}',
      modelMetadataFetching: false,
      modelMetadataStatus: '',
      maxConcurrency: null,
      weight: 1,
      enabled: true,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelsFetchMeta: null
    }),
    mapChannelToForm: (channel) => ({
      name: channel.name || '',
      providerKey: channel.providerKey || channel.provider || channel.name || '',
      baseUrl: channel.baseUrl || '',
      wireApi: channel.wireApi || 'openai',
      providerApi: resolveOmpProviderApi(channel),
      apiKey: channel.apiKey || '',
      authMode: channel.authMode || 'api_key',
      authRef: channel.authRef
        ? { credentialId: '', providerId: '', accountId: '', identityKey: '', accountEmail: '', ...channel.authRef }
        : { credentialId: '', providerId: '', accountId: '', identityKey: '', accountEmail: '' },
      oauthGatewayMode: channel.authMode === 'oauth'
        && (channel.transport === 'pi-native' || channel.providerConfig?.transport === 'pi-native'),
      authSource: channel.authSource,
      authStatus: channel.authStatus,
      oauthProviderId: channel.oauthProviderId || '',
      transport: channel.transport || channel.extra?.transport || channel.providerConfig?.transport || '',
      routingGroup: channel.routingGroup || '',
      balanceToken: channel.balanceToken || '',
      balanceUserId: channel.balanceUserId ?? null,
      websiteUrl: channel.websiteUrl || '',
      model: channel.model || '',
      gatewaySourceType: channel.gatewaySourceType || 'openai_compatible',
      speedTestModel: channel.speedTestModel || '',
      modelRedirects: channel.modelRedirects || [],
      allowedModels: channel.allowedModels || [],
      modelMetadataMode: channel.modelMetadataMode || 'hybrid',
      modelDefinitionsJson: formatJson(Array.isArray(channel.models) ? channel.models.map(ompEditorModel) : [], []),
      providerConfigJson: formatJson(channel.providerConfig || {}, {}),
      modelMetadataFetching: false,
      modelMetadataStatus: '',
      maxConcurrency: channel.maxConcurrency ?? null,
      weight: channel.weight || 1,
      enabled: channel.enabled !== false,
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null,
      modelsFetchMeta: null
    }),
    fetchModelsForChannel: async (channelId, form, { forceRefresh = false } = {}) => {
      await loadDefaultModels()
      form.modelsFetching = true
      form.modelsFetchError = null
      form.modelsFetchErrorHint = null
      const offlineOptions = getOfflineModelOptions('omp', form)
      if (!channelId) {
        if (!form.baseUrl || (isOAuthForm(form) && !isOmpOAuthGatewayForm(form))) {
          form.availableModels = offlineOptions
          form.modelsFetchMeta = { offline: true, source: 'Models.dev' }
          form.modelsFetching = false
          return
        }
        try {
          const result = await probeOmpChannelModels({
            baseUrl: form.baseUrl,
            apiKey: form.apiKey || '',
            gatewaySourceType: getOmpGatewaySourceType(form.providerApi),
            authMode: form.authMode || 'api_key',
            oauthProviderId: form.oauthProviderId || '',
            transport: isOmpOAuthGatewayForm(form) ? 'pi-native' : '',
            model: form.model || null,
            speedTestModel: form.speedTestModel || null,
            allowedModels: Array.isArray(form.allowedModels) ? form.allowedModels : [],
            modelRedirects: Array.isArray(form.modelRedirects) ? form.modelRedirects : []
          }, { forceRefresh })
          const liveOptions = buildModelOptions(result.models || [])
          form.availableModels = mergeModelOptions(liveOptions, offlineOptions)
          form.modelsFetchMeta = {
            cached: !!result.cached,
            stale: !!result.stale,
            retryAfter: result.retryAfter || null,
            fetchedAt: result.fetchedAt || null,
            offline: liveOptions.length === 0,
            source: liveOptions.length > 0 ? 'channel' : 'Models.dev'
          }
          if (result.error) {
            form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
            form.modelsFetchErrorHint = result.errorHint
              || (offlineOptions.length ? '已使用 Models.dev 离线模型列表' : '请手动填写模型名称')
          }
        } catch (error) {
          form.availableModels = offlineOptions
          form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
          form.modelsFetchErrorHint = offlineOptions.length
            ? '已使用 Models.dev 离线模型列表'
            : '请手动填写模型名称'
        } finally {
          form.modelsFetching = false
        }
        return
      }
      try {
        const result = await fetchOmpChannelModels(channelId, { forceRefresh })
        const liveOptions = buildModelOptions(result.models || [])
        form.availableModels = mergeModelOptions(liveOptions, offlineOptions)
        form.modelsFetchMeta = {
          cached: !!result.cached,
          stale: !!result.stale,
          retryAfter: result.retryAfter || null,
          fetchedAt: result.fetchedAt || null,
          offline: liveOptions.length === 0,
          source: liveOptions.length > 0 ? 'channel' : 'Models.dev'
        }
        if (result.error || (liveOptions.length === 0 && offlineOptions.length > 0)) {
          form.modelsFetchError = resolveErrorMessage(result?.error, '无法自动获取模型列表')
          form.modelsFetchErrorHint = result.errorHint || '已使用 Models.dev 离线模型列表'
        }
      } catch (error) {
        form.availableModels = offlineOptions
        form.modelsFetchError = resolveErrorMessage(error, '获取模型列表失败')
        form.modelsFetchErrorHint = offlineOptions.length
          ? '已使用 Models.dev 离线模型列表'
          : '请手动填写模型名称'
      } finally {
        form.modelsFetching = false
      }
    },
    fetchModelMetadataForChannel: async (form) => {
      const nativeOAuth = isOAuthForm(form) && !isOmpOAuthGatewayForm(form)
      const providerKey = String((nativeOAuth && (form.oauthProviderId || form.authRef?.providerId)) || form.providerKey || '').trim()
      const allowedModels = Array.isArray(form.allowedModels) ? form.allowedModels : []
      const result = await fetchOmpCatalogMetadata(providerKey, {
        providerApi: nativeOAuth && providerKey === 'openai-codex' ? 'openai-codex-responses' : form.providerApi,
        model: form.model || null,
        speedTestModel: form.speedTestModel || null,
        allowedModels,
        models: parseModelDefinitions(form.modelDefinitionsJson),
        availableModels: allowedModels.length > 0
          ? []
          : (Array.isArray(form.availableModels)
            ? form.availableModels.map(item => (
              item && typeof item === 'object' ? item.value || item.id || item.name : item
            ))
            : [])
      })
      const existing = parseModelDefinitions(form.modelDefinitionsJson).map(ompEditorModel)
      const byId = new Map((result.models || []).map(model => [String(model.id || '').toLowerCase(), model]))
      for (const model of existing) {
        const id = String(model.id || '').trim().replace(/:(minimal|low|medium|high|xhigh|max|persistent|off)$/i, '')
        const key = id.toLowerCase()
        const catalogModel = model.metadataMode === 'manual' ? undefined : byId.get(key)
        const merged = { ...catalogModel, ...model, id }
        const efforts = catalogModel?.thinking?.efforts
        const saved = model.thinking?.efforts
        if (efforts?.includes('persistent') && model.thinking?.mode === 'effort' && Array.isArray(saved)
          && saved.length === efforts.length - 1 && saved.every((level, i) => level === efforts[i])) {
          merged.thinking = { ...model.thinking, efforts }
        }
        if (merged.reasoning === false) delete merged.thinking
        byId.set(key, merged)
      }
      form.modelDefinitionsJson = formatJson([...byId.values()].filter(model => model.id), [])
      form.modelMetadataMode = 'hybrid'
      const warningCount = Array.isArray(result.warnings) ? result.warnings.length : 0
      const sourceName = result.source?.name === 'models.dev'
        ? 'Models.dev'
        : (result.source?.name || 'Models.dev')
      form.modelMetadataStatus = `已读取 ${result.models?.length || 0} 个模型（${sourceName} 离线快照）${warningCount ? `，${warningCount} 条兼容提示` : ''}`
    },
    testFn: testOmpChannelSpeed,
    api: {
      fetch: async () => {
        const data = await getOmpChannels()
        return {
          channels: normalizeOmpChannelList(data),
          authProviderMeta: Array.isArray(data) ? null : (data.authProviderMeta || null)
        }
      },
      syncCurrent: syncCurrentOmpChannel,
      create: async (form) => {
        const authPayload = buildOmpAuthPayload(form)
        const providerConfig = parseProviderConfig(form.providerConfigJson)
        return await createOmpChannel(form.name, form.baseUrl, authPayload.apiKey, {
          wireApi: form.wireApi || 'openai',
          providerApi: form.providerApi || 'openai-completions',
          providerKey: form.providerKey,
          ...buildAuthRequestFields(authPayload),
          routingGroup: form.routingGroup || '',
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          model: form.model || null,
          gatewaySourceType: getOmpGatewaySourceType(form.providerApi),
          modelRedirects: form.modelRedirects || [],
          speedTestModel: form.speedTestModel || null,
          websiteUrl: form.websiteUrl || '',
          allowedModels: form.allowedModels || [],
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId,
          models: parseModelDefinitions(form.modelDefinitionsJson).map(ompEditorModel),
          modelMetadataMode: form.modelMetadataMode || 'hybrid',
          providerConfig: Object.prototype.hasOwnProperty.call(authPayload, 'transport')
            ? { ...providerConfig, transport: authPayload.transport }
            : providerConfig
        })
      },
      update: async (channel, form) => {
        const authPayload = buildOmpAuthPayload(form)
        const providerConfig = parseProviderConfig(form.providerConfigJson)
        return await updateOmpChannel(channel.id, {
          name: form.name,
          providerKey: form.providerKey,
          baseUrl: form.baseUrl,
          apiKey: authPayload.apiKey,
          wireApi: form.wireApi || 'openai',
          providerApi: form.providerApi || 'openai-completions',
          ...buildAuthRequestFields(authPayload),
          routingGroup: form.routingGroup || '',
          websiteUrl: form.websiteUrl,
          model: form.model || null,
          gatewaySourceType: getOmpGatewaySourceType(form.providerApi),
          maxConcurrency: normalizeConcurrency(form.maxConcurrency),
          weight: normalizeWeight(form.weight),
          enabled: form.enabled,
          modelRedirects: form.modelRedirects || [],
          speedTestModel: form.speedTestModel || null,
          allowedModels: form.allowedModels || [],
          balanceToken: authPayload.balanceToken,
          balanceUserId: authPayload.balanceUserId,
          models: parseModelDefinitions(form.modelDefinitionsJson).map(ompEditorModel),
          modelMetadataMode: form.modelMetadataMode || 'hybrid',
          providerConfig: Object.prototype.hasOwnProperty.call(authPayload, 'transport')
            ? { ...providerConfig, transport: authPayload.transport }
            : providerConfig
        })
      },
      toggle: async (channel, enabled) => updateOmpChannel(channel.id, { enabled }),
      remove: deleteOmpChannel,
      resetHealth: async (channel) => resetOmpChannelHealth(channel.id)
    },
    getHeaderTags: (channel, helpers) => {
      const tags = []
      if (channel.health?.status === 'frozen') {
        tags.push({ text: helpers.formatFreeze(channel.health.freezeRemaining), type: 'error' })
      } else if (channel.health?.status === 'checking') {
        tags.push({ text: '检测中', type: 'warning' })
      }
      return tags
    },
    buildInfoRows: (channel, helpers) => {
      const authProvider = channel.ompAuthProvider
      const rows = [
        { label: 'Provider', value: channel.providerKey || channel.provider || '(未设置)', mono: true },
        { label: 'API', value: channel.providerApi || channel.api || 'openai-completions', mono: true },
        { label: 'Auth', value: channel.authMode || 'api_key', mono: true },
        { label: 'Routing Group', value: channel.routingGroup || '(独立)', mono: true },
        { label: 'Model', value: channel.model || '(默认)', mono: true },
        { label: 'Allowed', value: formatAllowedModels(channel), mono: true }
      ]
      if (authProvider) {
        rows.push({
          label: 'Login',
          value: authProvider.loggedIn
            ? `${authProvider.name || authProvider.id} (${authProvider.accountCount || 0})`
            : `${authProvider.name || authProvider.id} (未登录)`
        })
      }
      rows.push(
        { label: 'URL', value: usesNativeOAuthChannel(channel) ? '本地 OAuth' : channel.baseUrl },
        {
          label: 'Key',
          value: usesNativeOAuthChannel(channel) ? '本地凭据' : helpers.maskApiKey(channel.apiKey),
          mono: true,
          action: channel.health?.status !== 'healthy'
            ? () => helpers.handleResetHealth(channel)
            : null,
          actionLabel: '重置状态'
        }
      )
      return rows
    }
  })
}

export default channelPanelFactories
