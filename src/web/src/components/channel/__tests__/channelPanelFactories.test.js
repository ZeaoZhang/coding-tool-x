import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  fetchClaudeChannels,
  fetchChannelModels,
  fetchCodexChannels,
  fetchGeminiChannels,
  fetchOpenCodeChannels,
  fetchOmpChannels,
  fetchOmpCatalogMetadata,
  fetchChannelCatalogMetadata,
  fetchOmpChannelModels,
  fetchOpenCodeChannelModels,
  createClaudeChannel,
  updateClaudeChannel,
  createCodexChannel,
  updateCodexChannel,
  createGeminiChannel,
  updateGeminiChannel,
  createOpenCodeChannel,
  createOmpChannel,
  updateOmpChannel,
  createDshChannel,
  fetchDshChannelModels,
  fetchDshModelsFromConfig,
  getAllModelsByToolType,
  loadDefaultModels,
  probeOmpChannelModels,
  probeOpenCodeChannelModels
} = vi.hoisted(() => ({
  fetchClaudeChannels: vi.fn(),
  fetchChannelModels: vi.fn(),
  fetchCodexChannels: vi.fn(),
  fetchGeminiChannels: vi.fn(),
  fetchOpenCodeChannels: vi.fn(),
  fetchOmpChannels: vi.fn(),
  fetchOmpCatalogMetadata: vi.fn(),
  fetchChannelCatalogMetadata: vi.fn(),
  fetchOmpChannelModels: vi.fn(),
  fetchOpenCodeChannelModels: vi.fn(),
  createClaudeChannel: vi.fn(),
  updateClaudeChannel: vi.fn(),
  createCodexChannel: vi.fn(),
  updateCodexChannel: vi.fn(),
  createGeminiChannel: vi.fn(),
  updateGeminiChannel: vi.fn(),
  createOpenCodeChannel: vi.fn(),
  createOmpChannel: vi.fn(),
  updateOmpChannel: vi.fn(),
  createDshChannel: vi.fn(),
  fetchDshChannelModels: vi.fn(),
  fetchDshModelsFromConfig: vi.fn(),
  getAllModelsByToolType: vi.fn(),
  loadDefaultModels: vi.fn(),
  probeOmpChannelModels: vi.fn(),
  probeOpenCodeChannelModels: vi.fn()
}))

vi.mock('../../../api/channels', async () => ({
  ...(await vi.importActual('../../../api/channels')),
  getChannels: fetchClaudeChannels,
  createChannel: createClaudeChannel,
  updateChannel: updateClaudeChannel,
  fetchChannelModels,
  getCodexChannels: fetchCodexChannels,
  createCodexChannel,
  updateCodexChannel,
  getGeminiChannels: fetchGeminiChannels,
  createGeminiChannel,
  updateGeminiChannel,
  getOpenCodeChannels: fetchOpenCodeChannels,
  getOmpChannels: fetchOmpChannels,
  fetchOmpCatalogMetadata,
  fetchChannelCatalogMetadata,
  fetchOmpChannelModels,
  fetchOpenCodeChannelModels,
  createOpenCodeChannel,
  createOmpChannel,
  updateOmpChannel,
  createDshChannel,
  fetchDshChannelModels,
  fetchDshModelsFromConfig,
  probeOmpChannelModels,
  probeOpenCodeChannelModels
}))

vi.mock('../../../composables/useDefaultModels.js', () => ({
  useDefaultModels: () => ({ getAllModelsByToolType, loadDefaultModels })
}))

import channelPanelFactories from '../channelPanelFactories'
import { resolveErrorMessage } from '../../../utils/error-message'

