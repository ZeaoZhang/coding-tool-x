'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
const { SkillProjectionService } = require('../../../src/server/services/skill-projection-service');
const {
  SkillLibraryService,
  distributionControlKey
} = require('../../../src/server/services/skill-library-service');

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

function writeSkill(root, content) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'SKILL.md'), content);
  return root;
}

function makeSource(platform, directory, root, overrides = {}) {
  return {
    kind: 'skill',
    controlKey: `skill:${platform}:user:user:repo:${directory}`,
    platform,
    scope: 'user',
    projectPath: null,
    sourceKey: `repo:local:${directory}`,
    source: { kind: 'remote', fullDirectory: directory },
    artifact: { root, state: 'ready', contentHash: `${directory}-${path.basename(root)}`, fetchedAt: 1 },
    targetDirectory: directory,
    cached: true,
    enabled: false,
    trust: 'approved',
    projection: { mode: 'native-symlink', sourceKey: `repo:local:${directory}`, state: 'disabled' },
    managed: true,
    name: directory,
    description: `${directory} description`,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  };
}

describe('SkillLibraryService with SkillProjectionService', () => {
  let tempDir;
  let artifactRoot;
  let nativeRoots;
  let controlService;
  let projection;
  let service;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-library-integration-'));
    artifactRoot = path.join(tempDir, 'artifacts');
    nativeRoots = Object.fromEntries(PLATFORMS.map(platform => [
      platform,
      path.join(tempDir, 'native', platform)
    ]));
    const registry = createRegistry();
    projection = new SkillProjectionService({ registry, nativeRoots, artifactRoot, fsImpl: fs });
    controlService = new EffectiveControlService({
      store: new ControlManifestStore({
        userPath: path.join(tempDir, 'effective-control.json'),
        projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
        fsImpl: fs
      }),
      projection
    });
    service = new SkillLibraryService({
      registry,
      controlService,
      projection,
      skillServiceFactory: () => null
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('links the shared artifact and moves an enabled link only after unlinking the old root', () => {
    const v1 = writeSkill(path.join(artifactRoot, 'claude', 'alpha', 'v1'), '# Alpha v1');
    const source = makeSource('claude', 'alpha', v1);
    controlService.registerSkill(source);

    expect(service.setDistribution({
      controlKey: source.controlKey,
      platform: 'codex',
      enabled: true
    })).toEqual({ success: true, status: 'enabled' });

    const target = path.join(nativeRoots.codex, 'alpha');
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(v1));
    expect(service.listLibrary().skills.find(skill => skill.controlKey === source.controlKey)
      .targets.codex).toEqual({ enabled: true, status: 'enabled' });

    const v2 = writeSkill(path.join(artifactRoot, 'claude', 'alpha', 'v2'), '# Alpha v2');
    controlService.registerSkill({
      ...source,
      artifact: { ...source.artifact, root: v2, contentHash: 'alpha-v2' }
    });

    expect(service.listLibrary().skills.find(skill => skill.controlKey === source.controlKey)
      .targets.codex).toEqual({ enabled: true, status: 'stale' });
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(v1));

    expect(service.setDistribution({
      controlKey: source.controlKey,
      platform: 'codex',
      enabled: true
    })).toEqual({ success: true, status: 'enabled' });
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(v2));
    expect(controlService.getSkill(distributionControlKey('codex', source.controlKey), {
      scope: 'user'
    }).artifact.root).toBe(v2);
  });

  test('a pinned target update reviews both versions and refuses a stale confirmation', () => {
    const first = writeSkill(path.join(artifactRoot, 'first'), 'old');
    const second = writeSkill(path.join(artifactRoot, 'second'), 'new');
    const source = makeSource('claude', 'demo', first);
    controlService.registerSkill(source);
    const request = { controlKey: source.controlKey, platform: 'omp', enabled: true };
    service.setDistribution(request);
    controlService.registerSkill(makeSource('claude', 'demo', second));
    const preview = service.previewUpdate(request);
    expect(service.setDistribution(request, { requirePreview: true })).toMatchObject({ success: false, status: 'stale' });
    expect(fs.realpathSync(preview.path)).toBe(fs.realpathSync(first));
    expect(preview).toMatchObject({ before: 'old', after: 'new', path: path.join(nativeRoots.omp, 'demo') });
    fs.writeFileSync(path.join(second, 'SKILL.md'), 'changed');
    expect(service.setDistribution({ ...request, fingerprint: preview.fingerprint })).toMatchObject({
      success: false, status: 'plan_changed'
    });
    expect(fs.realpathSync(preview.path)).toBe(fs.realpathSync(first));
  });

  test('a project update is limited to its managed path and refuses a preview for a different project', () => {
    const projectPath = fs.realpathSync(tempDir);
    const key = 'project-demo';
    const old = writeSkill(path.join(artifactRoot, 'old'), 'old');
    const next = writeSkill(path.join(artifactRoot, 'new'), 'new');
    const request = { scope: 'project', projectPath, platform: 'claude', controlKey: key };
    const entry = controlService.registerSkill(makeSource('claude', 'demo', old, request));
    const linked = controlService.setSkillEnabled({ ...request, enabled: true });
    expect(linked.enabled).toBe(true);
    controlService.registerSkill({
      ...linked, artifact: { ...entry.artifact, root: next },
      projection: { ...linked.projection, pinnedArtifact: entry.artifact }
    });
    const preview = service.previewUpdate(request);
    expect(preview).toMatchObject({ before: 'old', after: 'new' });
    expect(service.previewUpdate({ ...request, projectPath: fs.realpathSync(next) }).success).toBe(false);
    expect(fs.realpathSync(preview.path)).toBe(fs.realpathSync(old));
    expect(service.setDistribution({ ...request, enabled: true, fingerprint: preview.fingerprint }).success).toBe(true);
    expect(fs.realpathSync(preview.path)).toBe(fs.realpathSync(next));
  });

  test('retrying enable keeps the link manageable through a subsequent disable', () => {
    const root = writeSkill(path.join(artifactRoot, 'retry'), '# Retry');
    const source = controlService.registerSkill(makeSource('claude', 'retry', root));
    const target = { controlKey: source.controlKey, platform: 'codex' };
    expect(service.setDistribution({ ...target, enabled: true }).success).toBe(true);
    expect(service.setDistribution({ ...target, enabled: true }).success).toBe(true);
    expect(service.setDistribution({ ...target, enabled: false }).success).toBe(true);
    expect(fs.lstatSync(path.join(nativeRoots.codex, 'retry'), { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8')).toBe('# Retry');
  });

  test('a source linked by its own CLI remains visible after sharing its version with another CLI', () => {
    const root = writeSkill(path.join(artifactRoot, 'shared'), '# Shared');
    const { controlKey } = controlService.registerSkill(makeSource('claude', 'shared', root));
    for (const platform of ['claude', 'codex']) {
      expect(service.setDistribution({ controlKey, platform, enabled: true }).success).toBe(true);
    }
    expect(service.listLibrary().skills).toEqual([expect.objectContaining({
      controlKey,
      targets: expect.objectContaining({
        claude: { status: 'enabled', enabled: true }, codex: { status: 'enabled', enabled: true }
      })
    })]);
    expect(service.setDistribution({ controlKey, platform: 'codex', enabled: false }).success).toBe(true);
    expect(fs.realpathSync(path.join(nativeRoots.claude, 'shared'))).toBe(fs.realpathSync(root));
  });

  test('reads display metadata for a legacy control entry with only a directory name', () => {
    const root = writeSkill(path.join(artifactRoot, 'legacy', 'content'), '# Help');
    fs.writeFileSync(path.join(path.dirname(root), 'metadata.json'), JSON.stringify({ name: 'Help', description: 'Usage guide' }));
    controlService.registerSkill(makeSource('claude', 'legacy', root, { name: '', description: '' }));
    expect(service.listLibrary().skills[0]).toMatchObject({ name: 'Help', description: 'Usage guide' });
  });

  test('keeps the ownership receipt when the CLI root can no longer be safely inspected', () => {
    const root = writeSkill(path.join(artifactRoot, 'offline'), '# Offline');
    const source = controlService.registerSkill(makeSource('claude', 'offline', root));
    const target = { platform: 'codex', controlKey: source.controlKey };
    expect(service.setDistribution({ ...target, enabled: true }).success).toBe(true);
    const savedRoot = `${nativeRoots.codex}-saved`;
    fs.renameSync(nativeRoots.codex, savedRoot);
    fs.symlinkSync(savedRoot, nativeRoots.codex, process.platform === 'win32' ? 'junction' : 'dir');
    expect(service.setDistribution({ ...target, enabled: true })).toMatchObject({ success: false, status: 'error' });
    expect(service.listLibrary().skills[0].targets.codex.status).toBe('error');
    fs.unlinkSync(nativeRoots.codex);
    fs.renameSync(savedRoot, nativeRoots.codex);
    expect(service.setDistribution({ ...target, enabled: false }).success).toBe(true);
    expect(fs.lstatSync(path.join(nativeRoots.codex, 'offline'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test('preserves a real destination directory and reports conflict', () => {
    const artifact = writeSkill(path.join(artifactRoot, 'claude', 'beta', 'v1'), '# Beta');
    const source = makeSource('claude', 'beta', artifact);
    controlService.registerSkill(source);
    const foreign = path.join(nativeRoots.codex, 'beta');
    writeSkill(foreign, '# Foreign native skill');

    const result = service.setDistribution({
      controlKey: source.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual(expect.objectContaining({ success: false, status: 'conflict' }));
    expect(fs.lstatSync(foreign).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(foreign, 'SKILL.md'), 'utf8')).toBe('# Foreign native skill');
    expect(service.listLibrary().skills.find(skill => skill.controlKey === source.controlKey)
      .targets.codex).toEqual({ enabled: false, status: 'conflict' });
  });
});
