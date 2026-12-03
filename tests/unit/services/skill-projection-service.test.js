'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { SkillProjectionService } = require('../../../src/server/services/skill-projection-service');

const PLATFORMS = ['claude', 'codex', 'gemini', 'opencode', 'omp'];

function makeRegistry(mode = 'native-symlink') {
  return {
    resolve: vi.fn(platform => ({
      key: platform,
      projectResources: {
        skills: { canonicalRoot: `.project-${platform}/skills`, readRoots: [`.project-${platform}/skills`] }
      },
      skillActivation: {
        user: { mode, format: `${platform}-skill-v1` },
        project: { mode, format: `${platform}-skill-v1` }
      }
    }))
  };
}

describe('SkillProjectionService', () => {
  let tempDir;
  let artifactRoot;
  let nativeRoots;
  let service;

  const makeEntry = (platform, overrides = {}) => ({
    managed: true,
    enabled: true,
    platform,
    scope: 'user',
    sourceKey: `test:${platform}:demo`,
    targetDirectory: 'demo',
    artifact: { root: artifactRoot, state: 'ready' },
    trust: 'approved',
    projection: { mode: 'native-symlink' },
    ...overrides
  });

  beforeEach(() => {
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-projection-')));
    artifactRoot = path.join(tempDir, 'artifact');
    fs.mkdirSync(path.join(artifactRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(artifactRoot, 'SKILL.md'), '---\nname: demo\n---\nBody');
    fs.writeFileSync(path.join(artifactRoot, 'scripts', 'helper.sh'), '#!/bin/sh\ntrue');
    nativeRoots = Object.fromEntries(PLATFORMS.map(platform => [platform, path.join(tempDir, 'native', platform)]));
    service = new SkillProjectionService({
      registry: makeRegistry(),
      nativeRoots,
      artifactRoot: tempDir,
      fsImpl: fs
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test.each(PLATFORMS)('links and unlinks a managed %s Skill through the central artifact', async platform => {
    const entry = makeEntry(platform);

    const enabled = await service.enable(entry);
    const target = path.join(nativeRoots[platform], 'demo');
    expect(enabled.state).toBe('enabled');
    expect(enabled.artifactRoot).toBe(artifactRoot);
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(target)).toBe(artifactRoot);
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toContain('Body');

    const again = await service.enable({ ...entry, projection: enabled });
    expect(again).toEqual(expect.objectContaining({ state: 'enabled', requiresRestart: false }));

    const disabled = await service.disable({ ...entry, projection: enabled });
    expect(disabled.state).toBe('disabled');
    expect(disabled.requiresRestart).toBe(true);
    expect(fs.existsSync(artifactRoot)).toBe(true);
    expect(fs.lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
  });

  test('links project-scoped Skills into the project canonical root', () => {
    const projectRoot = path.join(tempDir, 'project');
    fs.mkdirSync(projectRoot, { recursive: true });
    const entry = makeEntry('claude', {
      scope: 'project',
      projectPath: projectRoot,
      sourceKey: 'test:claude:project:demo'
    });

    const enabled = service.enable(entry);
    const target = path.join(projectRoot, '.project-claude', 'skills', 'demo');
    expect(enabled.state).toBe('enabled');
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(target)).toBe(artifactRoot);

    expect(service.disable({ ...entry, projection: enabled }).state).toBe('disabled');
    expect(fs.lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
  });

  test('does not overwrite or remove a real target without an ownership marker', () => {
    const target = path.join(nativeRoots.claude, 'foreign');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'foreign');
    const entry = makeEntry('claude', { targetDirectory: 'foreign' });

    expect(service.enable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'native-directory'
    }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'native-directory'
    }));
    expect(fs.lstatSync(target).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('foreign');
  });

  test('preserves a legacy native-copy directory even when the manifest claims it', () => {
    const target = path.join(nativeRoots.codex, 'legacy');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'legacy copy');
    const entry = makeEntry('codex', {
      targetDirectory: 'legacy',
      sourceKey: 'test:codex:legacy',
      projection: { mode: 'native-copy', state: 'enabled', sourceKey: 'test:codex:legacy' }
    });

    expect(service.enable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'legacy-copy'
    }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'legacy-copy'
    }));
    expect(service.inspect(entry)).toEqual(expect.objectContaining({
      status: 'native',
      owned: false,
      conflictWith: 'legacy-copy'
    }));
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('legacy copy');
  });

  test('preserves a foreign symlink even when it points inside the artifact store', () => {
    const otherArtifact = path.join(tempDir, 'other-artifact');
    fs.mkdirSync(otherArtifact, { recursive: true });
    fs.writeFileSync(path.join(otherArtifact, 'SKILL.md'), 'other');
    const target = path.join(nativeRoots.gemini, 'foreign-link');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(otherArtifact, target, 'dir');
    const entry = makeEntry('gemini', { targetDirectory: 'foreign-link' });

    expect(service.enable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'foreign-link'
    }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'foreign-link'
    }));
    expect(fs.readlinkSync(target)).toBe(otherArtifact);
    expect(service.inspect(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      owned: false,
      conflictWith: 'foreign-link'
    }));
  });

  test('unlinks a dangling owned link recorded by a successful enable', () => {
    const entry = makeEntry('opencode', { targetDirectory: 'dangling' });
    const target = path.join(nativeRoots.opencode, 'dangling');

    const enabled = service.enable(entry);
    expect(enabled.managedLink).toEqual(expect.objectContaining({
      target,
      artifactRoot
    }));
    fs.rmSync(artifactRoot, { recursive: true, force: true });

    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(service.inspect({ ...entry, projection: enabled })).toEqual(
      expect.objectContaining({ status: 'enabled', owned: true })
    );
    expect(service.disable({ ...entry, projection: enabled }).state).toBe('disabled');
    expect(fs.lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
  });

  test('never claims or unlinks an unrecorded link that points at the artifact', () => {
    const target = path.join(nativeRoots.omp, 'user-link');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(artifactRoot, target, 'dir');
    const entry = makeEntry('omp', { targetDirectory: 'user-link' });

    expect(service.inspect(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      owned: false,
      conflictWith: 'foreign-link'
    }));
    expect(service.enable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'foreign-link'
    }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      conflictWith: 'foreign-link'
    }));
    expect(fs.readlinkSync(target)).toBe(artifactRoot);
  });

  test('does not follow an indirect symlink chain to claim ownership', () => {
    const indirect = path.join(tempDir, 'indirect');
    fs.symlinkSync(artifactRoot, indirect, 'dir');
    const target = path.join(nativeRoots.gemini, 'indirect-link');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(indirect, target, 'dir');
    const entry = makeEntry('gemini', {
      targetDirectory: 'indirect-link',
      projection: {
        mode: 'native-symlink',
        managedLink: { target, artifactRoot, createdAt: Date.now() }
      }
    });

    expect(service.inspect(entry)).toEqual(expect.objectContaining({
      status: 'conflict',
      owned: false,
      conflictWith: 'foreign-link'
    }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({ status: 'conflict' }));
    expect(fs.readlinkSync(target)).toBe(indirect);
  });

  test('keeps ownership across a restart using the persisted receipt', () => {
    const entry = makeEntry('claude', { targetDirectory: 'restart' });
    const enabled = service.enable(entry);
    const persisted = { ...entry, projection: { ...enabled } };

    expect(service.inspect(persisted)).toEqual(expect.objectContaining({
      status: 'enabled',
      owned: true
    }));
    expect(service.disable(persisted).state).toBe('disabled');
    expect(fs.lstatSync(path.join(nativeRoots.claude, 'restart'), { throwIfNoEntry: false })).toBeUndefined();
  });

  test('inspect reports disabled for missing targets without mutating', () => {
    const entry = makeEntry('omp');
    const before = fs.readdirSync(tempDir).sort();

    expect(service.inspect(entry)).toEqual(expect.objectContaining({
      status: 'disabled',
      owned: false
    }));
    expect(fs.readdirSync(tempDir).sort()).toEqual(before);
  });

  test('treats legacy native-copy capability manifests as unsupported and non-destructive', () => {
    service = new SkillProjectionService({
      registry: makeRegistry('native-copy'),
      nativeRoots,
      artifactRoot: tempDir,
      fsImpl: fs
    });
    const target = path.join(nativeRoots.claude, 'demo');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'SKILL.md'), 'old copy');
    const entry = makeEntry('claude');

    expect(service.getCapability('claude', 'user')).toEqual(expect.objectContaining({ mode: 'unsupported' }));
    expect(service.enable(entry)).toEqual(expect.objectContaining({ status: 'unsupported' }));
    expect(service.disable(entry)).toEqual(expect.objectContaining({ status: 'unsupported' }));
    expect(service.inspect(entry)).toEqual(expect.objectContaining({ status: 'unsupported' }));
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('old copy');
  });

  test('rejects symlinked native Skill roots', () => {
    const realRoot = path.join(tempDir, 'native-root');
    const symlinkRoot = path.join(tempDir, 'native-link');
    fs.mkdirSync(realRoot, { recursive: true });
    fs.symlinkSync(realRoot, symlinkRoot, 'dir');
    const linkedService = new SkillProjectionService({
      registry: makeRegistry(),
      nativeRoots: { claude: symlinkRoot },
      artifactRoot: tempDir,
      fsImpl: fs
    });

    expect(() => linkedService.enable(makeEntry('claude'))).toThrow(/symlink/i);
  });

  test('returns unsupported instead of claiming a project Skill is disabled', () => {
    service = new SkillProjectionService({
      registry: makeRegistry('unsupported'),
      nativeRoots,
      fsImpl: fs
    });
    const result = service.disable(makeEntry('claude', {
      scope: 'project',
      projectPath: tempDir
    }));

    expect(result.status).toBe('unsupported');
  });

  test('rejects symlinked artifact roots instead of linking through them', () => {
    const outside = path.join(tempDir, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'SKILL.md'), '# Outside');
    const link = path.join(tempDir, 'artifact-link');
    fs.symlinkSync(outside, link, 'dir');

    expect(() => service.enable(makeEntry('claude', {
      targetDirectory: 'unsafe',
      artifact: { root: link, state: 'ready' }
    }))).toThrow(/artifact/i);
  });

  test('rejects artifacts outside the configured artifact store', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-projection-outside-'));
    fs.writeFileSync(path.join(outside, 'SKILL.md'), '# Outside');
    try {
      expect(() => service.enable(makeEntry('claude', {
        targetDirectory: 'outside',
        artifact: { root: outside, state: 'ready' }
      }))).toThrow(/artifact/i);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('returns failed status from reconcile when the artifact is unavailable', async () => {
    const results = await service.reconcile([makeEntry('claude', {
      artifact: { root: path.join(tempDir, 'missing-artifact'), state: 'ready' }
    })]);

    expect(results).toEqual([
      expect.objectContaining({ status: 'failed' })
    ]);
  });
});