describe('channel panel model catalogs', () => {
  beforeEach(() => {
    loadDefaultModels.mockReset().mockResolvedValue(undefined)
    fetchClaudeChannels.mockReset().mockResolvedValue([{ id: 'claude-1' }])
    fetchChannelModels.mockReset()
    fetchCodexChannels.mockReset().mockResolvedValue([{ id: 'codex-1' }])
    fetchOmpChannels.mockReset().mockResolvedValue([{ id: 'omp-1' }])
    fetchGeminiChannels.mockReset().mockResolvedValue([{ id: 'gemini-1' }])
    fetchOpenCodeChannels.mockReset().mockResolvedValue([{ id: 'opencode-1' }])
    getAllModelsByToolType.mockImplementation(toolType => ({
      codex: ['gpt-5.5'],
      dsh: ['catalog-model', 'fallback-model'],
      opencode: ['deepseek/deepseek-v4-pro'],
      omp: ['deepseek/deepseek-v4-pro']
    }[toolType] || []))
    fetchOmpCatalogMetadata.mockReset().mockResolvedValue({
      models: [{ id: 'deepseek/deepseek-v4-pro', limit: { context: 1000000, output: 384000 } }],
      warnings: [],
      source: { name: 'models.dev' }
    })
    fetchChannelCatalogMetadata.mockReset()
    fetchOmpChannelModels.mockReset()
    fetchOpenCodeChannelModels.mockReset()
    probeOmpChannelModels.mockReset()
    probeOpenCodeChannelModels.mockReset()
    createOmpChannel.mockReset().mockResolvedValue({ id: 'created' })
    createClaudeChannel.mockReset().mockResolvedValue({ id: 'created-claude' })
    updateClaudeChannel.mockReset().mockResolvedValue({ id: 'updated-claude' })
    createCodexChannel.mockReset().mockResolvedValue({ id: 'created-codex' })
    updateCodexChannel.mockReset().mockResolvedValue({ id: 'updated-codex' })
    createGeminiChannel.mockReset().mockResolvedValue({ id: 'created-gemini' })
    updateGeminiChannel.mockReset().mockResolvedValue({ id: 'updated-gemini' })
    createOpenCodeChannel.mockReset().mockResolvedValue({ id: 'created-opencode' })
    updateOmpChannel.mockReset().mockResolvedValue({ id: 'updated' })
    createDshChannel.mockReset().mockResolvedValue({ id: 'created-dsh' })
    fetchDshChannelModels.mockReset()
    fetchDshModelsFromConfig.mockReset()
  })

  it('keeps array channel responses from the platform API', async () => {
    const cases = [
      ['claude', fetchClaudeChannels],
      ['codex', fetchCodexChannels],
      ['gemini', fetchGeminiChannels],
      ['opencode', fetchOpenCodeChannels]
    ]

    for (const [platform, fetchMock] of cases) {
      await expect(channelPanelFactories[platform]().api.fetch()).resolves.toEqual([
        { id: `${platform}-1` }
      ])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })
  it('normalizes array responses for OMP while preserving auth metadata', async () => {
    fetchOmpChannels.mockResolvedValue({
      channels: [{
        id: 'omp-1',
        extra: {
          allowedModels: ['gpt-5.6-luna'],
          model: 'gpt-5.6-luna'
        }
      }]
    })
    await expect(channelPanelFactories.omp().api.fetch()).resolves.toEqual({
      channels: [{
        id: 'omp-1',
        extra: {
          allowedModels: ['gpt-5.6-luna'],
          model: 'gpt-5.6-luna'
        },
        allowedModels: ['gpt-5.6-luna'],
        model: 'gpt-5.6-luna'
      }],
      authProviderMeta: null
    })
    expect(fetchOmpChannels).toHaveBeenCalledTimes(1)
  })

  it('exposes API protocol and auth controls in basic information without presets', () => {
    const protocols = {
      claude: {
        key: 'apiFormat',
        value: 'anthropic-messages',
        options: ['anthropic-messages', 'openai-responses', 'openai-completions']
      },
      codex: {
        key: 'wireApi',
        value: 'responses',
        options: ['responses']
      },
      gemini: {
        key: 'apiFormat',
        value: 'gemini_api',
        options: ['gemini_api', 'vertex_ai_v1']
      },
      omp: {
        key: 'providerApi',
        value: 'openai-completions',
        options: [
          'openai-completions',
          'openai-responses',
          'openai-codex-responses',
          'azure-openai-responses',
          'anthropic-messages',
          'google-generative-ai',
          'google-gemini-cli',
          'google-vertex'
        ]
      }
    }

    for (const platform of ['claude', 'codex', 'gemini', 'omp']) {
      const config = channelPanelFactories[platform]()
      const fields = config.formSections.flatMap(section => section.fields)
      const form = config.getInitialForm()
      const oauthForm = { ...form, authMode: 'oauth', oauthGatewayMode: false }

      expect(config.presets).toBeUndefined()
      expect(config.presetCategories).toBeUndefined()
      expect(config.getPresetById).toBeUndefined()
      expect(config.onPresetChange).toBeUndefined()
      expect(fields.some(field => field.type === 'preset')).toBe(false)
      expect(fields.some(field => field.key === 'presetId')).toBe(false)
      expect(form.presetId).toBeUndefined()
      expect(form.authMode).toBe('api_key')
      expect(form.name).toBe('')
      expect(form.baseUrl).toBe('')
      expect(form.websiteUrl).toBe('')
      if (platform === 'codex' || platform === 'omp') {
        expect(form.providerKey).toBe('')
      }

      const authSelect = fields.find(field => field.key === 'authMode' && field.type === 'select')
      expect(authSelect).toBeDefined()
      expect(authSelect.options.map(option => option.value)).toEqual(['api_key', 'oauth'])
      expect(authSelect.disabledOnEdit).toBe(true)

      const protocol = protocols[platform]
      const protocolField = fields.find(field => field.key === protocol.key)
      expect(protocolField).toEqual(expect.objectContaining({ type: 'select' }))
      expect(protocolField.options.map(option => option.value))
        .toEqual(expect.arrayContaining(protocol.options))
      expect(form[protocol.key]).toBe(protocol.value)

      const authField = fields.find(field => field.type === 'channel-auth')
      expect(authField).toBeDefined()
      expect(authField.showWhen(oauthForm)).toBe(true)
      expect(authField.showWhen(form)).toBe(false)

      for (const key of ['baseUrl', 'apiKey', 'providerKey', 'websiteUrl']) {
        const field = fields.find(item => item.key === key)
        if (!field) continue
        expect(field.showWhen(form)).toBe(true)
        expect(field.showWhen(oauthForm)).toBe(false)
      }
    }
  })

  it('reveals OMP gateway credentials only when the OAuth gateway switch is on', () => {
    const config = channelPanelFactories.omp()
    const fields = config.formSections.flatMap(section => section.fields)
    const form = config.getInitialForm()
    const oauthForm = { ...form, authMode: 'oauth', oauthGatewayMode: false }
    const gatewayForm = { ...oauthForm, oauthGatewayMode: true }
    const byKey = key => fields.find(field => field.key === key)

    const gatewaySwitch = byKey('oauthGatewayMode')
    expect(gatewaySwitch).toBeDefined()
    expect(gatewaySwitch.showWhen(oauthForm)).toBe(true)
    expect(gatewaySwitch.showWhen(form)).toBe(false)

    const authField = fields.find(field => field.type === 'channel-auth')
    expect(authField.showWhen(oauthForm)).toBe(true)
    expect(authField.showWhen(gatewayForm)).toBe(true)

    for (const key of ['baseUrl', 'apiKey', 'providerKey']) {
      expect(byKey(key).showWhen(oauthForm)).toBe(false)
      expect(byKey(key).showWhen(gatewayForm)).toBe(true)
    }
  })

  it('maps legacy Claude gateway settings onto the API format selector', () => {
    const config = channelPanelFactories.claude()
    const cases = [
      [{ gatewaySourceType: 'openai_compatible', targetApi: 'responses' }, 'openai-responses'],
      [{ gatewaySourceType: 'openai_compatible', targetApi: 'chat.completions' }, 'openai-completions'],
      [{ gatewaySourceType: 'claude' }, 'anthropic-messages'],
      [{}, 'anthropic-messages']
    ]

    for (const [channel, expected] of cases) {
      expect(config.mapChannelToForm(channel).apiFormat).toBe(expected)
    }
  })

  it('derives Claude gateway source and target API from the selected API format', async () => {
    const config = channelPanelFactories.claude()
    const baseForm = {
      ...config.getInitialForm(),
      name: 'Claude format',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-test'
    }
    const cases = [
      ['anthropic-messages', 'claude', null],
      ['openai-responses', 'openai_compatible', 'responses'],
      ['openai-completions', 'openai_compatible', 'chat.completions']
    ]

    for (const [apiFormat, gatewaySourceType, targetApi] of cases) {
      await config.api.create({ ...baseForm, apiFormat })
      const payload = createClaudeChannel.mock.calls.at(-1)[4]
      expect(payload).toEqual(expect.objectContaining({ gatewaySourceType }))
      if (targetApi) expect(payload.targetApi).toBe(targetApi)
    }
  })

  it('round-trips a legacy Claude OpenAI-compatible channel through edit and save', async () => {
    const config = channelPanelFactories.claude()
    const channel = {
      id: 'legacy-claude',
      name: 'Legacy Claude',
      baseUrl: 'https://legacy.example.test/v1',
      apiKey: 'sk-legacy',
      gatewaySourceType: 'openai_compatible',
      targetApi: 'chat.completions'
    }

    const form = config.mapChannelToForm(channel)
    expect(form.apiFormat).toBe('openai-completions')

    await config.api.update(channel, form)

    expect(updateClaudeChannel).toHaveBeenCalledWith(
      'legacy-claude',
      expect.objectContaining({
        gatewaySourceType: 'openai_compatible',
        targetApi: 'chat.completions'
      })
    )
  })

  it('maps and saves the Codex wire API', async () => {
    const config = channelPanelFactories.codex()

    expect(config.mapChannelToForm({}).wireApi).toBe('responses')
    expect(config.mapChannelToForm({ wireApi: 'chat.completions' }).wireApi)
      .toBe('chat.completions')

    const form = {
      ...config.getInitialForm(),
      name: 'Codex chat',
      providerKey: 'codex-chat',
      baseUrl: 'https://codex.example.test/v1',
      apiKey: 'sk-codex',
      websiteUrl: '',
      wireApi: 'chat.completions'
    }

    await config.api.create(form)
    expect(createCodexChannel).toHaveBeenCalledWith(
      'Codex chat',
      'codex-chat',
      'https://codex.example.test/v1',
      'sk-codex',
      '',
      expect.objectContaining({ wireApi: 'chat.completions' })
    )

    await config.api.update({ id: 'codex-1' }, form)
    expect(updateCodexChannel).toHaveBeenCalledWith(
      'codex-1',
      expect.objectContaining({ wireApi: 'chat.completions' })
    )
  })

  it('maps and saves the Gemini API format', async () => {
    const config = channelPanelFactories.gemini()
    expect(config.mapChannelToForm({ apiFormat: 'vertex_ai_v1' }).apiFormat)
      .toBe('vertex_ai_v1')

    const form = {
      ...config.getInitialForm(),
      name: 'Gemini vertex',
      baseUrl: 'https://gemini.example.test',
      apiKey: 'AIza-test',
      model: 'gemini-2.5-pro',
      websiteUrl: '',
      apiFormat: 'vertex_ai_v1'
    }

    await config.api.create(form)
    expect(createGeminiChannel).toHaveBeenCalledWith(
      'Gemini vertex',
      'https://gemini.example.test',
      'AIza-test',
      'gemini-2.5-pro',
      '',
      expect.objectContaining({ apiFormat: 'vertex_ai_v1' })
    )
  })

  it('maps legacy OMP response aliases onto the provider API selector', () => {
    const config = channelPanelFactories.omp()

    expect(config.mapChannelToForm({
      providerApi: 'responses',
      gatewaySourceType: 'codex'
    }).providerApi).toBe('openai-codex-responses')
    expect(config.mapChannelToForm({
      providerApi: 'responses',
      gatewaySourceType: 'openai_compatible'
    }).providerApi).toBe('openai-responses')
    expect(config.mapChannelToForm({ providerApi: 'responses' }).providerApi)
      .toBe('openai-responses')
    expect(config.mapChannelToForm({
      wireApi: 'responses',
      gatewaySourceType: 'codex'
    }).providerApi).toBe('openai-codex-responses')
    expect(config.mapChannelToForm({ wireApi: 'responses' }).providerApi)
      .toBe('openai-responses')
    expect(config.mapChannelToForm({
      providerApi: 'anthropic-messages',
      gatewaySourceType: 'claude'
    }).providerApi).toBe('anthropic-messages')
  })

  it('derives the OMP gateway source from the provider API on save', async () => {
    const config = channelPanelFactories.omp()
    const cases = [
      ['openai-codex-responses', 'codex'],
      ['openai-responses', 'openai_compatible'],
      ['anthropic-messages', 'claude'],
      ['google-generative-ai', 'gemini'],
      ['openai-completions', 'openai_compatible']
    ]

    for (const [providerApi, gatewaySourceType] of cases) {
      await config.api.update({ id: 'omp-format' }, {
        ...config.getInitialForm(),
        name: 'OMP format',
        providerKey: 'omp-format',
        baseUrl: 'https://omp.example.test/v1',
        apiKey: 'sk-omp',
        providerApi,
        gatewaySourceType: 'codex'
      })
      expect(updateOmpChannel.mock.calls.at(-1)[1]).toEqual(expect.objectContaining({
        providerApi,
        gatewaySourceType
      }))
    }
  })

  it('switches a legacy OMP Codex responses channel to standard responses on save', async () => {
    const config = channelPanelFactories.omp()
    const channel = {
      id: 'legacy-omp-codex',
      name: 'Legacy OMP Codex',
      providerKey: 'legacy-omp-codex',
      baseUrl: 'https://legacy-omp.example.test/v1',
      apiKey: 'sk-legacy-omp',
      providerApi: 'responses',
      gatewaySourceType: 'codex'
    }

    const form = config.mapChannelToForm(channel)
    expect(form.providerApi).toBe('openai-codex-responses')

    form.providerApi = 'openai-responses'
    await config.api.update(channel, form)

    expect(updateOmpChannel).toHaveBeenCalledWith(
      'legacy-omp-codex',
      expect.objectContaining({
        providerApi: 'openai-responses',
        gatewaySourceType: 'openai_compatible'
      })
    )
  })

  it('exposes model metadata editors for DSH and OpenCode', () => {
    for (const platform of ['dsh', 'opencode']) {
      const config = channelPanelFactories[platform]()
      const field = config.formSections
        .flatMap(section => section.fields)
        .find(item => item.type === 'model-definitions')

      expect(field).toEqual(expect.objectContaining({ key: 'modelDefinitionsJson' }))
      expect(field.validate('[{"id":"model-a","contextWindow":0}]')).toContain('contextWindow')
      expect(field.validate('[{"id":"model-a","input":["text"]}]')).toBe('')
    }

    const opencodeField = channelPanelFactories.opencode().formSections
      .flatMap(section => section.fields)
      .find(item => item.type === 'model-definitions')
    const dshField = channelPanelFactories.dsh().formSections
      .flatMap(section => section.fields)
      .find(item => item.type === 'model-definitions')

    expect(opencodeField.validate('[{"id":"model-b","contextWindow":1000}]')).toContain('同时配置')
    expect(opencodeField.validate('[{"id":"model-b","contextWindow":1000,"maxTokens":10}]')).toBe('')
    expect(dshField.validate('[{"id":"model-b","contextWindow":1000.5}]')).toContain('正整数')
    expect(dshField.validate('[{"id":"model-b","reasoningEfforts":{"turbo":"turbo"}}]')).toContain('不支持档位')
    expect(dshField.validate('[{"id":"model-b","reasoningEfforts":{"off":null}}]')).toContain('至少需要一个')
    expect(dshField.validate('[{"id":"model-b","reasoningEfforts":{"high":""}}]')).toContain('必须是字符串')
    expect(dshField.validate('[{"id":"model-b","reasoningEfforts":{"high":"high"}}]')).toBe('')
  })

  it('saves DSH definitions merged with the selected model list', async () => {
    const config = channelPanelFactories.dsh()
    const form = {
      ...config.getInitialForm(),
      name: 'Metadata provider',
      providerKey: 'metadata-provider',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-metadata',
      model: 'model-a',
      models: ['model-a', 'model-b'],
      modelDefinitionsJson: JSON.stringify([
        { id: 'model-a', contextWindow: 64000, maxTokens: 8192 }
      ])
    }

    await config.api.create(form)

    expect(createDshChannel).toHaveBeenCalledWith(expect.objectContaining({
      models: [
        expect.objectContaining({ id: 'model-a', contextWindow: 64000, maxTokens: 8192 }),
        'model-b'
      ]
    }))
  })

  it('saves OpenCode model metadata definitions', async () => {
    const config = channelPanelFactories.opencode()
    const form = {
      ...config.getInitialForm(),
      name: 'Metadata provider',
      providerKey: 'metadata-provider',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-metadata',
      model: 'model-a',
      modelDefinitionsJson: JSON.stringify([
        { id: 'model-a', reasoning: true, input: ['text', 'image'] }
      ])
    }

    await config.api.create(form)

    expect(createOpenCodeChannel).toHaveBeenCalledWith(
      'Metadata provider',
      'https://api.example.test/v1',
      'sk-metadata',
      expect.objectContaining({
        models: [{ id: 'model-a', reasoning: true, input: ['text', 'image'] }]
      })
    )
  })

  it('keeps DSH credentials and model fields in basic information', () => {
    const config = channelPanelFactories.dsh()
    const sections = config.formSections
    const fields = sections.flatMap(section => section.fields)
    const basicFields = sections.find(section => section.title === '基本信息').fields
    const basicKeys = basicFields.map(field => field.key)

    expect(sections.map(section => section.title)).toEqual([
      '基本信息',
      '模型 Metadata',
      '模型重定向',
      '调度配置'
    ])
    expect(fields.some(field => field.label === '认证方式')).toBe(false)
    expect(config.getInitialForm().authMode).toBeUndefined()
    expect(basicKeys).not.toContain('websiteUrl')
    expect(basicKeys).toEqual(expect.arrayContaining(['apiKey', 'model', 'models', 'speedTestModel']))
    expect(fields.find(field => field.key === 'apiKey')).toEqual(expect.objectContaining({
      required: true,
      type: 'password'
    }))
  })

  it('uses live DSH models before the offline catalog for unsaved channels', async () => {
    fetchDshModelsFromConfig.mockResolvedValueOnce({
      models: ['remote-model', 'catalog-model'],
      supported: true,
      fallbackUsed: false
    })
    const config = channelPanelFactories.dsh()
    const form = {
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'secret',
      providerApi: 'openai-completions',
      availableModels: [],
      models: [],
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }

    await config.fetchModelsForChannel(null, form)

    expect(fetchDshModelsFromConfig).toHaveBeenCalledWith(form, { forceRefresh: false })
    expect(form.availableModels.map(option => option.value)).toEqual([
      'remote-model',
      'catalog-model',
      'fallback-model'
    ])
    expect(config.mapChannelToForm({ models: [{ id: 'persisted-model' }] }).models)
      .toEqual(['persisted-model'])

    await config.api.create({
      ...config.getInitialForm(),
      name: 'DSH test',
      providerKey: 'dsh-test',
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      model: 'remote-model',
      models: ['remote-model']
    })
    expect(createDshChannel).toHaveBeenCalledWith(expect.objectContaining({ models: ['remote-model'] }))
  })

  it('restores model settings from legacy extra data for every CLI', async () => {
    const cases = [
      ['claude', fetchClaudeChannels],
      ['codex', fetchCodexChannels],
      ['gemini', fetchGeminiChannels],
      ['opencode', fetchOpenCodeChannels],
      ['omp', fetchOmpChannels]
    ]

    for (const [platform, fetchMock] of cases) {
      fetchMock.mockReset().mockResolvedValueOnce({
        channels: [{
          id: `${platform}-legacy`,
          extra: { modelRedirects: [{ from: 'source', to: 'target' }] }
        }]
      })
      const result = await channelPanelFactories[platform]().api.fetch()
      const channels = platform === 'omp' ? result.channels : result
      expect(channels[0].modelRedirects).toEqual([{ from: 'source', to: 'target' }])
    }
  })

  it('converts structured model-list errors to the redirect editor prompt text', async () => {
    fetchChannelModels.mockRejectedValueOnce({
      response: { data: { error: { status: 'unsupported', operation: 'models' } } }
    })
    const form = {
      apiFormat: 'anthropic-messages',
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }

    await channelPanelFactories.claude().fetchModelsForChannel('claude-1', form)

    expect(form.modelsFetchError).toBe('当前 CLI 暂不支持该操作')
    expect(resolveErrorMessage({ error: { status: 'unsupported' } })).toBe('当前 CLI 暂不支持该操作')
  })



  it('uses the offline snapshot for OpenCode when no base URL is configured', async () => {
    const form = {
      presetId: 'openrouter',
      baseUrl: '',
      gatewaySourceType: 'openai_compatible',
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }

    await channelPanelFactories.opencode().fetchModelsForChannel('', form)

    expect(form.availableModels).toEqual([
      { label: 'deepseek/deepseek-v4-pro', value: 'deepseek/deepseek-v4-pro' }
    ])
    expect(probeOpenCodeChannelModels).not.toHaveBeenCalled()
  })

  it('uses the offline snapshot for OMP when no base URL is configured', async () => {
    const form = {
      baseUrl: '',
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }

    await channelPanelFactories.omp().fetchModelsForChannel('', form)

    expect(form.availableModels).toEqual([
      { label: 'deepseek/deepseek-v4-pro', value: 'deepseek/deepseek-v4-pro' }
    ])
    expect(probeOmpChannelModels).not.toHaveBeenCalled()
  })

  it('keeps the offline OMP catalog when a live probe returns no models', async () => {
    fetchOmpChannelModels.mockResolvedValue({ models: [] })
    const form = {
      baseUrl: 'http://127.0.0.1:20092',
      availableModels: [],
      modelsFetching: false,
      modelsFetchError: null,
      modelsFetchErrorHint: null
    }

    await channelPanelFactories.omp().fetchModelsForChannel('channel-id', form)

    expect(form.availableModels).toEqual([
      { label: 'deepseek/deepseek-v4-pro', value: 'deepseek/deepseek-v4-pro' }
    ])
    expect(form.modelsFetchError).toBe('无法自动获取模型列表')
    expect(form.modelsFetchErrorHint).toBe('已使用 Models.dev 离线模型列表')
  })

  it('passes the visible OMP model options to metadata lookup', async () => {
    const form = {
      providerKey: '',
      model: '',
      speedTestModel: '',
      allowedModels: [],
      availableModels: [{ label: 'deepseek/deepseek-v4-pro', value: 'deepseek/deepseek-v4-pro' }],
      modelDefinitionsJson: '[]'
    }

    await channelPanelFactories.omp().fetchModelMetadataForChannel(form)

    expect(fetchOmpCatalogMetadata).toHaveBeenCalledWith('', expect.objectContaining({
      availableModels: ['deepseek/deepseek-v4-pro']
    }))
    expect(form.modelDefinitionsJson).toContain('deepseek/deepseek-v4-pro')
    expect(form.modelMetadataStatus).toBe('已读取 1 个模型（Models.dev 离线快照）')
  })

  it('uses selected OMP models instead of the full visible list for metadata lookup', async () => {
    const form = {
      providerKey: 'omp-oauth',
      model: '',
      speedTestModel: '',
      allowedModels: ['gpt-5.6-luna', 'gpt-5.6-sol'],
      availableModels: [
        { label: 'gpt-5.6-luna', value: 'gpt-5.6-luna' },
        { label: 'gpt-5.6-sol', value: 'gpt-5.6-sol' },
        { label: 'gpt-5.5', value: 'gpt-5.5' }
      ],
      modelDefinitionsJson: '[]'
    }

    await channelPanelFactories.omp().fetchModelMetadataForChannel(form)

    expect(fetchOmpCatalogMetadata).toHaveBeenCalledWith('omp-oauth', expect.objectContaining({
      allowedModels: ['gpt-5.6-luna', 'gpt-5.6-sol'],
      availableModels: []
    }))
  })

  it('upgrades saved OMP catalog rows without undoing custom limits, costs or effort choices', async () => {
    const config = channelPanelFactories.omp()
    const channel = {
      id: 'existing-omp',
      providerKey: 'openai_pro',
      model: 'gpt-6.3-astra:max',
      models: [
        {
          id: 'gpt-6.3-astra', provider: 'openai', sourceId: 'openai/gpt-6.3-astra', toolTypes: ['omp'],
          limit: { context: 64000, output: 8000 }, pricing: { input: 1, output: 2, cacheRead: 0, cacheCreation: 3 },
          reasoning: true, reasoningLevels: ['off', 'auto', 'low', 'max'], compat: { supportsStore: false }
        },
        { id: 'gpt-6-luna', reasoning: false },
        { id: 'local', thinking: { mode: 'effort', efforts: ['high'], defaultLevel: 'high' } }
      ]
    }
    const form = config.mapChannelToForm(channel)
    const thinking = { mode: 'effort', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high' }
    fetchOmpCatalogMetadata.mockResolvedValue({
      models: [
        { id: 'gpt-6.3-astra', contextWindow: 1050000, maxTokens: 128000, reasoning: true, thinking },
        { id: 'gpt-6-luna', reasoning: true, thinking },
        { id: 'gpt-6.2-sol', reasoning: true, thinking }
      ],
      warnings: []
    })
    await config.fetchModelMetadataForChannel(form)
    const models = JSON.parse(form.modelDefinitionsJson)
    expect(models).toEqual([
      {
        id: 'gpt-6.3-astra', contextWindow: 64000, maxTokens: 8000,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 3 },
        reasoning: true, thinking: { mode: 'effort', efforts: ['low', 'max'] }, compat: { supportsStore: false }
      },
      { id: 'gpt-6-luna', reasoning: false },
      { id: 'gpt-6.2-sol', reasoning: true, thinking },
      channel.models[2]
    ])
    expect(form.model).toBe('gpt-6.3-astra:max')
    await config.api.update(channel, form)
    expect(updateOmpChannel).toHaveBeenCalledWith(channel.id, expect.objectContaining({ models }))
  })

  it('refreshes the previous Astra effort list for Codex while keeping the selector and explicit defaults', async () => {
    const config = channelPanelFactories.omp()
    const id = 'gpt-6.3-astra'
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
    const form = config.mapChannelToForm({
      providerKey: 'openai-codex', providerApi: 'openai-codex-responses',
      model: id + ':persistent', allowedModels: [id],
      models: [{ id, reasoning: true, thinking: { mode: 'effort', efforts, defaultLevel: 'medium' } }]
    })
    fetchOmpCatalogMetadata.mockResolvedValue({
      models: [{ id, reasoning: true, thinking: { mode: 'effort', efforts: [...efforts, 'persistent'], defaultLevel: 'high' } }]
    })
    await config.fetchModelMetadataForChannel(form)
    expect(fetchOmpCatalogMetadata).toHaveBeenCalledWith('openai-codex', expect.objectContaining({
      providerApi: 'openai-codex-responses'
    }))
    expect(JSON.parse(form.modelDefinitionsJson)).toEqual([{
      id, reasoning: true, thinking: { mode: 'effort', efforts: [...efforts, 'persistent'], defaultLevel: 'medium' }
    }])
    expect(form.model).toBe(id + ':persistent')
    form.modelDefinitionsJson = JSON.stringify([{ id: id + ':persistent', reasoningLevels: ['low', 'persistent'] }])
    await config.fetchModelMetadataForChannel(form)
    expect(JSON.parse(form.modelDefinitionsJson)).toEqual([{
      id, reasoning: true, thinking: { mode: 'effort', efforts: ['low', 'persistent'] }
    }])
    const field = config.formSections.flatMap(section => section.fields).find(item => item.type === 'model-definitions')
    expect(field.validate(JSON.stringify([{
      id, thinking: { mode: 'effort', efforts: ['high', 'persistent'], defaultLevel: 'persistent' }
    }]))).toContain('defaultLevel')
  })

  it('autofills DSH and OpenCode metadata from the offline catalog', async () => {
    fetchChannelCatalogMetadata.mockImplementation((platform, payload) => Promise.resolve({
      models: [{
        id: payload.model,
        name: 'DeepSeek V4 Pro',
        limit: { context: 1000000, output: 384000 },
        input: ['text'],
        reasoning: true
      }],
      warnings: [],
      source: { name: 'models.dev' }
    }))

    for (const [platform, modelListKey] of [['dsh', 'models'], ['opencode', 'allowedModels']]) {
      const config = channelPanelFactories[platform]()
      const form = {
        ...config.getInitialForm(),
        providerKey: 'deepseek',
        model: 'deepseek/deepseek-v4-pro',
        [modelListKey]: ['deepseek/deepseek-v4-pro'],
        modelDefinitionsJson: '[]'
      }

      await config.fetchModelMetadataForChannel(form)

      expect(fetchChannelCatalogMetadata).toHaveBeenCalledWith(platform, expect.objectContaining({
        providerKey: 'deepseek',
        model: 'deepseek/deepseek-v4-pro',
        allowedModels: ['deepseek/deepseek-v4-pro'],
        availableModels: []
      }))
      expect(JSON.parse(form.modelDefinitionsJson)).toEqual([
        expect.objectContaining({
          id: 'deepseek/deepseek-v4-pro',
          limit: { context: 1000000, output: 384000 },
          reasoning: true
        })
      ])
      expect(form.modelMetadataStatus).toBe('已读取 1 个模型（Models.dev 离线快照）')
    }
  })

  it('merges catalog metadata without replacing existing definitions', async () => {
    fetchChannelCatalogMetadata.mockResolvedValue({
      models: [{
        id: 'deepseek/deepseek-v4-pro',
        limit: { context: 1000000, output: 384000 },
        reasoning: true
      }],
      warnings: [],
      source: { name: 'models.dev' }
    })
    const config = channelPanelFactories.dsh()
    const form = {
      ...config.getInitialForm(),
      providerKey: 'deepseek',
      models: ['deepseek/deepseek-v4-pro'],
      modelDefinitionsJson: JSON.stringify([
        { id: 'deepseek/deepseek-v4-pro', contextWindow: 64000 },
        { id: 'local-only-model', contextWindow: 32000, maxTokens: 4096 }
      ])
    }

    await config.fetchModelMetadataForChannel(form)

    expect(JSON.parse(form.modelDefinitionsJson)).toEqual([
      expect.objectContaining({
        id: 'deepseek/deepseek-v4-pro',
        contextWindow: 64000,
        limit: expect.any(Object)
      }),
      expect.objectContaining({
        id: 'local-only-model',
        contextWindow: 32000,
        maxTokens: 4096
      })
    ])
  })

  it('creates native OAuth channels from explicit auth fields', async () => {
    const authRef = {
      credentialId: 'credential-1',
      providerId: 'native',
      accountId: 'account-1',
      identityKey: 'account-1',
      accountEmail: 'user@example.com'
    }
    const cases = [
      ['claude', 'claude', () => createClaudeChannel.mock.calls.at(-1)[4]],
      ['codex', 'codex', () => createCodexChannel.mock.calls.at(-1)[5]],
      ['gemini', 'gemini', () => createGeminiChannel.mock.calls.at(-1)[5]]
    ]

    for (const [platform, providerId, payloadOf] of cases) {
      const config = channelPanelFactories[platform]()
      const form = {
        ...config.getInitialForm(),
        name: `${platform} OAuth`,
        authMode: 'oauth',
        authRef: { ...authRef, providerId },
        authSource: 'synced-local',
        authStatus: 'available',
        oauthProviderId: providerId,
        ...(platform === 'claude' ? { apiFormat: 'openai-responses' } : {}),
        ...(platform === 'gemini' ? { apiFormat: 'vertex_ai_v1' } : {}),
      }

      await config.api.create(form)

      expect(payloadOf(form)).toEqual(expect.objectContaining({
        authMode: 'oauth',
        authRef: expect.objectContaining({
          credentialId: 'credential-1',
          providerId,
          accountId: 'account-1'
        }),
        oauthProviderId: providerId
      }))
      if (platform === 'claude') {
        expect(payloadOf(form).gatewaySourceType).toBe('claude')
      }
      if (platform === 'gemini') {
        expect(payloadOf(form).apiFormat).toBe('gemini_api')
        await config.api.update({ id: 'gemini-oauth' }, form)
        expect(updateGeminiChannel).toHaveBeenCalledWith('gemini-oauth', expect.objectContaining({
          authMode: 'oauth', apiFormat: 'gemini_api'
        }))
      }
    }
  })

  it('keeps OpenCode OAuth preset visibility and isolation unchanged', () => {
    const config = channelPanelFactories.opencode()
    const form = config.onPresetChange('opencode_oauth', config.getInitialForm())
    const fields = config.formSections.flatMap(section => section.fields)
    expect(form).toEqual(expect.objectContaining({
      authMode: 'oauth', baseUrl: '', apiKey: '', oauthProviderId: 'openai-codex'
    }))
    expect(fields.find(field => field.type === 'channel-auth').showWhen(form)).toBe(true)
    for (const field of fields.filter(item => ['baseUrl', 'apiKey', 'providerKey', 'websiteUrl', 'speedTestModel'].includes(item.key))) {
      expect(field.showWhen(form)).toBe(false)
    }
    expect(config.getPresetById('omp_oauth')).toBeUndefined()
    expect(config.getPresetById('omp_oauth_gateway')).toBeUndefined()
  })

  it('keeps OpenCode OAuth fields when creating a channel', async () => {
    const config = channelPanelFactories.opencode()
    const form = {
      ...config.onPresetChange('opencode_oauth', config.getInitialForm()),
      name: 'OpenCode OAuth',
      authRef: {
        credentialId: 'credential-1',
        providerId: 'openai-codex',
        accountId: 'account-1',
        identityKey: 'account-1',
        accountEmail: 'user@example.com'
      },
      authSource: 'synced-local',
      authStatus: 'available'
    }

    await config.api.create(form)

    expect(createOpenCodeChannel).toHaveBeenCalledWith(
      'OpenCode OAuth',
      '',
      '',
      expect.objectContaining({
        authMode: 'oauth',
        authRef: expect.objectContaining({
          credentialId: 'credential-1',
          providerId: 'openai-codex',
          accountId: 'account-1'
        }),
        authSource: 'synced-local',
        oauthProviderId: 'openai-codex'
      })
    )
  })

  it('preserves imported OMP OAuth gateway credentials when editing a channel', async () => {
    const config = channelPanelFactories.omp()
    const form = {
      name: 'Codex OAuth',
      providerKey: 'openai-codex',
      baseUrl: 'http://127.0.0.1:4000',
      apiKey: 'gateway-token',
      authMode: 'oauth',
      oauthGatewayMode: true,
      authRef: {
        credentialId: 'credential-2',
        providerId: 'openai-codex',
        accountId: '2',
        identityKey: 'second@example.com',
        accountEmail: 'se***d@example.com'
      },
      authSource: 'synced-local',
      authStatus: 'available',
      oauthProviderId: 'openai-codex',
      transport: 'pi-native'
    }

    await config.api.update({ id: 'omp-oauth' }, form)

    expect(updateOmpChannel).toHaveBeenCalledWith(
      'omp-oauth',
      expect.objectContaining({
        baseUrl: 'http://127.0.0.1:4000',
        apiKey: 'gateway-token',
        authMode: 'oauth',
        authRef: expect.objectContaining({ credentialId: 'credential-2', accountId: '2' }),
        authSource: 'synced-local',
        oauthProviderId: 'openai-codex',
        transport: 'pi-native',
        providerConfig: { transport: 'pi-native' }
      })
    )
  })


  it('sends the selected OMP native OAuth credential without a gateway transport', async () => {
    const config = channelPanelFactories.omp()
    const authRef = {
      credentialId: 'credential-1',
      providerId: 'anthropic',
      accountId: 'account-1',
      identityKey: 'account-1',
      accountEmail: 'user@example.com'
    }
    const form = {
      ...config.getInitialForm(),
      name: 'OMP Anthropic OAuth',
      authMode: 'oauth',
      oauthGatewayMode: false,
      oauthProviderId: 'anthropic',
      authRef,
      authSource: 'synced-local',
      authStatus: 'available',
      model: 'gpt-5.6-luna'
    }

    await config.api.create(form)

    const payload = createOmpChannel.mock.calls.at(-1)[3]
    expect(payload).toEqual(expect.objectContaining({
      authMode: 'oauth',
      authRef: expect.objectContaining({
        credentialId: 'credential-1',
        providerId: 'anthropic',
        accountId: 'account-1'
      }),
      authSource: 'synced-local',
      oauthProviderId: 'anthropic',
      model: 'gpt-5.6-luna'
    }))
    expect(payload.transport).toBe('')

    const mapped = config.mapChannelToForm({
      ...form,
      authRef,
      authSource: 'synced-local',
      authStatus: 'available'
    })
    expect(mapped).toEqual(expect.objectContaining({
      authMode: 'oauth',
      oauthGatewayMode: false,
      authRef: expect.objectContaining({ credentialId: 'credential-1', accountId: 'account-1' }),
      authSource: 'synced-local',
      authStatus: 'available'
    }))
  })
})
