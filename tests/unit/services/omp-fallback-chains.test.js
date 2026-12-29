'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const OMP_CONFIG_MODULE = require.resolve('../../../src/platforms/drivers/omp/config');
const MODEL_ROLE_MODULE = require.resolve('../../../src/platforms/drivers/omp/model-role-settings');
const NATIVE_CONFIG_MODULE = require.resolve(
  '../../../src/platforms/drivers/omp/native-config-implementation'
);
const CATALOG_MODULE = require.resolve('../../../src/server/services/platform-catalog');

let agentDir;
let settingsPath;
let modelsPath;
let originalModules;
let enabledChannels;
let modelRoleSettings;

function stub(modulePath, exports) {
  if (!originalModules.has(modulePath)) {
    originalModules.set(modulePath, require.cache[modulePath]);
  }
  require.cache[modulePath] = { id: modulePath, filename: modulePath, loaded: true, exports };
}

function seedSettings(settings) {
  fs.writeFileSync(settingsPath, yaml.dump(settings), 'utf8');
}

function readSettings() {
  return yaml.load(fs.readFileSync(settingsPath, 'utf8'));
}

beforeEach(() => {
  agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-fallback-'));
  settingsPath = path.join(agentDir, 'config.yml');
  modelsPath = path.join(agentDir, 'models.yml');
  originalModules = new Map();
  enabledChannels = [{
    id: 'channel-zhipu',
    name: 'Zhipu',
    providerKey: 'zhipu',
    authMode: 'api_key',
    baseUrl: 'http://127.0.0.1:1/v1',
    models: ['glm-4.6', 'glm-4.5-air']
  }];

  fs.writeFileSync(modelsPath, yaml.dump({
    providers: {
      'ctx-zhipu': {
        baseUrl: 'http://127.0.0.1:1/v1',
        api: 'openai-completions',
        models: [{ id: 'glm-4.6' }, { id: 'glm-4.5-air' }]
      }
    }
  }), 'utf8');

  stub(CATALOG_MODULE, {
    getPlatformCatalog: () => ({
      driver: (platform, capability) => (
        platform === 'omp' && capability === 'channels'
          ? { getEnabled: () => ({ status: 'ok', data: enabledChannels }) }
          : null
      )
    })
  });

  delete require.cache[OMP_CONFIG_MODULE];
  delete require.cache[NATIVE_CONFIG_MODULE];
  delete require.cache[MODEL_ROLE_MODULE];
  const ompConfig = require(OMP_CONFIG_MODULE);
  ompConfig.configure({
    pathContext: {
      customized: true,
      native: {
        dir: agentDir,
        agentDir,
        config: settingsPath,
        settings: settingsPath,
        models: modelsPath,
        modelsYml: modelsPath
      }
    }
  });
  modelRoleSettings = require(MODEL_ROLE_MODULE);
});

afterEach(() => {
  fs.rmSync(agentDir, { recursive: true, force: true });
  for (const [modulePath, previous] of originalModules) {
    if (previous) {
      require.cache[modulePath] = previous;
    } else {
      delete require.cache[modulePath];
    }
  }
});

test('reads an empty fallback config with the enabled-channel model options', () => {
  seedSettings({ modelRoles: { default: 'ctx-zhipu/glm-4.6' } });

  const result = modelRoleSettings.readOmpFallbackChainSettings();

  expect(result.chains).toEqual([]);
  expect(result.modelOptions).toEqual(['ctx-zhipu/glm-4.5-air', 'ctx-zhipu/glm-4.6']);
  expect(result).not.toHaveProperty('retry');
});

test('round-trips persistent in the Codex Astra role and rejects it on incompatible routes', () => {
  const id = 'gpt-6.3-astra';
  const model = 'openai-codex/' + id;
  enabledChannels = [
    { id: 'native', authMode: 'oauth', oauthProviderId: 'openai-codex', allowedModels: [id, 'gpt-6-luna'] },
    { id: 'other', providerKey: 'other', baseUrl: 'https://example.test', allowedModels: [id] }
  ];
  seedSettings({ modelRoles: { default: model + ':persistent' } });
  const current = modelRoleSettings.readOmpModelRoleSettings();
  expect(current.roles.default).toEqual({ model, thinkingLevel: 'persistent' });
  expect(current.unavailableRoles).toEqual({});
  expect(current.thinkingLevelsByModel).toEqual({
    [model]: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent']
  });
  modelRoleSettings.updateOmpModelRoleSettings({ plan: { model, thinkingLevel: 'persistent' } });
  expect(readSettings().modelRoles.plan).toBe(model + ':persistent');
  for (const invalid of ['ctx-other/' + id, 'openai-codex/gpt-6-luna']) {
    expect(() => modelRoleSettings.updateOmpModelRoleSettings({
      plan: { model: invalid, thinkingLevel: 'persistent' }
    })).toThrow(/persistent/);
  }
  expect(readSettings().modelRoles.plan).toBe(model + ':persistent');
});

