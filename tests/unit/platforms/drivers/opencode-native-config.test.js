'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const nativeConfig = require('../../../../src/platforms/drivers/opencode/native-config-implementation');

describe('OpenCode native config model metadata', () => {
  let configDir;

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-opencode-'));
    nativeConfig.configure({
      pathContext: { customized: true, native: { config: configDir } }
    });
  });

  afterEach(() => {
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  function writeChannel(definitions, extras = {}) {
    const model = extras.model || definitions[0].id;
    nativeConfig.setChannelConfig({
      name: 'Metadata channel',
      providerKey: 'metadata',
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-test',
      ...extras,
      model,
      models: definitions
    });
    return nativeConfig.readConfig(nativeConfig.selectConfigPath())
      .provider.metadata.models[model];
  }

  test('writes explicit context window, reasoning and input modalities', () => {
    const entry = writeChannel([{
      id: 'custom-model',
      contextWindow: 64000,
      maxTokens: 8192,
      reasoning: true,
      input: ['text', 'image']
    }]);

    expect(entry).toEqual(expect.objectContaining({
      limit: { context: 64000, output: 8192 },
      reasoning: true,
      modalities: { input: ['text', 'image'] }
    }));
  });

  test('falls back to Models.dev metadata for known models', () => {
    const entry = writeChannel([{ id: 'gpt-5.4' }]);

    expect(entry.limit).toEqual({ context: 1050000, output: 128000 });
    expect(entry.reasoning).toBe(true);
    expect(entry.modalities.input).toEqual(expect.arrayContaining(['text', 'image']));
  });

  test('omits limit unless both context and output are known', () => {
    const entry = writeChannel([{ id: 'unknown-model-metadata', contextWindow: 32000 }]);

    expect(entry).toEqual({ name: 'unknown-model-metadata' });
  });

  test('drops fractional token limits that the native schemas reject', () => {
    const entry = writeChannel([{
      id: 'unknown-model-fractional',
      contextWindow: 32000.5,
      maxTokens: 4096.5
    }]);

    expect(entry).toEqual({ name: 'unknown-model-fractional' });
  });
});

