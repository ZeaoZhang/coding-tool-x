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
  try {
    fs.symlinkSync(target, file, flat ? 'file' : process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      throw problem('link_unavailable', `无法创建链接：${file}。请检查目录权限或 Windows 开发者模式，不会改用副本。`);
    }
    throw error;
  }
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

function scan({ root, flatSkills }, add, skipLink) {
  if (!directoryAt(root)) return;
  function visit(parent) {
    const entries = fs.readdirSync(parent, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink() && !(flatSkills && entry.isFile())) continue;
      const file = path.join(parent, entry.name);
      if (entry.isSymbolicLink()) {
        skipLink(file);
        continue;
      }
      const real = fs.realpathSync(file);
      const stat = entry;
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

function snapshotTree(file, parts, files, base = file) {
  const stat = fs.lstatSync(file, { bigint: true });
  parts.push(path.basename(file), String(stat.dev), String(stat.ino), String(stat.mode), String(stat.size), String(stat.mtimeNs));
  if (stat.isSymbolicLink()) {
    const link = fs.readlinkSync(file);
    parts.push(link);
    files?.set(path.relative(base, file).split(path.sep).join('/'), `link:${link}`);
  }
  if (stat.isFile()) {
    const hash = createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.allocUnsafe(Math.min(65536, Number(stat.size) || 1));
      let size;
      while ((size = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, size));
      const hashValue = hash.digest('hex');
      parts.push(hashValue);
      files?.set(path.relative(base, file).split(path.sep).join('/') || 'SKILL.md', `${stat.mode}:${hashValue}`);
    } finally {
      fs.closeSync(fd);
    }
  }
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(file).sort()) snapshotTree(path.join(file, name), parts, files, base);
  }
}

function treeStamp(file) {
  const parts = [];
  snapshotTree(file, parts);
  return digest(parts);
}

function skillFileTree(root) {
  const files = [];
  function walk(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      if (item.isSymbolicLink() || item.name === '.git') continue;
      const file = path.join(folder, item.name);
      if (item.isDirectory()) walk(file);
      else if (item.isFile()) files.push(path.relative(root, file).split(path.sep).join('/'));
    }
  }
  if (lstat(root)?.isFile()) return [path.basename(root)];
  if (directoryAt(root)) walk(root);
  return files.sort();
}

function safeDirectory(value, single = false) {
  const safe = normalizeSafeRelativePath(value, 'Skill directory', { allowBackslash: false });
  if (safe !== value || (single && safe.includes('/'))) throw problem('conflict', '技能路径无效');
  return safe;
}

function backupRoot(root, id) {
  return path.join(path.dirname(root), `.ctx-skills-backup-${id}-${digest(root).slice(0, 10)}`);
}

function move(from, to, undo) {
  if (lstat(to)) throw problem('conflict', `路径已被占用：${to}`);
  fs.renameSync(from, to);
  undo.push(() => {
    if (lstat(from)) throw problem('conflict', `请手动恢复：${to}`);
    fs.renameSync(to, from);
  });
}

