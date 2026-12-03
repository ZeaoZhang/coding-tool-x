'use strict';

const fs = require('fs');
const path = require('node:path');
const crypto = require('crypto');

const DISTRIBUTION_MARKER = 'distributionSourceControlKey';
const DISTRIBUTION_SOURCE_MARKER = 'distributedFrom';
const DISTRIBUTION_KEY_PREFIX = 'skill-distribution';
const VALID_TRUST = new Set(['pending', 'approved', 'blocked', 'needs_review']);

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

function groupTrust(entries = []) {
  if (entries.some(entry => entry?.trust === 'blocked')) return 'blocked';
  if (entries.some(entry => entry?.trust === 'needs_review')) return 'needs_review';
  if (entries.length > 0 && entries.every(entry => entry?.trust === 'approved')) return 'approved';
  return 'pending';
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

  /**
   * Discover real native Skill directories so the unified library is complete
   * before any platform panel or remote refresh has run. This intentionally
   * scans only each platform's own native root, so OMP does not re-import
   * Claude/Codex/Agents copywork as additional library rows.
   */
  _bootstrapNativeSkills(platforms) {
    for (const platform of platforms) {
      if (this._capability(platform.key).mode === 'unsupported') continue;
      const service = this._skillService(platform.key);
      if (!service || typeof service.scanLocalDir !== 'function') continue;
      try {
        if (typeof service.refreshOmpPaths === 'function') service.refreshOmpPaths();
        const root = service.installDir;
        if (!root || !fs.existsSync(root)) continue;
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
        console.warn(`[SkillLibrary] Native Skill scan failed for ${platform.key}:`, error.message);
      }
    }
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

  _ownTargetStatus(entry, capability) {
    if (capability.mode === 'unsupported') {
      return { enabled: false, status: 'unsupported' };
    }
    const own = this._inspect(entry.platform, entry, capability);
    if (own.status === 'native') return { enabled: true, status: 'native' };
    if (own.status === 'enabled') {
      if (entry.trust !== 'approved') return { enabled: true, status: 'stale' };
      return { enabled: true, status: 'enabled' };
    }
    if (own.status === 'conflict') return { enabled: false, status: 'conflict' };
    if (own.status === 'unsupported') return { enabled: false, status: 'unsupported' };
    if (own.status === 'error') return { enabled: false, status: 'error' };
    if (entry.trust !== 'approved') {
      return { enabled: false, status: entry.trust === 'blocked' ? 'blocked' : 'needs_approval' };
    }
    return { enabled: false, status: 'disabled' };
  }

  _groupEntryTargetStatus(entry, capability) {
    if (capability.mode === 'unsupported') {
      return { enabled: false, status: 'unsupported' };
    }
    const inspected = this._inspect(entry.platform, entry, capability);
    if (inspected.status === 'native') {
      return { enabled: true, status: 'native' };
    }
    if (inspected.status === 'enabled') {
      if (entry.trust !== 'approved') return { enabled: true, status: 'stale' };
      return { enabled: true, status: 'enabled' };
    }
    if (inspected.status === 'conflict') return { enabled: false, status: 'conflict' };
    if (inspected.status === 'unsupported') return { enabled: false, status: 'unsupported' };
    if (inspected.status === 'error') return { enabled: false, status: 'error' };
    if (entry.trust !== 'approved') {
      return { enabled: false, status: entry.trust === 'blocked' ? 'blocked' : 'needs_approval' };
    }
    return { enabled: false, status: 'disabled' };
  }

  _groupTargetStatus(group, destination, capability, distributionsBySource) {
    const primary = group.primary;
    if (destination === normalizePlatformKey(primary.platform)) {
      return this._ownTargetStatus(primary, capability);
    }
    const groupEntry = group.byPlatform.get(destination) || null;
    const target = distributionsBySource.get(`${destination}\0${primary.controlKey}`) || null;

    if (groupEntry) {
      const groupStatus = this._groupEntryTargetStatus(groupEntry, capability);
      if (groupStatus.status === 'enabled' || groupStatus.status === 'stale') return groupStatus;
      if (target) {
        const markerStatus = this._distributionTargetStatus({
          source: primary,
          platform: destination,
          target,
          capability
        });
        if (markerStatus.enabled) return markerStatus;
      }
      return groupStatus;
    }

    return this._distributionTargetStatus({
      source: primary,
      platform: destination,
      target,
      capability
    });
  }

  _distributionTargetStatus({ source, platform, target, capability }) {
    if (capability.mode === 'unsupported') {
      return { enabled: false, status: 'unsupported' };
    }
    if (target) {
      const inspected = this._inspect(target.platform, target, capability);
      if (inspected.status === 'enabled') {
        if (!samePath(target.artifact?.root, source.artifact?.root)) {
          return { enabled: true, status: 'stale' };
        }
        if (source.trust !== 'approved') {
          return { enabled: true, status: 'stale' };
        }
        return { enabled: true, status: 'enabled' };
      }
      if (inspected.status === 'native' || inspected.status === 'conflict') {
        return { enabled: false, status: 'conflict' };
      }
      if (inspected.status === 'unsupported') return { enabled: false, status: 'unsupported' };
      if (inspected.status === 'error') return { enabled: false, status: 'error' };
      return { enabled: false, status: 'disabled' };
    }

    if (source.trust !== 'approved') {
      return { enabled: false, status: source.trust === 'blocked' ? 'blocked' : 'needs_approval' };
    }

    const directory = entryDirectory(source);
    if (!directory) return { enabled: false, status: 'disabled' };
    const synthetic = {
      kind: 'skill',
      platform,
      scope: 'user',
      projectPath: null,
      sourceKey: source.sourceKey,
      targetDirectory: directory,
      artifact: isPlainObject(source.artifact) ? clone(source.artifact) : null,
      projection: { mode: capability.mode, sourceKey: source.sourceKey }
    };
    const inspected = this._inspect(synthetic.platform, synthetic, capability);
    if (inspected.status === 'enabled') {
      if (samePath(inspected.artifactRoot, source.artifact?.root)) {
        return { enabled: true, status: 'enabled' };
      }
      return { enabled: false, status: 'conflict' };
    }
    if (inspected.status === 'native' || inspected.status === 'conflict') {
      return { enabled: false, status: 'conflict' };
    }
    if (inspected.status === 'unsupported') return { enabled: false, status: 'unsupported' };
    if (inspected.status === 'error') return { enabled: false, status: 'error' };
    return { enabled: false, status: 'disabled' };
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
    this._bootstrapNativeSkills(platforms);
    const state = this._buildState();

    const skills = state.groups.map(group => {
      const primary = group.primary;
      const platform = normalizePlatformKey(primary.platform);
      const directory = entryDirectory(primary);
      const fields = this._rowFields(primary, directory);
      const targets = {};
      for (const destination of state.platforms) {
        targets[destination.key] = this._groupTargetStatus(
          group,
          destination.key,
          state.capabilities.get(destination.key),
          state.distributionsBySource
        );
      }
      return {
        controlKey: primary.controlKey,
        name: fields.name,
        directory,
        description: fields.description,
        platform,
        trust: groupTrust(group.entries),
        targets
      };
    }).sort((left, right) => (
      left.platform.localeCompare(right.platform)
      || left.name.localeCompare(right.name)
      || left.controlKey.localeCompare(right.controlKey)
    ));

    return { platforms: state.platforms, skills };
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
    if (status === 'needs_approval') return refusal('needs_approval', 'Skill approval is required before distribution');
    if (status === 'blocked') return refusal('blocked', 'Skill is blocked');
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
        trust: source.trust === 'approved' ? 'approved' : (source.trust || 'pending'),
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

  setDistribution({ controlKey, platform, enabled } = {}) {
    const key = String(controlKey || '').trim();
    if (!key) return refusal('invalid_request', 'Missing controlKey', 400);
    const destinationPlatform = normalizePlatformKey(platform);
    if (!destinationPlatform) return refusal('invalid_request', 'Missing platform', 400);
    if (typeof enabled !== 'boolean') return refusal('invalid_request', 'enabled must be a boolean', 400);

    const destination = this._platforms().find(item => item.key === destinationPlatform);
    if (!destination) return refusal('invalid_target', `Unknown platform: ${destinationPlatform}`, 400);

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
      if (groupEntry.trust === 'blocked') return refusal('blocked', 'Skill is blocked');
      if (groupEntry.trust !== 'approved') {
        return refusal('needs_approval', 'Skill approval is required before distribution');
      }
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

  setTrust({ controlKey, trust, platform = null } = {}) {
    const key = String(controlKey || '').trim();
    if (!key) return refusal('invalid_request', 'Missing controlKey', 400);
    const trustValue = String(trust || '').trim();
    if (!VALID_TRUST.has(trustValue)) {
      return refusal('invalid_request', 'trust must be one of pending, approved, blocked, needs_review', 400);
    }
    const entry = this.controlService.getSkill(key, { scope: 'user' });
    if (!entry || entry.kind !== 'skill') return refusal('not_found', 'Skill library entry not found', 404);
    if (platform && normalizePlatformKey(platform) !== normalizePlatformKey(entry.platform)) {
      return refusal('invalid_target', 'Skill library entry platform does not match the request', 400);
    }
    if (isDistributionEntry(entry)) {
      return refusal('invalid_target', 'A distributed Skill target cannot be approved as a library source', 400);
    }

    const state = this._buildState();
    const group = state.groups.find(item => item.entries.some(candidate => candidate.controlKey === key));
    const entries = group ? group.entries : [entry];
    const failures = [];
    const affectedControlKeys = [];
    let primaryResult = null;
    for (const candidate of entries) {
      try {
        const result = this.controlService.setSkillTrust({
          platform: candidate.platform,
          controlKey: candidate.controlKey,
          scope: 'user',
          projectPath: null,
          trust: trustValue
        });
        affectedControlKeys.push(candidate.controlKey);
        if (!group || candidate.controlKey === group.primary.controlKey) primaryResult = result;
        const projectionState = result?.projection?.state;
        const hadManagedLink = isPlainObject(candidate.projection?.managedLink);
        const sourceFailed = trustValue !== 'approved' && (
          result?.status === 'projection_failed'
          || projectionState === 'error'
          || (projectionState === 'conflict' && (
            hadManagedLink || result?.projection?.conflictWith === 'foreign-link'
          ))
          || (projectionState === 'unsupported' && hadManagedLink)
        );
        if (sourceFailed) {
          failures.push({
            controlKey: candidate.controlKey,
            platform: normalizePlatformKey(candidate.platform),
            status: projectionState === 'conflict' ? 'conflict' : (projectionState || 'projection_failed'),
            message: result.lastError
              || (projectionState === 'conflict'
                ? 'Source Skill projection could not be removed'
                : 'Source Skill projection is unavailable; target retained for retry')
          });
        }
      } catch (error) {
        failures.push({
          controlKey: candidate.controlKey,
          platform: normalizePlatformKey(candidate.platform),
          status: 'trust_failed',
          message: error.message
        });
      }
    }
    if (!primaryResult) {
      const failure = failures[0];
      return refusal('projection_failed', failure?.message || 'Skill trust could not be updated', 500);
    }

    const result = {
      trust: primaryResult.trust || trustValue,
      enabled: primaryResult.enabled === true,
      controlKey: primaryResult.controlKey || key,
      affectedControlKeys
    };

    if (trustValue === 'approved') {
      if (failures.length > 0) {
        return {
          success: false,
          status: 'partial_failure',
          ...result,
          disabledControlKeys: [],
          failures,
          message: `Failed to update trust for ${failures.length} grouped Skill record(s)`,
          httpStatus: 500
        };
      }
      return { success: true, ...result };
    }

    const sourceControlKeys = new Set(entries.map(candidate => candidate.controlKey));
    let persisted = [];
    try {
      persisted = typeof this.controlService.listSkills === 'function'
        ? this.controlService.listSkills({ scope: 'user' })
        : this._allEntries(state.platforms);
    } catch (error) {
      failures.push({
        controlKey: key,
        platform: normalizePlatformKey(entry.platform),
        status: 'targets_unavailable',
        message: error.message
      });
    }
    const targets = (Array.isArray(persisted) ? persisted : []).filter(candidate => (
      candidate
      && candidate.kind === 'skill'
      && isDistributionEntry(candidate)
      && sourceControlKeys.has(distributionSourceKey(candidate))
    ));

    const disabledControlKeys = [];
    for (const target of targets) {
      try {
        const capability = this._capability(target.platform);
        if (capability.mode === 'unsupported') {
          const hasReceipt = isPlainObject(target.projection?.managedLink);
          if (hasReceipt || target.enabled === true) {
            failures.push({
              controlKey: target.controlKey,
              platform: normalizePlatformKey(target.platform),
              status: 'unsupported',
              message: `Skill projection is unavailable for platform ${normalizePlatformKey(target.platform)}; target retained for retry`
            });
          }
          continue;
        }
        const next = this.controlService.setSkillEnabled({
          platform: target.platform,
          controlKey: target.controlKey,
          scope: 'user',
          projectPath: null,
          enabled: false
        });
        const targetState = next?.projection?.state;
        if (
          next
          && next.enabled === false
          && next.status !== 'conflict'
          && next.status !== 'projection_failed'
          && targetState !== 'error'
          && targetState !== 'conflict'
        ) {
          disabledControlKeys.push(target.controlKey);
        } else {
          const refused = this._resultFromControl(next, false);
          failures.push({
            controlKey: target.controlKey,
            platform: normalizePlatformKey(target.platform),
            status: refused.status || 'projection_failed',
            message: refused.message || next?.lastError || 'Distributed Skill target could not be disabled'
          });
        }
      } catch (error) {
        failures.push({
          controlKey: target.controlKey,
          platform: normalizePlatformKey(target.platform),
          status: 'projection_failed',
          message: error.message
        });
      }
    }

    if (failures.length > 0) {
      return {
        success: false,
        status: 'partial_failure',
        ...result,
        disabledControlKeys,
        failures,
        message: `Failed to revoke ${failures.length} Skill distribution record(s)`,
        httpStatus: 500
      };
    }
    return {
      success: true,
      ...result,
      disabledControlKeys
    };
  }

  _setSourcePlatform({ source, capability, enabled }) {
    const inspected = this._inspect(source.platform, source, capability);
    if (inspected.status === 'native') {
      if (enabled) return success('native');
      return refusal('native', 'Native Skill directories cannot be removed through distribution');
    }
    if (enabled && source.trust !== 'approved') {
      return refusal(
        source.trust === 'blocked' ? 'blocked' : 'needs_approval',
        source.trust === 'blocked' ? 'Skill is blocked' : 'Skill approval is required before distribution'
      );
    }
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
      if (source.trust === 'blocked') return refusal('blocked', 'Skill is blocked');
      if (source.trust !== 'approved') {
        return refusal('needs_approval', 'Skill approval is required before distribution');
      }
      if (!source.artifact || source.artifact.state !== 'ready' || !source.artifact.root) {
        return refusal('stale', 'Skill artifact is not ready; refresh and approve the Skill first');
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
      const disabled = this.controlService.setSkillEnabled({
        platform,
        controlKey: targetKey,
        scope: 'user',
        projectPath: null,
        enabled: false
      });
      if (!disabled || disabled.enabled !== false || disabled.status === 'conflict' || disabled.status === 'projection_failed') {
        return this._resultFromControl(disabled, false);
      }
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