test('checks Astra role support against the actual provider, model overrides and restricted efforts', () => {
  const id = 'gpt-6.3-astra';
  enabledChannels = [{ id: 'direct', providerKey: 'openai-codex', baseUrl: 'https://example.test', allowedModels: [id] }];
  seedSettings({});
  const provider = {
    api: 'openai-codex-responses',
    models: [{ id, thinking: { mode: 'effort', efforts: ['high', 'persistent'] } }]
  };
  const getLevels = () => {
    fs.writeFileSync(modelsPath, yaml.dump({ providers: { 'openai-codex': provider } }));
    return modelRoleSettings.readOmpModelRoleSettings().thinkingLevelsByModel['openai-codex/' + id];
  };
  expect(getLevels()).toEqual(['high', 'persistent']);
  provider.modelOverrides = { [id]: { reasoning: false } };
  expect(getLevels()).toEqual([]);
  provider.modelOverrides = { [id]: { api: 'openai-responses' } };
  expect(getLevels()).toEqual(['high']);
  provider.modelOverrides = { [id]: { thinking: { mode: 'effort', efforts: ['high'] } } };
  expect(getLevels()).toEqual(['high']);
});

test('normalizes string chains to arrays and flags models outside enabled channels', () => {
  seedSettings({
    retry: {
      attempts: 3,
      fallbackChains: {
        'ctx-zhipu/glm-4.6': ['ctx-zhipu/glm-4.5-air', 'ctx-missing/ghost-model'],
        default: 'ctx-zhipu/glm-4.5-air'
      }
    }
  });

  const result = modelRoleSettings.readOmpFallbackChainSettings();

  expect(result.chains).toEqual([
    { trigger: 'ctx-zhipu/glm-4.6', models: ['ctx-zhipu/glm-4.5-air', 'ctx-missing/ghost-model'] },
    { trigger: 'default', models: ['ctx-zhipu/glm-4.5-air'] }
  ]);
  expect(result.unavailableChains).toEqual({
    'ctx-zhipu/glm-4.6': ['ctx-missing/ghost-model']
  });
});

test('writes chains to retry.fallbackChains and preserves the rest of the config', () => {
  seedSettings({ retry: { attempts: 3 }, modelRoles: { default: 'ctx-zhipu/glm-4.6' } });

  const result = modelRoleSettings.updateOmpFallbackChainSettings([
    { trigger: 'ctx-zhipu/glm-4.6', models: ['ctx-zhipu/glm-4.5-air'] },
    { trigger: 'default', models: ['ctx-zhipu/glm-4.6:high'] }
  ]);

  expect(result.chains).toEqual([
    { trigger: 'ctx-zhipu/glm-4.6', models: ['ctx-zhipu/glm-4.5-air'] },
    { trigger: 'default', models: ['ctx-zhipu/glm-4.6:high'] }
  ]);
  const stored = readSettings();
  expect(stored.retry).toEqual({
    attempts: 3,
    fallbackChains: {
      'ctx-zhipu/glm-4.6': ['ctx-zhipu/glm-4.5-air'],
      default: ['ctx-zhipu/glm-4.6:high']
    }
  });
  expect(stored.modelRoles).toEqual({ default: 'ctx-zhipu/glm-4.6' });
});

test('removes empty chains and drops the retry block when nothing else is configured', () => {
  seedSettings({ retry: { fallbackChains: { default: ['ctx-zhipu/glm-4.6'] } } });

  const result = modelRoleSettings.updateOmpFallbackChainSettings([]);

  expect(result.chains).toEqual([]);
  expect(readSettings()).not.toHaveProperty('retry');
});

