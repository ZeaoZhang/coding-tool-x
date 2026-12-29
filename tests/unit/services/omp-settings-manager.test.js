const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const MANAGER_PATH = require.resolve('../../../src/platforms/drivers/omp/native-config-implementation');
const OMP_CONFIG_PATH = require.resolve('../../../src/platforms/drivers/omp/config');

let testDir;
let paths;

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-settings-manager-'));
  paths = {
    agentDir: testDir,
    config: path.join(testDir, 'config.yml'),
    settings: path.join(testDir, 'config.yml'),
    modelsYml: path.join(testDir, 'models.yml'),
    managedVisibilityState: path.join(testDir, 'omp-managed-visibility.json'),
    managedProviderExtension: path.join(testDir, 'extensions', 'coding-tool-x-provider.ts')
  };

  delete require.cache[MANAGER_PATH];
  require.cache[OMP_CONFIG_PATH] = {
    id: OMP_CONFIG_PATH,
    filename: OMP_CONFIG_PATH,
    loaded: true,
    exports: {
      getOmpPaths: () => paths,
      ensureOmpDir: (dirPath) => fs.mkdirSync(dirPath, { recursive: true })
    }
  };
});

afterEach(() => {
  delete require.cache[MANAGER_PATH];
  delete require.cache[OMP_CONFIG_PATH];
  fs.rmSync(testDir, { recursive: true, force: true });
});

