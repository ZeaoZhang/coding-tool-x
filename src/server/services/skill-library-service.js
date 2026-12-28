'use strict';

const fs = require('fs');
const path = require('node:path');
const crypto = require('crypto');
const { assertNoSymlinkComponents } = require('../../shared/project-config');

const DISTRIBUTION_MARKER = 'distributionSourceControlKey';
const DISTRIBUTION_SOURCE_MARKER = 'distributedFrom';
const DISTRIBUTION_KEY_PREFIX = 'skill-distribution';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizePlatformKey(platform) {
  return String(platform || '').trim().toLowerCase();
}

function samePath(left, right) {
  if (!left || !right) return false;
  const normalize = value => String(value).replace(/\\/g, '/').replace(/\/+$/, '');
  return normalize(left) === normalize(right);
}

function distributionControlKey(platform, sourceControlKey) {
  const hash = crypto
    .createHash('sha256')
    .update(String(sourceControlKey || ''))
    .digest('hex')
    .slice(0, 40);
  return `skill:${platform}:user:user:${DISTRIBUTION_KEY_PREFIX}:${hash}`;
}

function isDistributionEntry(entry) {
  return Boolean(
    entry?.projection?.[DISTRIBUTION_MARKER]
    || entry?.source?.[DISTRIBUTION_SOURCE_MARKER]
  );
}

function distributionSourceKey(entry) {
  return entry?.projection?.[DISTRIBUTION_MARKER]
    || entry?.source?.[DISTRIBUTION_SOURCE_MARKER]
    || null;
}

function entryDirectory(entry) {
  const candidate = entry?.targetDirectory
    || entry?.directory
    || entry?.fullDirectory
    || entry?.source?.fullDirectory
    || '';
  const normalized = String(candidate).replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).pop() || '';
}

function entryName(entry, directory) {
  return String(entry?.name || entry?.source?.name || directory || '').trim();
}

function refusal(status, message, httpStatus = 200) {
  return {
    success: false,
    status,
    ...(message ? { message } : {}),
    ...(httpStatus !== 200 ? { httpStatus } : {})
  };
}

function success(status, extra = {}) {
  return { success: true, status, ...extra };
}

function bundleVersion(entry) {
  return entry.projection?.pinnedArtifact || entry.artifact;
}

function readVersion(root, artifactRoot) {
  if (!root || !artifactRoot || !fs.lstatSync(artifactRoot).isDirectory()) throw new Error('技能缓存不可用');
  assertNoSymlinkComponents(artifactRoot, root);
  const hashes = new Map();
  function visit(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) {
        const relative = path.relative(root, file).split(path.sep).join('/');
        hashes.set(relative, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
      } else throw new Error('技能缓存包含不安全的文件或链接');
    }
  }
  visit(root);
  if (!hashes.has('SKILL.md')) throw new Error('技能缓存缺少 SKILL.md');
  return { hashes, content: fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8') };
}

class SkillLibraryService {
  constructor({ registry, controlService, projection = controlService?.projection, skillServiceFactory = null } = {}) {
    if (!registry || typeof registry.list !== 'function' || typeof registry.resolve !== 'function') {
      throw new Error('SkillLibraryService requires a platform registry');
    }
    if (!controlService || typeof controlService.getEffectiveSnapshot !== 'function') {
      throw new Error('SkillLibraryService requires a control service');
    }
    this.registry = registry;
    this.controlService = controlService;
    this.projection = projection || null;
    this.skillServiceFactory = skillServiceFactory;
    this.skillServices = new Map();
  }

  _skillService(platform) {
    if (this.skillServices.has(platform)) return this.skillServices.get(platform);
    let service = null;
    try {
      if (typeof this.skillServiceFactory === 'function') {
        service = this.skillServiceFactory(platform);
      } else {
        const { SkillService } = require('./skill-service');
        service = new SkillService(platform, {
          registry: this.registry,
          controlService: this.controlService
        });
      }
    } catch (error) {
      console.warn(`[SkillLibrary] Native discovery unavailable for ${platform}:`, error.message);
      service = null;
    }
    this.skillServices.set(platform, service);
    return service;
  }