test('rejects invalid payloads', () => {
  seedSettings({ retry: { fallbackChains: {} } });

  expect(() => modelRoleSettings.updateOmpFallbackChainSettings(null)).toThrow('chains must be an array');
  expect(() => modelRoleSettings.updateOmpFallbackChainSettings(['nope'])).toThrow('chains[] must be an object');
  expect(() => modelRoleSettings.updateOmpFallbackChainSettings([{ trigger: '  ', models: [] }]))
    .toThrow('chains[].trigger must be a non-empty string');
  expect(() => modelRoleSettings.updateOmpFallbackChainSettings([
    { trigger: 'ctx-zhipu/glm-4.6', models: [] },
    { trigger: 'ctx-zhipu/glm-4.6', models: ['ctx-zhipu/glm-4.5-air'] }
  ])).toThrow('is duplicated');
  expect(() => modelRoleSettings.updateOmpFallbackChainSettings([{
    trigger: 'ctx-zhipu/glm-4.6',
    models: Array.from({ length: 11 }, (_, index) => `ctx-zhipu/m${index}`)
  }])).toThrow('supports at most 10 fallback models');
  expect(() => modelRoleSettings.updateOmpFallbackChainSettings([{
    trigger: 'ctx-zhipu/glm-4.6',
    models: ['ctx-other/not-enabled']
  }])).toThrow('must use a model from an enabled OMP channel');
});

test('allows keeping an existing off-list model but not introducing a new one', () => {
  seedSettings({
    retry: { fallbackChains: { 'ctx-zhipu/glm-4.6': ['ctx-legacy/retired-model'] } }
  });

  const kept = modelRoleSettings.updateOmpFallbackChainSettings([{
    trigger: 'ctx-zhipu/glm-4.6',
    models: ['ctx-legacy/retired-model', 'ctx-zhipu/glm-4.5-air']
  }]);
  expect(kept.chains).toEqual([{
    trigger: 'ctx-zhipu/glm-4.6',
    models: ['ctx-legacy/retired-model', 'ctx-zhipu/glm-4.5-air']
  }]);

  expect(() => modelRoleSettings.updateOmpFallbackChainSettings([{
    trigger: 'ctx-zhipu/glm-4.6',
    models: ['ctx-legacy/another-retired']
  }])).toThrow('must use a model from an enabled OMP channel');
});

test('maps native provider/model refs into the shared UI shape', () => {
  seedSettings({
    retry: { fallbackChains: { 'ctx-zhipu/glm-4.6': ['ctx-zhipu/glm-4.5-air', 'ctx-legacy/retired-model'] } }
  });

  const ui = modelRoleSettings.readOmpFallbackChainsForUi();

  expect(ui.chains).toEqual([{
    from: 'ctx-zhipu/glm-4.6',
    targets: [
      { channelId: 'channel-zhipu', model: 'glm-4.5-air' },
      // 找不到对应渠道的 ref 保留成 provider: 伪渠道，保证可原样写回
      { channelId: 'provider:ctx-legacy', model: 'retired-model' }
    ]
  }]);
  expect(ui.modelOptions).toEqual(expect.arrayContaining([
    { channelId: 'channel-zhipu', channelName: 'Zhipu', model: 'glm-4.5-air' }
  ]));
});

test('writes the shared UI shape back as native provider/model refs', () => {
  // 已存在的历史 ref 允许原样保留（新目标仍必须来自已启用渠道）
  seedSettings({ retry: { attempts: 2, fallbackChains: { 'ctx-zhipu/glm-4.6': ['ctx-other/m2'] } } });

  const result = modelRoleSettings.updateOmpFallbackChainsForUi([{
    from: 'ctx-zhipu/glm-4.6',
    targets: [
      { channelId: 'channel-zhipu', model: 'glm-4.5-air' },
      { channelId: 'provider:ctx-other', model: 'm2' }
    ]
  }]);

  expect(readSettings().retry).toEqual({
    attempts: 2,
    fallbackChains: { 'ctx-zhipu/glm-4.6': ['ctx-zhipu/glm-4.5-air', 'ctx-other/m2'] }
  });
  expect(result.chains).toEqual([{
    from: 'ctx-zhipu/glm-4.6',
    targets: [
      { channelId: 'channel-zhipu', model: 'glm-4.5-air' },
      { channelId: 'provider:ctx-other', model: 'm2' }
    ]
  }]);
});

