const fs = require('fs');
const os = require('os');
const path = require('path');

const PATHS_MODULE = require.resolve('../../../src/config/paths');
const OMP_CONFIG_MODULE = require.resolve('../../../src/platforms/drivers/omp/config');
const OMP_SETTINGS_MODULE = require.resolve('../../../src/platforms/drivers/omp/native-config-implementation');
const OMP_CHANNELS_MODULE = require.resolve('../../../src/platforms/drivers/omp/channels-implementation');
const CHANNEL_SYNC_MODULE = require.resolve('../../../src/server/services/channel-sync-utils');
const GENERATED_ROUTE = 'http://127.0.0.1:20092/omp/aaaaaaaaaaaaaaaaaaaaaaaa';
const GENERATED_KEY = `ctx_${'b'.repeat(40)}`;

let testDir;
let channelsPath;
let ompAgentDir;
let gatewaySecretPath;
let originalPathEnv;
let modelsConfig;
let settingsConfig;
let service;
let writeManagedOmpProviders;
let removeManagedOmpProviders;
let isManagedOmpProvidersActive;

function normalizeProviderId(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    || 'coding-tool-x';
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

function injectStubs() {
  require.cache[PATHS_MODULE] = {
    id: PATHS_MODULE,
    filename: PATHS_MODULE,
    loaded: true,
    exports: {
      PATHS: {
        channels: {
          omp: channelsPath
        },
        activeChannel: {
          omp: path.join(testDir, 'active-omp.json')
        },
        ompGatewaySecret: gatewaySecretPath
      },
      ensureStorageDirMigrated: vi.fn()
    }
  };

  require.cache[OMP_CONFIG_MODULE] = {
    id: OMP_CONFIG_MODULE,
    filename: OMP_CONFIG_MODULE,
    loaded: true,
    exports: {
      getOmpPaths: vi.fn(() => ({
        agentDir: ompAgentDir,
        modelsYml: path.join(ompAgentDir, 'models.yml'),
        settings: path.join(ompAgentDir, 'config.yml')
      }))
    }
  };

  require.cache[OMP_SETTINGS_MODULE] = {
    id: OMP_SETTINGS_MODULE,
    filename: OMP_SETTINGS_MODULE,
    loaded: true,
    exports: {
      writeManagedOmpProviders,
      removeManagedOmpProviders,
      isManagedOmpProvidersActive,
      getLastManagedOmpSyncResult: vi.fn(() => null),
      readModelsConfig: vi.fn(() => modelsConfig),
      readOmpSettingsConfig: vi.fn(() => settingsConfig),
      getChannelConfiguredProviderId: vi.fn(channel => (
        `ctx-${normalizeProviderId(channel.providerKey || channel.provider || channel.name || channel.id)}`
      )),
      normalizeProviderId,
      normalizeProviderApi
    }
  };
}

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-ch-'));
  channelsPath = path.join(testDir, 'channels', 'omp.json');
  gatewaySecretPath = path.join(testDir, 'runtime', 'omp-gateway-secret');
  ompAgentDir = path.join(testDir, 'agent');
  fs.mkdirSync(ompAgentDir, { recursive: true });
  originalPathEnv = process.env.PATH;
  modelsConfig = { providers: {} };
  settingsConfig = {};
  writeManagedOmpProviders = vi.fn();
  removeManagedOmpProviders = vi.fn();
  isManagedOmpProvidersActive = vi.fn(() => false);

  delete require.cache[OMP_CHANNELS_MODULE];
  delete require.cache[CHANNEL_SYNC_MODULE];
  delete require.cache[OMP_CONFIG_MODULE];
  injectStubs();
  service = require('../../../src/platforms/drivers/omp/channels-implementation');
});

afterEach(() => {
  delete process.env.OMP_CURRENT_KEY;
  process.env.PATH = originalPathEnv;
  fs.rmSync(testDir, { recursive: true, force: true });
  [
    OMP_CHANNELS_MODULE,
    CHANNEL_SYNC_MODULE,
    OMP_CONFIG_MODULE,
    OMP_SETTINGS_MODULE,
    PATHS_MODULE
  ].forEach((mod) => {
    delete require.cache[mod];
  });
});