  async refreshSources(service, context, repoId) {
    // Isolate a single fetch from the live service. The existing bundle worker
    // normally disables the old projection on change. A download can register
    // cache metadata, but must never get permission to change a CLI link.
    const worker = Object.create(service);
    const control = service.controlService;
    if (repoId) {
      const repo = service.loadRepos().find(item => item.enabled && item.id === repoId);
      if (!repo) throw new Error('仓库源已移除或停用');
      worker.loadRepos = () => [repo];
    }
    worker.controlService = {
      getSkill: (key, scope) => control.getSkill(key, scope),
      registerSkill(next) {
        const current = control.getSkill(next.controlKey, next);
        if (current?.enabled && current.projection?.managedLink) {
          const active = bundleVersion(current);
          next.enabled = true;
          next.projection = {
            ...current.projection,
            pinnedArtifact: samePath(active.root, next.artifact.root) ? null : active
          };
        }
        return control.registerSkill(next);
      }
    };
    const result = await worker.refreshRemoteSkills(context);
    service.clearCache();
    return result;
  }

  /**
   * Discover real native Skill directories so the unified library is complete
   * before any platform panel or remote refresh has run. This intentionally
   * scans only each platform's own native root, so OMP does not re-import
   * Claude/Codex/Agents copywork as additional library rows.
   */
  _bootstrapNativeSkills(platforms) {
    const warnings = [];
    for (const platform of platforms) {
      if (this._capability(platform.key).mode === 'unsupported') continue;
      const service = this._skillService(platform.key);
      if (!service || typeof service.scanLocalDir !== 'function') continue;
      try {
        if (typeof service.refreshOmpPaths === 'function') service.refreshOmpPaths();
        const root = service.installDir;
        if (!root || !fs.existsSync(root)) continue;
        if (!fs.lstatSync(root).isDirectory()) {
          warnings.push(`${platform.label} · ${root} 不是独立目录，未扫描`);
          continue;
        }
        fs.accessSync(root, fs.constants.R_OK);
        const nativeSkills = [];
        service.scanLocalDir(root, root, nativeSkills, {
          includeHiddenDirs: platform.key === 'codex',
          forceInstalled: true,
          source: 'native-installed',
          sourceScope: 'user',
          installOptions: { scope: 'user', refresh: false }
        });
        if (nativeSkills.length === 0 || typeof service._applyControlState !== 'function') continue;
        service._applyControlState(nativeSkills, { scope: 'user' });
      } catch (error) {
        warnings.push(`${platform.label} · ${service.installDir} 无法扫描：${error.message}`);
      }
    }
    return warnings;
  }

  _platforms() {
    return (this.registry.list({ enabledOnly: true }) || [])
      .filter(platform => platform && platform.key)
      .map(platform => ({
        key: normalizePlatformKey(platform.key),
        label: platform.label || platform.key
      }));
  }

  _capability(platform) {
    if (this.projection && typeof this.projection.getCapability === 'function') {
      try {
        const capability = this.projection.getCapability(platform, 'user');
        if (capability && (capability.mode === 'unsupported' || capability.format !== undefined)) {
          return {
            mode: capability.mode || 'unsupported',
            format: capability.format || null
          };
        }
      } catch {
        // Fall through to the registry manifest below.
      }
    }
    const manifest = this.registry.resolve(platform) || {};
    if (
      manifest.capabilities?.resourceSync === 'unsupported'
      || manifest.resourceTypes?.skills === false
    ) {
      return { mode: 'unsupported', format: null };
    }
    const activation = manifest.skillActivation?.user;
    return {
      mode: activation?.mode && activation.mode !== 'unsupported' ? activation.mode : 'unsupported',
      format: activation?.format || null
    };
  }

  _inspect(platform, entry, capability) {
    if (!capability || capability.mode === 'unsupported') {
      return { status: 'unsupported', enabled: false, path: null, artifactRoot: null };
    }
    if (this.projection && typeof this.projection.inspect === 'function') {
      const inspection = this.projection.inspect({
        ...entry,
        artifact: bundleVersion(entry),
        platform,
        scope: 'user',
        projectPath: null
      });
      if (!inspection || typeof inspection !== 'object') {
        return { status: 'error', enabled: false, path: null, artifactRoot: null };
      }
      const status = inspection.error ? 'error' : (inspection.status || inspection.state);
      return {
        status: status || 'disabled',
        enabled: status === 'enabled' || status === 'native',
        path: inspection.path || null,
        artifactRoot: inspection.artifactRoot || null,
        owned: inspection.owned === true,
        conflictWith: inspection.conflictWith || null,
        message: inspection.message || inspection.error || null
      };
    }
    const projection = entry.projection || {};
    const state = projection.state || 'disabled';
    return {
      status: state,
      enabled: state === 'enabled' || state === 'native',
      path: projection.path || null,
      artifactRoot: entry.artifact?.root || null,
      owned: projection.sourceKey === entry.sourceKey,
      conflictWith: projection.conflictWith || null,
      message: null
    };
  }