test('reads and writes role and fallback selectors using native provider ids after gateway handoff', () => {
  fs.writeFileSync(modelsPath, yaml.dump({
    providers: { zhipu: { baseUrl: 'https://zhipu.example/v1', models: [{ id: 'glm-4.6' }, { id: 'glm-4.5-air' }] } }
  }));
  seedSettings({
    modelRoles: { default: 'zhipu/glm-4.6:high', plan: 'zhipu/glm-4.5-air:low' },
    retry: { attempts: 2, fallbackChains: { 'zhipu/glm-4.6': ['zhipu/glm-4.5-air'] } }
  });

  const roles = modelRoleSettings.readOmpModelRoleSettings();
  expect(roles.modelOptions).toEqual(['zhipu/glm-4.5-air', 'zhipu/glm-4.6']);
  expect(roles.unavailableRoles).toEqual({});
  expect(modelRoleSettings.readOmpFallbackChainsForUi().chains).toEqual([{
    from: 'zhipu/glm-4.6', targets: [{ channelId: 'channel-zhipu', model: 'glm-4.5-air' }]
  }]);

  modelRoleSettings.updateOmpFallbackChainsForUi([{
    from: 'zhipu/glm-4.6', targets: [{ channelId: 'channel-zhipu', model: 'glm-4.5-air:low' }]
  }]);
  expect(readSettings()).toMatchObject({
    modelRoles: { default: 'zhipu/glm-4.6:high', plan: 'zhipu/glm-4.5-air:low' },
    retry: { attempts: 2, fallbackChains: { 'zhipu/glm-4.6': ['zhipu/glm-4.5-air:low'] } }
  });
});

test('resolves persisted direct ids over provider-key aliases in reversed channel order', () => {
  const manager = require(NATIVE_CONFIG_MODULE);
  const primary = {
    id: 'alpha',
    name: 'Alpha',
    providerKey: 'alpha',
    authMode: 'api_key',
    baseUrl: 'https://alpha-one.example/v1',
    apiKey: 'secret-one',
    model: 'alpha-one',
    models: [{ id: 'alpha-one' }]
  };
  const backup = {
    id: 'alpha-backup',
    name: 'Alpha Backup',
    providerKey: 'alpha',
    authMode: 'api_key',
    baseUrl: 'https://alpha-two.example/v1',
    apiKey: 'secret-two',
    model: 'alpha-two',
    models: [{ id: 'alpha-two' }]
  };

  manager.writeManagedOmpProviders([backup, primary], { direct: true });
  enabledChannels = [backup, primary];
  const providers = yaml.load(fs.readFileSync(modelsPath, 'utf8')).providers;
  expect(providers.alpha).toMatchObject({ baseUrl: 'https://alpha-one.example/v1' });
  const backupProviderId = Object.keys(providers).find(providerId => providers[providerId].baseUrl === backup.baseUrl);
  expect(backupProviderId).toMatch(/^alpha-[a-f0-9]{8}$/);

  seedSettings({
    modelRoles: { default: 'alpha/alpha-one' },
    retry: {
      fallbackChains: {
        'alpha/alpha-one': [`${backupProviderId}/alpha-two`, 'alpha/alpha-one']
      }
    }
  });

  const roles = modelRoleSettings.readOmpModelRoleSettings();
  expect(roles.modelOptions).toEqual(expect.arrayContaining([
    'alpha/alpha-one',
    `${backupProviderId}/alpha-two`
  ]));
  expect(roles.unavailableRoles).toEqual({});

  const ui = modelRoleSettings.readOmpFallbackChainsForUi();
  expect(ui.chains).toEqual([{
    from: 'alpha/alpha-one',
    targets: [
      { channelId: 'alpha-backup', model: 'alpha-two' },
      { channelId: 'alpha', model: 'alpha-one' }
    ]
  }]);

  modelRoleSettings.updateOmpFallbackChainsForUi([{
    from: 'alpha/alpha-one',
    targets: [
      { channelId: 'alpha-backup', model: 'alpha-two:high' },
      { channelId: 'alpha', model: 'alpha-one' }
    ]
  }]);
  expect(readSettings().retry.fallbackChains).toEqual({
    'alpha/alpha-one': [`${backupProviderId}/alpha-two:high`, 'alpha/alpha-one']
  });
});