function seedChannels(channels) {
  fs.mkdirSync(path.dirname(channelsPath), { recursive: true });
  fs.writeFileSync(channelsPath, JSON.stringify({ channels }, null, 2), 'utf8');
}

function makeChannel(id, overrides = {}) {
  return {
    id,
    name: id,
    providerKey: id,
    baseUrl: `https://${id}.example/v1`,
    apiKey: `${id}-key`,
    model: `${id}-model`,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  };
}

  it('preserves OAuth gateway URL, token, transport, and provider reference', () => {
    seedChannels([makeChannel('oauth-gateway', {
      providerKey: 'openai-codex',
      authMode: 'oauth',
      authRef: {
        credentialId: 'credential-2',
        providerId: 'openai-codex',
        accountId: '2',
        identityKey: 'second@example.com',
        accountEmail: 'se***d@example.com'
      },
      authSource: 'synced-local',
      oauthProviderId: 'openai-codex',
      baseUrl: 'http://127.0.0.1:4000',
      apiKey: 'gateway-token',
      transport: 'pi-native',
      providerConfig: { transport: 'pi-native' }
    })]);

    const channel = service.getChannels().channels[0];

    expect(channel).toEqual(expect.objectContaining({
      authMode: 'oauth',
      authRef: expect.objectContaining({ credentialId: 'credential-2', accountId: '2' }),
      oauthProviderId: 'openai-codex',
      baseUrl: 'http://127.0.0.1:4000',
      apiKey: 'gateway-token',
      transport: 'pi-native',
      providerConfig: { transport: 'pi-native' }
    }));
  });

