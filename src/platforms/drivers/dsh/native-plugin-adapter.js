'use strict';

const fs = require('fs');
const path = require('path');
const { getDshHome } = require('../../../config/paths');
const { readTextFile, resolveProjectTarget, writeTextFileAtomic } = require('../../../shared/project-config');

const PACKAGE_NAME = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_][a-z0-9_.-]*$/i;
const DEPENDENCY_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

function profileName(value) {
  return typeof value === 'string' && value && !/[\\/:\0]/.test(value) && !['.', '..', 'node_modules'].includes(value);
}

function readPackage(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function bundleDescription(profileDir, name) {
  const pkg = readPackage(path.join(profileDir, 'node_modules', name, 'package.json'));
  const files = pkg?.dsh?.bundle?.patch;
  if ((typeof files === 'string' && files) || (Array.isArray(files) && files.length && files.every(file => typeof file === 'string' && file))) return pkg;
  return null;
}

class DshNativePluginAdapter {
  constructor(home = getDshHome()) {
    this.home = home;
  }

  _profile(name) {
    const filename = `profiles/${name}/package.json`;
    const { exists, content } = readTextFile(this.home, filename);
    if (!exists) return null;
    const manifest = JSON.parse(content);
    const selected = manifest?.dsh?.profile?.bundles;
    if (!Array.isArray(selected)) return null;
    const dir = path.join(this.home, 'profiles', name);
    const dependencies = new Set(DEPENDENCY_KEYS.flatMap(key => Object.keys(manifest[key] || {})));
    return { filename, dir, manifest, selected, dependencies };
  }

  listPlugins({ scope } = {}) {
    if (scope === 'project') return { plugins: [] };
    const root = resolveProjectTarget(this.home, 'profiles', 'DSH profiles');
    let profiles;
    try { profiles = fs.readdirSync(root, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return { plugins: [] }; throw error; }
    const plugins = [];
    for (const profile of profiles) {
      if (!profile.isDirectory() || !profileName(profile.name)) continue;
      const data = this._profile(profile.name);
      if (!data) continue;
      const { selected, dependencies, dir } = data;
      for (const name of new Set([...selected, ...dependencies])) {
        if (typeof name !== 'string' || !PACKAGE_NAME.test(name)) continue;
        const enabled = selected.includes(name);
        const local = dependencies.has(name) ? bundleDescription(dir, name) : null;
        if (!enabled && !local) continue;
        const pluginId = `${profile.name}:${name}`;
        plugins.push({
          id: pluginId,
          pluginId,
          name,
          profile: profile.name,
          scope: 'user',
          pluginType: 'bundle',
          enabled,
          installed: Boolean(local) || enabled,
          toggleable: Boolean(local) && profile.name !== 'desktop',
          description: local?.description || '',
          version: local?.version || ''
        });
      }
    }
    return { plugins };
  }

  togglePlugin(id, enabled, { scope } = {}) {
    const separator = String(id).indexOf(':');
    const profile = String(id).slice(0, separator);
    const name = String(id).slice(separator + 1);
    if (scope === 'project' || profile === 'desktop' || !profileName(profile) || !PACKAGE_NAME.test(name)) throw new Error('Invalid DSH profile bundle');
    const data = this._profile(profile);
    if (!data?.dependencies.has(name) || !bundleDescription(data.dir, name)) throw new Error('Only locally installed DSH bundles can be enabled or disabled');
    if (data.selected.includes(name) !== enabled) {
      data.manifest.dsh.profile.bundles = enabled ? [...data.selected, name] : data.selected.filter(bundle => bundle !== name);
      writeTextFileAtomic(this.home, data.filename, `${JSON.stringify(data.manifest, null, 2)}\n`);
    }
    return { name, enabled, success: true };
  }
}

module.exports = { DshNativePluginAdapter };
