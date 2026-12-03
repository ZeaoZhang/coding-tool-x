'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ControlManifestStore } = require('../../../src/server/services/control-manifest-store');
const { EffectiveControlService } = require('../../../src/server/services/effective-control-service');
const {
  SkillLibraryService,
  distributionControlKey
} = require('../../../src/server/services/skill-library-service');

const PLATFORMS = ['claude', 'codex', 'gemini', 'opencode', 'omp'];

function samePath(left, right) {
  return Boolean(left) && Boolean(right)
    && String(left).replace(/\/+$/, '') === String(right).replace(/\/+$/, '');
}

class FakeProjection {
  constructor({ unsupported = [] } = {}) {
    this.unsupported = new Set(unsupported);
    this.links = new Map();
    this.native = new Set();
    this.calls = [];
    this.failDisable = false;
  }

  _key(platform, directory) {
    return `${platform}\0${directory}`;
  }

  setNative(platform, directory) {
    this.native.add(this._key(platform, directory));
  }

  setLink(platform, directory, root) {
    this.links.set(this._key(platform, directory), root);
  }

  getCapability(platform) {
    if (this.unsupported.has(platform)) return { mode: 'unsupported', format: null };
    return { mode: 'native-symlink', format: `${platform}-skill-v1` };
  }

  inspect(entry) {
    const platform = entry.platform;
    const directory = entry.targetDirectory;
    if (this.unsupported.has(platform)) {
      return { mode: 'unsupported', status: 'unsupported', state: 'unsupported', path: null };
    }
    const key = this._key(platform, directory);
    const artifactRoot = entry.artifact?.root || null;
    if (this.native.has(key)) {
      return {
        mode: 'native-symlink',
        status: 'native',
        state: 'native',
        path: path.join('/fake-native', platform, directory),
        artifactRoot: null,
        owned: false,
        conflictWith: 'native-directory'
      };
    }
    const linkRoot = this.links.get(key);
    if (!linkRoot) {
      return {
        mode: 'native-symlink',
        status: 'disabled',
        state: 'disabled',
        path: path.join('/fake-native', platform, directory),
        artifactRoot: null,
        owned: false
      };
    }
    if (artifactRoot && samePath(linkRoot, artifactRoot)) {
      return {
        mode: 'native-symlink',
        status: 'enabled',
        state: 'enabled',
        path: path.join('/fake-native', platform, directory),
        artifactRoot: linkRoot,
        owned: true
      };
    }
    return {
      mode: 'native-symlink',
      status: 'conflict',
      state: 'conflict',
      path: path.join('/fake-native', platform, directory),
      artifactRoot: linkRoot,
      owned: false,
      conflictWith: 'foreign-link'
    };
  }

  enable(entry) {
    this.calls.push(['enable', entry.platform, entry.targetDirectory, entry.artifact?.root]);
    const platform = entry.platform;
    const directory = entry.targetDirectory;
    const key = this._key(platform, directory);
    if (this.unsupported.has(platform)) return { state: 'unsupported', status: 'unsupported' };
    if (this.native.has(key)) return { state: 'conflict', status: 'conflict', conflictWith: 'native-directory' };
    const linkRoot = this.links.get(key);
    if (linkRoot && !samePath(linkRoot, entry.artifact?.root)) {
      return { state: 'conflict', status: 'conflict', conflictWith: 'foreign-link' };
    }
    this.links.set(key, entry.artifact?.root);
    return {
      state: 'enabled',
      status: 'enabled',
      path: path.join('/fake-native', platform, directory),
      artifactRoot: entry.artifact?.root,
      sourceKey: entry.sourceKey
    };
  }

  disable(entry) {
    this.calls.push(['disable', entry.platform, entry.targetDirectory, entry.artifact?.root]);
    const platform = entry.platform;
    const directory = entry.targetDirectory;
    const key = this._key(platform, directory);
    if (this.unsupported.has(platform)) return { state: 'unsupported', status: 'unsupported' };
    if (this.failDisable) return { state: 'conflict', status: 'conflict', conflictWith: 'foreign-link' };
    if (this.native.has(key)) return { state: 'conflict', status: 'conflict', conflictWith: 'native-directory' };
    const linkRoot = this.links.get(key);
    if (!linkRoot) return { state: 'disabled', status: 'disabled' };
    if (!samePath(linkRoot, entry.artifact?.root)) {
      return { state: 'conflict', status: 'conflict', conflictWith: 'foreign-link' };
    }
    this.links.delete(key);
    return { state: 'disabled', status: 'disabled' };
  }
}