describe('managed provider activation lifecycle', () => {
  it('persists native providers and selectors when handing off from managed mode', () => {
    const yaml = require('js-yaml');
    require.cache[OMP_CONFIG_MODULE].exports.ensureOmpDir = dir => fs.mkdirSync(dir, { recursive: true });
    delete require.cache[OMP_SETTINGS_MODULE];
    delete require.cache[OMP_CHANNELS_MODULE];
    const channels = require(OMP_CHANNELS_MODULE);
    const readModels = () => yaml.load(fs.readFileSync(path.join(ompAgentDir, 'models.yml'), 'utf8'));
    const readSettings = () => yaml.load(fs.readFileSync(path.join(ompAgentDir, 'config.yml'), 'utf8'));
    seedChannels([makeChannel('alpha'), makeChannel('beta')]);
    channels.enableManagedOmpMode('beta', { host: '127.0.0.1', port: 20092, secret: 'test-secret' });
    channels.syncManagedProviderExtension();
    expect(readModels().providers['ctx-beta'].baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:20092\/omp\//);

    channels.activateStaticOmpChannel('beta');
    channels.disableManagedOmpMode();

    expect(channels.isManagedOmpModeEnabled()).toBe(false);
    expect(Object.keys(readModels().providers).sort()).toEqual(['alpha', 'beta']);
    expect(readModels().providers.beta).toMatchObject({ baseUrl: 'https://beta.example/v1', apiKey: 'beta-key' });
    expect(readSettings()).toMatchObject({
      enabledModels: ['beta/beta-model', 'alpha/alpha-model'],
      modelRoles: { default: 'beta/beta-model' },
      disabledProviders: []
    });
    channels.updateChannel('alpha', { name: 'Alpha renamed' });
    expect(readSettings().modelRoles.default).toBe('beta/beta-model');
    channels.updateChannel('alpha', { enabled: false });
    expect(Object.keys(readModels().providers)).toEqual(['beta']);
    expect(readSettings().enabledModels).toEqual(['beta/beta-model']);
  });

  it('removes only managed provider entries when all static channels are disabled', () => {
    seedChannels([makeChannel('channel-a')]);

    service.disableAllChannels();

    expect(JSON.parse(fs.readFileSync(channelsPath, 'utf8')).channels[0].enabled).toBe(false);
    expect(removeManagedOmpProviders).toHaveBeenCalledTimes(1);
  });

  it('persists managed mode intent independently from ctx provider files', () => {
    expect(service.isManagedOmpModeEnabled()).toBe(false);

    service.enableManagedOmpMode('channel-a', {
      host: '127.0.0.1',
      port: 20092,
      secret: 'gateway-secret'
    });

    expect(service.isManagedOmpModeEnabled()).toBe(true);
    expect(service.loadManagedOmpActiveChannelId()).toBe('channel-a');
    expect(service.loadManagedOmpModeState()).toEqual({
      version: 2,
      activeChannelId: 'channel-a',
      gateway: {
        host: '127.0.0.1',
        port: 20092,
        secret: 'gateway-secret',
        supportedOAuthChannelIds: []
      }
    });

    service.disableManagedOmpMode();

    expect(service.isManagedOmpModeEnabled()).toBe(false);
    expect(service.loadManagedOmpActiveChannelId()).toBe(null);
  });

  it('keeps the active direct provider synchronized while managed mode is disabled', () => {
    seedChannels([
      makeChannel('channel-a', {
        models: [{ id: 'old-model' }]
      }),
      makeChannel('channel-b', { enabled: false })
    ]);

    service.updateChannel('channel-a', {
      model: 'new-model',
      models: [{ id: 'new-model' }]
    });

    expect(writeManagedOmpProviders).toHaveBeenCalledTimes(1);
    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'channel-a',
        model: 'new-model',
        models: [{ id: 'new-model' }]
      })
    ], { direct: true, knownProviderIds: ['ctx-channel-a', 'ctx-channel-b'] });
    expect(removeManagedOmpProviders).not.toHaveBeenCalled();
  });

  it('normalizes saved Codex channels to the Codex Responses provider API', () => {
    const channel = service.createChannel('Codex Edge', 'https://api.ai-edge.xyz/v1', 'edge-key', {
      providerKey: 'edge',
      gatewaySourceType: 'codex',
      providerApi: 'openai-completions',
      model: 'gpt-5.5'
    });

    expect(channel.providerApi).toBe('openai-codex-responses');
    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({
        id: channel.id,
        providerApi: 'openai-codex-responses',
        gatewaySourceType: 'codex'
      })
    ], { direct: true, knownProviderIds: ['ctx-edge'], forceManagedDefault: true });
  });

  it('accepts the empty balance token sent with synced OAuth channels', () => {
    const channel = service.createChannel('OMP OAuth', '', '', {
      providerKey: 'omp-oauth',
      authMode: 'oauth',
      authRef: {
        providerId: 'openai-codex',
        accountEmail: 'diag@example.invalid'
      },
      authSource: 'synced-local',
      authStatus: 'available',
      oauthProviderId: 'openai-codex',
      allowedModels: ['gpt-5.6-luna', 'gpt-5.6-sol'],
      models: [],
      modelMetadataMode: 'hybrid',
      balanceToken: '',
      balanceUserId: null,
      enabled: false
    });

    expect(channel).toMatchObject({
      name: 'OMP OAuth',
      authMode: 'oauth',
      authSource: 'synced-local',
      balanceToken: ''
    });
  });

  it('rejects non-empty balance tokens on OAuth channels', () => {
    expect(() => service.createChannel('OMP OAuth with token', '', '', {
      providerKey: 'omp-oauth',
      authMode: 'oauth',
      authRef: { providerId: 'openai-codex' },
      authSource: 'synced-local',
      balanceToken: 'unexpected-oauth-token',
      enabled: false
    })).toThrow('Invalid OAuth auth payload');
  });

  it('keeps managed providers synchronized while managed mode is enabled', () => {
    seedChannels([makeChannel('channel-a')]);
    const markerPath = path.join(testDir, 'active-omp.json');
    fs.writeFileSync(markerPath, JSON.stringify({
      version: 2,
      activeChannelId: 'channel-a',
      gateway: {
        host: '127.0.0.1',
        port: 20092,
        secret: 'gateway-secret'
      }
    }), 'utf8');

    service.updateChannel('channel-a', { name: 'updated' });

    expect(writeManagedOmpProviders).toHaveBeenCalledTimes(1);
    expect(writeManagedOmpProviders).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'channel-a', name: 'updated' })],
      {
        gateway: {
          host: '127.0.0.1',
          port: 20092,
          secret: 'gateway-secret'
        },
        activeChannelId: 'channel-a',
        knownProviderIds: ['ctx-channel-a']
      }
    );
  });

  it('restores channel enablement when static provider activation fails', () => {
    seedChannels([
      makeChannel('channel-a', { enabled: false }),
      makeChannel('channel-b', { enabled: true })
    ]);
    writeManagedOmpProviders.mockImplementationOnce(() => {
      throw new Error('static sync failed');
    });

    expect(() => service.activateStaticOmpChannel('channel-a'))
      .toThrow('static sync failed');

    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
    expect(saved.channels).toEqual([
      expect.objectContaining({ id: 'channel-a', enabled: false }),
      expect.objectContaining({ id: 'channel-b', enabled: true })
    ]);
  });

  it('synchronizes the single enabled imported channel directly while managed mode is disabled', () => {
    seedChannels([makeChannel('channel-a')]);

    service.syncManagedProviderExtension();

    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'channel-a' })
    ], { direct: true, knownProviderIds: ['ctx-channel-a'] });
    expect(removeManagedOmpProviders).not.toHaveBeenCalled();
  });

  it('writes every enabled direct channel while managed mode is disabled', () => {
    seedChannels([
      makeChannel('channel-a'),
      makeChannel('channel-b'),
      makeChannel('channel-c', { enabled: false })
    ]);
    settingsConfig = { modelRoles: { default: 'channel-b/channel-b-model' } };

    service.syncManagedProviderExtension();

    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'channel-b' }),
      expect.objectContaining({ id: 'channel-a' })
    ], { direct: true, knownProviderIds: ['ctx-channel-a', 'ctx-channel-b', 'ctx-channel-c'] });
    expect(removeManagedOmpProviders).not.toHaveBeenCalled();
  });

  it('keeps other enabled channels when applying a direct channel', () => {
    seedChannels([
      makeChannel('channel-a'),
      makeChannel('channel-b')
    ]);

    service.applyChannelToSettings('channel-b');

    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
    expect(saved.channels).toEqual([
      expect.objectContaining({ id: 'channel-a', enabled: true }),
      expect.objectContaining({ id: 'channel-b', enabled: true })
    ]);
    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'channel-b' }),
      expect.objectContaining({ id: 'channel-a' })
    ], { direct: true, knownProviderIds: ['ctx-channel-a', 'ctx-channel-b'], forceManagedDefault: true });
  });

  it('hands back direct providers while the managed mode marker still exists', () => {
    seedChannels([
      makeChannel('channel-a'),
      makeChannel('channel-b')
    ]);
    fs.writeFileSync(path.join(testDir, 'active-omp.json'), JSON.stringify({
      version: 2,
      activeChannelId: 'channel-a',
      gateway: { host: '127.0.0.1', port: 20092, secret: 'gateway-secret' }
    }), 'utf8');

    service.activateStaticOmpChannel('channel-b');

    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
    expect(saved.channels).toEqual([
      expect.objectContaining({ id: 'channel-a', enabled: true }),
      expect.objectContaining({ id: 'channel-b', enabled: true })
    ]);
    expect(writeManagedOmpProviders).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'channel-b' }),
      expect.objectContaining({ id: 'channel-a' })
    ], { direct: true, knownProviderIds: ['ctx-channel-a', 'ctx-channel-b'], forceManagedDefault: true });
  });

  it('enabling a second direct channel keeps the existing channel enabled', () => {
    seedChannels([
      makeChannel('channel-a'),
      makeChannel('channel-b', { enabled: false })
    ]);

    service.updateChannel('channel-b', { enabled: true });

    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
    expect(saved.channels).toEqual([
      expect.objectContaining({ id: 'channel-a', enabled: true }),
      expect.objectContaining({ id: 'channel-b', enabled: true })
    ]);
  });
  it('orders a newly enabled second direct channel first for default selection', () => {
    seedChannels([
      makeChannel('channel-a'),
      makeChannel('channel-b', { enabled: false })
    ]);

    service.updateChannel('channel-b', { enabled: true });

    expect(writeManagedOmpProviders).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: 'channel-b' }),
      expect.objectContaining({ id: 'channel-a' })
    ], { direct: true, knownProviderIds: ['ctx-channel-a', 'ctx-channel-b'], forceManagedDefault: true });
  });

  it('keeps the persisted gateway secret after managed mode is disabled', () => {
    const first = service.getOrCreateOmpGatewaySecret();
    service.enableManagedOmpMode('channel-a', {
      host: '127.0.0.1',
      port: 20092,
      secret: first
    });
    service.disableManagedOmpMode();

    expect(fs.readFileSync(gatewaySecretPath, 'utf8').trim()).toBe(first);
    expect(fs.statSync(gatewaySecretPath).mode & 0o777).toBe(0o600);

    delete require.cache[OMP_CHANNELS_MODULE];
    injectStubs();
    const reloadedService = require('../../../src/platforms/drivers/omp/channels-implementation');
    expect(reloadedService.getOrCreateOmpGatewaySecret()).toBe(first);
  });

});