describe('OpenCode direct mode native providers and model references', () => {
  let configDir;

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-opencode-direct-'));
    nativeConfig.configure({
      pathContext: { customized: true, native: { config: configDir } }
    });
  });

  afterEach(() => {
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  function configPath() {
    return path.join(configDir, 'opencode.json');
  }

  function writeConfig(value) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(value, null, 2), 'utf8');
  }

  function readConfig() {
    return nativeConfig.readConfig(configPath());
  }

  function channel(overrides = {}) {
    return {
      id: 'alpha',
      name: 'Alpha',
      providerKey: 'ctx-alpha',
      baseUrl: 'https://alpha.example.com/v1',
      apiKey: 'channel-key',
      model: 'gpt-4o',
      models: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }],
      ...overrides
    };
  }

  test.each(['alpha', 'ctx-alpha'])('migrates legacy managed providers for channel %s and preserves references', (providerKey) => {
    writeConfig({
      $schema: 'https://opencode.ai/config.json',
      mcp: { demo: { type: 'local', command: ['echo'] } },
      model: 'ctx-alpha/gpt-4o',
      small_model: 'ctx-alpha/gpt-4o-mini',
      enabled_providers: ['ctx-alpha', 'manual', 'ctx-stale'],
      disabled_providers: ['manual'],
      agent: {
        build: { model: 'ctx-alpha/gpt-4o', temperature: 0.2 },
        plan: { model: 'manual/plan-model' }
      },
      commands: { review: { model: 'ctx-alpha/gpt-4o' } },
      provider: {
        manual: {
          options: { baseURL: 'https://manual.example.com/v1', apiKey: 'manual-key' },
          models: { 'manual-model': { name: 'manual-model' } }
        },
        'ctx-alpha': {
          __ctx_managed__: true,
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://stale.example.com/v1', apiKey: 'stale-key' }
        },
        'ctx-stale': {
          __ctx_managed__: true,
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://stale.example.com/v1', apiKey: 'stale-key' }
        }
      }
    });

    const result = nativeConfig.setChannelsConfig([channel({ providerKey })]);
    const config = readConfig();

    expect(result.providers).toEqual([
      expect.objectContaining({ providerKey: 'alpha', channelId: 'alpha' })
    ]);
    expect(Object.keys(config.provider).sort()).toEqual(['alpha', 'manual']);
    expect(config.provider.alpha.options).toEqual({
      baseURL: 'https://alpha.example.com/v1',
      apiKey: 'channel-key'
    });
    expect(config.provider.alpha.__ctx_managed__).toBe(true);
    expect(config.provider.manual).toEqual({
      options: { baseURL: 'https://manual.example.com/v1', apiKey: 'manual-key' },
      models: { 'manual-model': { name: 'manual-model' } }
    });
    expect(config.mcp).toEqual({ demo: { type: 'local', command: ['echo'] } });
    expect(config.model).toBe('alpha/gpt-4o');
    expect(config.small_model).toBe('alpha/gpt-4o-mini');
    expect(config.agent).toEqual({
      build: { model: 'alpha/gpt-4o', temperature: 0.2 },
      plan: { model: 'manual/plan-model' }
    });
    expect(config.commands).toEqual({ review: { model: 'alpha/gpt-4o' } });
    expect(config.enabled_providers).toEqual(['alpha', 'manual']);
    expect(config.disabled_providers).toEqual(['manual']);

    // 重复应用必须稳定
    nativeConfig.setChannelsConfig([channel({ providerKey })]);
    expect(readConfig()).toEqual(config);
  });

  test('removes dangling references to removed managed providers but keeps user ctx-* providers', () => {
    writeConfig({
      model: 'ctx-proxy/old-model',
      small_model: 'ctx-proxy/old-small',
      agent: {
        build: { model: 'ctx-proxy/old-agent', prompt: 'keep me' },
        plan: { model: 'ctx-user/plan' }
      },
      disabled_providers: ['ctx-proxy', 'ctx-user'],
      provider: {
        'ctx-proxy': {
          options: { baseURL: 'http://127.0.0.1:20091/v1', apiKey: 'PROXY_KEY' }
        },
        'ctx-user': {
          options: { baseURL: 'https://user.example.com/v1', apiKey: 'user-key' }
        }
      }
    });

    nativeConfig.clearManagedChannelConfig();
    const config = readConfig();

    expect(config.model).toBeUndefined();
    expect(config.small_model).toBeUndefined();
    expect(config.agent.build).toEqual({ prompt: 'keep me' });
    expect(config.agent.plan).toEqual({ model: 'ctx-user/plan' });
    expect(Object.keys(config.provider)).toEqual(['ctx-user']);
    expect(config.disabled_providers).toEqual(['ctx-user']);
  });

  test('keeps user-native ctx-* providers and their references', () => {
    writeConfig({
      small_model: 'ctx-user/small',
      agent: { plan: { model: 'ctx-user/plan' } },
      provider: {
        'ctx-user': {
          options: { baseURL: 'https://user.example.com/v1', apiKey: 'user-key' }
        }
      }
    });

    nativeConfig.setChannelsConfig([channel()]);
    const config = readConfig();

    expect(Object.keys(config.provider).sort()).toEqual(['alpha', 'ctx-user']);
    expect(config.provider['ctx-user']).toEqual({
      options: { baseURL: 'https://user.example.com/v1', apiKey: 'user-key' }
    });
    expect(config.small_model).toBe('ctx-user/small');
    expect(config.agent.plan).toEqual({ model: 'ctx-user/plan' });
  });

  test('migrates a legacy ctx-* provider key when writing one channel', () => {
    writeConfig({
      model: 'ctx-alpha/gpt-4o',
      small_model: 'ctx-alpha/gpt-4o',
      provider: {
        'ctx-alpha': {
          __ctx_managed__: true,
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: 'https://stale.example.com/v1', apiKey: 'stale-key' }
        }
      }
    });

    const result = nativeConfig.setChannelConfig(channel());
    const config = readConfig();

    expect(result.providerKey).toBe('alpha');
    expect(Object.keys(config.provider)).toEqual(['alpha']);
    expect(config.model).toBe('alpha/gpt-4o');
    expect(config.small_model).toBe('alpha/gpt-4o');
  });

  test.each([
    ['local', 'http://127.0.0.1:11434/v1', 'ollama-key'],
    ['remote', 'https://ctx-proxy.example.com/v1', 'remote-key']
  ])('preserves user-owned %s ctx-proxy providers and references across cleanup paths', (label, baseUrl, apiKey) => {
    const userProvider = {
      options: { baseURL: baseUrl, apiKey },
      models: { 'user-model': { name: 'user-model' } }
    };
    const writeUserConfig = () => writeConfig({
      model: 'ctx-proxy/user-model',
      small_model: 'ctx-proxy/user-small',
      agent: { build: { model: 'ctx-proxy/user-agent' } },
      command: { review: { model: 'ctx-proxy/user-command' } },
      provider: { 'ctx-proxy': userProvider }
    });

    const actions = [
      { name: 'setChannelsConfig', run: () => nativeConfig.setChannelsConfig([channel()]), model: 'ctx-proxy/user-model' },
      { name: 'setChannelConfig', run: () => nativeConfig.setChannelConfig(channel()), model: 'alpha/gpt-4o' },
      { name: 'clearManagedChannelConfig', run: () => nativeConfig.clearManagedChannelConfig(), model: 'ctx-proxy/user-model' }
    ];

    for (const action of actions) {
      writeUserConfig();
      action.run();
      const config = readConfig();

      expect(config.provider['ctx-proxy']).toEqual(userProvider);
      expect(config.model).toBe(action.model);
      expect(config.small_model).toBe('ctx-proxy/user-small');
      expect(config.agent).toEqual({ build: { model: 'ctx-proxy/user-agent' } });
      expect(config.command).toEqual({ review: { model: 'ctx-proxy/user-command' } });
    }
  });

  test('keeps a manually selected user provider model when stale proxy providers are removed', () => {
    writeConfig({
      model: 'my-local/qwen',
      small_model: 'my-local/qwen-small',
      provider: {
        'my-local': {
          options: { baseURL: 'http://127.0.0.1:1234/v1', apiKey: 'lm-key' },
          models: { qwen: { name: 'qwen' } }
        },
        'ctx-stale': {
          options: { baseURL: 'http://127.0.0.1:20091/v1', apiKey: 'PROXY_KEY' },
          models: { 'stale-model': { name: 'stale-model' } }
        }
      }
    });

    nativeConfig.setChannelsConfig([channel()]);
    const config = readConfig();

    expect(config.model).toBe('my-local/qwen');
    expect(config.small_model).toBe('my-local/qwen-small');
    expect(config.provider['my-local'].options).toEqual({
      baseURL: 'http://127.0.0.1:1234/v1',
      apiKey: 'lm-key'
    });
    expect(config.provider['ctx-stale']).toBeUndefined();
    expect(config.provider.alpha.options).toEqual({
      baseURL: 'https://alpha.example.com/v1',
      apiKey: 'channel-key'
    });
  });

  test('keeps user-native provider names that share a sanitized key and stays idempotent', () => {
    writeConfig({
      provider: {
        alpha: {
          options: { baseURL: 'https://native.example.com/v1', apiKey: 'native-key' }
        }
      }
    });

    const first = nativeConfig.setChannelsConfig([channel({ providerKey: 'alpha' })]);
    const firstConfig = readConfig();
    const second = nativeConfig.setChannelsConfig([channel({ providerKey: 'alpha' })]);
    const secondConfig = readConfig();

    expect(first.providers.map(item => item.providerKey)).toEqual(['alpha-2']);
    expect(second.providers.map(item => item.providerKey)).toEqual(['alpha-2']);
    expect(secondConfig).toEqual(firstConfig);
    expect(secondConfig.provider.alpha).toEqual({
      options: { baseURL: 'https://native.example.com/v1', apiKey: 'native-key' }
    });
    expect(secondConfig.provider['alpha-2'].options).toEqual({
      baseURL: 'https://alpha.example.com/v1',
      apiKey: 'channel-key'
    });
  });
});