function makeRegistry() {
  return {
    list: vi.fn(() => PLATFORMS.map(platform => ({
      key: platform,
      label: platform.toUpperCase()
    }))),
    resolve: vi.fn(platform => ({
      key: platform,
      label: platform,
      skillActivation: {
        user: { mode: 'native-symlink', format: `${platform}-skill-v1` },
        project: { mode: 'native-symlink', format: `${platform}-skill-v1` }
      }
    }))
  };
}

function makeEntry({
  platform,
  directory,
  sourceKey,
  root,
  enabled = true,
  trust = 'approved',
  controlKey,
  projection = {}
}) {
  return {
    kind: 'skill',
    controlKey: controlKey || `skill:${platform}:user:user:${sourceKey}`,
    platform,
    scope: 'user',
    projectPath: null,
    sourceKey,
    source: { kind: 'native', fullDirectory: directory },
    artifact: { root, state: 'ready', contentHash: `${platform}-${directory}`, fetchedAt: 1 },
    targetDirectory: directory,
    cached: true,
    enabled,
    trust,
    projection: {
      mode: 'native-symlink',
      sourceKey,
      state: enabled ? 'enabled' : 'disabled',
      ...projection
    },
    managed: true,
    name: directory,
    description: `${directory} description`,
    createdAt: 1,
    updatedAt: 1
  };
}

