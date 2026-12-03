const fs = require('fs');
const os = require('os');
const path = require('path');

let testDir;
let baseDir;
let registryPath;
let configsDir;
let ConfigRegistryService;
let getSupportedPlatforms;
let buildPlatformSupport;
function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-registry-service-'));
  baseDir = path.join(testDir, '.cc-tool');
  registryPath = path.join(baseDir, 'config-registry.json');
  configsDir = path.join(baseDir, 'configs');

  const pathsModulePath = require.resolve('../../../src/config/paths');
  require.cache[pathsModulePath] = {
    id: pathsModulePath,
    filename: pathsModulePath,
    loaded: true,
    exports: {
      PATHS: {
        base: baseDir,
        configRegistry: registryPath,
        configs: configsDir
      },
      NATIVE_PATHS: {
        claude: {
          settings: path.join(testDir, '.claude', 'settings.json')
        }
      }
    }
  };

  delete require.cache[require.resolve('../../../src/server/services/config-registry-service')];
  ({ ConfigRegistryService, getSupportedPlatforms, buildPlatformSupport } = require('../../../src/server/services/config-registry-service'));
});

afterEach(() => {
  fs.rmSync(testDir, { recursive: true, force: true });
  [
    '../../../src/server/services/config-registry-service',
    '../../../src/config/paths'
  ].forEach((mod) => {
    try {
      delete require.cache[require.resolve(mod)];
    } catch (_) {}
  });
});

describe('ConfigRegistryService item persistence', () => {
  test('setItem normalizes platforms, preserves createdAt, and reports stats', () => {
    const service = new ConfigRegistryService();

    const created = service.setItem('plugins', 'demo-plugin', {
      source: 'remote'
    });
    const updated = service.setItem('plugins', 'demo-plugin', {
      enabled: false,
      platforms: { opencode: true },
      source: 'local'
    });
    service.setItem('commands', 'nested/review.md', {
      enabled: true,
      platforms: { codex: true, gemini: true, opencode: true }
    });

    expect(created.platforms).toEqual({
      claude: true,
      codex: false,
      dsh: false,
      gemini: false,
      opencode: false,
      omp: false
    });
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.enabled).toBe(false);
    expect(updated.platforms).toEqual({
      claude: false,
      codex: false,
      dsh: false,
      gemini: false,
      opencode: true,
      omp: false
    });

    const stats = service.getStats();
    expect(stats.total).toBe(2);
    expect(stats.byType.plugins).toMatchObject({
      total: 1,
      enabled: 0,
      disabled: 1,
      opencode: 1
    });
    expect(stats.byPlatform).toMatchObject({
      claude: 0,
      codex: 1,
      gemini: 1,
      opencode: 2,
      omp: 0
    });
  });

  test('getConfigPath rejects traversal and removeItem deletes stored config files', () => {
    const service = new ConfigRegistryService();
    service.setItem('commands', 'nested/review.md', {
      enabled: true,
      platforms: { claude: true }
    });
    const configPath = service.getConfigPath('commands', 'nested/review.md');
    writeFile(configPath, 'review body');

    expect(() => service.getConfigPath('commands', '../escape.md')).toThrow('Invalid config name');
    expect(service.configExists('commands', 'nested/review.md')).toBe(true);
    expect(service.getConfigContent('commands', 'nested/review.md')).toBe('review body');

    expect(service.removeItem('commands', 'nested/review.md')).toBe(true);
    expect(fs.existsSync(configPath)).toBe(false);
    expect(service.getItem('commands', 'nested/review.md')).toBeNull();
  });
});

  test('migrates legacy managed Skills into the effective control manifest without deleting artifacts', () => {
    const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
    const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
    const controlService = new EffectiveControlService({
      store: new ControlManifestStore({
        userPath: path.join(baseDir, 'effective-control.json'),
        projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
        fsImpl: fs
      })
    });
    const service = new ConfigRegistryService({ controlService });
    service.setItem('skills', 'legacy-skill', {
      enabled: false,
      platforms: { claude: true },
      source: 'imported'
    });
    writeFile(path.join(configsDir, 'skills', 'legacy-skill', 'SKILL.md'), '# legacy');

    service.migrateSkillControls();
    service.migrateSkillControls();

    const entry = controlService.getSkill(
      'skill:claude:user:user:local:claude:legacy-skill',
      { scope: 'user' }
    );
    expect(fs.existsSync(path.join(configsDir, 'skills', 'legacy-skill', 'SKILL.md'))).toBe(true);
    expect(entry).toEqual(expect.objectContaining({
      managed: true,
      enabled: false,
      artifact: expect.objectContaining({ state: 'ready' })
    }));
  });