function owns(entry, file, linked) {
  if (!directLink(file, linked)) return false;
  // Older manifests recorded paths and direct destinations, but no inode.
  return !entry.receipts || entry.receipts[file] === treeStamp(file);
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
    for (const entry of state.skills) safeDirectory(entry.directory, true);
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
    const skipped = [];
    const unchanged = [];
    const managed = new Set();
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
        const linkedPaths = [];
        for (const platform of platforms) {
          if (!Object.hasOwn(entry.locations, platform.key)) continue;
          for (const target of this._targets(entry, platform)) {
            if (owns(entry, target.file, locationTarget(file, target.flat))) {
              managed.add(target.file);
              linkedPaths.push(target.file);
            }
          }
        }
        groups.set(name.toLowerCase(), {
          name, entry, linkedPaths, candidates: new Map([[real, {
            id: digest([real]), file, real, directory: entry.directory, platform: entry.platform,
            label: 'ctx（集中版本）', locations: []
          }]])
        });
      }
    }
    for (const platform of platforms) {
      if (lstat(platform.root)?.isSymbolicLink()) {
        skipped.push({ platform: platform.key, path: platform.root, reason: '扫描目录是外部链接，已跳过' });
        continue;
      }
      scan(platform, candidate => {
        safeDirectory(candidate.directory);
        const relative = path.relative(this.root, candidate.file);
        if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..') {
          throw new Error(`CLI Skill root overlaps ctx Skill storage: ${platform.root}`);
        }
        const basename = path.basename(candidate.directory, candidate.flat ? '.md' : undefined);
        const name = candidate.name || basename;
        const identity = name.toLowerCase();
        const existing = groups.get(identity);
        const group = existing || { name, candidates: new Map() };
        groups.set(identity, group);
        let version = group.candidates.get(candidate.real);
        if (!version) {
          version = { ...candidate, id: digest([candidate.real]), platform: platform.key, label: platform.label, locations: [] };
          group.candidates.set(candidate.real, version);
        }
        version.locations.push({ platform: platform.key, root: platform.root, ...candidate });
      }, file => {
        if (!managed.has(file)) skipped.push({ platform: platform.key, path: file, reason: '外部或非中心库链接，保留原件' });
      });
    }
    const items = [...groups.entries()].filter(([, group]) => {
      if ([...group.candidates.values()].some(item => item.locations.length)) return true;
      unchanged.push({ name: group.name, path: path.join(this.skillsRoot, group.entry.directory) });
      return false;
    });
    const fingerprint = [platforms.map(item => [item.key, item.root]), skipped, unchanged];
    for (const [identity, group] of items) {
      group.id = digest([identity]);
      const candidates = [...group.candidates.values()];
      fingerprint.push(group.id, group.entry || null, group.linkedPaths);
      for (const item of candidates) {
        fingerprint.push(item.id, item.locations.map(location => [location.platform, location.file]));
        if (candidates.length > 1) item.files = new Map();
        snapshotTree(item.real, fingerprint, item.files);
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
      safeDirectory(directory, true);
      const target = path.join(this.skillsRoot, directory);
      if (!group.entry && lstat(target)) throw problem('conflict', `中心库路径已被占用：${target}`);
      fingerprint.push(target);
    }
    return { state, groups: items.map(([, group]) => group), unchanged, skipped, fingerprint: digest(fingerprint) };
  }

  preview() {
    const plan = this._plan();
    const groups = plan.groups.map(group => {
      const versions = [...group.candidates.values()];
      const conflict = versions.length > 1;
      const locations = versions.flatMap(item => item.locations);
      const roots = new Set(locations.map(item => item.root));
      if (group.entry) roots.add(this.skillsRoot);
      const differentFiles = conflict
        ? [...new Set(versions.flatMap(item => [...item.files.keys()]))].sort()
          .filter(file => versions.some(item => item.files.get(file) !== versions[0].files.get(file)))
        : [];
      return {
        id: group.id, name: group.name, status: conflict ? 'conflict' : 'added',
        differentFiles,
        target: path.join(this.skillsRoot, group.directory),
        linkedPaths: group.linkedPaths || [],
        locations: locations.map(item => ({ platform: item.platform, path: item.file })),
        backupPaths: [...roots].map(root => path.join(path.dirname(root), '.ctx-skills-backup-*')),
        candidates: versions.map(item => ({
          id: item.id, platform: item.platform, label: item.label, path: item.file,
          ...(conflict ? { content: readSkill(item.file, item.flat).content } : {})
        }))
      };
    });
    const conflicts = groups.filter(group => group.status === 'conflict');
    return {
      fingerprint: plan.fingerprint, groups, conflicts, unchanged: plan.unchanged, skipped: plan.skipped,
      backupPaths: [...new Set(groups.flatMap(group => group.backupPaths))],
      summary: {
        added: groups.length - conflicts.length, conflicts: conflicts.length,
        unchanged: plan.unchanged.length, skipped: plan.skipped.length
      }
    };
  }

  apply({ fingerprint, selections = {}, selectedGroupIds } = {}) {
    const plan = this._plan();
    if (!fingerprint || fingerprint !== plan.fingerprint) {
      throw problem('plan_changed', 'Skill 目录已变化，请重新检查迁移计划');
    }
    const ids = selectedGroupIds === undefined ? plan.groups.map(group => group.id) : selectedGroupIds;
    const known = new Set(plan.groups.map(group => group.id));
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some(id => !known.has(id))
      || !selections || typeof selections !== 'object' || Array.isArray(selections)
      || Object.keys(selections).some(id => !ids.includes(id))) {
      throw problem('invalid_selection', '请选择预览中的技能组', 400);
    }
    const selected = new Set(ids);
    const chosen = new Map();
    for (const group of plan.groups) {
      if (!selected.has(group.id)) continue;
      const versions = [...group.candidates.values()];
      const version = versions.length === 1 && !Object.hasOwn(selections, group.id)
        ? versions[0] : versions.find(item => item.id === selections[group.id]);
      if (!version) throw problem('missing_choice', `请选择 ${group.name} 的版本`, 400);
      chosen.set(group, version);
    }
    const summary = { migrated: chosen.size, skipped: plan.groups.length - chosen.size + plan.skipped.length, unchanged: plan.unchanged.length };
    if (!chosen.size) return { summary, backupPaths: [] };
    const record = { id: randomUUID(), createdAt: Date.now(), status: 'applying', groups: [], backupPaths: [] };
    const state = plan.state || { version: 1, skills: [] };
    state.records ||= [];
    state.records.unshift(record);

    fs.mkdirSync(this.root, { recursive: true });
    directoryAt(this.root);
    fs.mkdirSync(this.skillsRoot, { recursive: true });
    directoryAt(this.skillsRoot);
    const staging = fs.mkdtempSync(path.join(this.root, '.migration-'));
    const backups = new Map();
    const undo = [];
    const skills = new Map((plan.state?.skills || []).map(entry => [entry.directory, entry]));
    try {
      for (const [group, version] of chosen) {
        const locations = [...group.candidates.values()].flatMap(item => item.locations);
        record.groups.push({
          name: group.name, directory: group.directory, before: group.entry || null,
          replaced: Boolean(group.entry && version.locations.length),
          originals: locations.map(item => ({
            platform: item.platform, directory: item.directory, flat: !!item.flat,
            stamp: treeStamp(item.file), root: item.root
          }))
        });
        for (const root of [...locations.map(item => item.root), ...(group.entry && version.locations.length ? [this.skillsRoot] : [])]) {
          if (backups.has(root)) continue;
          const backup = backupRoot(root, record.id);
          fs.mkdirSync(backup, { mode: 0o700 });
          backups.set(root, backup);
          record.backupPaths.push(backup);
        }
      }
      this._save(state);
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
        const receipts = this._receipts(group.entry);
        if (version.locations.length > 0) {
          if (lstat(target)) {
            if (!group.entry) throw new Error(`Skill storage path is occupied: ${target}`);
            move(target, path.join(backups.get(this.skillsRoot), group.directory), undo);
          }
          move(path.join(staging, group.directory), target, undo);
        }
        const migratedFiles = new Set();
        for (const candidate of group.candidates.values()) {
          for (const location of candidate.locations) {
            assertNoSymlinkComponents(location.root, path.dirname(location.file));
            if (!migratedFiles.has(location.file)) {
              const backup = path.join(backups.get(location.root), location.directory);
              fs.mkdirSync(path.dirname(backup), { recursive: true });
              move(location.file, backup, undo);
              const linked = locationTarget(target, location.flat);
              link(linked, location.file, location.flat);
              undo.push(() => { if (directLink(location.file, linked)) fs.unlinkSync(location.file); });
              receipts[location.file] = treeStamp(location.file);
              migratedFiles.add(location.file);
            }
            const directories = new Map((locations[location.platform] || []).map(item => [locationDirectory(item), item]));
            directories.set(location.directory, location.flat ? { directory: location.directory, flat: true } : location.directory);
            locations[location.platform] = [...directories.values()];
          }
        }
        const entry = { directory: group.directory, platform: version.platform, locations, receipts };
        const change = record.groups.find(item => item.directory === group.directory);
        change.entryStamp = digest(entry);
        change.centralStamp = treeStamp(target);
        if (change.replaced) change.previousStamp = treeStamp(path.join(backups.get(this.skillsRoot), group.directory));
        skills.set(group.directory, entry);
      }
      record.status = 'applied';
      const next = { ...state, skills: [...skills.values()] };
      this._restorePlan(next, record);
      this._save(next);
      return { backupPaths: record.backupPaths, recordId: record.id, summary };
    } catch (error) {
      this._rollback(error, undo, state, record, 'rolled_back');
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  _rollback(error, undo, state, record, status) {
    const failures = [];
    for (const revert of undo.reverse()) {
      try { revert(); } catch (failure) { failures.push(failure.message); }
    }
    record.status = failures.length ? 'needs_recovery' : status;
    this._save(state);
    if (failures.length) throw problem('needs_recovery', `${error.message}\n请检查备份：${record.backupPaths.join('、')}\n${failures.join('\n')}`);
    throw error;
  }

  history() {
    return (this._state()?.records || []).map(record => ({
      id: record.id, status: record.status, createdAt: record.createdAt, backupPaths: record.backupPaths,
      groups: record.groups.map(group => ({
        name: group.name, paths: group.originals.map(item => path.join(item.root, item.directory))
      }))
    }));
  }

  _restorePlan(state, record) {
    const platforms = this.platforms();
    const moves = new Map();
    function verify(condition, file) {
      if (!condition) throw problem('conflict', `技能、链接或备份已变化，保留当前版本：${file}`);
    }
    function backup(root, directory, stamp) {
      const base = backupRoot(root, record.id);
      const file = path.join(base, safeDirectory(directory));
      verify(directoryAt(base), base);
      assertNoSymlinkComponents(base, file);
      verify(lstat(file) && treeStamp(file) === stamp, file);
      return file;
    }
    verify(directoryAt(this.skillsRoot), this.skillsRoot);
    for (const group of record.groups) {
      const entry = state.skills.find(skill => skill.directory === group.directory);
      const target = path.join(this.skillsRoot, safeDirectory(group.directory, true));
      verify(entry && digest(entry) === group.entryStamp && directoryAt(target) && treeStamp(target) === group.centralStamp, target);
      // Replacing a central bundle affects earlier links, not only this
      // migration's newly linked paths. Verify every recorded recipient.
      if (group.replaced) {
        const verified = new Set();
        for (const platform of platforms) {
          if (!Object.hasOwn(entry.locations, platform.key)) continue;
          for (const { file, flat } of this._targets(entry, platform)) {
            if (owns(entry, file, locationTarget(target, flat))) verified.add(file);
          }
        }
        for (const file of Object.keys(entry.receipts)) verify(verified.has(file), file);
      }
      for (const item of group.originals) {
        const platform = platforms.find(value => value.key === item.platform);
        verify(platform && platform.root === item.root, item.platform);
        const file = path.join(platform.root, safeDirectory(item.directory));
        const registered = this._targets(entry, platform).some(value => value.file === file && value.flat === item.flat);
        verify(registered && entry.receipts?.[file] && owns(entry, file, locationTarget(target, item.flat)), file);
        moves.set(file, backup(platform.root, item.directory, item.stamp));
      }
      if (!group.before || group.replaced) {
        moves.set(target, group.replaced ? backup(this.skillsRoot, group.directory, group.previousStamp) : null);
      }
    }
    return moves;
  }

  restore(id) {
    const state = this._state();
    const record = state?.records?.find(item => item.id === id);
    if (!record || !/^[a-f0-9-]{36}$/.test(id)) throw problem('not_found', '迁移记录不存在', 404);
    if (record.status !== 'applied') throw problem('conflict', '该记录无法再次恢复');
    let moves;
    try {
      moves = this._restorePlan(state, record);
    } catch (error) {
      throw problem('conflict', error.message);
    }
    const skills = new Map(state.skills.map(entry => [entry.directory, entry]));
    const undo = [];
    const staged = [];
    record.status = 'restoring';
    this._save(state);
    try {
      for (const [file, original] of moves) {
        const saved = path.join(path.dirname(file), `.ctx-restore-${randomUUID()}`);
        move(file, saved, undo);
        staged.push(saved);
        if (original) move(original, file, undo);
      }
      for (const group of record.groups) {
        if (group.before) skills.set(group.directory, group.before);
        else skills.delete(group.directory);
      }
      record.status = 'restored';
      this._save({ ...state, skills: [...skills.values()] });
    } catch (error) {
      this._rollback(error, undo, state, record, 'applied');
    }
    for (const file of staged) {
      if (lstat(file)?.isSymbolicLink()) fs.unlinkSync(file);
      else fs.rmSync(file, { recursive: true });
    }
    return { status: 'restored', recordId: id };
  }

  _receipts(entry) {
    if (!entry || entry.receipts) return { ...entry?.receipts };
    const receipts = {};
    const target = path.join(this.skillsRoot, entry.directory);
    for (const platform of this.platforms()) {
      if (!Object.hasOwn(entry.locations, platform.key)) continue;
      for (const { file, flat } of this._targets(entry, platform)) {
        if (directLink(file, locationTarget(target, flat))) receipts[file] = treeStamp(file);
      }
    }
    return receipts;
  }

  _targets(entry, platform) {
    const root = platform.root;
    directoryAt(root);
    return (entry.locations[platform.key] || [entry.directory]).map(location => {
      const safe = safeDirectory(locationDirectory(location));
      const file = path.join(root, safe);
      assertNoSymlinkComponents(root, path.dirname(file));
      return { file, flat: location.flat === true };
    });
  }

  _targetState(entry, platform, target) {
    try {
      const files = this._targets(entry, platform);
      const recorded = Object.hasOwn(entry.locations, platform.key);
      const active = files.filter(({ file, flat }) => recorded && owns(entry, file, locationTarget(target, flat)));
      if (active.length && active.length === files.length) return { enabled: true, status: 'enabled' };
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
    const platforms = this.platforms().filter(platform => !platformKey || platform.key === platformKey);
    const scanPaths = { shared: this.skillsRoot, ...Object.fromEntries(platforms.map(item => [item.key, item.root])) };
    if (state) {
      directoryAt(this.skillsRoot);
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
          path: target, updatedAt: fs.statSync(path.join(target, 'SKILL.md')).mtimeMs,
          platform: entry.platform,
          targetPaths: Object.fromEntries(platforms.map(platform => {
            try { return [platform.key, this._targets(entry, platform).map(item => item.file)]; }
            catch { return [platform.key, []]; }
          })),
          targets: Object.fromEntries(platforms.map(platform => [platform.key, this._targetState(entry, platform, target)]))
        });
      }
    }
    return { enabled: Boolean(state?.skills.length), skills, migrated, scanPaths };
  }

  detail(directory) {
    const entry = this._state()?.skills.find(item => item.directory === directory);
    if (!entry) throw problem('not_found', '集中 Skill 不存在', 404);
    const root = path.join(this.skillsRoot, entry.directory);
    directoryAt(this.skillsRoot);
    const skill = directoryAt(root) && readSkill(root);
    if (!skill) throw problem('not_found', '集中 Skill 文件不存在', 404);
    const row = this.list().skills.find(item => item.directory === directory);
    return {
      ...row, ...skill, name: skill.name || directory, directory, path: root, source: 'shared',
      files: skillFileTree(root), enabled: Object.values(row.targets).some(target => target.enabled)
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
    const receipts = this._receipts(entry);
    const undo = [];
    try {
      for (const { file, flat } of files) {
        const linked = locationTarget(target, flat);
        const existing = lstat(file);
        const ownsLink = existing && recorded && owns(entry, file, linked);
        if (existing && !ownsLink) throw problem('conflict', `Skill 目录已被占用: ${file}`);
        if (enabled && !existing) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          link(linked, file, flat);
          undo.push(() => { if (directLink(file, linked)) fs.unlinkSync(file); });
          receipts[file] = treeStamp(file);
        } else if (!enabled && ownsLink) {
          fs.unlinkSync(file);
          delete receipts[file];
          undo.push(() => link(linked, file, flat));
        }
      }
      if (enabled && !recorded) {
        entry.locations[platformKey] = [entry.directory];
      }
      if (undo.length) {
        entry.receipts = receipts;
        this._save(state);
      }
      return { success: true, status: enabled ? 'enabled' : 'disabled' };
    } catch (error) {
      for (const revert of undo.reverse()) revert();
      throw error;
    }
  }
}

module.exports = { SharedSkillLibrary, skillFileTree };
