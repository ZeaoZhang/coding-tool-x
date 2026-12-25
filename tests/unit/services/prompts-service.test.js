const fs = require('fs');
const os = require('os');
const path = require('path');

const PLATFORM_PATH_ENV_KEYS = [
  'PI_CODING_AGENT_DIR',
  'OMP_CODING_AGENT_DIR',
  'OMP_CONFIG_DIR',
  'OMP_PROFILE',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'DSH_HOME'
];
let savedPlatformPathEnv = null;

function isolatePlatformPathEnv() {
  savedPlatformPathEnv = {};
  for (const key of PLATFORM_PATH_ENV_KEYS) {
    savedPlatformPathEnv[key] = process.env[key];
    delete process.env[key];
  }
}

function restorePlatformPathEnv() {
  if (!savedPlatformPathEnv) return;
  for (const [key, value] of Object.entries(savedPlatformPathEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedPlatformPathEnv = null;
}

let testDir;
let globalClaudeDir;

function stubModules() {
  const pathsModulePath = require.resolve('../../../src/config/paths');
  require.cache[pathsModulePath] = {
    id: pathsModulePath,
    filename: pathsModulePath,
    loaded: true,
    exports: {
      NATIVE_PATHS: {
        claude: {
          dir: globalClaudeDir,
          settings: path.join(globalClaudeDir, 'settings.json')
        },
        opencode: { config: path.join(testDir, 'opencode') },
        gemini: { env: path.join(testDir, 'gemini', '.env') },
        omp: {
          dir: path.join(testDir, 'omp-agent'),
          prompts: path.join(testDir, 'omp-agent', 'prompts')
        }
      },
      PATHS: {
        prompts: path.join(testDir, 'store', 'prompts.json')
      }
    }
  };

  const homeDirPath = require.resolve('../../../src/utils/home-dir');
  require.cache[homeDirPath] = {
    id: homeDirPath,
    filename: homeDirPath,
    loaded: true,
    exports: {
      resolvePreferredHomeDir: () => testDir
    }
  };
}

function stubDynamicPromptRuntime(driver) {
  const runtime = require('../../../src/platforms/runtime');
  const definitions = [
    { key: 'demo-cli', enabled: false, capabilities: { prompts: 'generic-prompt' } },
    { key: 'mcp-only', capabilities: { mcp: 'generic-mcp' } }
  ];
  const byKey = new Map(definitions.map(definition => [definition.key, definition]));
  const registry = {
    list: () => definitions,
    resolve: key => byKey.get(String(key).trim().toLowerCase()) || null,
    getCapability: (key, capability) => byKey.get(String(key).trim().toLowerCase())?.capabilities?.[capability] || null
  };
  const platformRuntime = {
    getDriver: vi.fn(() => driver)
  };
  const registrySpy = vi.spyOn(runtime, 'getPlatformRegistry').mockReturnValue(registry);
  const runtimeSpy = vi.spyOn(runtime, 'getPlatformRuntime').mockReturnValue(platformRuntime);
  return () => {
    registrySpy.mockRestore();
    runtimeSpy.mockRestore();
  };
}

beforeEach(() => {
  isolatePlatformPathEnv();
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-service-'));
  globalClaudeDir = path.join(testDir, 'custom-claude');
  stubModules();
  delete require.cache[require.resolve('../../../src/server/services/prompts-service')];
});

afterEach(() => {
  restorePlatformPathEnv();
  fs.rmSync(testDir, { recursive: true, force: true });
  [
    '../../../src/server/services/prompts-service',
    '../../../src/config/paths',
    '../../../src/utils/home-dir'
  ].forEach((mod) => {
    try {
      delete require.cache[require.resolve(mod)];
    } catch (_) {}
  });
});

describe('prompts-service initialization and preset management', () => {
  test('initializes without built-in prompts and imports existing Claude prompt as current preset', () => {
    const claudePromptPath = path.join(globalClaudeDir, 'CLAUDE.md');
    fs.mkdirSync(path.dirname(claudePromptPath), { recursive: true });
    fs.writeFileSync(claudePromptPath, '# Existing prompt', 'utf8');

    const promptsService = require('../../../src/server/services/prompts-service');
    const result = promptsService.getAllPresets();

    expect(result.activePresetId).toBe('current');
    expect(result.presets.current.content).toBe('# Existing prompt');
    expect(Object.keys(result.presets)).toEqual(['current']);
  });

  test('removes legacy built-in prompts on load and allows deleting every preset', () => {
    const storeDir = path.join(testDir, 'store');
    fs.mkdirSync(storeDir, { recursive: true });
    fs.writeFileSync(path.join(storeDir, 'prompts.json'), JSON.stringify({
      activePresetId: 'tpl-code-review',
      presets: {
        'tpl-code-review': { id: 'tpl-code-review', name: '代码审查', content: 'old', isBuiltin: true },
        'tpl-debugging': { id: 'tpl-debugging', name: '调试专家', content: 'old', isBuiltin: true },
        'tpl-refactor': { id: 'tpl-refactor', name: '重构助手', content: 'old', isBuiltin: true },
        custom: { id: 'custom', name: 'Custom', content: 'hello' }
      }
    }), 'utf8');

    const promptsService = require('../../../src/server/services/prompts-service');
    const result = promptsService.getAllPresets();

    expect(Object.keys(result.presets)).toEqual(['custom']);
    expect(result.activePresetId).toBeNull();
    expect(promptsService.getStats()).toMatchObject({ total: 1, builtin: 0, custom: 1 });
    expect(promptsService.deletePreset('custom')).toBe(true);
  });

  test('savePreset normalizes apps and does not retain built-in flags', () => {
    const promptsService = require('../../../src/server/services/prompts-service');

    const saved = promptsService.savePreset({
      id: 'custom',
      name: 'Custom',
      content: 'hello',
      apps: { claude: true, omp: true },
      isBuiltin: true
    });

    expect(saved.apps).toEqual({
      claude: true,
      codex: true,
      dsh: false,
      gemini: true,
      opencode: false,
      omp: true
    });
    expect(saved.isBuiltin).toBeUndefined();
    expect(promptsService.deletePreset('custom')).toBe(true);
  });
});

describe('prompts-service platform sync', () => {
  test('activatePreset writes registry-backed prompt files including OMP global AGENTS.md', async () => {
    const promptsService = require('../../../src/server/services/prompts-service');
    promptsService.savePreset({
      id: 'team-preset',
      name: 'Team Preset',
      content: 'team instructions',
      apps: { claude: true, codex: false, gemini: true, opencode: true, omp: true }
    });

    const preset = await promptsService.activatePreset('team-preset');
    const ompTemplatePath = path.join(testDir, 'omp-agent', 'prompts', 'coding-tool-x', 'prompt.md');

    expect(preset.id).toBe('team-preset');
    expect(fs.readFileSync(path.join(globalClaudeDir, 'CLAUDE.md'), 'utf8')).toBe('team instructions');
    expect(fs.existsSync(path.join(testDir, '.codex', 'AGENTS.md'))).toBe(false);
    expect(fs.readFileSync(path.join(testDir, '.gemini', 'GEMINI.md'), 'utf8')).toBe('team instructions');
    expect(fs.readFileSync(path.join(testDir, 'opencode', 'AGENTS.md'), 'utf8')).toBe('team instructions');
    expect(fs.readFileSync(path.join(testDir, 'omp-agent', 'AGENTS.md'), 'utf8')).toBe('team instructions');
    expect(fs.existsSync(ompTemplatePath)).toBe(false);
  });

  test('deactivatePrompt clears active preset and removes prompt files', async () => {
    const promptsService = require('../../../src/server/services/prompts-service');
    promptsService.savePreset({
      id: 'team-preset',
      name: 'Team Preset',
      content: 'team instructions',
      apps: { claude: true, omp: true }
    });
    await promptsService.activatePreset('team-preset');
    const userTemplate = path.join(testDir, 'omp-agent', 'prompts', 'user-owned.md');
    fs.mkdirSync(path.dirname(userTemplate), { recursive: true });
    fs.writeFileSync(userTemplate, 'keep me', 'utf8');

    const result = await promptsService.deactivatePrompt();
    const active = promptsService.getActivePreset();

    expect(result.claude).toBe(true);
    expect(result.omp).toBe(true);
    expect(active.activePresetId).toBeNull();
    expect(fs.existsSync(path.join(globalClaudeDir, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(testDir, 'omp-agent', 'AGENTS.md'))).toBe(false);
    expect(fs.existsSync(path.join(testDir, 'omp-agent', 'prompts', 'coding-tool-x', 'prompt.md'))).toBe(false);
    expect(fs.existsSync(userTemplate)).toBe(true);
  });

  test('activates OMP-only presets into the global AGENTS.md', async () => {
    const promptsService = require('../../../src/server/services/prompts-service');
    promptsService.savePreset({
      id: 'first',
      name: 'First',
      content: 'first instructions',
      apps: { omp: true, claude: false, codex: false, gemini: false, opencode: false }
    });

    await promptsService.activatePreset('first');

    expect(fs.readFileSync(path.join(testDir, 'omp-agent', 'AGENTS.md'), 'utf8')).toBe('first instructions');
    expect(fs.existsSync(path.join(testDir, 'omp-agent', 'prompts', 'coding-tool-x', 'prompt.md'))).toBe(false);
  });
});

describe('prompts-service import and stats', () => {
  test('returns typed errors for missing and empty prompt files on all platforms', async () => {
    const promptsService = require('../../../src/server/services/prompts-service');

    for (const platform of ['claude', 'codex', 'gemini', 'opencode', 'omp']) {
      const error = await Promise.resolve()
        .then(() => promptsService.importFromPlatform(platform, 'Missing'))
        .catch(err => err);
      expect(error).toBeInstanceOf(Error);
      expect(error.status).toBe(404);
      expect(error.code).toBe('prompt_file_missing');
      expect(error.platform).toBe(platform);
    }

    const dshError = await Promise.resolve()
      .then(() => promptsService.importFromPlatform('dsh', 'Missing'))
      .catch(err => err);
    expect(dshError.status).toBe(400);
    expect(dshError.code).toBe('prompt_empty');
    expect(dshError.platform).toBe('dsh');

    const codexPromptPath = path.join(testDir, '.codex', 'AGENTS.md');
    fs.mkdirSync(path.dirname(codexPromptPath), { recursive: true });
    fs.writeFileSync(codexPromptPath, '', 'utf8');

    const emptyError = await Promise.resolve()
      .then(() => promptsService.importFromPlatform('codex', 'Empty'))
      .catch(err => err);
    expect(emptyError.status).toBe(400);
    expect(emptyError.code).toBe('prompt_empty');
    expect(emptyError.message).toContain(codexPromptPath);
  });

  test('imports preset from platform file and reports stats', () => {
    const codexPromptPath = path.join(testDir, '.codex', 'AGENTS.md');
    fs.mkdirSync(path.dirname(codexPromptPath), { recursive: true });
    fs.writeFileSync(codexPromptPath, 'codex prompt', 'utf8');

    const promptsService = require('../../../src/server/services/prompts-service');
    const imported = promptsService.importFromPlatform('codex', 'Imported Codex');
    const platformStatus = promptsService.getPlatformStatus();
    const stats = promptsService.getStats();

    expect(imported.name).toBe('Imported Codex');
    expect(imported.apps.codex).toBe(true);
    expect(platformStatus.codex.exists).toBe(true);
    expect(platformStatus.omp).toEqual(expect.objectContaining({
      path: path.join(testDir, 'omp-agent', 'AGENTS.md'),
      exists: false
    }));
    expect(stats.total).toBe(1);
    expect(stats.builtin).toBe(0);
  });

  test('readPlatformPrompt rejects invalid platforms through service', () => {
    const promptsService = require('../../../src/server/services/prompts-service');

    expect(() => promptsService.readPlatformPrompt('invalid')).toThrow(/无效的平台/);
  });
});

describe('legacy prompt file adapters', () => {
  test('reads, writes, and removes fixed native prompt files', () => {
    const promptsService = require('../../../src/server/services/prompts-service');
    const cases = [
      ['claude', path.join(globalClaudeDir, 'CLAUDE.md')],
    ];

    for (const [platform, promptPath] of cases) {
      expect(promptsService.writePlatformPrompt(platform, `${platform} prompt`)).toBe(`${platform} prompt`);
      expect(promptsService.readPlatformPrompt(platform)).toBe(`${platform} prompt`);
      expect(promptsService.removePlatformPrompt(platform)).toBe(true);
      expect(fs.existsSync(promptPath)).toBe(false);
    }

    const ompPromptPath = path.join(testDir, 'omp-agent', 'AGENTS.md');
    expect(promptsService.writePlatformPrompt('omp', 'omp prompt')).toBe('omp prompt');
    expect(promptsService.readPlatformPrompt('omp')).toBe('omp prompt');
    expect(fs.existsSync(ompPromptPath)).toBe(true);
    expect(promptsService.removePlatformPrompt('omp')).toBe(true);
    expect(fs.existsSync(ompPromptPath)).toBe(false);
  });
});
describe('registry-driven prompt platforms', () => {
  it('reads, writes, removes, syncs, and imports a generic prompt capability', async () => {
    let content = 'generic prompt';
    const driver = {
      read: vi.fn(async () => content),
      write: vi.fn(async value => {
        content = value;
        return { status: 'ok', capability: 'prompts', operation: 'write' };
      }),
      remove: vi.fn(async () => {
        content = '';
        return { status: 'ok', capability: 'prompts', operation: 'remove' };
      })
    };
    const restore = stubDynamicPromptRuntime(driver);
    const promptsService = require('../../../src/server/services/prompts-service');

    try {
      expect(await promptsService.readPlatformPrompt('demo-cli')).toBe('generic prompt');
      expect(await promptsService.writePlatformPrompt('demo-cli', 'updated prompt')).toBe('updated prompt');

      const preset = promptsService.savePreset({
        id: 'generic-preset',
        name: 'Generic preset',
        content: 'preset content',
        apps: { 'demo-cli': true, omp: false }
      });
      await promptsService.activatePreset(preset.id);
      expect(content).toBe('preset content');

      const imported = await promptsService.importFromPlatform('demo-cli', 'Imported generic');
      expect(imported.name).toBe('Imported generic');
      expect(imported.apps['demo-cli']).toBe(true);

      expect(await promptsService.removePlatformPrompt('demo-cli')).toBe(true);
      expect(driver.write).toHaveBeenCalled();
      expect(driver.remove).toHaveBeenCalled();
    } finally {
      restore();
    }
  });
  it('lists prompt-capable registry platforms regardless of manifest enabled state', async () => {
    const driver = {
      read: vi.fn(async () => 'generic prompt'),
      write: vi.fn(async () => ({ status: 'ok', capability: 'prompts', operation: 'write' })),
      remove: vi.fn(async () => ({ status: 'ok', capability: 'prompts', operation: 'remove' }))
    };
    const restore = stubDynamicPromptRuntime(driver);
    const promptsService = require('../../../src/server/services/prompts-service');

    try {
      const status = await promptsService.getPlatformStatus();

      expect(status['demo-cli'].content).toBe('generic prompt');
      expect(status['demo-cli'].path).toBeUndefined();
      expect(status.omp).toBeUndefined();
      expect(driver.read).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it('returns typed errors for unknown and non-prompt platforms', () => {
    const restore = stubDynamicPromptRuntime({
      read: vi.fn(async () => 'prompt'),
      write: vi.fn(async () => ({ status: 'ok', capability: 'prompts', operation: 'write' })),
      remove: vi.fn(async () => ({ status: 'ok', capability: 'prompts', operation: 'remove' }))
    });
    const promptsService = require('../../../src/server/services/prompts-service');

    try {
      expect(() => promptsService.readPlatformPrompt('missing-cli')).toThrow(/无效的平台/);
      expect(() => promptsService.readPlatformPrompt('mcp-only')).toThrow(/prompts capability/);
    } finally {
      restore();
    }
  });
});