test('migrates each legacy Skill platform flag independently', () => {
  const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
  const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
  const controlService = new EffectiveControlService({
    store: new ControlManifestStore({
      userPath: path.join(baseDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    })
  });
  const service = new ConfigRegistryService({ controlService });
  service.setItem('skills', 'platform-skill', {
    enabled: true,
    platforms: { claude: true, codex: false }
  });
  writeFile(path.join(configsDir, 'skills', 'platform-skill', 'SKILL.md'), '# skill');

  service.migrateSkillControls();

  expect(controlService.getSkill(
    'skill:claude:user:user:local:claude:platform-skill',
    { scope: 'user' }
  ).enabled).toBe(true);
  expect(controlService.getSkill(
    'skill:codex:user:user:local:codex:platform-skill',
    { scope: 'user' }
  ).enabled).toBe(false);
});

test('reconciles an existing native twin into the migrated local control entry', () => {
  const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
  const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
  const controlService = new EffectiveControlService({
    store: new ControlManifestStore({
      userPath: path.join(baseDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    })
  });
  const service = new ConfigRegistryService({ controlService });
  service.setItem('skills', 'imported-skill', {
    enabled: true,
    platforms: { claude: true },
    source: 'imported'
  });
  writeFile(path.join(configsDir, 'skills', 'imported-skill', 'SKILL.md'), '# imported');
  const artifactRoot = path.join(baseDir, 'artifacts', 'claude', 'shared');
  fs.mkdirSync(artifactRoot, { recursive: true });
  fs.writeFileSync(path.join(artifactRoot, 'SKILL.md'), '# imported');
  const artifact = {
    root: artifactRoot,
    contentHash: 'a'.repeat(64),
    state: 'ready',
    fetchedAt: 1
  };
  const localKey = 'skill:claude:user:user:local:claude:imported-skill';
  const nativeKey = 'skill:claude:user:user:native:claude:imported-skill';
  controlService.registerSkill({
    kind: 'skill',
    controlKey: localKey,
    platform: 'claude',
    scope: 'user',
    projectPath: null,
    sourceKey: 'local:claude:imported-skill',
    source: { kind: 'local', repoId: null, fullDirectory: 'imported-skill', revision: null },
    artifact,
    targetDirectory: 'imported-skill',
    cached: true,
    enabled: true,
    trust: 'approved',
    projection: { mode: 'native-symlink', state: 'enabled', sourceKey: 'local:claude:imported-skill' },
    managed: true
  });
  controlService.registerSkill({
    kind: 'skill',
    controlKey: nativeKey,
    platform: 'claude',
    scope: 'user',
    projectPath: null,
    sourceKey: 'native:claude:imported-skill',
    source: { kind: 'native', repoId: null, fullDirectory: 'imported-skill', revision: null },
    artifact: { ...artifact, root: path.join(baseDir, 'artifacts', 'claude', 'native') },
    targetDirectory: 'imported-skill',
    cached: true,
    enabled: true,
    trust: 'approved',
    projection: { mode: 'native-symlink', state: 'enabled', sourceKey: 'native:claude:imported-skill' },
    managed: true
  });

  service.migrateSkillControls();

  expect(controlService.getSkill(localKey, { scope: 'user' })).toEqual(expect.objectContaining({
    enabled: true,
    trust: 'approved'
  }));
  expect(controlService.getSkill(nativeKey, { scope: 'user' })).toBeNull();
});

test('creates the migrated local entry without leaving a native twin', () => {
  const { SkillArtifactStore } = require('../../../src/server/services/skill-artifact-store');
  const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
  const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
  const controlService = new EffectiveControlService({
    store: new ControlManifestStore({
      userPath: path.join(baseDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    })
  });
  const service = new ConfigRegistryService({
    controlService,
    artifactStore: new SkillArtifactStore({ root: path.join(baseDir, 'artifacts') })
  });
  writeFile(path.join(configsDir, 'skills', 'fresh-import', 'SKILL.md'), '# fresh');
  service.setItem('skills', 'fresh-import', {
    enabled: true,
    platforms: { claude: true },
    source: 'imported'
  });
  const nativeKey = 'skill:claude:user:user:native:claude:fresh-import';
  const nativeArtifact = service.artifactStore.publishSkill({
    platform: 'claude',
    sourceKey: 'native:claude:fresh-import',
    format: 'claude-skill-v1',
    files: [{ relativePath: 'SKILL.md', content: '# fresh' }],
    metadata: { name: 'fresh-import' }
  });
  controlService.registerSkill({
    kind: 'skill',
    controlKey: nativeKey,
    platform: 'claude',
    scope: 'user',
    projectPath: null,
    sourceKey: 'native:claude:fresh-import',
    source: { kind: 'native', repoId: null, fullDirectory: 'fresh-import', revision: null },
    artifact: { root: nativeArtifact.root, contentHash: nativeArtifact.contentHash, state: 'ready', fetchedAt: 1 },
    targetDirectory: 'fresh-import',
    cached: true,
    enabled: true,
    trust: 'approved',
    projection: { mode: 'native-symlink', state: 'enabled', sourceKey: 'native:claude:fresh-import' },
    managed: true
  });

  service.migrateSkillControls();

  expect(controlService.getSkill(
    'skill:claude:user:user:local:claude:fresh-import',
    { scope: 'user' }
  )).toEqual(expect.objectContaining({ enabled: true, trust: 'approved' }));
  expect(controlService.getSkill(nativeKey, { scope: 'user' })).toBeNull();
});

test('keeps a same-name native control entry when its content differs', () => {
  const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
  const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
  const controlService = new EffectiveControlService({
    store: new ControlManifestStore({
      userPath: path.join(baseDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    })
  });
  const service = new ConfigRegistryService({ controlService });
  service.setItem('skills', 'same-name', {
    enabled: true,
    platforms: { claude: true },
    source: 'imported'
  });
  const localKey = 'skill:claude:user:user:local:claude:same-name';
  const nativeKey = 'skill:claude:user:user:native:claude:same-name';
  for (const [controlKey, sourceKey, contentHash] of [
    [localKey, 'local:claude:same-name', 'a'.repeat(64)],
    [nativeKey, 'native:claude:same-name', 'b'.repeat(64)]
  ]) {
    controlService.registerSkill({
      kind: 'skill',
      controlKey,
      platform: 'claude',
      scope: 'user',
      projectPath: null,
      sourceKey,
      source: { kind: sourceKey.startsWith('native:') ? 'native' : 'local', repoId: null, fullDirectory: 'same-name', revision: null },
      artifact: { root: path.join(baseDir, 'artifacts', sourceKey.includes('native') ? 'native' : 'local'), contentHash, state: 'ready', fetchedAt: 1 },
      targetDirectory: 'same-name',
      cached: true,
      enabled: true,
      trust: 'approved',
      projection: { mode: 'native-symlink', state: 'enabled', sourceKey },
      managed: true
    });
  }

  service.migrateSkillControls();

  expect(controlService.getSkill(localKey, { scope: 'user' })).not.toBeNull();
  expect(controlService.getSkill(nativeKey, { scope: 'user' })).not.toBeNull();
});

test('never removes a distribution target that happens to share the migrated name', () => {
  const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
  const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
  const controlService = new EffectiveControlService({
    store: new ControlManifestStore({
      userPath: path.join(baseDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    })
  });
  const service = new ConfigRegistryService({ controlService });
  service.setItem('skills', 'distributed-name', {
    enabled: true,
    platforms: { claude: true },
    source: 'imported'
  });
  const localKey = 'skill:claude:user:user:local:claude:distributed-name';
  const nativeKey = 'skill:claude:user:user:native:claude:distributed-name';
  const artifact = { root: path.join(baseDir, 'artifacts', 'shared'), contentHash: 'c'.repeat(64), state: 'ready', fetchedAt: 1 };
  controlService.registerSkill({
    kind: 'skill',
    controlKey: localKey,
    platform: 'claude',
    scope: 'user',
    projectPath: null,
    sourceKey: 'local:claude:distributed-name',
    source: { kind: 'local', repoId: null, fullDirectory: 'distributed-name', revision: null },
    artifact,
    targetDirectory: 'distributed-name',
    cached: true,
    enabled: true,
    trust: 'approved',
    projection: { mode: 'native-symlink', state: 'enabled', sourceKey: 'local:claude:distributed-name' },
    managed: true
  });
  controlService.registerSkill({
    kind: 'skill',
    controlKey: nativeKey,
    platform: 'claude',
    scope: 'user',
    projectPath: null,
    sourceKey: 'native:claude:distributed-name',
    source: {
      kind: 'native',
      repoId: null,
      fullDirectory: 'distributed-name',
      revision: null,
      distributedFrom: 'skill:claude:user:user:repo:shared'
    },
    artifact,
    targetDirectory: 'distributed-name',
    cached: true,
    enabled: true,
    trust: 'approved',
    projection: {
      mode: 'native-symlink',
      state: 'enabled',
      sourceKey: 'native:claude:distributed-name',
      distributionSourceControlKey: 'skill:claude:user:user:repo:shared'
    },
    managed: true
  });

  service.migrateSkillControls();

  expect(controlService.getSkill(nativeKey, { scope: 'user' })).not.toBeNull();
});

test('rejects prototype keys across registry lookups and mutations', () => {
  const service = new ConfigRegistryService();
  expect(() => service.getItem('commands', '__proto__')).toThrow(/config name/i);
  expect(() => service.setItem('commands', '__proto__', {})).toThrow(/config name/i);
  expect(() => service.toggleEnabled('commands', 'constructor', true)).toThrow(/config name/i);
  expect(() => service.togglePlatform('commands', 'prototype', 'claude', true)).toThrow(/config name/i);
});
describe('ConfigRegistryService import and sync', () => {
  test('imports skills and nested commands from Claude directories', () => {
    const service = new ConfigRegistryService();
    writeFile(path.join(testDir, '.claude', 'skills', 'review-skill', 'SKILL.md'), '# skill');
    writeFile(path.join(testDir, '.claude', 'commands', 'nested', 'review.md'), '# command');

    const importedSkills = service.importFromClaude('skills');
    const importedCommands = service.importFromClaude('commands');

    expect(importedSkills).toMatchObject({
      imported: 1,
      skipped: 0,
      items: ['review-skill']
    });
    expect(importedCommands).toMatchObject({
      imported: 1,
      skipped: 0,
      items: ['nested/review.md']
    });
    expect(fs.existsSync(path.join(configsDir, 'skills', 'review-skill', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(configsDir, 'commands', 'nested', 'review.md'))).toBe(true);
    expect(service.getItem('skills', 'review-skill')).toEqual(expect.objectContaining({
      source: 'imported',
      enabled: true
    }));
  });

  test('syncRegistry removes orphaned entries and adds missing files from storage', () => {
    const service = new ConfigRegistryService();

    service.setItem('commands', 'orphan.md', {
      enabled: true,
      platforms: { claude: true }
    });
    writeFile(path.join(configsDir, 'skills', 'writer-skill', 'SKILL.md'), '# skill');
    writeFile(path.join(configsDir, 'plugins', 'demo-plugin', 'index.js'), 'module.exports = {};');
    writeFile(path.join(configsDir, 'agents', 'helper.md'), '# agent');

    const result = service.syncRegistry();

    expect(result).toEqual({
      added: 3,
      removed: 1
    });
    expect(service.getItem('commands', 'orphan.md')).toBeNull();
    expect(service.getItem('skills', 'writer-skill')).toEqual(expect.objectContaining({
      source: 'synced'
    }));
    expect(service.getItem('plugins', 'demo-plugin')).toEqual(expect.objectContaining({
      source: 'synced'
    }));
    expect(service.getItem('agents', 'helper.md')).toEqual(expect.objectContaining({
      source: 'synced'
    }));
  });
});

describe('ConfigRegistryService platform capability metadata', () => {
  test('derives supported platforms and resource support from manifest data', () => {
    const registry = {
      list: () => [{
        key: 'demo-cli',
        capabilities: { resourceSync: 'generic-filesystem' },
        resourceTypes: { skills: true, commands: true, agents: false, plugins: true }
      }, {
        key: 'unsupported-cli',
        capabilities: { resourceSync: 'unsupported' }
      }]
    };

    expect(getSupportedPlatforms(registry)).toEqual(['demo-cli', 'unsupported-cli']);
    expect(buildPlatformSupport(registry)).toEqual({
      skills: { 'demo-cli': true, 'unsupported-cli': false },
      commands: { 'demo-cli': true, 'unsupported-cli': false },
      agents: { 'demo-cli': false, 'unsupported-cli': false },
      plugins: { 'demo-cli': true, 'unsupported-cli': false }
    });
  });

  test('includes disabled registry platforms when deriving support metadata', () => {
    const platform = {
      key: 'demo-cli',
      enabled: false,
      capabilities: { resourceSync: 'generic-filesystem' },
      resourceTypes: { skills: true, commands: false, agents: true, plugins: false }
    };
    const registry = {
      list: vi.fn((options = {}) => (options.enabledOnly ? [] : [platform]))
    };

    expect(getSupportedPlatforms(registry)).toEqual(['demo-cli']);
    expect(buildPlatformSupport(registry)).toEqual({
      skills: { 'demo-cli': true },
      commands: { 'demo-cli': false },
      agents: { 'demo-cli': true },
      plugins: { 'demo-cli': false }
    });
  });
  test('refreshes platform registry when normalizing new entries', () => {
    const platformRuntime = require('../../../src/platforms/runtime');
    let definitions = [{
      key: 'first-cli',
      capabilities: { resourceSync: 'generic-filesystem' },
      resourceTypes: { skills: true }
    }];
    const registrySpy = vi.spyOn(platformRuntime, 'getPlatformRegistry')
      .mockImplementation(() => ({ list: () => definitions }));

    try {
      const service = new ConfigRegistryService();
      service.setItem('skills', 'first', { platforms: { 'first-cli': true } });
      definitions = [{
        key: 'second-cli',
        capabilities: { resourceSync: 'generic-filesystem' },
        resourceTypes: { skills: true }
      }];

      const second = service.setItem('skills', 'second', { platforms: { 'second-cli': true } });

      expect(second.platforms).toEqual({ 'second-cli': true });
    } finally {
      registrySpy.mockRestore();
    }
  });
});