  _allEntries(platforms) {
    const entries = [];
    for (const platform of platforms) {
      const snapshot = this.controlService.getEffectiveSnapshot({
        platform: platform.key,
        scope: 'user',
        projectPath: null
      });
      for (const entry of snapshot?.skills?.active || []) {
        if (!entry || entry.kind !== 'skill') continue;
        if (normalizePlatformKey(entry.platform) !== platform.key) continue;
        entries.push(entry);
      }
    }
    return entries;
  }

  _buildState() {
    const platforms = this._platforms();
    const platformOrder = new Map(platforms.map((platform, index) => [platform.key, index]));
    const capabilities = new Map(platforms.map(platform => [platform.key, this._capability(platform.key)]));
    const allEntries = this._allEntries(platforms);
    const distributionEntries = allEntries.filter(isDistributionEntry);
    const sourceCandidates = allEntries.filter(entry => (
      !isDistributionEntry(entry) && !this._isOmpInheritedSource(entry)
    ));
    const sourceEntries = sourceCandidates.filter(entry => !this._isImportedDistributionEntry(
      entry,
      sourceCandidates,
      distributionEntries,
      capabilities.get(normalizePlatformKey(entry.platform))
    ));

    const distributionsBySource = new Map();
    for (const entry of distributionEntries) {
      const marker = distributionSourceKey(entry);
      if (!marker) continue;
      distributionsBySource.set(`${normalizePlatformKey(entry.platform)}\0${marker}`, entry);
    }

    const grouped = new Map();
    for (const entry of sourceEntries) {
      const identity = entry.sourceKey ? String(entry.sourceKey) : entry.controlKey;
      if (!grouped.has(identity)) grouped.set(identity, []);
      grouped.get(identity).push(entry);
    }

    const groups = [...grouped.values()].map(entries => {
      const ordered = entries.slice().sort((left, right) => {
        const leftPlatform = normalizePlatformKey(left.platform);
        const rightPlatform = normalizePlatformKey(right.platform);
        return (platformOrder.get(leftPlatform) ?? 1000) - (platformOrder.get(rightPlatform) ?? 1000)
          || String(left.controlKey).localeCompare(String(right.controlKey));
      });
      const byPlatform = new Map();
      for (const entry of ordered) {
        const platform = normalizePlatformKey(entry.platform);
        if (!byPlatform.has(platform)) byPlatform.set(platform, entry);
      }
      return { primary: ordered[0], entries: ordered, byPlatform };
    });

    return {
      platforms,
      capabilities,
      distributionEntries,
      distributionsBySource,
      groups
    };
  }

  _isOmpInheritedSource(entry) {
    if (normalizePlatformKey(entry.platform) !== 'omp') return false;
    const sourceKey = String(entry.sourceKey || '');
    return /^omp:(claude|codex|opencode):/.test(sourceKey);
  }

  _isImportedDistributionEntry(entry, sourceEntries, distributionEntries, capability) {
    const own = this._inspect(entry.platform, entry, capability);
    if (own.status !== 'conflict' || !own.artifactRoot || samePath(own.artifactRoot, entry.artifact?.root)) return false;
    const candidates = [...sourceEntries, ...distributionEntries];
    return candidates.some(other => (
      other.controlKey !== entry.controlKey
      && other.artifact?.root
      && samePath(other.artifact.root, own.artifactRoot)
      && (normalizePlatformKey(other.platform) !== normalizePlatformKey(entry.platform)
        || other.sourceKey !== entry.sourceKey)
    ));
  }

