'use strict';

const fs = require('fs');
const path = require('path');
const { NATIVE_PATHS, PATHS } = require('../../config/paths');
const { getOmpPaths } = require('../../platforms/drivers/omp/config');
const { normalizeSafeRelativePath, resolveInsideRoot } = require('../../shared/config-artifact-paths');
const { assertNoSymlinkComponents } = require('../../shared/project-config');

const SUPPORTED_MODES = new Set(['native-symlink']);
const LEGACY_MODES = new Set(['native-copy', 'native-filter']);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

class SkillProjectionService {
  constructor({ registry, nativeRoots = {}, artifactRoot = PATHS.skillArtifacts, fsImpl = fs } = {}) {
    if (!registry || typeof registry.resolve !== 'function') {
      throw new Error('SkillProjectionService requires a platform registry');
    }
    this.registry = registry;
    this.nativeRoots = nativeRoots;
    this.artifactRoot = artifactRoot ? path.resolve(artifactRoot) : null;
    this.fs = fsImpl;
  }

  getCapability(platform, scope = 'user') {
    const manifest = this.registry.resolve(platform);
    const capability = manifest?.skillActivation?.[scope];
    if (!capability || !SUPPORTED_MODES.has(capability.mode)) {
      return { mode: 'unsupported', format: capability?.format || null };
    }
    return {
      mode: capability.mode,
      format: capability.format || null
    };
  }

