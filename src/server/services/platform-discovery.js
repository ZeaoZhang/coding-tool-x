'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');

// Check PATH, never invoke the user's executable or pass a manifest value to a shell.
async function hasCommand(command, env) {
  if (!command || !/^[\w.-]+$/.test(command)) return false;
  const suffixes = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(dir, command + suffix);
      try {
        await fs.access(candidate, constants.X_OK);
        if ((await fs.stat(candidate)).isFile()) return true;
      } catch (error) {
        if (!['EACCES', 'ENOENT', 'ENOTDIR', 'EPERM'].includes(error.code)) throw error;
      }
    }
  }
  return false;
}

// A nonempty history root is a discovery hint, not a session count. Actual
// session parsing, indexing and format detection belong to platform drivers.
async function inspectHistory(platform, registry, native, projectsDir) {
  const driver = platform.capabilities?.sessions;
  const unsupported = { path: null, history: 'unsupported' };
  if (!driver || driver === 'unsupported') return unsupported;
  let root;
  try {
    const paths = platform.key === 'claude' && projectsDir
      ? { projects: projectsDir }
      : native[platform.key] || registry.resolvePaths(platform.key);
    root = paths?.sessions || paths?.projects || paths?.tmp;
    if (!root || !path.isAbsolute(root)) return unsupported;
    if (platform.key === 'opencode' && paths.data) {
      const db = path.join(paths.data, 'opencode.db');
      const file = await fs.stat(db).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (file?.size) return { path: db, history: 'found' };
    }
    const dir = await fs.opendir(root);
    try {
      return { path: root, history: await dir.read() ? 'found' : 'empty' };
    } finally {
      await dir.close();
    }
  } catch (error) {
    return { path: root || null, history: error.code === 'ENOENT' ? 'empty' : 'denied' };
  }
}

async function discoverPlatforms(registry, {
  native = require('../../config/paths').NATIVE_PATHS,
  env = process.env,
  projectsDir
} = {}) {
  return Promise.all(registry.list({ enabledOnly: true }).map(async platform => {
    const [commandFound, history] = await Promise.all([
      hasCommand(platform.command, env), inspectHistory(platform, registry, native, projectsDir)
    ]);
    return { key: platform.key, commandFound, ...history };
  }));
}

module.exports = { discoverPlatforms };