describe('SkillLibraryService', () => {
  let tempDir;
  let store;
  let controlService;
  let projection;
  let service;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-library-'));
    store = new ControlManifestStore({
      userPath: path.join(tempDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    });
    projection = new FakeProjection();
    controlService = new EffectiveControlService({ store, projection });
    service = new SkillLibraryService({
      registry: makeRegistry(),
      controlService,
      projection,
      skillServiceFactory: () => null
    });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function registerNative(platform, directory, root) {
    projection.setNative(platform, directory);
    const entry = makeEntry({
      platform,
      directory,
      sourceKey: `native:${platform}:${directory}`,
      root
    });
    controlService.registerSkill(entry);
    return entry;
  }

  test('lists one library row per source with per-platform target truth', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    projection.setLink('codex', 'alpha', '/artifacts/claude/alpha/v1');
    controlService.registerSkill(makeEntry({
      platform: 'codex',
      directory: 'alpha',
      sourceKey: claude.sourceKey,
      root: '/artifacts/claude/alpha/v1',
      controlKey: distributionControlKey('codex', claude.controlKey),
      projection: {
        sourceKey: claude.sourceKey,
        distributionSourceControlKey: claude.controlKey
      }
    }));
    const gemini = registerNative('gemini', 'beta', '/artifacts/gemini/beta/v1');

    const snapshot = service.listLibrary();

    expect(snapshot.platforms.map(platform => platform.key)).toEqual(PLATFORMS);
    expect(snapshot.platforms[0]).toEqual({ key: 'claude', label: 'CLAUDE' });
    expect(snapshot.skills).toHaveLength(2);
    const alpha = snapshot.skills.find(skill => skill.controlKey === claude.controlKey);
    expect(alpha).toEqual(expect.objectContaining({
      controlKey: claude.controlKey,
      name: 'alpha',
      directory: 'alpha',
      description: 'alpha description',
      platform: 'claude',
      trust: 'approved'
    }));
    expect(alpha.targets.claude).toEqual({ enabled: true, status: 'native' });
    expect(alpha.targets.codex).toEqual({ enabled: true, status: 'enabled' });
    expect(alpha.targets.gemini).toEqual({ enabled: false, status: 'disabled' });
    expect(alpha.targets.opencode).toEqual({ enabled: false, status: 'disabled' });
    expect(alpha.targets.omp).toEqual({ enabled: false, status: 'disabled' });
    expect(snapshot.skills.find(skill => skill.controlKey === gemini.controlKey)
      .targets.gemini).toEqual({ enabled: true, status: 'native' });
  });

  test('does not duplicate an imported distribution link as a new library row', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    projection.setLink('codex', 'alpha', '/artifacts/claude/alpha/v1');
    controlService.registerSkill(makeEntry({
      platform: 'codex',
      directory: 'alpha',
      sourceKey: 'native:codex:alpha',
      root: '/artifacts/codex/alpha/v1'
    }));

    const snapshot = service.listLibrary();

    expect(snapshot.skills.map(skill => skill.controlKey)).toEqual([claude.controlKey]);
  });

  test('does not duplicate OMP inherited native sources as library rows', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    controlService.registerSkill(makeEntry({
      platform: 'omp',
      directory: 'alpha',
      sourceKey: 'omp:claude:alpha',
      root: '/artifacts/omp/alpha/v1',
      enabled: false
    }));

    const snapshot = service.listLibrary();

    expect(snapshot.skills.map(skill => skill.controlKey)).toEqual([claude.controlKey]);
    expect(snapshot.skills[0].targets.omp).toEqual({ enabled: false, status: 'disabled' });
  });

  test('reports conflict for a native directory on a destination platform', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    registerNative('codex', 'alpha', '/artifacts/codex/alpha/v1');

    const snapshot = service.listLibrary();
    const row = snapshot.skills.find(skill => skill.controlKey === claude.controlKey);

    expect(row.targets.codex).toEqual({ enabled: false, status: 'conflict' });
    expect(snapshot.skills).toHaveLength(2);
  });

  test('keeps an old distributed target and reports stale after the source artifact changes', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    projection.setLink('codex', 'alpha', '/artifacts/claude/alpha/v1');
    controlService.registerSkill(makeEntry({
      platform: 'codex',
      directory: 'alpha',
      sourceKey: claude.sourceKey,
      root: '/artifacts/claude/alpha/v1',
      controlKey: distributionControlKey('codex', claude.controlKey),
      projection: {
        sourceKey: claude.sourceKey,
        distributionSourceControlKey: claude.controlKey
      }
    }));

    controlService.registerSkill({
      ...claude,
      artifact: { ...claude.artifact, root: '/artifacts/claude/alpha/v2', contentHash: 'v2' }
    });

    const row = service.listLibrary().skills.find(skill => skill.controlKey === claude.controlKey);
    expect(row.targets.codex).toEqual({ enabled: true, status: 'stale' });
    expect(projection.links.get('codex\0alpha')).toBe('/artifacts/claude/alpha/v1');
  });

  test('distributes the same central artifact to a chosen platform', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual({ success: true, status: 'enabled' });
    const target = controlService.getSkill(distributionControlKey('codex', claude.controlKey), {
      scope: 'user'
    });
    expect(target).toEqual(expect.objectContaining({
      platform: 'codex',
      sourceKey: claude.sourceKey,
      targetDirectory: 'alpha',
      enabled: true,
      trust: 'approved'
    }));
    expect(target.source.distributedFrom).toBe(claude.controlKey);
    expect(target.projection.distributionSourceControlKey).toBe(claude.controlKey);
    expect(target.artifact.root).toBe('/artifacts/claude/alpha/v1');
    expect(projection.links.get('codex\0alpha')).toBe('/artifacts/claude/alpha/v1');
  });

  test('refuses distribution when the source has not been approved', () => {
    const claude = makeEntry({
      platform: 'claude',
      directory: 'alpha',
      sourceKey: 'repo:alpha',
      root: '/artifacts/claude/alpha/v1',
      enabled: false,
      trust: 'needs_review'
    });
    controlService.registerSkill(claude);

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'needs_approval'
    }));
    expect(controlService.getSkill(distributionControlKey('codex', claude.controlKey), {
      scope: 'user'
    })).toBeNull();
  });

  test('does not rewrite an enabled target artifact before unlinking the old link', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    expect(service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    }).success).toBe(true);
    const targetKey = distributionControlKey('codex', claude.controlKey);

    controlService.registerSkill({
      ...claude,
      artifact: { ...claude.artifact, root: '/artifacts/claude/alpha/v2', contentHash: 'v2' }
    });
    projection.failDisable = true;
    projection.calls = [];

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual(expect.objectContaining({ success: false, status: 'conflict' }));
    expect(controlService.getSkill(targetKey, { scope: 'user' }).artifact.root)
      .toBe('/artifacts/claude/alpha/v1');
    expect(projection.links.get('codex\0alpha')).toBe('/artifacts/claude/alpha/v1');
    expect(projection.calls[0]).toEqual(['disable', 'codex', 'alpha', '/artifacts/claude/alpha/v1']);
  });

  test('updates an enabled target only after the old link is disabled', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    service.setDistribution({ controlKey: claude.controlKey, platform: 'codex', enabled: true });
    const targetKey = distributionControlKey('codex', claude.controlKey);
    controlService.registerSkill({
      ...claude,
      artifact: { ...claude.artifact, root: '/artifacts/claude/alpha/v2', contentHash: 'v2' }
    });
    projection.calls = [];

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual({ success: true, status: 'enabled' });
    expect(projection.calls.map(call => call[0])).toEqual(['disable', 'enable']);
    expect(projection.links.get('codex\0alpha')).toBe('/artifacts/claude/alpha/v2');
    expect(controlService.getSkill(targetKey, { scope: 'user' }).artifact.root)
      .toBe('/artifacts/claude/alpha/v2');
  });

  test('does not remove a native source directory when disabling its own platform', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'claude',
      enabled: false
    });

    expect(result).toEqual(expect.objectContaining({ success: false, status: 'native' }));
    expect(projection.native.has('claude\0alpha')).toBe(true);
    expect(controlService.getSkill(claude.controlKey, { scope: 'user' }).enabled).toBe(true);
  });

  test('rejects unknown platforms and distribution targets used as sources', () => {
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');
    service.setDistribution({ controlKey: claude.controlKey, platform: 'codex', enabled: true });
    const targetKey = distributionControlKey('codex', claude.controlKey);

    expect(service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'unknown',
      enabled: true
    })).toEqual(expect.objectContaining({
      success: false,
      status: 'invalid_target',
      httpStatus: 400
    }));
    expect(service.setDistribution({
      controlKey: targetKey,
      platform: 'gemini',
      enabled: true
    })).toEqual(expect.objectContaining({
      success: false,
      status: 'invalid_target',
      httpStatus: 400
    }));
  });

  test('groups the same repo source across platforms into one row and toggles the existing platform entry', () => {
    const claude = makeEntry({
      platform: 'claude',
      directory: 'repo-skill',
      sourceKey: 'repo:github:org/repo:alpha',
      root: '/artifacts/claude/repo-skill/v1',
      enabled: false
    });
    const codex = makeEntry({
      platform: 'codex',
      directory: 'repo-skill',
      sourceKey: 'repo:github:org/repo:alpha',
      root: '/artifacts/codex/repo-skill/v1',
      enabled: false
    });
    controlService.registerSkill(claude);
    controlService.registerSkill(codex);

    let snapshot = service.listLibrary();
    expect(snapshot.skills).toHaveLength(1);
    expect(snapshot.skills[0].controlKey).toBe(claude.controlKey);
    expect(snapshot.skills[0].targets.codex).toEqual({ enabled: false, status: 'disabled' });

    const result = service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'codex',
      enabled: true
    });

    expect(result).toEqual({ success: true, status: 'enabled' });
    expect(controlService.getSkill(claude.controlKey, { scope: 'user' }).enabled).toBe(false);
    expect(controlService.getSkill(codex.controlKey, { scope: 'user' }).enabled).toBe(true);
    expect(controlService.getSkill(distributionControlKey('codex', claude.controlKey), {
      scope: 'user'
    })).toBeNull();

    snapshot = service.listLibrary();
    expect(snapshot.skills).toHaveLength(1);
    expect(snapshot.skills[0].targets.codex).toEqual({ enabled: true, status: 'enabled' });
  });

  test('aggregates and propagates trust across a grouped source identity', () => {
    const claude = makeEntry({
      platform: 'claude',
      directory: 'reviewed',
      sourceKey: 'repo:github:org/repo:reviewed',
      root: '/artifacts/claude/reviewed/v1',
      enabled: false,
      trust: 'approved'
    });
    const codex = makeEntry({
      platform: 'codex',
      directory: 'reviewed',
      sourceKey: 'repo:github:org/repo:reviewed',
      root: '/artifacts/codex/reviewed/v1',
      enabled: false,
      trust: 'needs_review'
    });
    controlService.registerSkill(claude);
    controlService.registerSkill(codex);

    expect(service.listLibrary().skills[0].trust).toBe('needs_review');

    const result = service.setTrust({ controlKey: claude.controlKey, trust: 'approved' });

    expect(result).toEqual(expect.objectContaining({
      trust: 'approved',
      affectedControlKeys: [claude.controlKey, codex.controlKey]
    }));
    expect(controlService.getSkill(claude.controlKey, { scope: 'user' }).trust).toBe('approved');
    expect(controlService.getSkill(codex.controlKey, { scope: 'user' }).trust).toBe('approved');
    expect(service.listLibrary().skills[0].trust).toBe('approved');
  });

  test('reports unsupported destinations and refuses to fake success', () => {
    projection.unsupported.add('omp');
    const claude = registerNative('claude', 'alpha', '/artifacts/claude/alpha/v1');

    expect(service.setDistribution({
      controlKey: claude.controlKey,
      platform: 'omp',
      enabled: true
    })).toEqual(expect.objectContaining({
      success: false,
      status: 'unsupported'
    }));
    const row = service.listLibrary().skills.find(skill => skill.controlKey === claude.controlKey);
    expect(row.targets.omp).toEqual({ enabled: false, status: 'unsupported' });
  });
});