  _assertNativeRoot(root) {
    const resolved = path.resolve(root);
    try {
      const rootStat = this.fs.lstatSync(resolved);
      if (rootStat.isSymbolicLink()) {
        throw new Error('Native Skill root contains a symlink');
      }
      if (!rootStat.isDirectory()) {
        throw new Error('Native Skill root is not a directory');
      }
      return resolved;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    let existing = path.dirname(resolved);
    while (!this.fs.existsSync(existing)) {
      const parent = path.dirname(existing);
      if (parent === existing) break;
      existing = parent;
    }
    const stat = this.fs.lstatSync(existing);
    if (stat.isSymbolicLink()) {
      throw new Error('Native Skill root contains a symlink');
    }
    return resolved;
  }

  _userRoot(platform) {
    let root;
    if (this.nativeRoots[platform]) root = this.nativeRoots[platform];
    else {
      let pathContext = null;
      try {
        if (typeof this.registry.resolvePathContext === 'function') {
          pathContext = this.registry.resolvePathContext(platform);
        }
      } catch {
        pathContext = null;
      }
      const native = pathContext?.customized
        ? (pathContext.native || {})
        : (NATIVE_PATHS[platform] || {});
      root = native.skills || (native.dir ? path.join(native.dir, 'skills') : null);
      if (!root && platform === 'omp') root = getOmpPaths().skills;
    }
    if (!root) throw new Error(`Unsupported Skill platform: ${platform}`);
    return this._assertNativeRoot(root);
  }

  _projectRoot(entry) {
    if (typeof entry.projectPath !== 'string' || !path.isAbsolute(entry.projectPath)) {
      throw new Error('Project Skill projection requires an absolute projectPath');
    }
    const root = path.resolve(entry.projectPath);
    if (!this.fs.existsSync(root) || !this.fs.statSync(root).isDirectory()) {
      throw new Error('Project Skill projection requires an existing projectPath');
    }
    const canonical = this.fs.realpathSync(root);
    if (canonical !== root) {
      throw new Error('Project Skill projection requires a canonical projectPath');
    }
    this._assertNativeRoot(root);
    return canonical;
  }

  _targetPath(entry) {
    const platform = String(entry.platform || '').trim().toLowerCase();
    const scope = entry.scope || 'user';
    const capability = this.getCapability(platform, scope);
    if (capability.mode === 'unsupported') {
      return { capability, target: null, root: null };
    }

    const root = scope === 'project'
      ? (() => {
        const manifest = this.registry.resolve(platform);
        const relativeRoot = manifest?.projectResources?.skills?.canonicalRoot;
        if (!relativeRoot) throw new Error(`Project Skills are not supported for ${platform}`);
        const projectRoot = this._projectRoot(entry);
        return resolveInsideRoot(projectRoot, relativeRoot, 'project skill root', {
          allowHiddenSegments: true,
          allowRoot: true
        });
      })()
      : this._userRoot(platform);
    this._assertNativeRoot(root);
    const safeDirectory = normalizeSafeRelativePath(entry.targetDirectory, 'Skill target directory', {
      allowHiddenSegments: true
    });
    const target = resolveInsideRoot(root, safeDirectory, 'Skill target directory', {
      allowHiddenSegments: true
    });
    // The final component may be our managed symlink (or a foreign one we must
    // inspect and preserve); only the parent chain must be symlink-free.
    assertNoSymlinkComponents(root, path.dirname(target), this.fs);
    return { capability, target, root };
  }

  _lstat(target) {
    try {
      return this.fs.lstatSync(target);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  _resolveLinkTarget(linkPath) {
    let value;
    try {
      value = this.fs.readlinkSync(linkPath);
    } catch {
      return null;
    }
    return path.isAbsolute(value)
      ? path.resolve(value)
      : path.resolve(path.dirname(linkPath), value);
  }

  _expectedArtifactRoot(entry) {
    const root = entry?.artifact?.root;
    if (typeof root !== 'string' || !root || !path.isAbsolute(root)) return null;
    const resolved = path.resolve(root);
    if (this.artifactRoot) {
      const relative = path.relative(this.artifactRoot, resolved);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return null;
      }
      try {
        assertNoSymlinkComponents(this.artifactRoot, resolved, this.fs);
      } catch {
        return null;
      }
    }
    return resolved;
  }

  _assertArtifactReady(entry) {
    const root = this._expectedArtifactRoot(entry);
    if (!root) throw new Error('Skill artifact is not available');
    if (!this.fs.existsSync(root)) throw new Error('Skill artifact is not available');
    const stat = this.fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Skill artifact root is not a directory');
    }
    const skillMd = path.join(root, 'SKILL.md');
    if (!this.fs.existsSync(skillMd) || this.fs.lstatSync(skillMd).isSymbolicLink()) {
      throw new Error('Skill artifact must contain a root SKILL.md');
    }
    return root;
  }

  _managedLinkReceipt(entry) {
    const receipt = entry?.projection?.managedLink;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
    if (typeof receipt.target !== 'string' || !receipt.target) return null;
    if (typeof receipt.artifactRoot !== 'string' || !receipt.artifactRoot) return null;
    return receipt;
  }

  _managedLinkReceiptFor(entry, target, artifactRoot) {
    if (!artifactRoot) return null;
    const receipt = this._managedLinkReceipt(entry);
    if (!receipt) return null;
    if (path.resolve(receipt.target) !== path.resolve(target)) return null;
    if (path.resolve(receipt.artifactRoot) !== path.resolve(artifactRoot)) return null;
    return receipt;
  }

  _isOwnedLink(entry, target, expectedRoot) {
    if (!expectedRoot) return false;
    if (!this._managedLinkReceiptFor(entry, target, expectedRoot)) return false;
    const stat = this._lstat(target);
    if (!stat || !stat.isSymbolicLink()) return false;
    const linked = this._resolveLinkTarget(target);
    if (!linked) return false;
    // Only a direct target match counts; never follow an indirect symlink chain.
    return linked === path.resolve(expectedRoot);
  }

  _newManagedLinkReceipt(target, artifactRoot) {
    return {
      target: path.resolve(target),
      artifactRoot: path.resolve(artifactRoot),
      createdAt: Date.now()
    };
  }

  _projectionBase(entry) {
    return entry?.projection && typeof entry.projection === 'object'
      ? clone(entry.projection)
      : {};
  }

  _unsupported(entry, capability) {
    return {
      ...this._projectionBase(entry),
      mode: 'unsupported',
      state: 'unsupported',
      status: 'unsupported',
      managedLink: null,
      requiresRestart: false,
      format: capability?.format || null
    };
  }

  _conflict(entry, capability, target, conflictWith, expectedRoot = null) {
    return {
      ...this._projectionBase(entry),
      mode: capability.mode,
      state: 'conflict',
      status: 'conflict',
      path: target,
      artifactRoot: expectedRoot,
      managedLink: null,
      conflictWith,
      updatedAt: Date.now(),
      requiresRestart: false
    };
  }

  _nativeConflictTarget(entry) {
    return LEGACY_MODES.has(entry?.projection?.mode)
      ? 'legacy-copy'
      : 'native-directory';
  }

  _inspectTarget(entry, { capability, target }, expectedRoot) {
    const stat = target ? this._lstat(target) : null;
    if (!stat) {
      return {
        mode: capability.mode,
        state: 'disabled',
        status: 'disabled',
        path: target,
        sourceKey: entry.sourceKey || null,
        artifactRoot: expectedRoot,
        owned: false
      };
    }
    if (stat.isSymbolicLink()) {
      const owned = this._isOwnedLink(entry, target, expectedRoot);
      return {
        mode: capability.mode,
        state: owned ? 'enabled' : 'conflict',
        status: owned ? 'enabled' : 'conflict',
        path: target,
        sourceKey: entry.sourceKey || null,
        artifactRoot: expectedRoot,
        owned,
        ...(owned ? {} : { conflictWith: 'foreign-link' })
      };
    }
    return {
      mode: capability.mode,
      state: 'native',
      status: 'native',
      path: target,
      sourceKey: entry.sourceKey || null,
      artifactRoot: expectedRoot,
      owned: false,
      conflictWith: this._nativeConflictTarget(entry)
    };
  }

  /**
   * Read-only filesystem truth for a projected Skill target.
   * Never mutates the filesystem; safe to call while listing.
   */
  inspect(entry) {
    const sourceKey = entry?.sourceKey || null;
    if (!entry || typeof entry !== 'object') {
      return { mode: 'unsupported', state: 'unsupported', status: 'unsupported', path: null, sourceKey, artifactRoot: null, owned: false };
    }
    try {
      const { capability, target } = this._targetPath(entry);
      if (capability.mode === 'unsupported' || !target) {
        return {
          mode: 'unsupported',
          state: 'unsupported',
          status: 'unsupported',
          path: null,
          sourceKey,
          artifactRoot: this._expectedArtifactRoot(entry),
          owned: false
        };
      }
      return this._inspectTarget(entry, { capability, target }, this._expectedArtifactRoot(entry));
    } catch (error) {
      return {
        mode: 'unsupported',
        state: 'unsupported',
        status: 'unsupported',
        path: null,
        sourceKey,
        artifactRoot: null,
        owned: false,
        error: error.message
      };
    }
  }

  enable(entry) {
    if (entry?.protected) {
      return this._unsupported(entry, null);
    }
    const { capability, target, root } = this._targetPath(entry);
    if (capability.mode === 'unsupported' || !target) {
      return this._unsupported(entry, capability);
    }
    const expectedRoot = this._expectedArtifactRoot(entry);
    const existing = this._lstat(target);
    if (existing) {
      if (existing.isSymbolicLink() && this._isOwnedLink(entry, target, expectedRoot)) {
        return {
          ...this._projectionBase(entry),
          mode: capability.mode,
          state: 'enabled',
          status: 'enabled',
          path: target,
          artifactRoot: expectedRoot,
          managedLink: this._managedLinkReceiptFor(entry, target, expectedRoot),
          sourceKey: entry.sourceKey || null,
          requiresRestart: false
        };
      }
      return this._conflict(
        entry,
        capability,
        target,
        existing.isSymbolicLink() ? 'foreign-link' : this._nativeConflictTarget(entry),
        expectedRoot
      );
    }

    const artifactRoot = this._assertArtifactReady(entry);
    this._assertNativeRoot(root);
    this.fs.mkdirSync(root, { recursive: true });
    this._assertNativeRoot(root);
    this.fs.mkdirSync(path.dirname(target), { recursive: true });
    assertNoSymlinkComponents(root, path.dirname(target), this.fs);
    assertNoSymlinkComponents(root, target, this.fs);
    try {
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      this.fs.symlinkSync(artifactRoot, target, linkType);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return this._conflict(entry, capability, target, 'foreign-link', expectedRoot);
    }
    return {
      ...this._projectionBase(entry),
      mode: capability.mode,
      state: 'enabled',
      status: 'enabled',
      path: target,
      artifactRoot,
      managedLink: this._newManagedLinkReceipt(target, artifactRoot),
      sourceKey: entry.sourceKey || null,
      updatedAt: Date.now(),
      requiresRestart: true
    };
  }

  disable(entry) {
    if (entry?.protected) {
      return this._unsupported(entry, null);
    }
    const { capability, target } = this._targetPath(entry);
    if (capability.mode === 'unsupported' || !target) {
      return this._unsupported(entry, capability);
    }
    const expectedRoot = this._expectedArtifactRoot(entry);
    const existing = this._lstat(target);
    if (!existing) {
      return {
        ...this._projectionBase(entry),
        mode: capability.mode,
        state: 'disabled',
        status: 'disabled',
        path: target,
        artifactRoot: expectedRoot,
        managedLink: null,
        sourceKey: entry.sourceKey || null,
        requiresRestart: false
      };
    }
    if (!existing.isSymbolicLink()) {
      return this._conflict(entry, capability, target, this._nativeConflictTarget(entry), expectedRoot);
    }
    if (!this._isOwnedLink(entry, target, expectedRoot)) {
      return this._conflict(entry, capability, target, 'foreign-link', expectedRoot);
    }
    this.fs.unlinkSync(target);
    return {
      ...this._projectionBase(entry),
      mode: capability.mode,
      state: 'disabled',
      status: 'disabled',
      path: target,
      artifactRoot: expectedRoot,
      managedLink: null,
      sourceKey: entry.sourceKey || null,
      updatedAt: Date.now(),
      requiresRestart: true
    };
  }

  async reconcile(entries = []) {
    const results = [];
    const targets = new Map();
    for (const entry of entries) {
      if (!entry?.managed || !entry.enabled || entry.trust !== 'approved' || entry.artifact?.state !== 'ready') continue;
      const targetKey = [
        entry.platform || '',
        entry.targetDirectory || ''
      ].join(':');
      if (targets.has(targetKey)) {
        results.push({
          controlKey: entry.controlKey,
          status: 'conflict',
          conflictWith: targets.get(targetKey)
        });
        continue;
      }
      try {
        const projection = await this.enable(entry);
        if (projection.status === 'unsupported' || projection.state === 'unsupported') {
          results.push({ controlKey: entry.controlKey, status: 'unsupported' });
          continue;
        }
        if (projection.status === 'conflict' || projection.state === 'conflict') {
          results.push({
            controlKey: entry.controlKey,
            status: 'conflict',
            conflictWith: projection.conflictWith || 'unknown'
          });
          continue;
        }
        targets.set(targetKey, entry.controlKey);
        results.push({ controlKey: entry.controlKey, projection });
      } catch (error) {
        results.push({ controlKey: entry.controlKey, status: 'failed', error: error.message });
      }
    }
    return results;
  }
}

module.exports = {
  SkillProjectionService,
  SUPPORTED_MODES,
  LEGACY_MODES
};
