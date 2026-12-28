'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-library-bootstrap-'));
const nativeRoots = Object.fromEntries(
  ['claude', 'codex', 'gemini', 'opencode', 'omp'].map(platform => [
    platform,
    path.join(root, 'native', platform)
  ])
);
const artifactRoot = path.join(root, 'artifacts');
const manifestPath = path.join(root, 'config', 'effective-control.json');
for (const platform of Object.keys(nativeRoots)) {
  fs.mkdirSync(nativeRoots[platform], { recursive: true });
}
fs.mkdirSync(path.join(nativeRoots.claude, 'review-guide'), { recursive: true });
fs.writeFileSync(path.join(nativeRoots.claude, 'review-guide', 'SKILL.md'), [
  '---',
  'name: Review Guide',
  'description: Fresh native guide',
  '---',
  'Use the review guide'
].join('\n'));

const pathsModulePath = require.resolve('../../../src/config/paths');
require.cache[pathsModulePath] = {
  id: pathsModulePath,
  filename: pathsModulePath,
  loaded: true,
  exports: {
    HOME_DIR: root,
    PATHS: {
      base: root,
      config: path.join(root, 'config'),
      configRegistry: path.join(root, 'config', 'config-registry.json'),
      configs: path.join(root, 'config', 'configs'),
      effectiveControlManifest: manifestPath,
      skillArtifacts: artifactRoot,
      skillRefreshTasks: path.join(root, 'runtime', 'skill-refresh-tasks.json'),
      localSkills: Object.fromEntries(Object.keys(nativeRoots).map(platform => [
        platform,
        path.join(root, 'local', platform)
      ])),
      skillRepos: Object.fromEntries(Object.keys(nativeRoots).map(platform => [
        platform,
        path.join(root, 'repos', `${platform}.json`)
      ])),
      skillCaches: Object.fromEntries(Object.keys(nativeRoots).map(platform => [
        platform,
        path.join(root, 'cache', `${platform}.json`)
      ]))
    },
    NATIVE_PATHS: {
      claude: {
        dir: path.join(root, 'native', 'claude'),
        settings: path.join(root, 'native', 'claude', 'settings.json'),
        skills: nativeRoots.claude
      },
      codex: { dir: path.join(root, 'native', 'codex'), skills: nativeRoots.codex },
      gemini: {
        dir: path.join(root, 'native', 'gemini'),
        env: path.join(root, 'native', 'gemini', '.env'),
        skills: nativeRoots.gemini
      },
      opencode: {
        dir: path.join(root, 'native', 'opencode'),
        config: path.join(root, 'native', 'opencode')
      },
      omp: { dir: path.join(root, 'native', 'omp'), skills: nativeRoots.omp }
    },
    ensureStorageDirMigrated: () => {}
  }
};

const ompConfigPath = require.resolve('../../../src/platforms/drivers/omp/config');
require.cache[ompConfigPath] = {
  id: ompConfigPath,
  filename: ompConfigPath,
  loaded: true,
  exports: {
    getOmpPaths: () => ({
      skills: nativeRoots.omp,
      agentDir: path.join(root, 'native', 'omp'),
      settings: path.join(root, 'native', 'omp', 'config.yml'),
      settingsJsonLegacy: path.join(root, 'native', 'omp', 'settings.json')
    }),
    readOmpSettings: () => ({ skills: { enabled: true } }),
    getOmpCommand: () => 'omp'
  }
};

const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
const { SkillProjectionService } = require('../../../src/server/services/skill-projection-service');
const { SkillLibraryService } = require('../../../src/server/services/skill-library-service');

const PLATFORMS = ['claude', 'codex', 'gemini', 'opencode', 'omp'];

