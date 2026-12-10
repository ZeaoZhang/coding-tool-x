'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { parseSkillContent } = require('./format-converter');
const { normalizeSafeRelativePath } = require('../../shared/config-artifact-paths');
const { assertNoSymlinkComponents } = require('../../shared/project-config');

const SHARED_KEY = 'shared-skill:';

function lstat(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function directoryAt(file) {
  const stat = lstat(file);
  if (stat && !stat.isDirectory()) throw new Error(`Expected a real directory: ${file}`);
  return stat;
}

function directLink(file, target) {
  return lstat(file)?.isSymbolicLink() && path.resolve(path.dirname(file), fs.readlinkSync(file)) === target;
}

function link(target, file, flat = false) {
  fs.symlinkSync(target, file, flat ? 'file' : process.platform === 'win32' ? 'junction' : 'dir');
}

function problem(status, message, statusCode = 409) {
  return Object.assign(new Error(message), { status, statusCode });
}

function digest(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function readSkill(root, flat = false) {
  const file = flat ? root : path.join(root, 'SKILL.md');
  if (!lstat(file)?.isFile()) return null;
  const content = fs.readFileSync(file, 'utf8');
  const metadata = parseSkillContent(content);
  return {
    name: typeof metadata.name === 'string' ? metadata.name.trim() : '',
    description: typeof metadata.description === 'string' ? metadata.description : '',
    content
  };
}

function scan({ root, flatSkills }, add) {
  if (!directoryAt(root)) return;
  function visit(parent) {
    const entries = fs.readdirSync(parent, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink() && !(flatSkills && entry.isFile())) continue;
      const file = path.join(parent, entry.name);
      let real;
      try {
        real = fs.realpathSync(file);
      } catch (error) {
        if (entry.isSymbolicLink() && error.code === 'ENOENT') continue;
        throw error;
      }
      const stat = fs.statSync(real);
      const flat = flatSkills && stat.isFile() && entry.name.endsWith('.md');
      if (!flat && !stat.isDirectory()) continue;
      const skill = readSkill(real, flat);
      if (skill && (!flat || (skill.name && skill.description.trim()))) {
        add({ name: skill.name, file, real, flat, directory: path.relative(root, file).split(path.sep).join('/') });
      } else if (!flatSkills && entry.isDirectory()) {
        visit(file);
      }
    }
  }
  visit(root);
}

function snapshotTree(file, parts) {
  const stat = fs.lstatSync(file, { bigint: true });
  parts.push(path.basename(file), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs));
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(file).sort()) snapshotTree(path.join(file, name), parts);
  }
}

function locationDirectory(location) {
  return typeof location === 'string' ? location : location.directory;
}

function locationTarget(root, flat) {
  return flat ? path.join(root, 'SKILL.md') : root;
}

class SharedSkillLibrary {
  constructor({ root, platforms }) {
    this.root = path.resolve(root);
    this.statePath = path.join(this.root, 'management.json');
    this.skillsRoot = path.join(this.root, 'skills');
    this.platforms = platforms;
  }

  _state() {
    if (!directoryAt(this.root)) return null;
    const stat = lstat(this.statePath);
    if (!stat) return null;
    if (!stat.isFile()) throw new Error(`Invalid Skill management state: ${this.statePath}`);
    const state = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    if (state.version !== 1 || !Array.isArray(state.skills)) throw new Error('Invalid Skill management state');
    return state;
  }