  _groupTargetStatus(group, platform, capability, distributionsBySource) {
    const source = group.primary;
    const own = group.byPlatform.get(platform);
    const marker = distributionsBySource.get(`${platform}\0${source.controlKey}`);
    const entry = own || marker || {
      kind: 'skill', platform, sourceKey: source.sourceKey, targetDirectory: entryDirectory(source),
      artifact: source.artifact, projection: { mode: capability.mode, sourceKey: source.sourceKey }
    };
    let inspected = this._inspect(platform, entry, capability);
    let distributed = !own && marker;
    if (own && marker && inspected.status !== 'enabled') {
      const linked = this._inspect(platform, marker, capability);
      if (linked.status === 'enabled') {
        inspected = linked;
        distributed = marker;
      }
    }
    let status = inspected.status;
    if (status === 'native' && (!own || distributed)) status = 'conflict';
    if (status === 'enabled') {
      if (distributed && !samePath(marker.artifact?.root, source.artifact?.root)) status = 'stale';
      else if (!distributed && own?.projection?.pinnedArtifact) status = 'stale';
      else if (!own && !marker && !samePath(inspected.artifactRoot, source.artifact?.root)) status = 'conflict';
    }
    return {
      target: { enabled: ['native', 'enabled', 'stale'].includes(status), status },
      path: inspected.path,
      reason: inspected.message || inspected.conflictWith
    };
  }