function createRegistry() {
  return {
    list: vi.fn(() => PLATFORMS.map(platform => ({ key: platform, label: platform }))),
    resolve: vi.fn(platform => ({
      key: platform,
      label: platform,
      skillActivation: {
        user: { mode: 'native-symlink', format: `${platform}-skill-v1` },
        project: { mode: 'native-symlink', format: `${platform}-skill-v1` }
      },
      projectResources: {
        skills: { canonicalRoot: `.${platform}/skills`, readRoots: [`.${platform}/skills`] }
      }
    }))
  };
}

describe('SkillLibraryService native discovery', () => {
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('finds a fresh native Skill without a platform panel visit or remote refresh', () => {
    const registry = createRegistry();
    const projection = new SkillProjectionService({ registry, fsImpl: fs });
    const controlService = new EffectiveControlService({
      store: new ControlManifestStore({
        userPath: manifestPath,
        projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
        fsImpl: fs
      }),
      projection
    });
    const service = new SkillLibraryService({ registry, controlService, projection });
    fs.rmdirSync(nativeRoots.gemini);

    const snapshot = service.listLibrary();

    expect(fs.existsSync(nativeRoots.gemini)).toBe(false);
    expect(snapshot.skills[0].targetPaths.claude).toEqual([path.join(nativeRoots.claude, 'review-guide')]);
    expect(snapshot.skills[0].targetPaths.codex).toEqual([path.join(nativeRoots.codex, 'review-guide')]);
    expect(snapshot.skills).toHaveLength(1);
    expect(snapshot.skills[0]).toEqual(expect.objectContaining({
      name: 'Review Guide',
      directory: 'review-guide',
      description: 'Fresh native guide',
      platform: 'claude'
    }));
    expect(snapshot.skills[0].targets.claude).toEqual({ enabled: true, status: 'native' });
    expect(snapshot.skills[0].targets.omp).toEqual({ enabled: false, status: 'disabled' });
    expect(snapshot.skills.some(skill => skill.platform === 'omp')).toBe(false);

    const manifest = controlService.store.read({ scope: 'user' });
    const entries = Object.values(manifest.skills);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(expect.objectContaining({
      platform: 'claude',
      targetDirectory: 'review-guide',
      enabled: true
    }));

    expect(service.listLibrary().skills).toHaveLength(1);
  });

  test('refreshing a configured source leaves a linked CLI on its old bundle until explicit update', async () => {
    const registry = createRegistry();
    const projection = new SkillProjectionService({ registry, fsImpl: fs });
    const controlService = new EffectiveControlService({
      store: new ControlManifestStore({
        userPath: path.join(root, 'refresh-control.json'),
        projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
        fsImpl: fs
      }), projection
    });
    const service = new SkillLibraryService({ registry, controlService, projection });
    const { SkillService } = require('../../../src/server/services/skill-service');
    const worker = new SkillService('claude', { registry, controlService });
    const localPath = path.join(root, 'fixture');
    const skill = path.join(localPath, 'remote-demo');
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: remote-demo\ndescription: fixture\n---\nfirst');
    worker.saveRepos([{ provider: 'local', localPath, enabled: true }]);
    const repoId = worker.loadRepos()[0].id;
    await service.refreshSources(worker, { platform: 'claude', scope: 'user' }, repoId);
    const entry = service.listLibrary().skills.find(row => row.directory === 'remote-demo');
    const request = { controlKey: entry.controlKey, platform: 'claude', enabled: true };
    expect(service.setDistribution(request).success).toBe(true);
    const target = path.join(nativeRoots.claude, 'remote-demo', 'SKILL.md');
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: remote-demo\ndescription: fixture\n---\nsecond');
    await service.refreshSources(worker, { platform: 'claude', scope: 'user' }, repoId);
    expect(fs.readFileSync(target, 'utf8')).toContain('first');
    expect(service.listLibrary().skills.find(row => row.directory === 'remote-demo').targets.claude.status).toBe('stale');
    const { fingerprint } = service.previewUpdate(request);
    expect(service.setDistribution({ ...request, fingerprint }).success).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toContain('second');
  });
});