describe('omp-settings-manager OMP models.yml sync', () => {
  test('hands gateway providers back to native ids and preserves edited model references across repeated toggles', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const channels = ['alpha', 'beta'].map(providerKey => ({
      id: providerKey,
      providerKey,
      baseUrl: `https://${providerKey}.example/v1`,
      apiKey: `${providerKey}-secret`,
      providerApi: 'openai-responses',
      model: `${providerKey}-model`,
      models: [{ id: `${providerKey}-model` }]
    }));
    const originalProvider = { baseUrl: 'https://manual.example/v1', models: [{ id: 'manual-model' }] };
    fs.writeFileSync(paths.modelsYml, yaml.dump({ providers: { manual: originalProvider } }));
    fs.writeFileSync(paths.settings, yaml.dump({
      theme: 'dark',
      disabledProviders: ['manual-disabled'],
      modelRoles: { default: 'alpha/alpha-model:high', plan: 'beta/beta-model:low' },
      retry: { maxAttempts: 4, fallbackChains: { 'alpha/alpha-model': ['beta/beta-model:low'] } }
    }));
    const gateway = { host: '127.0.0.1', port: 20092, secret: 'test-secret' };
    manager.writeManagedOmpProviders(channels, { gateway });
    let settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    settings.modelRoles.default = 'ctx-beta/beta-model:xhigh';
    settings.retry.fallbackChains = { 'ctx-beta/beta-model': ['ctx-alpha/alpha-model:high'] };
    fs.writeFileSync(paths.settings, yaml.dump(settings));

    manager.writeManagedOmpProviders(channels, { direct: true });
    const nativeModels = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(Object.keys(nativeModels.providers).sort()).toEqual(['alpha', 'beta', 'manual']);
    expect(nativeModels.providers.alpha).toMatchObject({ baseUrl: channels[0].baseUrl, apiKey: 'alpha-secret' });
    expect(nativeModels.providers.beta).toMatchObject({ baseUrl: channels[1].baseUrl, apiKey: 'beta-secret' });
    expect(nativeModels.providers.manual).toEqual(originalProvider);
    settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings).toMatchObject({
      theme: 'dark',
      enabledModels: ['alpha/alpha-model', 'beta/beta-model'],
      disabledProviders: ['manual-disabled'],
      modelRoles: { default: 'beta/beta-model:xhigh', plan: 'beta/beta-model:low' },
      retry: { maxAttempts: 4, fallbackChains: { 'beta/beta-model': ['alpha/alpha-model:high'] } }
    });
    manager.writeManagedOmpProviders(channels, { direct: true });
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'))).toEqual(nativeModels);
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual(settings);

    manager.writeManagedOmpProviders(channels, { gateway });
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8')).modelRoles.default).toBe('ctx-beta/beta-model:xhigh');
    manager.writeManagedOmpProviders(channels, { direct: true });
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual(settings);
    manager.removeManagedOmpProviders();
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers).toEqual({ manual: originalProvider });
  });

  test('migrates legacy prefixed direct providers and hashed gateway role references to native ids', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const channels = [{
      id: 'alpha', providerKey: 'alpha', baseUrl: 'https://alpha.example/v1',
      apiKey: 'alpha-secret', model: 'alpha-model', models: [{ id: 'alpha-model' }]
    }];
    fs.writeFileSync(paths.modelsYml, yaml.dump({ providers: { 'ctx-alpha': { baseUrl: channels[0].baseUrl } } }));
    fs.writeFileSync(paths.settings, yaml.dump({
      enabledModels: ['ctx-alpha/alpha-model'],
      modelRoles: { default: 'ctx-alpha/alpha-model:high' },
      retry: { fallbackChains: { 'ctx-alpha/alpha-model': ['ctx-alpha/alpha-model:low'] } }
    }));
    manager.writeManagedOmpProviders(channels, { direct: true });
    expect(Object.keys(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers)).toEqual(['alpha']);
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toMatchObject({
      modelRoles: { default: 'alpha/alpha-model:high' },
      retry: { fallbackChains: { 'alpha/alpha-model': ['alpha/alpha-model:low'] } }
    });

    const groupedChannels = [channels[0], { ...channels[0], id: 'alpha-backup' }];
    manager.writeManagedOmpProviders(groupedChannels, { gateway: { port: 20092, secret: 'test-secret' } });
    const managedSettings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    const hashedProvider = managedSettings.modelRoles.default.split('/')[0];
    expect(hashedProvider).toMatch(/^ctx-alpha-[a-f0-9]+$/);
    manager.writeManagedOmpProviders(groupedChannels, { direct: true });
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8')).modelRoles.default).toBe('alpha/alpha-model:high');
  });

  test('replaces stale gateway providers with one direct provider while preserving user providers', () => {
    fs.writeFileSync(paths.modelsYml, yaml.dump({
      providers: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'OPENAI_API_KEY',
          api: 'openai-responses'
        },
        'ctx-stale-a': {
          baseUrl: `http://127.0.0.1:20092/omp/${'a'.repeat(24)}`,
          api: 'openai-responses',
          models: [{ id: 'stale-model-a' }]
        },
        'ctx-stale-b': {
          baseUrl: `http://127.0.0.1:20092/omp/${'b'.repeat(24)}`,
          api: 'openai-responses',
          models: [{ id: 'stale-model-b' }]
        }
      }
    }), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([{
      id: 'channel-1',
      name: 'Demo Provider',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      apiKey: 'secret',
      providerApi: 'openai-completions',
      model: 'gpt-demo',
      allowedModels: ['gpt-demo-mini']
    }]);

    const config = yaml.load(fs.readFileSync(target, 'utf8'));
    expect(config.providers.openai).toEqual(expect.objectContaining({
      baseUrl: 'https://api.openai.com/v1'
    }));
    expect(config.providers['ctx-demo']).toEqual(expect.objectContaining({
      baseUrl: 'https://demo.example/v1',
      apiKey: 'secret',
      api: 'openai-completions'
    }));
    expect(Object.keys(config.providers).filter(providerId => providerId.startsWith('ctx-')))
      .toEqual(['ctx-demo']);
    expect(config.providers['ctx-demo'].models.map(model => model.id)).toEqual(['gpt-demo', 'gpt-demo-mini']);
    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual(['ctx-demo/gpt-demo', 'ctx-demo/gpt-demo-mini']);
  });

  test('switches the managed default when a newly enabled channel is preferred', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const channelA = {
      id: 'channel-a',
      providerKey: 'alpha',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'sk-alpha',
      model: 'alpha-model',
      models: [{ id: 'alpha-model' }]
    };
    const channelB = {
      id: 'channel-b',
      providerKey: 'beta',
      baseUrl: 'https://beta.example/v1',
      apiKey: 'sk-beta',
      model: 'beta-model',
      models: [{ id: 'beta-model' }]
    };

    manager.writeManagedOmpProviders([channelA]);
    manager.writeManagedOmpProviders([channelB, channelA], { forceManagedDefault: true });

    const config = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(Object.keys(config.providers)).toEqual(expect.arrayContaining(['ctx-alpha', 'ctx-beta']));

    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual([
      'ctx-beta/beta-model',
      'ctx-alpha/alpha-model'
    ]);
    expect(settings.modelRoles.default).toBe('ctx-beta/beta-model');
  });

  test('preserves a manually selected managed default across unrelated syncs', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const channelA = {
      id: 'channel-a',
      providerKey: 'alpha',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'sk-alpha',
      model: 'alpha-model',
      models: [{ id: 'alpha-model' }]
    };
    const channelB = {
      id: 'channel-b',
      providerKey: 'beta',
      baseUrl: 'https://beta.example/v1',
      apiKey: 'sk-beta',
      model: 'beta-model',
      models: [{ id: 'beta-model' }]
    };

    manager.writeManagedOmpProviders([channelA, channelB]);
    const edited = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    edited.modelRoles.default = 'ctx-beta/beta-model:high';
    fs.writeFileSync(paths.settings, yaml.dump(edited), 'utf8');

    manager.writeManagedOmpProviders([channelA, channelB]);

    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.modelRoles.default).toBe('ctx-beta/beta-model:high');
    expect(settings.enabledModels).toEqual(expect.arrayContaining([
      'ctx-alpha/alpha-model',
      'ctx-beta/beta-model'
    ]));
  });

  test('keeps local OMP OAuth models in enabledModels without requiring a base URL', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    manager.writeManagedOmpProviders([{
      id: 'oauth-channel',
      name: 'OMP OAuth',
      providerKey: 'omp-oauth',
      authMode: 'oauth',
      authRef: { providerId: 'openai-codex' },
      authSource: 'synced-local',
      baseUrl: '',
      model: 'gpt-5.6-luna',
      allowedModels: ['gpt-5.6-luna', 'gpt-5.6-sol'],
      models: [{ id: 'gpt-5.6-luna' }, { id: 'gpt-5.6-sol' }]
    }]);

    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual([
      'openai-codex/gpt-5.6-luna',
      'openai-codex/gpt-5.6-sol'
    ]);
  });

  test('writes Codex-source providers with the Codex Responses API while preserving generic Responses', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([
      {
        id: 'edge-codex',
        providerKey: 'edge-codex',
        baseUrl: 'https://edge.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'codex',
        providerApi: 'responses',
        model: 'gpt-5.5'
      },
      {
        id: 'legacy-codex',
        providerKey: 'legacy-codex',
        baseUrl: 'https://legacy.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'codex',
        providerApi: 'openai-completions',
        model: 'gpt-5.5'
      },
      {
        id: 'generic-openai',
        providerKey: 'generic-openai',
        baseUrl: 'https://generic.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'openai_compatible',
        providerApi: 'openai-responses',
        model: 'gpt-4.1'
      },
      {
        id: 'bare-responses',
        providerKey: 'bare-responses',
        baseUrl: 'https://bare.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'openai_compatible',
        providerApi: 'responses',
        model: 'gpt-4.1'
      }
    ]);
    const config = yaml.load(fs.readFileSync(target, 'utf8'));
    expect(config.providers['ctx-edge-codex'].api).toBe('openai-codex-responses');
    expect(config.providers['ctx-legacy-codex'].api).toBe('openai-codex-responses');
    expect(config.providers['ctx-generic-openai'].api).toBe('openai-responses');
    expect(config.providers['ctx-bare-responses'].api).toBe('openai-responses');
  });

  test('writes Claude-source providers with anthropic-messages and Gemini-source with google-generative-ai', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([
      {
        id: 'claude-official',
        providerKey: 'claude-official',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKey: 'secret',
        gatewaySourceType: 'claude',
        providerApi: 'openai-completions',
        model: 'claude-sonnet-4'
      },
      {
        id: 'claude-empty',
        providerKey: 'claude-empty',
        baseUrl: 'https://claude-proxy.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'claude',
        providerApi: '',
        model: 'claude-sonnet-4'
      },
      {
        id: 'gemini-public',
        providerKey: 'gemini-public',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'secret',
        gatewaySourceType: 'gemini',
        providerApi: 'openai',
        model: 'gemini-2.5-pro'
      },
      {
        id: 'gemini-cli-explicit',
        providerKey: 'gemini-cli-explicit',
        baseUrl: 'https://cloudcodeassist.googleapis.com/v1',
        apiKey: 'secret',
        gatewaySourceType: 'gemini',
        providerApi: 'google-gemini-cli',
        model: 'gemini-2.5-pro'
      },
      {
        id: 'generic-openai',
        providerKey: 'generic-openai',
        baseUrl: 'https://generic.example/v1',
        apiKey: 'secret',
        gatewaySourceType: 'openai_compatible',
        providerApi: 'openai',
        model: 'gpt-4.1'
      }
    ]);
    const config = yaml.load(fs.readFileSync(target, 'utf8'));
    expect(config.providers['ctx-claude-official'].api).toBe('anthropic-messages');
    expect(config.providers['ctx-claude-empty'].api).toBe('anthropic-messages');
    expect(config.providers['ctx-gemini-public'].api).toBe('google-generative-ai');
    expect(config.providers['ctx-gemini-cli-explicit'].api).toBe('google-gemini-cli');
    expect(config.providers['ctx-generic-openai'].api).toBe('openai-completions');
  });

  test('preserves private models.yml permissions across atomic rewrites', () => {
    fs.writeFileSync(paths.modelsYml, yaml.dump({
      providers: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'real-user-secret',
          api: 'openai-responses'
        }
      }
    }), { mode: 0o600 });
    fs.chmodSync(paths.modelsYml, 0o600);

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'openai',
      providerApi: 'openai-responses',
      baseUrl: 'https://upstream.example/v1',
      apiKey: 'upstream-secret',
      model: 'gpt-5'
    }], {
      gateway: {
        host: '127.0.0.1',
        port: 20092,
        secret: 'permission-test-secret'
      }
    });

    expect(fs.statSync(paths.modelsYml).mode & 0o777).toBe(0o600);
  });

  test('writes gateway-local providers without exposing upstream credentials', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      name: 'Demo Provider',
      providerKey: 'demo',
      providerApi: 'openai-responses',
      routingGroup: 'primary',
      baseUrl: 'https://upstream.example/v1?api-version=2026-01-01',
      apiKey: 'upstream-secret',
      headers: {
        'x-upstream-secret': 'private-header'
      },
      providerConfig: {
        headers: {
          'x-provider-secret': 'private-provider-header'
        },
        compat: {
          supportsStore: false
        }
      },
      models: [{
        id: 'gpt-demo',
        baseUrl: 'https://model-override.example/v1',
        headers: { authorization: 'model-secret' },
        supportsTools: true
      }],
      model: 'gpt-demo'
    }], {
      gateway: {
        host: '127.0.0.1',
        port: 20092,
        secret: 'test-gateway-secret'
      }
    });

    const raw = fs.readFileSync(paths.modelsYml, 'utf8');
    const config = yaml.load(raw);
    const provider = config.providers['ctx-demo'];

    expect(provider.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:20092\/omp\/[a-f0-9]{24}$/);
    expect(provider.baseUrl).not.toContain('upstream.example');
    expect(provider.baseUrl).not.toContain('api-version');
    expect(provider.apiKey).toMatch(/^ctx_[a-f0-9]{40}$/);
    expect(provider.api).toBe('openai-responses');
    expect(provider.compat).toEqual({ supportsStore: false });
    expect(provider.headers).toBeUndefined();
    expect(provider.models).toEqual([
      expect.objectContaining({
        id: 'gpt-demo',
        supportsTools: true
      })
    ]);
    expect(provider.models[0].baseUrl).toBeUndefined();
    expect(provider.models[0].headers).toBeUndefined();
    expect(raw).not.toContain('upstream-secret');
    expect(raw).not.toContain('private-header');
    expect(raw).not.toContain('private-provider-header');
    expect(raw).not.toContain('model-secret');
    expect(raw).not.toContain('upstream.example');
  });

  test('creates a single ctx backup before the first managed models.yml write', () => {
    const originalConfig = {
      providers: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          api: 'openai-responses'
        }
      }
    };
    fs.writeFileSync(paths.modelsYml, yaml.dump(originalConfig), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      model: 'gpt-demo'
    }], { now: new Date('2026-07-07T01:02:03.004Z') });
    manager.writeManagedOmpProviders([{
      id: 'channel-2',
      providerKey: 'demo-2',
      baseUrl: 'https://demo-2.example/v1',
      model: 'gpt-demo-2'
    }]);

    const backups = fs.readdirSync(testDir)
      .filter(name => name.startsWith('models.yml.ctx-backup-'));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toBe('models.yml.ctx-backup-2026-07-07T01-02-03-004Z');
    expect(yaml.load(fs.readFileSync(path.join(testDir, backups[0]), 'utf8'))).toEqual(originalConfig);
  });

  test('validates OMP models.yml and records warnings when omp is available', () => {
    require.cache[OMP_CONFIG_PATH].exports.resolveOmpRuntime = vi.fn(() => ({
      runtime: 'omp',
      command: 'omp',
      installed: true
    }));
    const modelsRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({ warnings: ['json warning'] }),
      stderr: 'stderr warning\n'
    }));

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      model: 'gpt-demo'
    }], { modelsRunner, validateWithCli: true });

    expect(modelsRunner).toHaveBeenCalledWith('omp', ['models', '--json'], expect.objectContaining({
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true
    }));
    expect(manager.getLastManagedOmpSyncResult()).toEqual(expect.objectContaining({
      path: paths.modelsYml,
      warnings: ['stderr warning', 'json warning'],
      validation: expect.objectContaining({
        skipped: false,
        command: 'omp',
        warnings: ['stderr warning', 'json warning']
      })
    }));
  });

  test('enriches managed models from the OMP catalog when metadata is available', () => {
    const runtime = {
      runtime: 'omp',
      command: 'omp',
      installed: true
    };
    const catalogRunner = vi.fn((command, args, options) => {
      expect(command).toBe('omp');
      expect(options.encoding).toBe('utf8');
      if (args.join(' ') === 'models deepseek --json') {
        return {
          status: 0,
          stdout: JSON.stringify({
            models: [
              {
                provider: 'deepseek',
                id: 'deepseek-v4-flash',
                name: 'DeepSeek V4 Flash',
                cost: { input: 0.14, output: 0.28, cacheRead: 0.0028, cacheWrite: 0 },
                reasoning: true,
                thinking: ['minimal', 'low', 'medium', 'high', 'xhigh'],
                input: ['text'],
                contextWindow: 1000000,
                maxTokens: 384000
              }
            ]
          }),
          stderr: ''
        };
      }
      return { status: 0, stdout: JSON.stringify({ models: [] }), stderr: '' };
    });
    const modelsRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({ models: [] }),
      stderr: ''
    }));

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'secret',
      providerApi: 'openai-completions',
      model: 'deepseek-v4-flash'
    }], { runtime, catalogRunner, modelsRunner, catalogFromCli: true, validateWithCli: true });

    const config = yaml.load(fs.readFileSync(target, 'utf8'));
    expect(config.providers['ctx-deepseek'].models[0]).toEqual(expect.objectContaining({
      id: 'deepseek-v4-flash',
      name: 'DeepSeek V4 Flash',
      reasoning: true,
      thinking: { mode: 'effort', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
      input: ['text'],
      cost: { input: 0.14, output: 0.28, cacheRead: 0.0028, cacheWrite: 0 },
      contextWindow: 1000000,
      maxTokens: 384000
    }));
    expect(catalogRunner).toHaveBeenCalledWith('omp', ['models', 'deepseek', '--json'], expect.any(Object));
  });

  test('caches explicit OMP catalog reads and always hides the Windows process', () => {
    const catalogRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({ models: [{ id: 'cached-model' }] }),
      stderr: ''
    }));
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    expect(manager.getOmpCatalogModels('demo', { catalogRunner })).toEqual([{ id: 'cached-model' }]);
    expect(manager.getOmpCatalogModels('demo', { catalogRunner })).toEqual([{ id: 'cached-model' }]);
    expect(catalogRunner).toHaveBeenCalledTimes(1);
    expect(catalogRunner).toHaveBeenCalledWith('omp', ['models', 'demo', '--json'], expect.objectContaining({
      timeout: 5000,
      windowsHide: true
    }));
  });

  test('uses one catalog process to resolve requested model ids for an unregistered provider', () => {
    const catalogRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({
        models: [
          { provider: 'ctx-other', id: 'gpt-5.6-sol', contextWindow: 128000, maxTokens: 32768 },
          { provider: 'openai', id: 'gpt-5.6-sol', contextWindow: 1050000, maxTokens: 128000 },
          { provider: 'ctx-unregistered-provider', id: 'gpt-5.6-sol', contextWindow: 2000000, maxTokens: 256000 },
          { provider: 'openai', id: 'unrequested-model' }
        ]
      }),
      stderr: ''
    }));
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    expect(manager.getOmpCatalogModels('unregistered-provider', {
      requestedModelIds: ['gpt-5.6-sol'],
      catalogRunner
    })).toEqual([
      expect.objectContaining({
        provider: 'ctx-unregistered-provider',
        id: 'gpt-5.6-sol',
        contextWindow: 2000000,
        maxTokens: 256000
      })
    ]);
    expect(catalogRunner).toHaveBeenCalledTimes(1);
    expect(catalogRunner).toHaveBeenCalledWith('omp', ['models', '--json'], expect.objectContaining({
      timeout: 5000,
      windowsHide: true
    }));
  });

  test('resolves thinking-suffixed model selections against catalog base ids', () => {
    const catalogRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({
        models: [{ provider: 'ctx-openai_shuai', id: 'gpt-5.6-terra', contextWindow: 1050000, maxTokens: 128000 }]
      }),
      stderr: ''
    }));
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    expect(manager.getOmpCatalogModels('openai_shuai', {
      requestedModelIds: ['gpt-5.6-terra:high'],
      catalogRunner
    })).toEqual([
      expect.objectContaining({ id: 'gpt-5.6-terra', contextWindow: 1050000, maxTokens: 128000 })
    ]);
  });

  test('syncs OMP config.yml visibility to only managed ctx model selectors', () => {
    fs.writeFileSync(paths.settings, yaml.dump({
      theme: 'dark',
      enabledModels: ['openai/gpt-5'],
      disabledProviders: ['ollama'],
      modelRoles: {
        default: 'openai/gpt-5',
        plan: 'anthropic/claude-sonnet-4-5'
      }
    }), 'utf8');
    require.cache[OMP_CONFIG_PATH].exports.resolveOmpRuntime = vi.fn(() => ({
      runtime: 'omp',
      command: 'omp',
      installed: true
    }));
    const catalogRunner = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify({ models: [] }),
      stderr: ''
    }));
    const modelsRunner = vi
      .fn()
      .mockReturnValueOnce({
        status: 0,
        stdout: JSON.stringify({
          models: [
            { provider: 'deepseek', id: 'deepseek-v4-flash' },
            { provider: 'nvidia', id: 'meta/llama-3.1-8b-instruct' },
            { provider: 'ctx-deepseek', id: 'deepseek-v4-flash' }
          ]
        }),
        stderr: ''
      })
      .mockReturnValue({
        status: 0,
        stdout: JSON.stringify({ models: [] }),
        stderr: ''
      });

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([
      {
        id: 'channel-1',
        providerKey: 'deepseek',
        baseUrl: 'https://deepseek.example/v1',
        model: 'deepseek-v4-flash'
      },
      {
        id: 'channel-2',
        providerKey: 'nvidia',
        baseUrl: 'https://nvidia.example/v1',
        allowedModels: ['meta/llama-3.1-8b-instruct']
      }
    ], {
      catalogRunner,
      modelsRunner,
      catalogFromCli: true,
      discoverDisabledProviders: true,
      validateWithCli: true,
      now: new Date('2026-07-09T01:02:03.004Z')
    });

    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.theme).toBe('dark');
    expect(settings.enabledModels).toEqual([
      'ctx-deepseek/deepseek-v4-flash',
      'ctx-nvidia/meta/llama-3.1-8b-instruct'
    ]);
    expect(settings.disabledProviders).toEqual(['ollama', 'deepseek', 'nvidia']);
    expect(settings.modelRoles).toEqual({
      default: 'ctx-deepseek/deepseek-v4-flash',
      plan: 'anthropic/claude-sonnet-4-5'
    });

    const state = JSON.parse(fs.readFileSync(paths.managedVisibilityState, 'utf8'));
    expect(state.original).toEqual({
      enabledModels: ['openai/gpt-5'],
      disabledProviders: ['ollama'],
      modelRolesHadDefault: true,
      modelRolesDefault: 'openai/gpt-5',
      modelRolesHadValue: true,
      modelRoles: {
        default: 'openai/gpt-5',
        plan: 'anthropic/claude-sonnet-4-5'
      },
      retryFallbackChainsHadValue: false,
      retryFallbackChains: null
    });
    expect(state.managedDisabledProviders).toEqual(['deepseek', 'nvidia']);
    expect(manager.getLastManagedOmpSyncResult()).toEqual(expect.objectContaining({
      settingsPath: paths.settings,
      statePath: paths.managedVisibilityState,
      settingsBackupPath: path.join(testDir, 'config.yml.ctx-backup-2026-07-09T01-02-03-004Z'),
      managedEnabledModels: [
        'ctx-deepseek/deepseek-v4-flash',
        'ctx-nvidia/meta/llama-3.1-8b-instruct'
      ],
      managedDisabledProviders: ['deepseek', 'nvidia']
    }));
  });

  test('rewrites and exactly restores OMP model roles and fallback chains', () => {
    const originalSettings = {
      theme: 'dark',
      enabledModels: ['deepseek/deepseek-v4', 'anthropic/claude-sonnet'],
      modelRoles: {
        default: 'deepseek/deepseek-v4:high',
        plan: 'anthropic/claude-sonnet:xhigh'
      },
      retry: {
        maxAttempts: 4,
        fallbackChains: {
          default: [
            'deepseek/deepseek-v4:high',
            'anthropic/claude-sonnet'
          ],
          review: 'anthropic/claude-sonnet:low'
        }
      }
    };
    fs.writeFileSync(paths.settings, yaml.dump(originalSettings), 'utf8');
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    manager.writeManagedOmpProviders([
      {
        id: 'deepseek-a',
        providerKey: 'deepseek',
        baseUrl: 'https://deepseek.example/v1',
        model: 'deepseek-v4'
      },
      {
        id: 'anthropic-a',
        providerKey: 'anthropic',
        providerApi: 'anthropic-messages',
        baseUrl: 'https://anthropic.example',
        model: 'claude-sonnet'
      }
    ]);

    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual({
      theme: 'dark',
      enabledModels: ['ctx-deepseek/deepseek-v4', 'ctx-anthropic/claude-sonnet'],
      disabledProviders: ['deepseek', 'anthropic'],
      modelRoles: {
        default: 'ctx-deepseek/deepseek-v4:high',
        plan: 'ctx-anthropic/claude-sonnet:xhigh'
      },
      retry: {
        maxAttempts: 4,
        fallbackChains: {
          default: [
            'ctx-deepseek/deepseek-v4:high',
            'ctx-anthropic/claude-sonnet'
          ],
          review: 'ctx-anthropic/claude-sonnet:low'
        }
      }
    });

    manager.removeManagedOmpProviders();

    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual(originalSettings);
  });

  test('restores original OMP config.yml visibility when managed providers are removed', () => {
    fs.writeFileSync(paths.settings, yaml.dump({
      enabledModels: ['openai/gpt-5'],
      disabledProviders: ['ollama'],
      modelRoles: {
        default: 'openai/gpt-5',
        plan: 'anthropic/claude-sonnet-4-5'
      }
    }), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'deepseek',
      baseUrl: 'https://deepseek.example/v1',
      model: 'deepseek-v4-flash'
    }], { discoverDisabledProviders: false });
    manager.removeManagedOmpProviders();

    expect(fs.existsSync(paths.managedVisibilityState)).toBe(false);
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual({
      enabledModels: ['openai/gpt-5'],
      disabledProviders: ['ollama'],
      modelRoles: {
        default: 'openai/gpt-5',
        plan: 'anthropic/claude-sonnet-4-5'
      }
    });
  });

  test('cleanup preserves manual OMP config.yml edits made during managed visibility', () => {
    fs.writeFileSync(paths.settings, yaml.dump({
      enabledModels: ['openai/gpt-5'],
      disabledProviders: ['ollama'],
      modelRoles: { default: 'openai/gpt-5' }
    }), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'deepseek',
      baseUrl: 'https://deepseek.example/v1',
      model: 'deepseek-v4-flash'
    }], { discoverDisabledProviders: false });
    fs.writeFileSync(paths.settings, yaml.dump({
      enabledModels: ['ctx-deepseek/deepseek-v4-flash', 'manual/model'],
      disabledProviders: ['ollama', 'deepseek', 'manual-provider'],
      modelRoles: { default: 'ctx-deepseek/deepseek-v4-flash' }
    }), 'utf8');

    manager.removeManagedOmpProviders();

    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual({
      enabledModels: ['manual/model'],
      disabledProviders: ['ollama', 'manual-provider'],
      modelRoles: { default: 'openai/gpt-5' }
    });
    expect(manager.getLastManagedOmpSyncResult().warnings).toEqual([
      'OMP enabledModels was changed while coding-tool-x managed visibility was active; preserved non-managed entries during cleanup.',
      'OMP disabledProviders was changed while coding-tool-x managed visibility was active; removed only managed provider entries.'
    ]);
  });

  test('does not expose provider catalog when an enabled channel has no configured models', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'deepseek',
      baseUrl: 'https://deepseek.example/v1'
    }], { discoverDisabledProviders: false });

    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toHaveLength(1);
    expect(settings.enabledModels[0]).toContain('__no_models_configured__');
    expect(settings.disabledProviders).toEqual(['deepseek']);
    expect(manager.getLastManagedOmpSyncResult().warnings[0]).toContain('has no configured models');
  });

  test('throws a clear error when OMP models.yml validation fails', () => {
    const originalModels = {
      providers: {
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          api: 'openai-responses'
        }
      }
    };
    const originalSettings = {
      modelRoles: { default: 'openai/gpt-5' },
      retry: { maxAttempts: 3 }
    };
    fs.writeFileSync(paths.modelsYml, yaml.dump(originalModels), 'utf8');
    fs.writeFileSync(paths.settings, yaml.dump(originalSettings), 'utf8');
    require.cache[OMP_CONFIG_PATH].exports.resolveOmpRuntime = vi.fn(() => ({
      runtime: 'omp',
      command: 'omp',
      installed: true
    }));
    const modelsRunner = vi.fn(() => ({
      status: 1,
      stdout: '',
      stderr: 'schema failed'
    }));

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    expect(() => manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      model: 'gpt-demo'
    }], { modelsRunner, validateWithCli: true })).toThrow('OMP models.yml validation failed: schema failed');
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'))).toEqual(originalModels);
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual(originalSettings);
    expect(fs.existsSync(paths.managedVisibilityState)).toBe(false);
  });

  test('syncs channel files without starting the OMP CLI by default', () => {
    const resolveOmpRuntime = vi.fn(() => {
      throw new Error('OMP CLI must not be probed during channel sync');
    });
    require.cache[OMP_CONFIG_PATH].exports.resolveOmpRuntime = resolveOmpRuntime;
    const modelsRunner = vi.fn();
    const catalogRunner = vi.fn();
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');

    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      model: 'gpt-demo'
    }], { modelsRunner, catalogRunner });

    expect(resolveOmpRuntime).not.toHaveBeenCalled();
    expect(modelsRunner).not.toHaveBeenCalled();
    expect(catalogRunner).not.toHaveBeenCalled();
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers['ctx-demo']).toBeDefined();
    expect(manager.getLastManagedOmpSyncResult().validation).toEqual({
      skipped: true,
      reason: 'cli-validation-disabled',
      warnings: []
    });
  });

  test('does not invent metadata for an unknown user-added model', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([{
      id: 'channel-future',
      providerKey: 'future-provider',
      baseUrl: 'https://future.example/v1',
      model: 'future-model'
    }]);

    const model = yaml.load(fs.readFileSync(target, 'utf8')).providers['ctx-future-provider'].models[0];
    expect(model).toEqual({ id: 'future-model' });
    expect(model).not.toHaveProperty('reasoning');
    expect(model).not.toHaveProperty('contextWindow');
    expect(model).not.toHaveProperty('maxTokens');
    expect(model).not.toHaveProperty('cost');
    expect(manager.normalizeModels({ model: 'claude-future-unlisted' })).toEqual([
      { id: 'claude-future-unlisted' }
    ]);
  });

  test('writes the base model once and keeps thinking effort in the default selector', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([{
      id: 'channel-gpt',
      providerKey: 'openai-official',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5.5:high',
      allowedModels: ['gpt-5.5']
    }]);

    const config = yaml.load(fs.readFileSync(target, 'utf8'));
    const models = config.providers['ctx-openai-official'].models;
    expect(models).toHaveLength(1);
    expect(models[0]).toEqual(expect.objectContaining({
      id: 'gpt-5.5',
      reasoning: true,
      contextWindow: 1050000,
      maxTokens: 128000,
      thinking: {
        mode: 'effort',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultLevel: 'medium'
      }
    }));
    expect(manager.getLastManagedOmpSyncResult().managedEnabledModels).toEqual([
      'ctx-openai-official/gpt-5.5'
    ]);
    expect(manager.getLastManagedOmpSyncResult().managedDefaultModel).toBe(
      'ctx-openai-official/gpt-5.5:high'
    );
  });

  test('writes native thinking for legacy catalog rows, aliases and unedited models in direct and gateway mode', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const channel = {
      id: 'channel-pro', providerKey: 'openai_pro', providerApi: 'openai-responses',
      baseUrl: 'https://example.test/v1', model: 'gpt-6-luna:max',
      allowedModels: ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'],
      models: [
        {
          id: 'gpt-6-luna', provider: 'openai', sourceId: 'openai/gpt-6-luna', toolTypes: ['omp'],
          limit: { context: 64000, output: 32000 }, pricing: { input: 2, output: 5, cacheCreation: 3 },
          reasoning: true
        },
        { id: 'gpt-6.2-sol', reasoning: true, reasoningLevels: ['off', 'auto', 'low', 'max'] },
        { id: 'local', reasoning: true, thinking: { mode: 'effort', efforts: ['high', 'max'], defaultLevel: 'max' } }
      ]
    };
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
    for (const options of [{ direct: true }, { gateway: { host: '127.0.0.1', port: 20092, secret: 'test' } }]) {
      const target = manager.writeManagedOmpProviders([channel], options);
      const config = yaml.load(fs.readFileSync(target, 'utf8'));
      const providerId = options.direct ? 'openai_pro' : 'ctx-openai_pro';
      const models = config.providers[providerId].models;
      expect(models).toHaveLength(4);
      const byId = Object.fromEntries(models.map(model => [model.id, model]));
      expect(byId['gpt-6-luna']).toMatchObject({
        contextWindow: 64000, maxTokens: 32000, cost: { input: 2, output: 5, cacheWrite: 3, cacheRead: 0 },
        thinking: { mode: 'effort', efforts, defaultLevel: 'medium' }
      });
      expect(byId['gpt-6.2-sol'].thinking).toEqual({ mode: 'effort', efforts: ['low', 'max'] });
      expect(byId['gpt-6.3-astra'].thinking).toEqual({ mode: 'effort', efforts, defaultLevel: 'high' });
      expect(byId.local).toEqual(channel.models[2]);
      for (const model of models) {
        for (const key of ['provider', 'toolTypes', 'sourceId', 'limit', 'pricing', 'reasoningLevels']) {
          expect(model).not.toHaveProperty(key);
        }
      }
      expect(manager.getLastManagedOmpSyncResult().warnings).toEqual([]);
      expect(manager.getLastManagedOmpSyncResult().managedDefaultModel).toBe(`${providerId}/gpt-6-luna:max`);
    }
  });

  test('preserves Astra persistent separately from its normal default and only enables it for the resolved Codex provider', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const id = 'gpt-6.3-astra';
    const channel = {
      id: 'codex-direct', providerKey: 'openai-codex', providerApi: 'openai-codex-responses',
      baseUrl: 'https://example.test', model: id + ':persistent', allowedModels: [id]
    };
    const target = manager.writeManagedOmpProviders([channel], { direct: true });
    const provider = yaml.load(fs.readFileSync(target, 'utf8')).providers['openai-codex'];
    expect(provider.models).toHaveLength(1);
    expect(provider.models[0]).toMatchObject({
      id, reasoning: true,
      thinking: { mode: 'effort', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'], defaultLevel: 'high' }
    });
    const settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual(['openai-codex/' + id]);
    expect(settings.modelRoles.default).toBe('openai-codex/' + id + ':persistent');
    const restricted = manager.normalizeModels({ ...channel, models: [{ id, reasoningLevels: ['low', 'max'] }] });
    expect(restricted[0].thinking.efforts).toEqual(['low', 'max']);
    const managed = manager.buildManagedModelsConfig([{ ...channel, models: provider.models }], { providers: {} });
    expect(managed.providers['ctx-openai-codex'].models[0].thinking.efforts).not.toContain('persistent');
    expect(provider.models[0].thinking.efforts).toContain('persistent');
  });

  test('round-trips complete model and provider-level OMP parameters', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const target = manager.writeManagedOmpProviders([{
      id: 'channel-custom',
      providerKey: 'custom',
      baseUrl: 'https://custom.example/v1',
      model: 'future-model',
      modelMetadataMode: 'manual',
      models: [{
        id: 'future-model',
        api: 'openai-responses',
        reasoning: true,
        thinking: { mode: 'effort', efforts: ['low', 'high'] },
        input: ['text'],
        supportsTools: true,
        cost: { input: 1, output: 2 },
        contextWindow: 500000,
        maxTokens: 64000,
        omitMaxOutputTokens: false,
        compat: { supportsDeveloperRole: true, maxTokensField: 'max_completion_tokens' },
        remoteCompaction: { enabled: true, endpoint: '/compact' }
      }],
      providerConfig: {
        compat: { supportsStrictMode: true },
        discovery: 'openai-models-list',
        modelOverrides: { 'future-model': { maxTokens: 32000 } },
        disableStrictTools: false,
        transport: 'pi-native'
      }
    }]);

    const provider = yaml.load(fs.readFileSync(target, 'utf8')).providers['ctx-custom'];
    expect(provider).toEqual(expect.objectContaining({
      discovery: 'openai-models-list',
      modelOverrides: { 'future-model': { maxTokens: 32000 } },
      disableStrictTools: false,
      transport: 'pi-native'
    }));
    expect(provider.models[0]).toEqual(expect.objectContaining({
      id: 'future-model',
      reasoning: true,
      supportsTools: true,
      contextWindow: 500000,
      maxTokens: 64000,
      omitMaxOutputTokens: false
    }));
  });

  test('removes only managed ctx providers and deletes legacy extension', () => {
    fs.mkdirSync(path.dirname(paths.managedProviderExtension), { recursive: true });
    fs.writeFileSync(paths.managedProviderExtension, 'legacy extension', 'utf8');
    fs.writeFileSync(paths.modelsYml, yaml.dump({
      providers: {
        openai: { api: 'openai-responses' },
        'ctx-old': {
          baseUrl: 'http://127.0.0.1:20092/omp/aaaaaaaaaaaaaaaaaaaaaaaa',
          apiKey: `ctx_${'c'.repeat(40)}`,
          api: 'openai-completions',
          models: [{ id: 'old' }]
        }
      }
    }), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    expect(manager.isManagedOmpProvidersActive()).toBe(true);
    manager.removeManagedOmpProviders();

    const config = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(config.providers).toEqual({
      openai: { api: 'openai-responses' }
    });
    expect(fs.existsSync(paths.managedProviderExtension)).toBe(false);
    expect(manager.isManagedOmpProvidersActive()).toBe(false);
  });

  test('removes stale ctx model roles when visibility state is missing', () => {
    fs.writeFileSync(paths.modelsYml, yaml.dump({
      providers: {
        openai: { api: 'openai-responses' },
        'ctx-old': {
          baseUrl: 'http://127.0.0.1:20092/omp/aaaaaaaaaaaaaaaaaaaaaaaa',
          apiKey: `ctx_${'c'.repeat(40)}`,
          api: 'openai-completions',
          models: [{ id: 'old' }]
        }
      }
    }), 'utf8');
    fs.writeFileSync(paths.settings, yaml.dump({
      enabledModels: ['ctx-old/old', 'openai/gpt-5'],
      modelRoles: {
        default: 'ctx-old/old:high',
        plan: 'ctx-old/old:xhigh',
        slow: 'openai/gpt-5'
      },
      retry: {
        maxAttempts: 3,
        fallbackChains: {
          default: ['ctx-old/old:high', 'openai/gpt-5'],
          review: 'ctx-old/old:xhigh'
        }
      }
    }), 'utf8');

    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.removeManagedOmpProviders();

    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8'))).toEqual({
      enabledModels: ['openai/gpt-5'],
      modelRoles: {
        slow: 'openai/gpt-5'
      },
      retry: {
        maxAttempts: 3,
        fallbackChains: {
          default: ['openai/gpt-5']
        }
      }
    });
    expect(manager.getLastManagedOmpSyncResult().warnings).toEqual([
      'Removed stale coding-tool-x managed OMP enabledModels entries without a visibility state file.',
      'Removed stale coding-tool-x managed OMP modelRoles entries without a visibility state file.',
      'Removed stale coding-tool-x managed OMP retry.fallbackChains entries without a visibility state file.'
    ]);
  });

  test('rolls back models, settings and visibility state when cleanup validation fails', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    manager.writeManagedOmpProviders([{
      id: 'channel-1',
      providerKey: 'demo',
      baseUrl: 'https://demo.example/v1',
      model: 'gpt-demo'
    }]);
    const beforeModels = fs.readFileSync(paths.modelsYml);
    const beforeSettings = fs.readFileSync(paths.settings);
    const beforeState = fs.readFileSync(paths.managedVisibilityState);
    require.cache[OMP_CONFIG_PATH].exports.resolveOmpRuntime = vi.fn(() => ({
      runtime: 'omp',
      command: 'omp',
      installed: true
    }));

    expect(() => manager.removeManagedOmpProviders({
      validateWithCli: true,
      modelsRunner: vi.fn(() => ({
        status: 1,
        stdout: '',
        stderr: 'cleanup schema failed'
      }))
    })).toThrow('OMP models.yml validation failed: cleanup schema failed');

    expect(fs.readFileSync(paths.modelsYml)).toEqual(beforeModels);
    expect(fs.readFileSync(paths.settings)).toEqual(beforeSettings);
    expect(fs.readFileSync(paths.managedVisibilityState)).toEqual(beforeState);
  });

  test('preserves a same-named native provider and only removes tool-owned collision providers', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const nativeProvider = {
      baseUrl: 'https://user.example/v1',
      apiKey: 'user-secret',
      api: 'openai-responses',
      models: [{ id: 'user-model' }]
    };
    fs.writeFileSync(paths.modelsYml, yaml.dump({ providers: { alpha: nativeProvider } }));
    fs.writeFileSync(paths.settings, yaml.dump({
      theme: 'dark',
      disabledProviders: ['user-manual'],
      modelRoles: { plan: 'alpha/user-model' }
    }));
    const channels = [{
      id: 'channel-alpha',
      providerKey: 'alpha',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'alpha-secret',
      model: 'alpha-model',
      models: [{ id: 'alpha-model' }]
    }];

    manager.writeManagedOmpProviders(channels, { direct: true });

    let models = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(models.providers.alpha).toEqual(nativeProvider);
    const ownedProviderId = Object.keys(models.providers).find(providerId => providerId !== 'alpha');
    expect(ownedProviderId).toMatch(/^alpha-[a-f0-9]{8}$/);
    expect(models.providers[ownedProviderId]).toMatchObject({
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'alpha-secret'
    });
    expect(Object.keys(models.providers)).toHaveLength(2);

    let settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.disabledProviders).toEqual(['user-manual']);
    expect(settings.enabledModels).toEqual([`${ownedProviderId}/alpha-model`]);
    expect(settings.modelRoles.plan).toBe('alpha/user-model');

    manager.writeManagedOmpProviders(channels, { direct: true });
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'))).toEqual(models);
    const state = JSON.parse(fs.readFileSync(paths.managedVisibilityState, 'utf8'));
    expect(state.channelProviderIds).toEqual({ 'channel-alpha': ownedProviderId });

    manager.writeManagedOmpProviders(channels, {
      gateway: { host: '127.0.0.1', port: 20092, secret: 'test-secret' }
    });
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers.alpha).toEqual(nativeProvider);
    manager.writeManagedOmpProviders(channels, { direct: true });
    models = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(models.providers.alpha).toEqual(nativeProvider);
    expect(models.providers[ownedProviderId]).toMatchObject({
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'alpha-secret'
    });
    settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.modelRoles.plan).toBe('alpha/user-model');

    manager.removeManagedOmpProviders();
    expect(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers).toEqual({ alpha: nativeProvider });
    settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings).toEqual({
      theme: 'dark',
      disabledProviders: ['user-manual'],
      modelRoles: { plan: 'alpha/user-model' }
    });
  });

  test('keeps an enabled direct provider usable when its native id is explicitly disabled', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    fs.writeFileSync(paths.settings, yaml.dump({
      disabledProviders: ['alpha', 'unrelated-disabled']
    }));
    const channels = [{
      id: 'channel-alpha',
      providerKey: 'alpha',
      baseUrl: 'https://alpha.example/v1',
      apiKey: 'alpha-secret',
      model: 'alpha-model',
      models: [{ id: 'alpha-model' }]
    }];

    manager.writeManagedOmpProviders(channels, { direct: true });

    let models = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    const directProviderIds = Object.keys(models.providers);
    expect(directProviderIds).toHaveLength(1);
    expect(directProviderIds[0]).toMatch(/^alpha-[a-f0-9]{8}$/);
    let settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual([`${directProviderIds[0]}/alpha-model`]);
    expect(settings.disabledProviders).toEqual(['alpha', 'unrelated-disabled']);

    manager.writeManagedOmpProviders(channels, {
      gateway: { host: '127.0.0.1', port: 20092, secret: 'test-secret' }
    });
    manager.writeManagedOmpProviders(channels, { direct: true });

    models = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(Object.keys(models.providers)).toEqual(directProviderIds);
    expect(settings.enabledModels).toEqual([`${directProviderIds[0]}/alpha-model`]);
    expect(settings.disabledProviders).toEqual(['alpha', 'unrelated-disabled']);
  });

  test('keeps two same-providerKey channels independently selectable across reordered and toggled writes', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const primary = {
      id: 'alpha',
      providerKey: 'alpha',
      baseUrl: 'https://alpha-one.example/v1',
      apiKey: 'secret-one',
      model: 'alpha-one',
      models: [{ id: 'alpha-one' }]
    };
    const backup = {
      id: 'alpha-backup',
      providerKey: 'alpha',
      baseUrl: 'https://alpha-two.example/v1',
      apiKey: 'secret-two',
      model: 'alpha-two',
      models: [{ id: 'alpha-two' }]
    };

    manager.writeManagedOmpProviders([primary, backup], { direct: true });

    const firstModels = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    const providerIds = Object.keys(firstModels.providers).sort();
    expect(providerIds).toHaveLength(2);
    expect(providerIds).toContain('alpha');
    const backupProviderId = providerIds.find(providerId => providerId !== 'alpha');
    expect(backupProviderId).toMatch(/^alpha-[a-f0-9]{8}$/);
    expect(firstModels.providers.alpha).toMatchObject({
      baseUrl: 'https://alpha-one.example/v1',
      apiKey: 'secret-one',
      models: [expect.objectContaining({ id: 'alpha-one' })]
    });
    expect(firstModels.providers[backupProviderId]).toMatchObject({
      baseUrl: 'https://alpha-two.example/v1',
      apiKey: 'secret-two',
      models: [expect.objectContaining({ id: 'alpha-two' })]
    });
    let settings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(settings.enabledModels).toEqual(expect.arrayContaining([
      'alpha/alpha-one',
      `${backupProviderId}/alpha-two`
    ]));
    const firstMapping = JSON.parse(fs.readFileSync(paths.managedVisibilityState, 'utf8')).channelProviderIds;
    expect(firstMapping).toEqual({ alpha: 'alpha', 'alpha-backup': backupProviderId });

    manager.writeManagedOmpProviders([backup, primary], { direct: true });
    const reorderedModels = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    expect(Object.keys(reorderedModels.providers).sort()).toEqual(providerIds);
    expect(reorderedModels.providers).toEqual(firstModels.providers);
    expect(JSON.parse(fs.readFileSync(paths.managedVisibilityState, 'utf8')).channelProviderIds)
      .toEqual(firstMapping);

    manager.writeManagedOmpProviders([primary], { direct: true });
    expect(Object.keys(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers)).toEqual(['alpha']);
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8')).enabledModels)
      .not.toContain(`${backupProviderId}/alpha-two`);

    manager.writeManagedOmpProviders([backup, primary], { direct: true });
    expect(Object.keys(yaml.load(fs.readFileSync(paths.modelsYml, 'utf8')).providers).sort())
      .toEqual(providerIds);
  });

  test('preserves distinct hashed gateway fallback rules when handing back to direct ids', () => {
    const manager = require('../../../src/platforms/drivers/omp/native-config-implementation');
    const primary = {
      id: 'alpha',
      providerKey: 'alpha',
      baseUrl: 'https://alpha-one.example/v1',
      apiKey: 'secret-one',
      model: 'alpha-one',
      models: [{ id: 'alpha-one' }]
    };
    const backup = {
      id: 'alpha-backup',
      providerKey: 'alpha',
      baseUrl: 'https://alpha-two.example/v1',
      apiKey: 'secret-two',
      model: 'alpha-two',
      models: [{ id: 'alpha-two' }]
    };
    const gateway = { host: '127.0.0.1', port: 20092, secret: 'test-secret' };

    manager.writeManagedOmpProviders([primary, backup], { gateway });

    const managedModels = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    const hashedProviderIds = Object.keys(managedModels.providers).sort();
    expect(hashedProviderIds).toHaveLength(2);
    hashedProviderIds.forEach((providerId) => {
      expect(providerId).toMatch(/^ctx-alpha-[a-f0-9]{8}$/);
    });
    const mapping = JSON.parse(fs.readFileSync(paths.managedVisibilityState, 'utf8')).channelProviderIds;
    const primaryHashed = mapping.alpha;
    const backupHashed = mapping['alpha-backup'];
    expect(primaryHashed).not.toBe(backupHashed);
    const managedSettings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    managedSettings.retry = {
      maxAttempts: 2,
      fallbackChains: {
        [`${primaryHashed}/alpha-one`]: [`${backupHashed}/alpha-two`],
        [`${backupHashed}/alpha-two`]: [`${primaryHashed}/alpha-one`]
      }
    };
    fs.writeFileSync(paths.settings, yaml.dump(managedSettings), 'utf8');

    manager.writeManagedOmpProviders([primary, backup], { direct: true });

    const directModels = yaml.load(fs.readFileSync(paths.modelsYml, 'utf8'));
    const directProviderIds = Object.keys(directModels.providers).sort();
    expect(directProviderIds).toContain('alpha');
    const directBackupId = directProviderIds.find(providerId => providerId !== 'alpha');
    const directSettings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    expect(directSettings.retry).toEqual({
      maxAttempts: 2,
      fallbackChains: {
        'alpha/alpha-one': [`${directBackupId}/alpha-two`],
        [`${directBackupId}/alpha-two`]: ['alpha/alpha-one']
      }
    });

    manager.writeManagedOmpProviders([primary, backup], { gateway });
    const cycledManagedSettings = yaml.load(fs.readFileSync(paths.settings, 'utf8'));
    const cycledManagedKeys = Object.keys(cycledManagedSettings.retry.fallbackChains);
    expect(cycledManagedKeys).toHaveLength(2);
    expect(new Set(cycledManagedKeys).size).toBe(2);
    cycledManagedKeys.forEach((key) => {
      expect(key).toMatch(/^ctx-alpha-[a-f0-9]{8}\/alpha-(one|two)$/);
    });

    manager.writeManagedOmpProviders([primary, backup], { direct: true });
    expect(yaml.load(fs.readFileSync(paths.settings, 'utf8')).retry).toEqual(directSettings.retry);
  });
});