  _artifactMetadata(entry) {
    const root = entry?.artifact?.root;
    if (!root) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(path.dirname(root), 'metadata.json'), 'utf8'));
      return isPlainObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  _rowFields(entry, directory) {
    const metadata = this._artifactMetadata(entry);
    const explicitName = String(
      entry?.name || entry?.source?.name || entry?.artifact?.name || ''
    ).trim();
    const name = explicitName
      || String(metadata?.name || '').trim()
      || directory;
    const description = String(
      entry.description || entry.artifact?.description || metadata?.description || ''
    ).trim();
    return { name, description };
  }

  listLibrary() {
    const platforms = this._platforms();
    const warnings = this._bootstrapNativeSkills(platforms);
    const state = this._buildState();

    const skills = state.groups.map(group => {
      const primary = group.primary;
      const platform = normalizePlatformKey(primary.platform);
      const directory = entryDirectory(primary);
      const fields = this._rowFields(primary, directory);
      const targets = {};
      const targetPaths = {};
      const targetReasons = {};
      for (const destination of state.platforms) {
        const inspected = this._groupTargetStatus(
          group,
          destination.key,
          state.capabilities.get(destination.key),
          state.distributionsBySource
        );
        targets[destination.key] = inspected.target;
        targetPaths[destination.key] = inspected.path ? [inspected.path] : [];
        if (inspected.reason) targetReasons[destination.key] = inspected.reason;
      }
      return {
        controlKey: primary.controlKey,
        name: fields.name,
        directory,
        description: fields.description,
        platform,
        source: primary.source?.kind, sourceScope: 'user',
        sourcePlatforms: [...group.byPlatform.keys()],
        repoId: primary.source?.repoId, repoProvider: primary.repoProvider,
        fullDirectory: primary.source?.fullDirectory || directory,
        revision: primary.source?.revision || primary.artifact?.contentHash,
        updatedAt: primary.artifact?.fetchedAt || primary.updatedAt,
        protected: primary.protected === true, readonly: primary.readonly === true,
        targetPaths, targetReasons,
        targets
      };
    }).sort((left, right) => (
      left.platform.localeCompare(right.platform)
      || left.name.localeCompare(right.name)
      || left.controlKey.localeCompare(right.controlKey)
    ));

    return { platforms: state.platforms, skills, warnings };
  }

  _findSource(controlKey) {
    const entry = this.controlService.getSkill(controlKey, { scope: 'user' });
    if (!entry || entry.kind !== 'skill') return null;
    if (isDistributionEntry(entry)) return { distribution: true };
    const state = this._buildState();
    const group = state.groups.find(item => item.entries.some(candidate => candidate.controlKey === controlKey));
    if (!group) return { hidden: true };
    return { entry, group, source: group.primary, state };
  }

  _resultFromControl(entry, requestedEnabled) {
    if (!entry) {
      return refusal('projection_failed', 'Skill control service returned no result', 500);
    }
    const status = entry.status || entry.projection?.status;
    if (status === 'conflict') {
      const conflictWith = entry.projection?.conflictWith || entry.conflictWith;
      return refusal('conflict', conflictWith
        ? `Destination conflicts with ${conflictWith}`
        : 'Destination directory is already occupied');
    }
    if (status === 'unsupported' || entry.projection?.state === 'unsupported') {
      return refusal('unsupported', 'Destination platform does not support Skill distribution');
    }
    if (status === 'projection_failed' || entry.projection?.state === 'error' || entry.lastError) {
      return refusal('projection_failed', entry.lastError || 'Skill projection failed', 500);
    }

    const projectionState = entry.projection?.state;
    if (requestedEnabled) {
      if (entry.enabled === true && (projectionState === 'enabled' || projectStateEnabled(entry))) {
        return success('enabled');
      }
      return refusal('projection_failed', 'Skill projection did not become enabled', 500);
    }
    if (entry.enabled === false && projectionState !== 'conflict' && projectionState !== 'error') {
      return success('disabled');
    }
    return refusal('projection_failed', 'Skill projection did not become disabled', 500);
  }

  _targetEntry({ source, platform, capability }) {
    const directory = entryDirectory(source);
    if (!directory) {
      return { error: refusal('invalid_target', 'Source Skill has no distributable directory') };
    }
    return {
      entry: {
        kind: 'skill',
        controlKey: distributionControlKey(platform, source.controlKey),
        platform,
        scope: 'user',
        projectPath: null,
        sourceKey: source.sourceKey,
        source: {
          ...(isPlainObject(source.source) ? clone(source.source) : {}),
          [DISTRIBUTION_SOURCE_MARKER]: source.controlKey
        },
        artifact: isPlainObject(source.artifact) ? clone(source.artifact) : null,
        targetDirectory: directory,
        cached: true,
        enabled: false,
        projection: {
          mode: capability.mode,
          sourceKey: source.sourceKey,
          [DISTRIBUTION_MARKER]: source.controlKey,
          state: 'disabled',
          path: null,
          updatedAt: null
        },
        managed: true,
        name: entryName(source, directory),
        description: source.description || '',
        fullDirectory: source.fullDirectory || directory,
        readmeUrl: source.readmeUrl || null,
        license: source.license || null,
        isLocal: source.isLocal === true,
        lastError: null,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    };
  }

  previewUpdate({ controlKey, platform, scope = 'user', projectPath = null }) {
    if (scope === 'project') {
      const current = this.controlService.getSkill(controlKey, { scope, projectPath });
      if (!current?.projection?.pinnedArtifact || current.platform !== platform || current.projectPath !== projectPath) {
        return refusal('not_found', '当前项目没有此技能更新', 404);
      }
      const target = this.projection.inspect({ ...current, artifact: bundleVersion(current) });
      return this._updatePreview(controlKey, platform, current, current, target);
    }
    const found = this._findSource(controlKey);
    if (!found?.source) return refusal('not_found', '技能来源不存在', 404);
    const { source, state, group } = found;
    const marker = state.distributionsBySource.get(`${platform}\0${source.controlKey}`);
    const current = marker || group.byPlatform.get(platform);
    const latest = marker ? source : current;
    const target = current && this._inspect(platform, current, state.capabilities.get(platform));
    return this._updatePreview(controlKey, platform, current, latest, target);
  }

  _updatePreview(controlKey, platform, current, latest, target) {
    if (!target?.owned || target.status !== 'enabled' || samePath(bundleVersion(current).root, latest.artifact.root)) {
      return refusal('conflict', '链接或版本已变化，请刷新技能库', 409);
    }
    const oldVersion = readVersion(bundleVersion(current).root, this.projection.artifactRoot);
    const newVersion = readVersion(latest.artifact.root, this.projection.artifactRoot);
    const files = new Set([...oldVersion.hashes.keys(), ...newVersion.hashes.keys()]);
    const changes = [...files].filter(file => oldVersion.hashes.get(file) !== newVersion.hashes.get(file))
      .map(file => ({ file, type: !oldVersion.hashes.has(file) ? '新增' : !newVersion.hashes.has(file) ? '删除' : '修改' }));
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([
      controlKey, platform, target.path, current.projection.managedLink, latest.artifact,
      [...oldVersion.hashes], [...newVersion.hashes]
    ])).digest('hex');
    return success('preview', {
      path: target.path, platform, changes, before: oldVersion.content, after: newVersion.content, fingerprint
    });
  }

  _switchVersion(current, next, enabled) {
    const control = this.controlService;
    const toggle = value => control.setSkillEnabled({
      platform: current.platform, scope: current.scope, projectPath: current.projectPath,
      controlKey: current.controlKey, enabled: value
    });
    const previous = {
      ...current, artifact: bundleVersion(current), projection: { ...current.projection, pinnedArtifact: null }
    };
    if (current.projection?.pinnedArtifact) control.registerSkill(previous);
    const disabled = this._resultFromControl(toggle(false), false);
    if (!disabled.success) {
      control.registerSkill(current);
      return disabled;
    }
    let result;
    try {
      control.registerSkill({
        ...next, enabled: false,
        projection: { ...next.projection, managedLink: null, pinnedArtifact: null, state: 'disabled' }
      });
      if (!enabled) return success('disabled');
      result = this._resultFromControl(toggle(true), true);
      if (result.success) return result;
    } catch (error) {
      result = refusal('projection_failed', error.message, 500);
    }
    control.registerSkill(previous);
    const restored = toggle(true);
    if (!this._resultFromControl(restored, true).success) {
      return refusal('projection_failed', '更新失败，旧版链接未能恢复，请检查目标目录', 500);
    }
    control.registerSkill({ ...current, projection: { ...current.projection, managedLink: restored.projection.managedLink } });
    return result;
  }

  setDistribution({ controlKey, platform, enabled, fingerprint, scope = 'user', projectPath = null } = {}, { requirePreview = false } = {}) {
    const key = String(controlKey || '').trim();
    if (!key) return refusal('invalid_request', 'Missing controlKey', 400);
    const destinationPlatform = normalizePlatformKey(platform);
    if (!destinationPlatform) return refusal('invalid_request', 'Missing platform', 400);
    if (typeof enabled !== 'boolean') return refusal('invalid_request', 'enabled must be a boolean', 400);

    const destination = this._platforms().find(item => item.key === destinationPlatform);
    if (!destination) return refusal('invalid_target', `Unknown platform: ${destinationPlatform}`, 400);
    if (scope === 'project') {
      const request = { controlKey: key, platform: destinationPlatform, scope, projectPath };
      const preview = this.previewUpdate(request);
      if (!preview.success) return preview;
      if (enabled && preview.fingerprint !== fingerprint) return refusal('plan_changed', '请重新预览项目技能更新', 409);
      const current = this.controlService.getSkill(key, { scope, projectPath });
      return this._switchVersion(current, current, enabled);
    }

    const found = this._findSource(key);
    if (!found) return refusal('not_found', 'Skill library entry not found', 404);
    if (found.distribution) {
      return refusal('invalid_target', 'A distributed Skill target cannot be used as a library source', 400);
    }
    if (found.hidden) return refusal('not_found', 'Skill library entry not found', 404);
    const source = found.source;

    const capability = this._capability(destinationPlatform);
    if (capability.mode === 'unsupported') {
      return refusal('unsupported', 'Destination platform does not support Skill distribution');
    }
    if (requirePreview && enabled && !fingerprint) {
      const { target } = this._groupTargetStatus(found.group, destinationPlatform, capability, found.state.distributionsBySource);
      if (target.status === 'stale') return refusal('stale', '请先预览并确认此目标的更新', 409);
    }
    if (fingerprint !== undefined) {
      const preview = this.previewUpdate({ controlKey: key, platform: destinationPlatform });
      if (!preview.success || preview.fingerprint !== fingerprint) {
        return refusal('plan_changed', '更新计划已变化，请重新预览', 409);
      }
    }
    const own = found.group.byPlatform.get(destinationPlatform);
    if (own?.projection?.pinnedArtifact) {
      const inspection = this._inspect(destinationPlatform, own, capability);
      if (!inspection.owned) return refusal('conflict', '无法验证旧版链接的归属');
      if (enabled && !fingerprint) return refusal('stale', '请先预览并确认此目标的更新');
      return this._switchVersion(own, own, enabled);
    }

    if (destinationPlatform === normalizePlatformKey(source.platform)) {
      return this._setSourcePlatform({ source, capability, enabled });
    }

    const groupEntry = found.group.byPlatform.get(destinationPlatform) || null;
    const marker = this.controlService.getSkill(
      distributionControlKey(destinationPlatform, source.controlKey),
      { scope: 'user' }
    );
    if (groupEntry && !marker) {
      return this._setGroupEntryDistribution({
        source,
        groupEntry,
        platform: destinationPlatform,
        capability,
        enabled
      });
    }

    return this._setRemoteDistribution({
      source,
      platform: destinationPlatform,
      capability,
      enabled
    });
  }

  _setGroupEntryDistribution({ source, groupEntry, platform, capability, enabled }) {
    if (enabled) {
      if (!groupEntry.artifact || groupEntry.artifact.state !== 'ready' || !groupEntry.artifact.root) {
        return this._setRemoteDistribution({ source, platform, capability, enabled: true });
      }
    }

    const inspected = this._inspect(platform, groupEntry, capability);
    if (inspected.status === 'native') {
      if (enabled) return success('enabled');
      return refusal('conflict', 'Destination contains a real directory that is not managed by distribution');
    }
    if (inspected.status === 'conflict') {
      return refusal('conflict', inspected.conflictWith
        ? `Destination conflicts with ${inspected.conflictWith}`
        : 'Destination directory is already occupied');
    }

    const next = this.controlService.setSkillEnabled({
      platform,
      controlKey: groupEntry.controlKey,
      scope: 'user',
      projectPath: null,
      enabled
    });
    return this._resultFromControl(next, enabled);
  }

  _setSourcePlatform({ source, capability, enabled }) {
    const inspected = this._inspect(source.platform, source, capability);
    if (inspected.status === 'native') {
      if (enabled) return success('native');
      return refusal('native', 'Native Skill directories cannot be removed through distribution');
    }
    if (['conflict', 'error'].includes(inspected.status)) return refusal(inspected.status, '无法确认技能链接归属');
    const next = this.controlService.setSkillEnabled({
      platform: source.platform,
      controlKey: source.controlKey,
      scope: 'user',
      projectPath: null,
      enabled
    });
    return this._resultFromControl(next, enabled);
  }

  _setRemoteDistribution({ source, platform, capability, enabled }) {
    if (enabled) {
      if (!source.artifact || source.artifact.state !== 'ready' || !source.artifact.root) {
        return refusal('stale', 'Skill artifact is not ready; refresh the Skill first');
      }
    }

    const targetKey = distributionControlKey(platform, source.controlKey);
    const existing = this.controlService.getSkill(targetKey, { scope: 'user' });
    const inspected = existing && this._inspect(platform, existing, capability);
    if (inspected) {
      if (inspected.status === 'unsupported' || inspected.status === 'error') {
        return refusal(inspected.status, inspected.message || 'Unable to verify the destination Skill link');
      }
      if (inspected.status === 'native' || inspected.status === 'conflict') {
        return refusal('conflict', inspected.conflictWith
          ? `Destination conflicts with ${inspected.conflictWith}`
          : 'Destination directory is already occupied');
      }
      if (enabled && inspected.status === 'enabled'
        && samePath(inspected.artifactRoot, source.artifact.root)
        && samePath(existing.artifact?.root, source.artifact.root)) {
        return success('enabled');
      }
    }

    if (!enabled) {
      if (!existing) return success('disabled');
      const next = this.controlService.setSkillEnabled({
        platform,
        controlKey: targetKey,
        scope: 'user',
        projectPath: null,
        enabled: false
      });
      return this._resultFromControl(next, false);
    }

    const built = this._targetEntry({ source, platform, capability });
    if (built.error) return built.error;
    const targetEntry = built.entry;

    if (inspected?.status === 'enabled') {
      return this._switchVersion(existing, targetEntry, true);
    }

    this.controlService.registerSkill(targetEntry);
    const next = this.controlService.setSkillEnabled({
      platform,
      controlKey: targetKey,
      scope: 'user',
      projectPath: null,
      enabled: true
    });
    return this._resultFromControl(next, true);
  }
}

function projectStateEnabled(entry) {
  return entry?.projection?.state === 'enabled' || entry?.projection?.status === 'enabled';
}

module.exports = {
  SkillLibraryService,
  distributionControlKey,
  isDistributionEntry,
  DISTRIBUTION_MARKER,
  DISTRIBUTION_SOURCE_MARKER
};
