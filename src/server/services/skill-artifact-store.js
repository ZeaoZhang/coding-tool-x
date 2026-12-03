'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  normalizeSafeRelativePath,
  resolveInsideRoot
} = require('../../shared/config-artifact-paths');

const FORBIDDEN_METADATA_KEYS = new Set([
  'env',
  'environment',
  'envvars',
  'experimentalenvironment',
  'headers',
  'httpheaders',
  'token',
  'accesstoken',
  'password',
  'secret',
  'secretvalue',
  'authorization',
  'apikey',
  'privatekey',
  'credential',
  'credentials',
  'clientsecret',
  'bearertokenenvvar',
  'auth',
  'oauth',
  'serverspec'
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizedKey(key) {
  return String(key).replace(/[_-]/g, '').toLowerCase();
}

function assertSafeMetadata(value) {
  if (Array.isArray(value)) {
    value.forEach(assertSafeMetadata);
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_METADATA_KEYS.has(normalizedKey(key))) {
      throw new Error(`Skill artifact metadata contains forbidden secret field: ${key}`);
    }
    assertSafeMetadata(child);
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function contentBuffer(file) {
  if (Buffer.isBuffer(file.content)) return file.content;
  if (file.encoding === 'base64') return Buffer.from(String(file.content || ''), 'base64');
  if (file.content === undefined || file.content === null) {
    throw new Error(`Skill artifact file ${file.relativePath || ''} has no content`);
  }
  return Buffer.from(String(file.content), 'utf8');
}

function normalizePlatform(platform) {
  const value = String(platform || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(value)) throw new Error('Invalid Skill artifact platform');
  return value;
}

function normalizeFormat(format) {
  const value = String(format || '').trim();
  if (!/^[a-z][a-z0-9-]*$/.test(value)) throw new Error('Invalid Skill artifact format');
  return value;
}

function normalizeHashEntries(files) {
  return files
    .map(file => ({
      relativePath: normalizeSafeRelativePath(file.relativePath, 'Skill artifact file path', { allowHiddenSegments: true }),
      mode: Number.isInteger(file.mode) ? file.mode & 0o777 : 0o644,
      content: contentBuffer(file)
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/**
 * Legacy identity: path plus bytes only. Every artifact published before
 * executable modes were tracked uses this digest.
 */
function hashLegacyFileTree(files) {
  const hash = crypto.createHash('sha256');
  for (const file of normalizeHashEntries(files)) {
    hash.update(file.relativePath);
    hash.update('\0');
    hash.update(file.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function hashFileTree(files) {
  const hash = crypto.createHash('sha256');
  for (const file of normalizeHashEntries(files)) {
    hash.update(file.relativePath);
    hash.update('\0');
    // Only executable bits and binary framing carry identity. Non-executable
    // permission bits (e.g. 0o600 files written by the app itself) keep the
    // legacy digest so approved artifacts are not re-flagged after upgrades.
    if ((file.mode & 0o111) !== 0 || file.content.includes(0)) {
      hash.update(`\0${file.mode & 0o111}:${file.content.length}\0`);
    }
    hash.update(file.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Digest produced by the first native-symlink distribution release. It framed
 * binary content and any non-0644 mode with the full mode value.
 */
function hashPreviousFileTree(files) {
  const hash = crypto.createHash('sha256');
  for (const file of normalizeHashEntries(files)) {
    hash.update(file.relativePath);
    hash.update('\0');
    if (file.mode !== 0o644 || file.content.includes(0)) {
      hash.update(`\0${file.mode}:${file.content.length}\0`);
    }
    hash.update(file.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function ensureNoSymlinkPath(fsImpl, root, target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error('Skill artifact path escapes root');
  }
  if (fsImpl.existsSync(resolvedRoot)) {
    const rootStat = fsImpl.lstatSync(resolvedRoot);
    if (rootStat.isSymbolicLink()) throw new Error(`Skill artifact path contains symlink: ${resolvedRoot}`);
    if (!rootStat.isDirectory()) throw new Error('Skill artifact root is not a directory');
  }

  let current = resolvedRoot;
  const relative = path.relative(resolvedRoot, resolvedTarget);
  for (const segment of relative ? relative.split(path.sep) : []) {
    current = path.join(current, segment);
    if (!fsImpl.existsSync(current)) continue;
    const stat = fsImpl.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`Skill artifact path contains symlink: ${current}`);
  }
}

function removePath(fsImpl, target) {
  if (!fsImpl.existsSync(target)) return;
  const stat = fsImpl.lstatSync(target);
  if (stat.isDirectory() && !stat.isSymbolicLink()) {
    fsImpl.rmSync(target, { recursive: true, force: true });
  } else {
    fsImpl.unlinkSync(target);
  }
}

class SkillArtifactStore {
  constructor({
    root,
    fsImpl = fs,
    hashFileTree: hashTree = hashFileTree,
    hashLegacyFileTree: legacyHashTree = hashLegacyFileTree,
    hashPreviousFileTree: previousHashTree = hashPreviousFileTree
  } = {}) {
    if (!root || typeof root !== 'string') throw new Error('Skill artifact root is required');
    this.root = path.resolve(root);
    this.fs = fsImpl;
    this.hashFileTree = hashTree;
    this.hashLegacyFileTree = legacyHashTree;
    this.hashPreviousFileTree = previousHashTree;
  }

  _readArtifactTree(root) {
    const files = [];
    const visit = currentDir => {
      for (const entry of this.fs.readdirSync(currentDir, { withFileTypes: true })) {
        const sourcePath = path.join(currentDir, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`Skill artifact contains symlink: ${sourcePath}`);
        if (entry.isDirectory()) {
          visit(sourcePath);
          continue;
        }
        if (!entry.isFile()) continue;
        files.push({
          relativePath: path.relative(root, sourcePath).split(path.sep).join('/'),
          content: this.fs.readFileSync(sourcePath),
          mode: this.fs.statSync(sourcePath).mode & 0o777
        });
      }
    };
    visit(root);
    return files;
  }

  _storedTreeMatches(artifact, contentHash) {
    const root = artifact?.root;
    try {
      if (!root || !this.fs.existsSync(root)) return false;
      const stat = this.fs.lstatSync(root);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
      return this.hashFileTree(this._readArtifactTree(root)) === contentHash;
    } catch {
      return false;
    }
  }

  /**
   * True only when the artifact still represents the same file tree as `files`.
   * Digests from earlier layouts (bytes-only, or the first native-symlink
   * release that framed full modes) are accepted only when the stored tree,
   * including its real executable modes, hashes to the current digest. A
   * successful verification is persisted so later scans compare digests only.
   * Anything unverifiable is treated as a real change.
   */
  isSameContent({ artifact, files, contentHash } = {}) {
    if (!artifact || typeof artifact.contentHash !== 'string' || !Array.isArray(files) || files.length === 0) {
      return false;
    }
    const nextHash = contentHash || this.hashFileTree(files);
    if (artifact.contentHash === nextHash) return true;
    if (artifact.verifiedContentHash === nextHash) return true;
    const matchesPriorDigest = (
      (this.hashLegacyFileTree && artifact.contentHash === this.hashLegacyFileTree(files))
      || (this.hashPreviousFileTree && artifact.contentHash === this.hashPreviousFileTree(files))
    );
    return matchesPriorDigest && this._storedTreeMatches(artifact, nextHash);
  }

  _rememberVerifiedDigest(artifact, contentHash) {
    if (!artifact?.metadataPath || artifact.verifiedContentHash === contentHash) return artifact;
    const persisted = {
      ...artifact,
      verifiedContentHash: contentHash,
      verifiedAt: Date.now()
    };
    delete persisted.root;
    delete persisted.metadataPath;
    const tempPath = `${artifact.metadataPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      this.fs.writeFileSync(tempPath, `${JSON.stringify(persisted, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
      this.fs.renameSync(tempPath, artifact.metadataPath);
      return { ...artifact, verifiedContentHash: contentHash };
    } catch {
      removePath(this.fs, tempPath);
      return artifact;
    }
  }

  _artifactDir({ platform, sourceKey, format }) {
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedFormat = normalizeFormat(format);
    const key = String(sourceKey || '').trim();
    if (!key) throw new Error('Skill artifact sourceKey is required');
    const sourceHash = crypto.createHash('sha256').update(key).digest('hex');
    const platformDir = path.join(this.root, normalizedPlatform);
    const sourceDir = path.join(platformDir, sourceHash);
    const formatDir = path.join(sourceDir, normalizedFormat);
    ensureNoSymlinkPath(this.fs, this.root, platformDir);
    ensureNoSymlinkPath(this.fs, this.root, sourceDir);
    ensureNoSymlinkPath(this.fs, this.root, formatDir);
    return { normalizedPlatform, normalizedFormat, sourceKey: key, sourceHash, platformDir, sourceDir, formatDir };
  }

  _normalizeFiles(files) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('Skill artifact files are required');
    }
    const seen = new Set();
    const normalized = files.map(file => {
      if (!isPlainObject(file) || file.type === 'symlink' || file.symlink || file.linkTarget) {
        throw new Error('Skill artifact symlink entries are not allowed');
      }
      const relativePath = normalizeSafeRelativePath(file.relativePath, 'Skill artifact file path', {
        allowHiddenSegments: true
      });
      if (seen.has(relativePath)) throw new Error(`Duplicate Skill artifact file: ${relativePath}`);
      seen.add(relativePath);
      return {
        relativePath,
        content: contentBuffer(file),
        mode: Number.isInteger(file.mode) ? file.mode & 0o777 : null
      };
    });
    const skillFile = normalized.find(file => file.relativePath === 'SKILL.md');
    if (!skillFile || skillFile.content.length === 0) {
      throw new Error('Skill artifact must contain a non-empty root SKILL.md');
    }
    return normalized;
  }

  _writeFiles(tempContentDir, files) {
    this.fs.mkdirSync(tempContentDir, { recursive: true });
    for (const file of files) {
      const destination = resolveInsideRoot(tempContentDir, file.relativePath, 'Skill artifact file path', {
        allowHiddenSegments: true
      });
      ensureNoSymlinkPath(this.fs, tempContentDir, destination);
      this.fs.mkdirSync(path.dirname(destination), { recursive: true });
      this.fs.writeFileSync(destination, file.content);
      if (file.mode !== null && typeof this.fs.chmodSync === 'function') {
        this.fs.chmodSync(destination, file.mode);
      }
    }
  }

  publishSkill({ platform, sourceKey, files, format, metadata = {} } = {}) {
    const paths = this._artifactDir({ platform, sourceKey, format });
    const normalizedFiles = this._normalizeFiles(files);
    assertSafeMetadata(metadata);
    const contentHash = this.hashFileTree(normalizedFiles);
    let existingArtifact = null;
    try {
      existingArtifact = this.get({
        platform: paths.normalizedPlatform,
        sourceKey: paths.sourceKey,
        format: paths.normalizedFormat
      });
    } catch {
      // Unreadable or unsafe legacy metadata must not block a fresh publish.
      existingArtifact = null;
    }
    if (
      existingArtifact
      && existingArtifact.state === 'ready'
      && existingArtifact.contentHash !== contentHash
      && this.isSameContent({ artifact: existingArtifact, files: normalizedFiles, contentHash })
    ) {
      // Same approved tree published under an older digest. Keep its root
      // (links may be pinned to it) and remember the verified digest so later
      // refreshes do not re-read the stored tree.
      return this._rememberVerifiedDigest(existingArtifact, contentHash);
    }
    const now = Date.now();
    const safeMetadata = clone(metadata);
    const artifactMetadata = {
      ...safeMetadata,
      platform: paths.normalizedPlatform,
      sourceKey: paths.sourceKey,
      format: paths.normalizedFormat,
      contentHash,
      layoutVersion: 2,
      state: 'ready',
      fetchedAt: safeMetadata.fetchedAt || now,
      updatedAt: now
    };
    // A CLI may still be linked to an earlier approved version during refresh.
    const contentDir = path.join(paths.formatDir, contentHash);
    const metadataPath = path.join(paths.formatDir, 'metadata.json');
    const nonce = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const tempContentDir = path.join(paths.formatDir, `.content-${nonce}`);
    const tempMetadataPath = path.join(paths.formatDir, `.metadata-${nonce}`);

    try {
      this.fs.mkdirSync(paths.formatDir, { recursive: true });
      ensureNoSymlinkPath(this.fs, this.root, contentDir);
      if (!this.fs.existsSync(contentDir)) {
        this._writeFiles(tempContentDir, normalizedFiles);
        try {
          this.fs.renameSync(tempContentDir, contentDir);
        } catch (error) {
          // Another publisher can finish the same version first.
          if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
          ensureNoSymlinkPath(this.fs, this.root, contentDir);
          if (!this.fs.statSync(contentDir).isDirectory()) throw error;
        }
      }
      this.fs.writeFileSync(tempMetadataPath, `${JSON.stringify(artifactMetadata, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
      this.fs.renameSync(tempMetadataPath, metadataPath);
    } finally {
      removePath(this.fs, tempContentDir);
      removePath(this.fs, tempMetadataPath);
    }

    return {
      ...clone(artifactMetadata),
      root: contentDir,
      metadataPath
    };
  }

  _readMetadata(metadataPath) {
    try {
      const parsed = JSON.parse(this.fs.readFileSync(metadataPath, 'utf8'));
      if (!isPlainObject(parsed)) return null;
      assertSafeMetadata(parsed);
      if (parsed.layoutVersion === 2 && !/^[a-f0-9]{64}$/.test(parsed.contentHash)) return null;
      const root = path.join(path.dirname(metadataPath), parsed.layoutVersion === 2 ? parsed.contentHash : 'content');
      ensureNoSymlinkPath(this.fs, this.root, root);
      return {
        ...parsed,
        root,
        metadataPath
      };
    } catch (error) {
      if (error.message && error.message.includes('forbidden secret')) throw error;
      return null;
    }
  }

  list({ platform } = {}) {
    const normalizedPlatform = normalizePlatform(platform);
    const platformDir = path.join(this.root, normalizedPlatform);
    if (!this.fs.existsSync(platformDir)) return [];
    ensureNoSymlinkPath(this.fs, this.root, platformDir);
    const result = [];
    for (const sourceEntry of this.fs.readdirSync(platformDir, { withFileTypes: true })) {
      if (!sourceEntry.isDirectory() || sourceEntry.isSymbolicLink()) continue;
      const sourceDir = path.join(platformDir, sourceEntry.name);
      ensureNoSymlinkPath(this.fs, this.root, sourceDir);
      for (const formatEntry of this.fs.readdirSync(sourceDir, { withFileTypes: true })) {
        if (!formatEntry.isDirectory() || formatEntry.isSymbolicLink()) continue;
        const formatDir = path.join(sourceDir, formatEntry.name);
        ensureNoSymlinkPath(this.fs, this.root, formatDir);
        const metadata = this._readMetadata(path.join(formatDir, 'metadata.json'));
        if (!metadata || !this.fs.existsSync(metadata.root)) continue;
        if (this.fs.lstatSync(metadata.root).isSymbolicLink()) continue;
        result.push(metadata);
      }
    }
    return result;
  }

  get({ platform, sourceKey, format } = {}) {
    const normalizedPlatform = normalizePlatform(platform);
    const normalizedSourceKey = String(sourceKey || '').trim();
    const sourceHash = crypto.createHash('sha256').update(normalizedSourceKey).digest('hex');
    const sourceDir = path.join(this.root, normalizedPlatform, sourceHash);
    if (!this.fs.existsSync(sourceDir)) return null;
    ensureNoSymlinkPath(this.fs, this.root, sourceDir);
    if (!this.fs.lstatSync(sourceDir).isDirectory()) return null;
    const formats = format
      ? [normalizeFormat(format)]
      : this.fs.readdirSync(sourceDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
        .map(entry => entry.name);
    for (const formatName of formats) {
      const formatDir = path.join(sourceDir, formatName);
      if (!this.fs.existsSync(formatDir)) continue;
      ensureNoSymlinkPath(this.fs, this.root, formatDir);
      if (!this.fs.lstatSync(formatDir).isDirectory()) continue;
      const metadata = this._readMetadata(path.join(formatDir, 'metadata.json'));
      if (metadata && metadata.sourceKey === normalizedSourceKey) return metadata;
    }
    return null;
  }

  markState({ platform, sourceKey, format, state, lastError = null } = {}) {
    const artifact = this.get({ platform, sourceKey, format });
    if (!artifact) throw new Error('Skill artifact not found');
    const allowedStates = new Set(['ready', 'metadata_only', 'stale', 'missing', 'pending', 'orphaned', 'failed', 'unsupported']);
    if (!allowedStates.has(state)) throw new Error('Invalid Skill artifact state');
    const metadata = {
      ...artifact,
      state,
      ...(lastError ? { lastError: String(lastError) } : { lastError: null }),
      updatedAt: Date.now()
    };
    const persisted = { ...metadata };
    delete persisted.root;
    delete persisted.metadataPath;
    const metadataPath = artifact.metadataPath;
    const tempPath = `${metadataPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      this.fs.writeFileSync(tempPath, `${JSON.stringify(persisted, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
      this.fs.renameSync(tempPath, metadataPath);
    } catch (error) {
      removePath(this.fs, tempPath);
      throw error;
    }
    return { ...metadata, metadataPath, root: artifact.root };
  }
}

module.exports = {
  SkillArtifactStore,
  hashFileTree,
  hashLegacyFileTree,
  hashPreviousFileTree
};
