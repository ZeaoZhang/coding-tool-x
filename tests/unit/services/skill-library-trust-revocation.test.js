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

const PLATFORMS = ['claude', 'codex', 'gemini'];

function makeRegistry({ listed = PLATFORMS, resolvable = PLATFORMS } = {}) {
  return {
    list: vi.fn(() => listed.map(platform => ({ key: platform, label: platform }))),
    resolve: vi.fn(platform => (
      resolvable.includes(platform)
        ? {
          key: platform,
          label: platform,
          skillActivation: {
            user: { mode: 'native-symlink', format: `${platform}-skill-v1` },
            project: { mode: 'native-symlink', format: `${platform}-skill-v1` }
          }
        }
        : { key: platform }
    ))
  };
}

describe('SkillLibraryService trust revocation', () => {
  let tempDir;
  let artifactRoot;
  let nativeRoots;
  let controlService;
  let projection;
  let service;
  let source;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-trust-revocation-'));
    artifactRoot = path.join(tempDir, 'artifacts');
    nativeRoots = Object.fromEntries(
      PLATFORMS.map(platform => [platform, path.join(tempDir, platform, 'skills')])
    );
    const store = new ControlManifestStore({
      userPath: path.join(tempDir, 'effective-control.json'),
      projectPathResolver: ({ projectPath }) => path.join(projectPath, '.ctx-control.json'),
      fsImpl: fs
    });
    projection = new SkillProjectionService({
      registry: makeRegistry(),
      nativeRoots,
      artifactRoot,
      fsImpl: fs
    });
    controlService = new EffectiveControlService({ store, projection });
    service = new SkillLibraryService({
      registry: makeRegistry(),
      controlService,
      projection,
      skillServiceFactory: () => null
    });

    const root = path.join(artifactRoot, 'claude', 'alpha', 'v1');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'SKILL.md'), '# alpha\n');
    source = {
      kind: 'skill',
      controlKey: 'skill:claude:user:user:repo:org/repo:alpha',
      platform: 'claude',
      scope: 'user',
      projectPath: null,
      sourceKey: 'repo:github:org/repo:alpha',
      source: { kind: 'remote', fullDirectory: 'alpha' },
      artifact: { root, state: 'ready', contentHash: 'alpha-v1' },
      targetDirectory: 'alpha',
      cached: true,
      enabled: false,
      trust: 'approved',
      projection: { mode: 'native-symlink', sourceKey: 'repo:github:org/repo:alpha', state: 'disabled' },
      managed: true,
      name: 'alpha'
    };
    controlService.registerSkill(source);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function targetPath(platform) {
    return path.join(nativeRoots[platform], 'alpha');
  }

  function distribute(platform) {
    const result = service.setDistribution({
      controlKey: source.controlKey,
      platform,
      enabled: true
    });
    expect(result).toEqual({ success: true, status: 'enabled' });
    return distributionControlKey(platform, source.controlKey);
  }

  test('blocking a source removes every managed distribution link from disk', () => {
    const codexKey = distribute('codex');
    const geminiKey = distribute('gemini');
    expect(fs.lstatSync(targetPath('codex')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(targetPath('gemini')).isSymbolicLink()).toBe(true);

    const result = service.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(result).toEqual(expect.objectContaining({
      success: true,
      trust: 'blocked',
      disabledControlKeys: expect.arrayContaining([codexKey, geminiKey])
    }));
    expect(fs.existsSync(targetPath('codex'))).toBe(false);
    expect(fs.existsSync(targetPath('gemini'))).toBe(false);
    expect(controlService.getSkill(codexKey, { scope: 'user' })).toEqual(expect.objectContaining({
      enabled: false,
      projection: expect.objectContaining({ state: 'disabled' })
    }));
    expect(controlService.getSkill(geminiKey, { scope: 'user' })).toEqual(expect.objectContaining({
      enabled: false,
      projection: expect.objectContaining({ state: 'disabled' })
    }));
    expect(controlService.setSkillEnabled({ platform: 'codex', controlKey: codexKey, enabled: true }).status).toBe('blocked');
    expect(fs.lstatSync(targetPath('codex'), { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.readFileSync(path.join(source.artifact.root, 'SKILL.md'), 'utf8')).toBe('# alpha\n');
  });

  test('preserves a real directory and reports the failed revocation', () => {
    distribute('codex');
    fs.unlinkSync(targetPath('codex'));
    fs.mkdirSync(targetPath('codex'));
    fs.writeFileSync(path.join(targetPath('codex'), 'user-file.txt'), 'keep me');

    const result = service.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      httpStatus: 500,
      failures: [expect.objectContaining({ platform: 'codex' })]
    }));
    expect(fs.lstatSync(targetPath('codex')).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(targetPath('codex'), 'user-file.txt'), 'utf8')).toBe('keep me');
  });

  test('preserves a foreign symlink and reports the failed revocation', () => {
    distribute('gemini');
    const foreignRoot = path.join(tempDir, 'foreign-skill');
    fs.mkdirSync(foreignRoot);
    fs.unlinkSync(targetPath('gemini'));
    fs.symlinkSync(foreignRoot, targetPath('gemini'), 'dir');

    const result = service.setTrust({ controlKey: source.controlKey, trust: 'needs_review' });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      failures: [expect.objectContaining({ platform: 'gemini' })]
    }));
    expect(fs.lstatSync(targetPath('gemini')).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(targetPath('gemini'))).toBe(fs.realpathSync(foreignRoot));
  });

  test('retries previously failed target revocations on a repeated request', () => {
    distribute('codex');
    distribute('gemini');
    let failedOnce = false;
    const flakyProjection = Object.create(projection);
    flakyProjection.disable = entry => {
      if (!failedOnce && entry.projection?.distributionSourceControlKey) {
        failedOnce = true;
        throw new Error('EBUSY: transient unlink failure');
      }
      return projection.disable(entry);
    };
    const flakyService = new SkillLibraryService({
      registry: makeRegistry(),
      controlService: new EffectiveControlService({ store: controlService.store, projection: flakyProjection }),
      projection: flakyProjection,
      skillServiceFactory: () => null
    });

    const first = flakyService.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(first).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      failures: [expect.objectContaining({
        controlKey: distributionControlKey('codex', source.controlKey),
        status: 'projection_failed'
      })]
    }));
    expect(fs.lstatSync(targetPath('codex')).isSymbolicLink()).toBe(true);

    const retry = flakyService.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(retry).toEqual(expect.objectContaining({ success: true, trust: 'blocked' }));
    expect(fs.existsSync(targetPath('codex'))).toBe(false);
    expect(fs.existsSync(targetPath('gemini'))).toBe(false);
  });

  function registerGhostTarget({ ghostKey, ghostNativeRoot, managedLink, enabled = true }) {
    controlService.registerSkill({
      kind: 'skill',
      controlKey: ghostKey,
      platform: 'ghost',
      scope: 'user',
      projectPath: null,
      sourceKey: source.sourceKey,
      source: { kind: 'native', fullDirectory: 'alpha', distributedFrom: source.controlKey },
      artifact: { ...source.artifact },
      targetDirectory: 'alpha',
      cached: true,
      enabled,
      trust: 'approved',
      projection: {
        mode: 'native-symlink',
        sourceKey: source.sourceKey,
        distributionSourceControlKey: source.controlKey,
        state: enabled ? 'enabled' : 'disabled',
        ...(managedLink ? { managedLink } : {})
      },
      managed: true
    });
    if (ghostNativeRoot) {
      fs.mkdirSync(path.dirname(ghostNativeRoot), { recursive: true });
      if (!fs.existsSync(ghostNativeRoot)) {
        fs.symlinkSync(source.artifact.root, ghostNativeRoot, 'dir');
      }
    }
  }

  test('reports an unavailable platform target as partial failure without marking it disabled', () => {
    const ghostKey = distributionControlKey('ghost', source.controlKey);
    const ghostPath = path.join(tempDir, 'ghost', 'skills', 'alpha');
    registerGhostTarget({
      ghostKey,
      ghostNativeRoot: ghostPath,
      managedLink: {
        target: ghostPath,
        artifactRoot: source.artifact.root,
        createdAt: 1
      }
    });

    const result = service.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      httpStatus: 500,
      failures: [expect.objectContaining({
        controlKey: ghostKey,
        platform: 'ghost',
        status: 'unsupported'
      })]
    }));
    expect(fs.lstatSync(ghostPath).isSymbolicLink()).toBe(true);
    expect(controlService.getSkill(ghostKey, { scope: 'user' })).toEqual(expect.objectContaining({
      enabled: true,
      projection: expect.objectContaining({
        state: 'enabled',
        managedLink: expect.objectContaining({ artifactRoot: source.artifact.root })
      })
    }));
  });

  test('unlinks a target on a hidden platform whose registry manifest still resolves', () => {
    const ghostRoot = path.join(tempDir, 'ghost', 'skills');
    const ghostKey = distributionControlKey('ghost', source.controlKey);
    const ghostPath = path.join(ghostRoot, 'alpha');
    const hiddenProjection = new SkillProjectionService({
      registry: makeRegistry({ resolvable: [...PLATFORMS, 'ghost'] }),
      nativeRoots: { ...nativeRoots, ghost: ghostRoot },
      artifactRoot,
      fsImpl: fs
    });
    const hiddenControl = new EffectiveControlService({
      store: controlService.store,
      projection: hiddenProjection
    });
    const hiddenService = new SkillLibraryService({
      registry: makeRegistry({ resolvable: [...PLATFORMS, 'ghost'] }),
      controlService: hiddenControl,
      projection: hiddenProjection,
      skillServiceFactory: () => null
    });
    registerGhostTarget({
      ghostKey,
      ghostNativeRoot: ghostPath,
      managedLink: {
        target: ghostPath,
        artifactRoot: source.artifact.root,
        createdAt: 1
      }
    });

    const result = hiddenService.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(result).toEqual(expect.objectContaining({
      success: true,
      disabledControlKeys: [ghostKey]
    }));
    expect(fs.existsSync(ghostPath)).toBe(false);
    expect(hiddenControl.getSkill(ghostKey, { scope: 'user' })).toEqual(expect.objectContaining({
      enabled: false,
      projection: expect.objectContaining({ state: 'disabled' })
    }));
  });

  test('reports a source-side projection failure while still revoking its targets', () => {
    distribute('codex');
    let sourceFailedOnce = false;
    const flakyProjection = Object.create(projection);
    flakyProjection.disable = entry => {
      if (!sourceFailedOnce && entry.controlKey === source.controlKey) {
        sourceFailedOnce = true;
        throw new Error('EIO: source unlink failure');
      }
      return projection.disable(entry);
    };
    const flakyService = new SkillLibraryService({
      registry: makeRegistry(),
      controlService: new EffectiveControlService({ store: controlService.store, projection: flakyProjection }),
      projection: flakyProjection,
      skillServiceFactory: () => null
    });

    const result = flakyService.setTrust({ controlKey: source.controlKey, trust: 'blocked' });

    expect(result).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      failures: [expect.objectContaining({
        controlKey: source.controlKey,
        status: 'error'
      })]
    }));
    expect(fs.existsSync(targetPath('codex'))).toBe(false);

    const retry = flakyService.setTrust({ controlKey: source.controlKey, trust: 'blocked' });
    expect(retry).toEqual(expect.objectContaining({ success: true, trust: 'blocked' }));
  });

  test('approving a source does not approve or enable its distribution records', () => {
    const codexKey = distributionControlKey('codex', source.controlKey);
    controlService.registerSkill({
      ...source,
      controlKey: 'skill:claude:user:user:repo:org/repo:alpha-pending',
      trust: 'needs_review',
      enabled: false
    });
    controlService.registerSkill({
      kind: 'skill',
      controlKey: codexKey,
      platform: 'codex',
      scope: 'user',
      projectPath: null,
      sourceKey: source.sourceKey,
      source: { kind: 'native', fullDirectory: 'alpha', distributedFrom: 'skill:claude:user:user:repo:org/repo:alpha-pending' },
      artifact: { ...source.artifact },
      targetDirectory: 'alpha',
      cached: true,
      enabled: false,
      trust: 'pending',
      projection: {
        mode: 'native-symlink',
        sourceKey: source.sourceKey,
        distributionSourceControlKey: 'skill:claude:user:user:repo:org/repo:alpha-pending',
        state: 'disabled'
      },
      managed: true
    });

    const result = service.setTrust({
      controlKey: 'skill:claude:user:user:repo:org/repo:alpha-pending',
      trust: 'approved'
    });

    expect(result).toEqual(expect.objectContaining({ success: true, trust: 'approved' }));
    expect(controlService.getSkill(codexKey, { scope: 'user' })).toEqual(expect.objectContaining({
      enabled: false,
      trust: 'pending'
    }));
  });
});