  _save(state) {
    const temporary = `${this.statePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, this.statePath);
    } finally {
      if (lstat(temporary)) fs.unlinkSync(temporary);
    }
  }

  _plan() {
    const state = this._state();
    const groups = new Map();
    const platforms = this.platforms();
    const central = new Map((state?.skills || []).map(entry => [entry.directory, entry]));
    const usedDirectories = new Set([...central.keys()].map(key => key.toLowerCase()));
    if (state) {
      directoryAt(this.skillsRoot);
      for (const entry of central.values()) {
        const file = path.join(this.skillsRoot, entry.directory);
        if (!directoryAt(file)) continue;
        const skill = readSkill(file);
        if (!skill) continue;
        const name = skill.name || entry.directory;
        const real = fs.realpathSync(file);
        groups.set(name.toLowerCase(), {
          name, entry, candidates: new Map([[real, {
            id: digest([real]), file, real, directory: entry.directory, platform: entry.platform,
            label: 'ctx（集中版本）', locations: []
          }]])
        });
      }
    }
    for (const platform of platforms) {
      scan(platform, candidate => {
        const relative = path.relative(this.root, candidate.file);
        if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..') {
          throw new Error(`CLI Skill root overlaps ctx Skill storage: ${platform.root}`);
        }
        const basename = path.basename(candidate.directory, candidate.flat ? '.md' : undefined);
        const name = candidate.name || basename;
        const identity = name.toLowerCase();
        const existing = groups.get(identity);
        if (existing?.entry) {
          const centralized = [...existing.candidates.values()].find(item => !item.locations.length);
          if (centralized && candidate.real === locationTarget(centralized.real, candidate.flat)) return;
        }
        const group = existing || { name, candidates: new Map() };
        groups.set(identity, group);
        let version = group.candidates.get(candidate.real);
        if (!version) {
          version = { ...candidate, id: digest([candidate.real]), platform: platform.key, label: platform.label, locations: [] };
          group.candidates.set(candidate.real, version);
        }
        version.locations.push({ platform: platform.key, root: platform.root, ...candidate });
      });
    }
    const items = [...groups.entries()].filter(([, group]) => [...group.candidates.values()].some(item => item.locations.length));
    const conflicts = [];
    const fingerprint = [];
    for (const [identity, group] of items) {
      group.id = digest([identity]);
      const candidates = [...group.candidates.values()];
      if (candidates.length > 1) {
        conflicts.push({ id: group.id, name: group.name, candidates: candidates.map(item => ({
          id: item.id,
          platform: item.platform,
          platforms: [...new Set(item.locations.map(location => location.platform))],
          label: item.label,
          path: item.file
        })) });
      }
      fingerprint.push(group.id, group.entry || null);
      for (const item of candidates) {
        fingerprint.push(item.id, item.locations.map(location => [location.platform, location.file]));
        snapshotTree(item.real, fingerprint);
      }
      const first = candidates[0];
      let directory = group.entry?.directory || path.basename(first.directory, first.flat ? '.md' : undefined);
      if (!group.entry && usedDirectories.has(directory.toLowerCase())) {
        const base = directory;
        let suffix = 2;
        while (usedDirectories.has(directory.toLowerCase())) directory = `${base}-${suffix++}`;
      }
      usedDirectories.add(directory.toLowerCase());
      group.directory = directory;
    }
    return { state, groups: items.map(([, group]) => group), conflicts, fingerprint: digest(fingerprint) };
  }

  preview() {
    const { conflicts, fingerprint } = this._plan();
    return { conflicts, fingerprint };
  }

  apply({ fingerprint, selections } = {}) {
    const plan = this._plan();
    if (!fingerprint || fingerprint !== plan.fingerprint) {
      throw problem('plan_changed', 'Skill 目录已变化，请重新检查迁移计划');
    }
    const chosen = new Map();
    for (const group of plan.groups) {
      const versions = [...group.candidates.values()];
      const version = versions.length === 1 ? versions[0] : versions.find(item => item.id === selections?.[group.id]);
      if (!version) throw problem('missing_choice', `请选择 ${group.name} 的版本`, 400);
      chosen.set(group, version);
    }

    fs.mkdirSync(this.root, { recursive: true });
    directoryAt(this.root);
    fs.mkdirSync(this.skillsRoot, { recursive: true });
    directoryAt(this.skillsRoot);
    const staging = fs.mkdtempSync(path.join(this.root, '.migration-'));
    const backups = new Map();
    const undo = [];
    const skills = new Map((plan.state?.skills || []).map(entry => [entry.directory, entry]));
    try {
      // Copy every selected version before changing any native directory or link.
      for (const [group, version] of chosen) {
        if (version.locations.length === 0) continue;
        const staged = path.join(staging, group.directory);
        if (version.flat) fs.mkdirSync(staged);
        fs.cpSync(version.real, locationTarget(staged, version.flat), {
          recursive: !version.flat, errorOnExist: true, force: false, verbatimSymlinks: true
        });
      }
      for (const [group, version] of chosen) {
        const target = path.join(this.skillsRoot, group.directory);
        const locations = { ...group.entry?.locations };
        if (version.locations.length > 0) {
          if (lstat(target)) {
            if (!group.entry) throw new Error(`Skill storage path is occupied: ${target}`);
            this._backup(target, this.skillsRoot, backups, undo);
          }
          fs.renameSync(path.join(staging, group.directory), target);
          undo.push(() => fs.rmSync(target, { recursive: true }));
        }
        const migratedFiles = new Set();
        for (const candidate of group.candidates.values()) {
          for (const location of candidate.locations) {
            assertNoSymlinkComponents(location.root, path.dirname(location.file));
            if (!migratedFiles.has(location.file)) {
              this._backup(location.file, location.root, backups, undo);
              const linked = locationTarget(target, location.flat);
              link(linked, location.file, location.flat);
              undo.push(() => { if (directLink(location.file, linked)) fs.unlinkSync(location.file); });
              migratedFiles.add(location.file);
            }
            const directories = new Map((locations[location.platform] || []).map(item => [locationDirectory(item), item]));
            directories.set(location.directory, location.flat ? { directory: location.directory, flat: true } : location.directory);
            locations[location.platform] = [...directories.values()];
          }
        }
        skills.set(group.directory, { directory: group.directory, platform: version.platform, locations });
      }
      this._save({ version: 1, skills: [...skills.values()] });
      return { backupPaths: [...backups.values()] };
    } catch (error) {
      const failures = [];
      for (const revert of undo.reverse()) {
        try { revert(); } catch (failure) { failures.push(failure.message); }
      }
      if (failures.length) throw new Error(`${error.message}\n${failures.join('\n')}`, { cause: error });
      throw error;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  _backup(file, root, backups, undo) {
    if (!backups.has(root)) {
      backups.set(root, fs.mkdtempSync(path.join(path.dirname(root), '.ctx-skills-backup-')));
    }
    const backup = path.join(backups.get(root), path.relative(root, file));
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.renameSync(file, backup);
    undo.push(() => fs.renameSync(backup, file));
  }

  _targets(entry, platform) {
    const root = platform.root;
    directoryAt(root);
    return (entry.locations[platform.key] || [entry.directory]).map(location => {
      const safe = normalizeSafeRelativePath(locationDirectory(location), 'Skill directory');
      const file = path.join(root, safe);
      assertNoSymlinkComponents(root, path.dirname(file));
      return { file, flat: location.flat === true };
    });
  }

  _targetState(entry, platform, target) {
    try {
      const files = this._targets(entry, platform);
      const recorded = Object.hasOwn(entry.locations, platform.key);
      if (recorded && files.some(({ file, flat }) => directLink(file, locationTarget(target, flat)))) {
        return { enabled: true, status: 'enabled' };
      }
      if (files.some(({ file }) => lstat(file))) return { enabled: false, status: 'conflict' };
      return { enabled: false, status: 'disabled' };
    } catch {
      return { enabled: false, status: 'error' };
    }
  }

  list(platformKey = null) {
    const state = this._state();
    const skills = [];
    const migrated = new Set();
    if (state) {
      directoryAt(this.skillsRoot);
      const platforms = this.platforms().filter(platform => !platformKey || platform.key === platformKey);
      for (const entry of state.skills) {
        for (const [platform, directories] of Object.entries(entry.locations)) {
          for (const location of directories) migrated.add(`${platform}\0${locationDirectory(location)}`);
        }
        const target = path.join(this.skillsRoot, entry.directory);
        const skill = directoryAt(target) && readSkill(target);
        if (!skill) continue;
        skills.push({
          shared: true,
          controlKey: `${SHARED_KEY}${entry.directory}`,
          name: skill.name || entry.directory,
          description: skill.description,
          directory: entry.directory,
          platform: entry.platform,
          targets: Object.fromEntries(platforms.map(platform => [platform.key, this._targetState(entry, platform, target)]))
        });
      }
    }
    return { enabled: state !== null, skills, migrated };
  }

  detail(directory) {
    const entry = this._state()?.skills.find(item => item.directory === directory);
    if (!entry) throw problem('not_found', '集中 Skill 不存在', 404);
    const root = path.join(this.skillsRoot, entry.directory);
    directoryAt(this.skillsRoot);
    const skill = directoryAt(root) && readSkill(root);
    if (!skill) throw problem('not_found', '集中 Skill 文件不存在', 404);
    return {
      ...skill, name: skill.name || directory, directory, path: root, source: 'shared',
      enabled: this.platforms().some(platform => this._targetState(entry, platform, root).enabled)
    };
  }

  setDistribution(controlKey, platformKey, enabled) {
    if (!controlKey?.startsWith?.(SHARED_KEY)) return null;
    if (typeof enabled !== 'boolean') throw problem('invalid_request', 'enabled must be a boolean', 400);
    const state = this._state();
    const entry = state?.skills.find(item => `${SHARED_KEY}${item.directory}` === controlKey);
    if (!entry) throw problem('not_found', '集中 Skill 不存在', 404);
    const platform = this.platforms().find(item => item.key === platformKey);
    if (!platform) throw problem('invalid_target', '未知的 CLI 平台', 400);
    directoryAt(this.skillsRoot);
    const target = path.join(this.skillsRoot, entry.directory);
    if (!directoryAt(target) || !readSkill(target)) throw problem('not_found', '集中 Skill 文件不存在', 404);
    const files = this._targets(entry, platform);
    const recorded = Object.hasOwn(entry.locations, platformKey);
    const undo = [];
    try {
      for (const { file, flat } of files) {
        const linked = locationTarget(target, flat);
        const existing = lstat(file);
        const ownsLink = existing && recorded && directLink(file, linked);
        if (enabled && existing && !ownsLink) throw problem('conflict', `Skill 目录已被占用: ${file}`);
        if (enabled && !existing) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          link(linked, file, flat);
          undo.push(() => fs.unlinkSync(file));
        } else if (!enabled && ownsLink) {
          fs.unlinkSync(file);
          undo.push(() => link(linked, file, flat));
        }
      }
      if (enabled && !recorded) {
        entry.locations[platformKey] = [entry.directory];
        this._save(state);
      }
      return { success: true, status: enabled ? 'enabled' : 'disabled' };
    } catch (error) {
      for (const revert of undo.reverse()) revert();
      throw error;
    }
  }
}

module.exports = { SharedSkillLibrary };