describe('syncCurrentOmpChannel', () => {
  it('imports the current provider selected by config.yml modelRoles.default', () => {
    process.env.OMP_CURRENT_KEY = 'omp-current-key';
    modelsConfig = {
      providers: {
        openai: {
          baseUrl: 'https://omp-current.example/v1',
          apiKey: 'OMP_CURRENT_KEY',
          api: 'openai',
          models: [
            { id: 'gpt-4.1' },
            'gpt-4.1-mini'
          ]
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'openai/gpt-4.1'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.added).toBe(1);
    expect(saved.channels).toHaveLength(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      name: 'openai',
      providerKey: 'openai',
      baseUrl: 'https://omp-current.example/v1',
      apiKey: 'omp-current-key',
      providerApi: 'openai-completions',
      model: 'gpt-4.1',
      allowedModels: ['gpt-4.1']
    }));
  });

  it('reports a current provider disabled in config.yml disabledProviders', () => {
    modelsConfig = {
      providers: {
        openai: {
          baseUrl: 'https://omp-current.example/v1',
          apiKey: 'omp-current-key',
          api: 'openai-completions',
          models: ['gpt-4.1']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'openai/gpt-4.1'
      },
      disabledProviders: ['openai']
    };

    const result = service.syncCurrentOmpChannel();

    expect(result.added).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.warnings[0]).toContain('disabledProviders');
    expect(fs.existsSync(channelsPath)).toBe(false);
  });

  it('imports all providers referenced by enabledModels and modelRoles', () => {
    modelsConfig = {
      providers: {
        deepseek: {
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'deepseek-key',
          api: 'openai-completions',
          models: ['deepseek-v4-flash', 'deepseek-v4-pro']
        },
        nvidia: {
          baseUrl: 'https://integrate.api.nvidia.com/v1',
          apiKey: 'nvidia-key',
          api: 'openai-completions',
          models: [
            'meta/llama-3.1-8b-instruct',
            'z-ai/glm-5.2',
            'minimaxai/minimax-m3'
          ]
        },
        shuaiapi: {
          baseUrl: 'https://api.shuaiapi.com/v1',
          apiKey: 'shuaiapi-key',
          api: 'openai-completions',
          models: ['gpt-5.5', 'gpt-5.6-sol']
        },
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'openai-key',
          api: 'openai-responses',
          models: ['gpt-5.1']
        }
      }
    };
    settingsConfig = {
      enabledModels: [
        'deepseek/deepseek-v4-pro',
        'deepseek/deepseek-v4-flash',
        'nvidia/z-ai/glm-5.2',
        'nvidia/minimaxai/minimax-m3',
        'shuaiapi/gpt-5.5'
      ],
      modelRoles: {
        default: 'shuaiapi/gpt-5.5:high',
        task: 'deepseek/deepseek-v4-pro'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
    const byProvider = Object.fromEntries(saved.channels.map(channel => [channel.providerKey, channel]));

    expect(result.added).toBe(3);
    expect(saved.channels).toHaveLength(3);
    expect(byProvider.openai).toBeUndefined();
    expect(byProvider.deepseek).toEqual(expect.objectContaining({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'deepseek-key',
      model: 'deepseek-v4-pro',
      allowedModels: ['deepseek-v4-pro', 'deepseek-v4-flash']
    }));
    expect(byProvider.nvidia).toEqual(expect.objectContaining({
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      apiKey: 'nvidia-key',
      model: 'z-ai/glm-5.2',
      allowedModels: ['z-ai/glm-5.2', 'minimaxai/minimax-m3']
    }));
    expect(byProvider.shuaiapi).toEqual(expect.objectContaining({
      baseUrl: 'https://api.shuaiapi.com/v1',
      apiKey: 'shuaiapi-key',
      model: 'gpt-5.5',
      allowedModels: ['gpt-5.5']
    }));
  });

  it('preserves upstream credentials when syncing a managed provider', () => {
    seedChannels([makeChannel('channel-openai', {
      name: 'OpenAI upstream',
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key',
      model: 'old-model'
    })]);
    modelsConfig = {
      providers: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'real-openai-key',
          api: 'openai-responses',
          models: ['gpt-4.1']
        },
        'ctx-openai': {
          baseUrl: GENERATED_ROUTE,
          apiKey: GENERATED_KEY,
          api: 'openai-responses',
          models: ['gpt-4.1']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'ctx-openai/gpt-4.1'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels).toHaveLength(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key',
      model: 'gpt-4.1'
    }));
  });

  it('preserves existing credentials when only a generated managed provider remains', () => {
    seedChannels([makeChannel('channel-openai', {
      name: 'OpenAI upstream',
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key',
      model: 'old-model'
    })]);
    modelsConfig = {
      providers: {
        'ctx-openai': {
          baseUrl: GENERATED_ROUTE,
          apiKey: GENERATED_KEY,
          api: 'openai-responses',
          models: ['gpt-4.1']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'ctx-openai/gpt-4.1'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels).toHaveLength(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key',
      model: 'gpt-4.1'
    }));
  });

  it('skips a generated managed provider without an existing upstream channel', () => {
    modelsConfig = {
      providers: {
        'ctx-openai': {
          baseUrl: GENERATED_ROUTE,
          apiKey: GENERATED_KEY,
          api: 'openai-completions',
          models: ['gpt-4.1']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'ctx-openai/gpt-4.1'
      }
    };

    const result = service.syncCurrentOmpChannel();

    expect(result.added).toBe(0);
    expect(result.updated).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.warnings[0]).toContain('Base URL 或 API Key');
    expect(fs.existsSync(channelsPath)).toBe(false);
  });

  it('does not borrow unrelated prefix-matched provider credentials for generated providers', () => {
    seedChannels([makeChannel('channel-openai', {
      name: 'OpenAI upstream',
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key',
      model: 'old-model'
    })]);
    modelsConfig = {
      providers: {
        'openai-compatible': {
          baseUrl: 'https://wrong.example/v1',
          apiKey: 'wrong-key',
          api: 'openai-responses',
          models: ['gpt-4.1']
        },
        'ctx-openai': {
          baseUrl: GENERATED_ROUTE,
          apiKey: GENERATED_KEY,
          api: 'openai-responses',
          models: ['gpt-4.1']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'ctx-openai/gpt-4.1'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'real-openai-key'
    }));
  });

  it('preserves no-auth providers when syncing current OMP config', () => {
    modelsConfig = {
      providers: {
        local: {
          baseUrl: 'http://127.0.0.1:11434/v1',
          auth: 'none',
          api: 'openai-completions',
          models: ['llama-local']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'local/llama-local'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.added).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      authMode: 'none',
      apiKey: '',
      model: 'llama-local'
    }));
  });

  it('falls back to OMP api_key credentials stored in agent.db', () => {
    const dbPath = path.join(ompAgentDir, 'agent.db');
    fs.writeFileSync(dbPath, '', 'utf8');
    const binDir = path.join(testDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const sqlitePath = path.join(binDir, 'sqlite3');
    fs.writeFileSync(sqlitePath, [
      '#!/bin/sh',
      'printf \'[{"provider":"deepseek","credential_type":"api_key","data":"{\\\\\\"key\\\\\\":\\\\\\"db-deepseek-key\\\\\\"}"}]\''
    ].join('\n'), 'utf8');
    fs.chmodSync(sqlitePath, 0o755);
    process.env.PATH = `${binDir}${path.delimiter}${originalPathEnv || ''}`;
    modelsConfig = {
      providers: {
        deepseek: {
          baseUrl: 'https://api.deepseek.com/v1',
          api: 'openai-completions',
          models: ['deepseek-v4-pro']
        }
      }
    };
    settingsConfig = {
      enabledModels: ['deepseek/deepseek-v4-pro']
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.added).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'deepseek',
      apiKey: 'db-deepseek-key',
      credentialSource: 'omp-auth-db'
    }));
  });

  it('skips providers without a resolvable API key', () => {
    modelsConfig = {
      providers: {
        anthropic: {
          baseUrl: 'https://api.anthropic.com',
          api: 'anthropic',
          models: ['claude-sonnet-4']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'anthropic/claude-sonnet-4'
      }
    };

    const result = service.syncCurrentOmpChannel();

    expect(result.added).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.warnings[0]).toContain('OAuth');
    expect(fs.existsSync(channelsPath)).toBe(false);
  });

  it('normalizes Claude-source channels to anthropic-messages', () => {
    modelsConfig = {
      providers: {
        claude: {
          baseUrl: 'https://api.anthropic.com/v1',
          apiKey: 'claude-key',
          api: 'openai',
          models: ['claude-sonnet-4']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'claude/claude-sonnet-4'
      }
    };
    seedChannels([makeChannel('channel-claude', {
      name: 'Claude upstream',
      providerKey: 'claude',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'claude-key',
      gatewaySourceType: 'claude',
      model: 'claude-sonnet-4'
    })]);

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'claude',
      providerApi: 'anthropic-messages',
      wireApi: 'anthropic-messages',
      gatewaySourceType: 'claude'
    }));
  });

  it('normalizes Gemini-source channels to google-generative-ai', () => {
    modelsConfig = {
      providers: {
        gemini: {
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          apiKey: 'gemini-key',
          api: 'openai-completions',
          models: ['gemini-2.5-pro']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'gemini/gemini-2.5-pro'
      }
    };
    seedChannels([makeChannel('channel-gemini', {
      name: 'Gemini upstream',
      providerKey: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'gemini-key',
      gatewaySourceType: 'gemini',
      model: 'gemini-2.5-pro'
    })]);

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'gemini',
      providerApi: 'google-generative-ai',
      wireApi: 'google-generative-ai',
      gatewaySourceType: 'gemini'
    }));
  });

  it('preserves explicit google-gemini-cli provider API', () => {
    modelsConfig = {
      providers: {
        'gemini-cli': {
          baseUrl: 'https://cloudcodeassist.googleapis.com/v1',
          apiKey: 'gemini-cli-key',
          api: 'google-gemini-cli',
          models: ['gemini-2.5-pro']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'gemini-cli/gemini-2.5-pro'
      }
    };
    seedChannels([makeChannel('channel-gemini-cli', {
      name: 'Gemini CLI upstream',
      providerKey: 'gemini-cli',
      baseUrl: 'https://cloudcodeassist.googleapis.com/v1',
      apiKey: 'gemini-cli-key',
      gatewaySourceType: 'gemini',
      model: 'gemini-2.5-pro'
    })]);

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.updated).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'gemini-cli',
      providerApi: 'google-gemini-cli',
      wireApi: 'google-gemini-cli',
      gatewaySourceType: 'gemini'
    }));
  });

  it('infers source type from canonical provider API', () => {
    modelsConfig = {
      providers: {
        'my-claude': {
          baseUrl: 'https://my-claude.example/v1',
          apiKey: 'my-claude-key',
          api: 'anthropic-messages',
          models: ['claude-sonnet-4']
        }
      }
    };
    settingsConfig = {
      modelRoles: {
        default: 'my-claude/claude-sonnet-4'
      }
    };

    const result = service.syncCurrentOmpChannel();
    const saved = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));

    expect(result.added).toBe(1);
    expect(saved.channels[0]).toEqual(expect.objectContaining({
      providerKey: 'my-claude',
      providerApi: 'anthropic-messages',
      wireApi: 'anthropic-messages',
      gatewaySourceType: 'claude'
    }));
  });
});
