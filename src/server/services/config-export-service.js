/**
 * 配置导出/导入服务
 * 支持配置模板、频道配置及按平台 Manifest 声明的原生配置快照导出与导入
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const toml = require('toml');
const tomlStringify = require('@iarna/toml').stringify;
const yaml = require('js-yaml');
const configTemplatesService = require('./config-templates-service');
const { AgentsService } = require('../../platforms/agents-service');
const { CommandsService } = require('../../platforms/commands-service');
const { SkillService } = require('./skill-service');
const { PluginsService } = require('./plugins-service');
const { PATHS, NATIVE_PATHS } = require('../../config/paths');
const { getPlatformCatalog } = require('./platform-catalog');
const { getPlatformContext } = require('../platform-context');

function getChannelDriver(platform) {
  return getPlatformCatalog().driver(platform, 'channels');
}

function getExportRegistry() {
  try {
    return getPlatformContext().registry;
  } catch {
    return null;
  }
}

function getPlatformPathContext(platform, registry = getExportRegistry()) {
  try {
    return registry?.resolvePathContext?.(platform) || null;
  } catch {
    return null;
  }
}

function getConfiguredNativePaths(platform, registry = getExportRegistry()) {
  const pathContext = getPlatformPathContext(platform, registry);
  return pathContext?.customized ? (pathContext.native || {}) : (NATIVE_PATHS[platform] || {});
}

function getConfiguredStatePath(category, platform, registry = getExportRegistry()) {
  const pathContext = getPlatformPathContext(platform, registry);
  if (pathContext?.customized && pathContext.state?.[category]) {
    return pathContext.state[category];
  }
  try {
    const pathsModule = require('../../config/paths');
    if (typeof pathsModule.getPlatformStatePath === 'function') {
      return pathsModule.getPlatformStatePath(category, platform);
    }
  } catch {
    // Fall back to the built-in maps for isolated tests.
  }
  return PATHS[category]?.[platform];
}

function getPlatformPluginPaths(platform, registry = getExportRegistry()) {
  const native = getConfiguredNativePaths(platform, registry);
  if (platform === 'claude') {
    const pluginsDir = native.plugins
      || path.join(native.dir || path.dirname(native.settings || CLAUDE_SETTINGS_PATH), 'plugins');
    return {
      pluginsDir,
      installedRegistry: path.join(pluginsDir, 'installed_plugins.json'),
      marketplacesRegistry: path.join(pluginsDir, 'known_marketplaces.json'),
      cacheDir: path.join(pluginsDir, 'cache')
    };
  }
  if (platform === 'codex') {
    const pluginsDir = path.join(native.dir || path.dirname(native.config || NATIVE_PATHS.codex.config), 'plugins');
    return {
      pluginsDir,
      cacheDir: path.join(pluginsDir, 'cache'),
      configPath: native.config || NATIVE_PATHS.codex.config
    };
  }
  if (platform === 'opencode') {
    const pluginsDir = path.join(native.config || NATIVE_PATHS.opencode.config, 'plugins');
    return {
      pluginsDir,
      legacyPluginsDir: path.join(native.config || NATIVE_PATHS.opencode.config, 'plugin'),
      configDir: native.config || NATIVE_PATHS.opencode.config
    };
  }
  if (platform === 'omp') {
    const root = native.dir || NATIVE_PATHS.omp.dir;
    return {
      extensionsDir: native.extensions || path.join(root, 'extensions'),
      settingsPath: native.settings || native.config || path.join(root, 'config.yml')
    };
  }
  return {};
}


const CONFIG_VERSION = '1.4.0';
const SKILL_BACKUP_VERSION = 2;
const SKILL_BACKUP_TRUST_STATES = new Set(['pending', 'approved', 'blocked', 'needs_review']);
const SKILL_FILE_ENCODING = 'base64';
const SKILL_IGNORE_DIRS = new Set(['.git']);
const SKILL_IGNORE_FILES = new Set(['.DS_Store']);
const NATIVE_DIR_FILE_ENCODING = 'base64';
const NATIVE_DIR_IGNORE_DIRS = new Set(['.git']);
const NATIVE_DIR_IGNORE_FILES = new Set(['.DS_Store']);
const CC_TOOL_DIR = PATHS.base;
const LEGACY_CC_TOOL_DIR = PATHS.base;
const CLAUDE_SETTINGS_PATH = NATIVE_PATHS.claude.settings;
const LEGACY_PLUGINS_DIR = path.join(LEGACY_CC_TOOL_DIR, 'plugins', 'installed');
const LEGACY_PLUGINS_REGISTRY = path.join(LEGACY_CC_TOOL_DIR, 'plugins', 'registry.json');
const CLAUDE_PLUGINS_DIR = NATIVE_PATHS.claude.plugins
  || path.join(NATIVE_PATHS.claude.dir || path.dirname(NATIVE_PATHS.claude.settings), 'plugins');
const NATIVE_PLUGINS_REGISTRY = path.join(CLAUDE_PLUGINS_DIR, 'installed_plugins.json');
const PLUGIN_IGNORE_DIRS = new Set(['.git', 'node_modules', '.DS_Store']);
const PLUGIN_IGNORE_FILES = new Set(['.DS_Store']);
const PLUGIN_SENSITIVE_PATTERNS = [
  /\.env$/i,
  /\.env\./i,
  /credentials?\.json$/i,
  /secrets?\.json$/i,
  /\.key$/i,
  /\.pem$/i,
  /\.p12$/i,
  /\.pfx$/i
];
const CC_UI_CONFIG_PATH = PATHS.uiConfig;
const CC_PROMPTS_PATH = PATHS.prompts;
const CC_SECURITY_PATH = PATHS.security;
const LEGACY_UI_CONFIG_PATH = PATHS.uiConfig;
const GEMINI_SETTINGS_PATH = path.join(path.dirname(NATIVE_PATHS.gemini.env), 'settings.json');
const LEGACY_NOTIFY_HOOK_PATH = PATHS.notifyHook;
function getPlatformKeysForType(type, registry) {
  if (registry && typeof registry.list === 'function') {
    return registry.list({ enabledOnly: true })
      .filter(platform => platform && platform.key && platform.capabilities?.resourceSync !== 'unsupported')
      .filter(platform => platform.resourceTypes?.[type] !== false)
      .map(platform => platform.key);
  }
  return getPlatformCatalog().keys({ resourceType: type });
}

function getAgentPlatforms(registry = getExportRegistry()) {
  return getPlatformKeysForType('agents', registry);
}

function getCommandPlatforms(registry = getExportRegistry()) {
  return getPlatformKeysForType('commands', registry);
}

function getSkillPlatforms(registry = getExportRegistry()) {
  return getPlatformKeysForType('skills', registry);
}

function getPluginPlatforms(registry = getExportRegistry()) {
  if (registry && typeof registry.list === 'function') {
    return registry.list({ enabledOnly: true })
      .filter(platform => platform && platform.key && platform.capabilities?.resourceSync !== 'unsupported')
      .map(platform => platform.key);
  }
  return getPlatformCatalog().keys({ capability: 'resourceSync' });
}

function exportPlatformSnapshots({ registry, exportByPlatform } = {}) {
  if (typeof exportByPlatform !== 'function') return {};
  const platforms = registry && typeof registry.list === 'function'
    ? registry.list({ enabledOnly: true })
    : getPlatformCatalog().list({ enabledOnly: true });
  return Object.fromEntries(
    platforms
      .filter(platform => platform && platform.key)
      .map(platform => [platform.key, exportByPlatform(platform.key)])
  );
}
const CLAUDE_MARKETPLACES_REGISTRY = path.join(CLAUDE_PLUGINS_DIR, 'known_marketplaces.json');
const CODEX_PLUGINS_DIR = path.join(path.dirname(NATIVE_PATHS.codex.config), 'plugins');
const CODEX_PLUGINS_CACHE_DIR = path.join(CODEX_PLUGINS_DIR, 'cache');
const OPENCODE_PLUGINS_DIR = path.join(NATIVE_PATHS.opencode.config, 'plugins');
const OPENCODE_LEGACY_PLUGINS_DIR = path.join(NATIVE_PATHS.opencode.config, 'plugin');
const OMP_SETTINGS_PATH = NATIVE_PATHS.omp?.settings || path.join(PATHS.base, 'omp-config.yml');
const OMP_EXTENSIONS_DIR = NATIVE_PATHS.omp?.extensions || path.join(PATHS.base, 'omp-extensions');

function normalizeOmpResourceType(value = '') {
  const key = String(value || '').trim().replace(/[\s_-]+/g, '').toLowerCase();
  const map = {
    extension: 'extension',
    extensions: 'extension',
    plugin: 'extension',
    plugins: 'extension',
    skill: 'skill',
    skills: 'skill',
    prompt: 'promptTemplate',
    prompts: 'promptTemplate',
    prompttemplate: 'promptTemplate',
    prompttemplates: 'promptTemplate',
    command: 'promptTemplate',
    commands: 'promptTemplate',
    theme: 'theme',
    themes: 'theme',
    mcp: 'mcp',
    subagent: 'subagent',
    subagents: 'subagent'
  };
  return map[key] || String(value || '').trim();
}

function normalizeOmpResourceTypes(input = []) {
  const result = [];
  const add = (value) => {
    const normalized = normalizeOmpResourceType(value);
    if (normalized && !result.includes(normalized)) result.push(normalized);
  };
  if (Array.isArray(input)) {
    input.forEach(add);
  } else if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input)) {
      if (value === false || value == null) continue;
      add(key);
    }
  } else if (input) {
    add(input);
  }
  return result;
}

function getOpenCodeConfigPaths() {
  try {
    const { CONFIG_PATHS } = require('../../platforms/drivers/opencode/native-config-implementation');
    return CONFIG_PATHS || {};
  } catch (err) {
    return {};
  }
}

function getOpenCodeNotificationPluginPath() {
  try {
    const { getOpenCodeManagedPluginPath } = require('../../platforms/notification-hooks');
    return typeof getOpenCodeManagedPluginPath === 'function' ? getOpenCodeManagedPluginPath() : '';
  } catch (err) {
    return '';
  }
}


function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function readJsonFileSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(content);
  } catch (err) {
    return null;
  }
}

function readYamlFileSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = yaml.load(content);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return null;
  }
}

function readTextFileSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return null;
  }
}

function readNativeConfigSnapshot(spec) {
  if (!spec?.path || !fs.existsSync(spec.path)) {
    return null;
  }

  try {
    if (spec.format === 'directory') {
      return readNativeDirectorySnapshot(spec.path);
    }

    const rawContent = fs.readFileSync(spec.path, 'utf8');
    if (spec.format === 'json') {
      try {
        return {
          format: 'json',
          fileName: path.basename(spec.path),
          content: JSON.parse(rawContent)
        };
      } catch (err) {
        return {
          format: 'text',
          fileName: path.basename(spec.path),
          content: rawContent
        };
      }
    }

    if (spec.format === 'yaml') {
      try {
        return {
          format: 'yaml',
          fileName: path.basename(spec.path),
          content: yaml.load(rawContent) || {}
        };
      } catch (err) {
        return {
          format: 'text',
          fileName: path.basename(spec.path),
          content: rawContent
        };
      }
    }

    return {
      format: spec.format || 'text',
      fileName: path.basename(spec.path),
      content: rawContent
    };
  } catch (err) {
    return null;
  }
}

function collectNativeDirectoryFiles(baseDir) {
  const files = [];
  const stack = [baseDir];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (NATIVE_DIR_IGNORE_DIRS.has(entry.name)) {
          continue;
        }
        stack.push(path.join(currentDir, entry.name));
      } else if (entry.isFile()) {
        if (NATIVE_DIR_IGNORE_FILES.has(entry.name)) {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relativePath = path.relative(baseDir, fullPath);
        try {
          const content = fs.readFileSync(fullPath);
          files.push({
            path: relativePath,
            encoding: NATIVE_DIR_FILE_ENCODING,
            content: content.toString(NATIVE_DIR_FILE_ENCODING)
          });
        } catch (err) {
          continue;
        }
      }
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function readNativeDirectorySnapshot(dirPath) {
  const files = collectNativeDirectoryFiles(dirPath);
  if (files.length === 0) {
    return null;
  }
  return {
    format: 'directory',
    fileName: path.basename(dirPath),
    files
  };
}

function writeJsonFileAbsolute(filePath, data, overwrite, options = {}) {
  if (data === undefined) {
    return 'failed';
  }
  if (fs.existsSync(filePath) && !overwrite) return 'skipped';
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  if (options.mode) {
    try {
      fs.chmodSync(filePath, options.mode);
    } catch (err) {
      // ignore chmod errors
    }
  }
  return 'success';
}

function writeYamlFileAbsolute(filePath, data, overwrite, options = {}) {
  if (data === undefined) {
    return 'failed';
  }
  return writeTextFileAbsolute(
    filePath,
    yaml.dump(data || {}, { lineWidth: 120, noRefs: true, sortKeys: false }),
    overwrite,
    options
  );
}

function writeTextFileAbsolute(filePath, content, overwrite, options = {}) {
  if (content === undefined || content === null) {
    return 'failed';
  }
  if (fs.existsSync(filePath) && !overwrite) return 'skipped';
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf8');
  if (options.mode) {
    try {
      fs.chmodSync(filePath, options.mode);
    } catch (err) {
      // ignore chmod errors
    }
  }
  return 'success';
}

function writeNativeConfigAbsolute(spec, entry, overwrite) {
  if (!spec?.path || !entry || entry.content === undefined) {
    if (spec?.format === 'directory' && entry?.files !== undefined) {
      return writeNativeDirectoryAbsolute(spec.path, entry.files, overwrite);
    }
    return 'failed';
  }

  const format = entry.format || spec.format || 'text';
  if (format === 'json' && entry.content && typeof entry.content === 'object') {
    return writeJsonFileAbsolute(spec.path, entry.content, overwrite, { mode: spec.mode });
  }
  if (format === 'yaml' && entry.content && typeof entry.content === 'object') {
    return writeTextFileAbsolute(
      spec.path,
      yaml.dump(entry.content, { lineWidth: 120, noRefs: true, sortKeys: false }),
      overwrite,
      { mode: spec.mode }
    );
  }

  return writeTextFileAbsolute(spec.path, String(entry.content), overwrite, { mode: spec.mode });
}

function writeNativeDirectoryAbsolute(dirPath, files = [], overwrite) {
  if (!dirPath || !Array.isArray(files)) {
    return 'failed';
  }
  if (files.length === 0) {
    return 'skipped';
  }
  if (fs.existsSync(dirPath) && !overwrite) {
    return 'skipped';
  }
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
  ensureDir(dirPath);

  let failed = false;
  for (const file of files) {
    const filePath = resolveSafePath(dirPath, file.path);
    if (!filePath) {
      failed = true;
      break;
    }
    try {
      ensureDir(path.dirname(filePath));
      if (file.encoding === NATIVE_DIR_FILE_ENCODING || file.encoding === SKILL_FILE_ENCODING) {
        fs.writeFileSync(filePath, Buffer.from(file.content || '', file.encoding));
      } else {
        fs.writeFileSync(filePath, file.content || '', file.encoding || 'utf8');
      }
    } catch (err) {
      failed = true;
      break;
    }
  }

  return failed ? 'failed' : 'success';
}

function getConfigFilePath() {
  try {
    const { getConfigFilePath: resolveConfigPath } = require('../../config/loader');
    return typeof resolveConfigPath === 'function' ? resolveConfigPath() : null;
  } catch (err) {
    return null;
  }
}

function buildExportReadme(exportData) {
  const exportedAt = exportData.exportedAt ? new Date(exportData.exportedAt).toLocaleString('zh-CN') : '';
  return `# Coding Tool 配置导出包

导出时间: ${exportedAt}
版本: ${exportData.version || CONFIG_VERSION}

## [PKG] 包含内容
- 配置模板、频道配置、工作区、收藏
- Agents / Skills / Commands
- 插件 (Plugins)
- MCP 服务器配置
- OAuth 凭证管理池
- 各平台原生配置（由平台 Manifest 的 nativeConfigSnapshot 声明决定）
- UI 配置（主题、面板显示、排序等）
- Prompts 预设
- 安全配置
- 高级配置（端口、日志、性能等）
- 通知 Hook / 插件脚本（如 notify-hook.js）

> 注意：配置包可能包含 API Key、Webhook 等敏感信息，请妥善保管。
`;
}

function resolveSafePath(baseDir, relativePath) {
  if (!relativePath || typeof relativePath !== 'string') return null;
  const normalized = path.normalize(relativePath);
  if (path.isAbsolute(normalized)) return null;
  const resolved = path.resolve(baseDir, normalized);
  const relative = path.relative(baseDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return resolved;
}

function buildAgentContent(agent) {
  const lines = ['---'];
  if (agent.name) lines.push(`name: ${agent.name}`);
  if (agent.description) lines.push(`description: "${agent.description}"`);
  if (agent.tools) lines.push(`tools: ${agent.tools}`);
  if (agent.model) lines.push(`model: ${agent.model}`);
  if (agent.permissionMode) lines.push(`permissionMode: ${agent.permissionMode}`);
  if (agent.skills) lines.push(`skills: ${agent.skills}`);
  lines.push('---');
  const body = agent.systemPrompt || '';
  return `${lines.join('\n')}\n\n${body}`;
}

function buildCommandContent(command) {
  const frontmatter = {};
  if (command.description) frontmatter.description = command.description;
  if (command.allowedTools) frontmatter['allowed-tools'] = command.allowedTools;
  if (command.argumentHint) frontmatter['argument-hint'] = command.argumentHint;

  const lines = [];
  if (Object.keys(frontmatter).length > 0) {
    lines.push('---');
    if (frontmatter.description) {
      lines.push(`description: "${frontmatter.description}"`);
    }
    if (frontmatter['allowed-tools']) {
      lines.push(`allowed-tools: ${frontmatter['allowed-tools']}`);
    }
    if (frontmatter['argument-hint']) {
      lines.push(`argument-hint: ${frontmatter['argument-hint']}`);
    }
    lines.push('---');
    lines.push('');
  }

  const body = command.body || '';
  return `${lines.join('\n')}${body}`;
}

function buildAgentExportItem(agent, platform) {
  return {
    platform,
    fileName: agent.fileName,
    name: agent.name,
    description: agent.description,
    tools: agent.tools,
    model: agent.model,
    permissionMode: agent.permissionMode,
    skills: agent.skills,
    path: agent.path,
    systemPrompt: agent.systemPrompt,
    fullContent: agent.fullContent
  };
}

function buildCommandExportItem(command, platform) {
  return {
    platform,
    name: command.name,
    namespace: command.namespace,
    description: command.description,
    allowedTools: command.allowedTools,
    argumentHint: command.argumentHint,
    path: command.path,
    body: command.body,
    fullContent: command.fullContent
  };
}

function exportAgentsSnapshotByPlatform(registry = getExportRegistry()) {
  return getAgentPlatforms(registry).reduce((result, platform) => {
    let agentsService;
    try {
      agentsService = new AgentsService(platform, { registry });
      const { agents: rawAgents = [] } = agentsService.listAgents();
      result[platform] = rawAgents.map(agent => {
        const detail = typeof agentsService.getAgent === 'function' ? (agentsService.getAgent(agent.fileName, agent.scope || 'user') || agent) : agent;
        return buildAgentExportItem({ ...agent, ...detail }, platform);
      });
    } catch (err) {
      console.warn(`[ConfigExport] Failed to export agents for ${platform}:`, err.message);
      result[platform] = [];
    } finally {
      agentsService?.dispose?.();
    }
    return result;
  }, {});
}

function exportCommandsSnapshotByPlatform(registry = getExportRegistry()) {
  return getCommandPlatforms(registry).reduce((result, platform) => {
    let commandsService;
    try {
      commandsService = new CommandsService(platform, { registry });
      const { commands: rawCommands = [] } = commandsService.listCommands();
      result[platform] = rawCommands.map(command => {
        const detail = typeof commandsService.getCommand === 'function' ? (commandsService.getCommand(command.name, command.scope || 'user', null, command.namespace) || command) : command;
        return buildCommandExportItem({ ...command, ...detail }, platform);
      });
    } catch (err) {
      console.warn(`[ConfigExport] Failed to export commands for ${platform}:`, err.message);
      result[platform] = [];
    } finally {
      commandsService?.dispose?.();
    }
    return result;
  }, {});
}

function normalizePlatformItems(legacyItems = [], byPlatform = {}, supportedPlatforms = [], defaultPlatform = 'claude') {
  const result = Object.fromEntries(supportedPlatforms.map(platform => [platform, []]));
  const structuredPlatforms = new Set();

  for (const platform of supportedPlatforms) {
    if (Array.isArray(byPlatform?.[platform])) {
      result[platform] = byPlatform[platform].map(item => ({
        ...item,
        platform: supportedPlatforms.includes(item?.platform) ? item.platform : platform
      }));
      structuredPlatforms.add(platform);
    }
  }

  if (!Array.isArray(legacyItems)) {
    return result;
  }

  for (const item of legacyItems) {
    const platform = supportedPlatforms.includes(item?.platform) ? item.platform : defaultPlatform;
    if (structuredPlatforms.has(platform)) {
      continue;
    }
    result[platform].push({ ...item, platform });
  }

  return result;
}

function resolveAgentRelativePath(agent, platform) {
  const pathCandidates = [agent?.path, agent?.fileName]
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim());

  for (const candidate of pathCandidates) {
    if (path.extname(candidate)) {
      return candidate;
    }
  }

  const baseName = agent?.fileName || agent?.name;
  if (!baseName) {
    return null;
  }

  return platform === 'codex' ? `${baseName}.toml` : `${baseName}.md`;
}

function resolveCommandRelativePath(command, platform = 'claude') {
  if (typeof command?.path === 'string' && command.path.trim()) {
    return command.path.trim();
  }
  const extension = platform === 'gemini' ? '.toml' : '.md';
  if (command?.namespace) {
    return path.join(command.namespace, `${command.name}${extension}`);
  }
  return command?.name ? `${command.name}${extension}` : null;
}

function pickPrimaryChannel(channels = []) {
  if (!Array.isArray(channels) || channels.length === 0) {
    return null;
  }
  return channels.find(channel => channel.enabled !== false) || channels[0] || null;
}

function findMatchingPersistedChannel(existingChannels = [], importedChannel = {}, extraMatchers = []) {
  if (!Array.isArray(existingChannels) || existingChannels.length === 0 || !importedChannel) {
    return null;
  }

  if (importedChannel.id) {
    const exactMatch = existingChannels.find(channel => channel.id === importedChannel.id);
    if (exactMatch) {
      return exactMatch;
    }
  }

  for (const matcher of extraMatchers) {
    const matchedChannel = existingChannels.find(channel => matcher(channel, importedChannel));
    if (matchedChannel) {
      return matchedChannel;
    }
  }

  return null;
}

function sanitizeOpenCodeProviderId(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'channel';
}

function buildOpenCodeNativeConfig(channels = []) {
  const config = { provider: {} };
  const usedProviderIds = new Set();
  let defaultModelRef = '';

  channels.forEach((channel) => {
    const baseProviderId = sanitizeOpenCodeProviderId(channel.providerKey || channel.name);
    let providerId = baseProviderId;
    let suffix = 2;
    while (usedProviderIds.has(providerId)) {
      providerId = `${baseProviderId}-${suffix}`;
      suffix += 1;
    }
    usedProviderIds.add(providerId);

    const provider = {
      npm: '@ai-sdk/openai-compatible',
      name: channel.name || providerId,
      options: {
        baseURL: channel.baseUrl || '',
        apiKey: channel.apiKey || ''
      }
    };

    const models = {};
    const allowedModels = Array.isArray(channel.allowedModels) ? channel.allowedModels : [];
    const allModels = allowedModels.length > 0
      ? allowedModels
      : [channel.model].filter(Boolean);

    allModels.forEach((modelId) => {
      const normalizedModel = String(modelId || '').trim();
      if (!normalizedModel) return;
      models[normalizedModel] = { name: normalizedModel };
      if (!defaultModelRef && (channel.enabled !== false || !pickPrimaryChannel(channels))) {
        defaultModelRef = `${providerId}/${normalizedModel}`;
      }
    });

    if (Object.keys(models).length > 0) {
      provider.models = models;
    }

    config.provider[providerId] = provider;
  });

  const preferredChannel = pickPrimaryChannel(channels);
  if (!defaultModelRef && preferredChannel?.model) {
    const providerId = sanitizeOpenCodeProviderId(preferredChannel.providerKey || preferredChannel.name);
    defaultModelRef = `${providerId}/${preferredChannel.model}`;
  }

  if (defaultModelRef) {
    config.model = defaultModelRef;
  }

  return config;
}

function syncImportedChannelsToNativeConfigs(importChannelsByType, nativeConfigs, overwrite) {
  const catalog = getPlatformCatalog();
  for (const platform of catalog.keys({ capability: 'channels' })) {
    const channels = importChannelsByType?.[platform] || [];
    if (channels.length === 0 || (nativeConfigs?.[platform] && Object.keys(nativeConfigs[platform]).length > 0)) {
      continue;
    }

    try {
      const nativeDriver = catalog.driver(platform, 'nativeConfig');
      if (typeof nativeDriver?.syncChannels === 'function') {
        nativeDriver.syncChannels(channels, { overwrite });
        continue;
      }

      const channelDriver = catalog.driver(platform, 'channels');
      if (typeof channelDriver?.writeMultiChannelConfig === 'function') {
        channelDriver.writeMultiChannelConfig(channels);
        continue;
      }

      if (typeof channelDriver?.applyChannelToSettings === 'function') {
        const primary = pickPrimaryChannel(channels);
        if (primary?.id) channelDriver.applyChannelToSettings(primary.id);
      }
    } catch (err) {
      console.warn(`[ConfigImport] ${platform} native sync fallback failed:`, err.message);
    }
  }
}

function collectSkillFiles(baseDir) {
  const files = [];
  const stack = [baseDir];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKILL_IGNORE_DIRS.has(entry.name)) {
          continue;
        }
        stack.push(path.join(currentDir, entry.name));
      } else if (entry.isFile()) {
        if (SKILL_IGNORE_FILES.has(entry.name)) {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relativePath = path.relative(baseDir, fullPath);
        try {
          const content = fs.readFileSync(fullPath);
          files.push({
            path: relativePath,
            encoding: SKILL_FILE_ENCODING,
            content: content.toString(SKILL_FILE_ENCODING)
          });
        } catch (err) {
          continue;
        }
      }
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function collectPluginFiles(pluginDir, basePath = '') {
  const files = [];
  const stack = [pluginDir];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (PLUGIN_IGNORE_DIRS.has(entry.name)) {
          continue;
        }
        stack.push(path.join(currentDir, entry.name));
      } else if (entry.isFile()) {
        if (PLUGIN_IGNORE_FILES.has(entry.name)) {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relativePath = path.relative(pluginDir, fullPath);

        // Skip sensitive files
        const isSensitive = PLUGIN_SENSITIVE_PATTERNS.some(pattern => pattern.test(entry.name));
        if (isSensitive) {
          continue;
        }

        try {
          const content = fs.readFileSync(fullPath);
          files.push({
            path: relativePath,
            encoding: SKILL_FILE_ENCODING,
            content: content.toString(SKILL_FILE_ENCODING)
          });
        } catch (err) {
          continue;
        }
      }
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

function getOpenCodePluginsDir() {
  if (fs.existsSync(OPENCODE_LEGACY_PLUGINS_DIR) && !fs.existsSync(OPENCODE_PLUGINS_DIR)) {
    return OPENCODE_LEGACY_PLUGINS_DIR;
  }
  return OPENCODE_PLUGINS_DIR;
}

function detectPluginManifest(pluginDir, candidates = []) {
  for (const candidate of candidates) {
    const manifestPath = path.join(pluginDir, candidate);
    const manifest = readJsonFileSafe(manifestPath);
    if (manifest) {
      return {
        manifest,
        manifestPath: candidate
      };
    }
  }
  return {
    manifest: {},
    manifestPath: ''
  };
}

function buildManagedPluginExportItem(plugin, platform, baseDir, options = {}) {
  const directory = plugin.directory || plugin.name;
  const installPath = plugin.installPath || (directory ? path.join(baseDir, directory) : '');
  if (!installPath || !fs.existsSync(installPath)) {
    return null;
  }

  const pluginDir = assertPathInside(baseDir, installPath);
  if (!pluginDir) {
    return null;
  }

  const { manifest, manifestPath } = detectPluginManifest(pluginDir, options.manifestCandidates || []);
  const files = collectPluginFiles(pluginDir);
  if (files.length === 0) {
    return null;
  }

  return {
    platform,
    type: options.type || 'managed',
    pluginType: plugin.pluginType || options.pluginType || 'local',
    pluginKind: plugin.pluginKind || options.pluginKind || 'plugin',
    name: manifest.name || plugin.name || path.basename(pluginDir),
    version: manifest.version || plugin.version || '1.0.0',
    description: manifest.description || plugin.description || '',
    author: manifest.author || plugin.author || '',
    directory: path.relative(baseDir, pluginDir),
    marketplace: plugin.marketplace || '',
    enabled: plugin.enabled !== false,
    installed: plugin.installed !== false,
    source: plugin.source || '',
    installSource: plugin.installSource || '',
    repoId: plugin.repoId || '',
    repoProvider: plugin.repoProvider || '',
    repoOwner: plugin.repoOwner || '',
    repoName: plugin.repoName || '',
    repoBranch: plugin.repoBranch || '',
    repoDirectory: plugin.repoDirectory || '',
    repoHost: plugin.repoHost || '',
    repoProjectPath: plugin.repoProjectPath || '',
    repoLocalPath: plugin.repoLocalPath || '',
    repoUrl: plugin.repoUrl || '',
    manifest,
    manifestPath,
    files
  };
}

function assertPathInside(baseDir, targetPath) {
  if (!baseDir || !targetPath) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return resolvedTarget;
}

function readJsonConfigSnapshot(filePath) {
  const content = readJsonFileSafe(filePath);
  return content ? { path: filePath, content } : null;
}

function exportPluginControlSnapshot(platform, service) {
  const snapshot = {};
  const reposPath = service?.getReposConfigPath?.() || getConfiguredStatePath('pluginRepos', platform, service?.registry);
  const marketCachePath = service?.marketCachePath || getConfiguredStatePath('pluginMarketCache', platform, service?.registry);
  const repos = readJsonConfigSnapshot(reposPath);
  const marketCache = readJsonConfigSnapshot(marketCachePath);

  if (repos) {
    snapshot.repos = repos;
  }
  if (marketCache) {
    snapshot.marketCache = marketCache;
  }

  try {
    const serviceRepos = service.getRepos?.() || [];
    if (serviceRepos.length > 0) {
      snapshot.resolvedRepos = serviceRepos;
    }
  } catch (err) {
    // repo metadata is supplemental; file snapshots remain the source of truth
  }

  return snapshot;
}

function exportClaudePluginsByPlatform(service) {
  const pluginsDir = service.claudePluginsDir || CLAUDE_PLUGINS_DIR;
  const installedRegistryPath = service.claudeInstalledFile || NATIVE_PLUGINS_REGISTRY;
  const marketplacesRegistryPath = service.claudeMarketplacesFile || CLAUDE_MARKETPLACES_REGISTRY;
  const installedPlugins = service.listPlugins().plugins || [];
  const plugins = [];

  for (const plugin of installedPlugins) {
    if (plugin.installPath && fs.existsSync(plugin.installPath)) {
      const pluginDir = assertPathInside(pluginsDir, plugin.installPath)
        || assertPathInside(LEGACY_PLUGINS_DIR, plugin.installPath);
      if (pluginDir) {
        const { manifest, manifestPath } = detectPluginManifest(pluginDir, [
          '.claude-plugin/plugin.json',
          'plugin.json',
          'package.json'
        ]);
        const files = collectPluginFiles(pluginDir);
        if (files.length > 0) {
          plugins.push({
            platform: 'claude',
            type: 'native',
            pluginType: plugin.pluginType || 'native',
            pluginKind: plugin.pluginKind || 'plugin',
            name: manifest.name || plugin.name || path.basename(pluginDir),
            marketplace: plugin.marketplace || '',
            version: manifest.version || plugin.version || '1.0.0',
            description: manifest.description || plugin.description || '',
            author: manifest.author || plugin.author || '',
            directory: path.relative(pluginsDir, pluginDir),
            enabled: plugin.enabled !== false,
            installedAt: plugin.installedAt,
            scope: plugin.scope,
            source: plugin.source || '',
            repoId: plugin.repoId || '',
            repoProvider: plugin.repoProvider || '',
            repoOwner: plugin.repoOwner || '',
            repoName: plugin.repoName || '',
            repoBranch: plugin.repoBranch || '',
            repoDirectory: plugin.repoDirectory || '',
            repoHost: plugin.repoHost || '',
            repoProjectPath: plugin.repoProjectPath || '',
            repoLocalPath: plugin.repoLocalPath || '',
            repoUrl: plugin.repoUrl || '',
            manifest,
            manifestPath,
            files
          });
        }
      }
    }
  }

  const legacyPluginNames = new Set(plugins.map(plugin => plugin.name));
  for (const plugin of exportLegacyPlugins()) {
    if (!legacyPluginNames.has(plugin.name)) {
      plugins.push({ ...plugin, platform: 'claude' });
    }
  }

  const control = exportPluginControlSnapshot('claude', service);
  const installedRegistry = readJsonConfigSnapshot(installedRegistryPath);
  const knownMarketplaces = readJsonConfigSnapshot(marketplacesRegistryPath);
  const legacyRegistry = readJsonConfigSnapshot(LEGACY_PLUGINS_REGISTRY);
  if (installedRegistry) control.installedRegistry = installedRegistry;
  if (knownMarketplaces) control.knownMarketplaces = knownMarketplaces;
  if (legacyRegistry) control.legacyRegistry = legacyRegistry;

  return { plugins, control };
}

function exportCodexPluginsByPlatform(service) {
  const plugins = (service.listPlugins().plugins || [])
    .map(plugin => buildManagedPluginExportItem(plugin, 'codex', service.codexPluginsCacheDir || CODEX_PLUGINS_CACHE_DIR, {
      type: 'codex-cache',
      pluginType: 'cache',
      manifestCandidates: ['.codex-plugin/plugin.json', 'plugin.json', 'package.json']
    }))
    .filter(Boolean);
  const control = exportPluginControlSnapshot('codex', service);
  const codexConfig = readNativeConfigSnapshot({ path: service.pathContext?.customized
    ? service.pathContext.native?.config
    : NATIVE_PATHS.codex.config, format: 'text' });
  if (codexConfig) {
    control.nativeConfig = codexConfig;
  }
  return { plugins, control };
}

function exportOpenCodePluginsByPlatform(service) {
  const pluginsDir = service._getOpenCodePluginsDir?.() || getOpenCodePluginsDir();
  const plugins = (service.listPlugins().plugins || [])
    .map((plugin) => {
      if (plugin.pluginType === 'npm' || plugin.source === 'opencode-config') {
        return {
          platform: 'opencode',
          type: 'opencode-package',
          pluginType: 'npm',
          pluginKind: plugin.pluginKind || 'plugin',
          name: plugin.name,
          directory: plugin.directory || plugin.name,
          installSource: plugin.installSource || plugin.source || plugin.name,
          resourceTypes: normalizeOmpResourceTypes(plugin.resourceTypes || plugin.resources),
          version: plugin.version || 'latest',
          description: plugin.description || '',
          enabled: plugin.enabled !== false,
          installed: plugin.installed !== false,
          source: plugin.source || 'opencode-config'
        };
      }
      return buildManagedPluginExportItem(plugin, 'opencode', pluginsDir, {
        type: 'opencode-local',
        pluginType: plugin.pluginType || 'local',
        manifestCandidates: ['package.json', 'plugin.json']
      });
    })
    .filter(Boolean);
  const control = exportPluginControlSnapshot('opencode', service);
  return { plugins, control };
}

function exportOmpPluginsByPlatform(service) {
  const extensionsDir = service.pathContext?.customized
    ? (service.pathContext.native?.extensions || path.join(service.pathContext.native?.dir || '', 'extensions'))
    : OMP_EXTENSIONS_DIR;
  const plugins = (service.listPlugins().plugins || [])
    .map((plugin) => {
      if (plugin.pluginType === 'package' || plugin.source === 'omp-settings') {
        return {
          platform: 'omp',
          type: 'omp-package',
          pluginType: 'package',
          pluginKind: plugin.pluginKind || 'package',
          name: plugin.name,
          directory: plugin.directory || plugin.name,
          version: plugin.version || 'latest',
          description: plugin.description || '',
          enabled: plugin.enabled !== false,
          installed: plugin.installed !== false,
          source: plugin.source || 'omp-settings'
        };
      }
      return buildManagedPluginExportItem(plugin, 'omp', extensionsDir, {
        type: 'omp-extension',
        pluginType: plugin.pluginType || 'extension',
        pluginKind: plugin.pluginKind || 'extension',
        manifestCandidates: ['omp.json', 'extension.json', 'plugin.json', 'package.json']
      });
    })
    .filter(Boolean);
  const control = exportPluginControlSnapshot('omp', service);
  return { plugins, control };
}

function exportPluginsSnapshotByPlatform(registry = getExportRegistry()) {
  return getPluginPlatforms(registry).reduce((result, platform) => {
    try {
      const service = new PluginsService(platform, { registry });
      if (platform === 'claude') {
        result[platform] = exportClaudePluginsByPlatform(service);
      } else if (platform === 'codex') {
        result[platform] = exportCodexPluginsByPlatform(service);
      } else if (platform === 'opencode') {
        result[platform] = exportOpenCodePluginsByPlatform(service);
      } else if (platform === 'omp') {
        result[platform] = exportOmpPluginsByPlatform(service);
      } else {
        result[platform] = {
          plugins: service.listPlugins().plugins || [],
          control: exportPluginControlSnapshot(platform, service)
        };
      }
    } catch (err) {
      console.warn(`[ConfigExport] Failed to export plugins for ${platform}:`, err.message);
      result[platform] = { plugins: [], control: {} };
    }
    return result;
  }, {});
}

function normalizeSkillBackupDirectory(value) {
  if (typeof value !== 'string') return '';
  const normalized = path.normalize(value.trim());
  if (!normalized || normalized === '.' || path.isAbsolute(normalized)) return '';
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) return '';
  return normalized;
}

function isPathInsideRoot(root, candidate) {
  if (!root || !candidate) return false;
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isRealSkillDirectory(root) {
  if (typeof root !== 'string' || !root) return false;
  try {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const skillFile = path.join(root, 'SKILL.md');
    const skillStat = fs.lstatSync(skillFile);
    return skillStat.isFile() && !skillStat.isSymbolicLink();
  } catch (err) {
    return false;
  }
}

function collectSkillFilesNoFollow(root) {
  const files = [];
  const stack = [root];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      continue;
    }

    for (const entry of entries) {
      // Never traverse or dereference a symlink: a foreign link is not part
      // of the managed Skill's content.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKILL_IGNORE_DIRS.has(entry.name)) continue;
        stack.push(path.join(currentDir, entry.name));
      } else if (entry.isFile()) {
        if (SKILL_IGNORE_FILES.has(entry.name)) continue;
        const fullPath = path.join(currentDir, entry.name);
        try {
          const stat = fs.lstatSync(fullPath);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const file = {
            path: path.relative(root, fullPath),
            encoding: SKILL_FILE_ENCODING,
            content: fs.readFileSync(fullPath).toString(SKILL_FILE_ENCODING)
          };
          const mode = stat.mode & 0o777;
          if ((mode & 0o111) !== 0) file.mode = mode;
          files.push(file);
        } catch (err) {
          continue;
        }
      }
    }
  }

  files.sort((left, right) => left.path.localeCompare(right.path));
  return files;
}

function skillBackupFileBuffer(file) {
  if (!file || typeof file.path !== 'string') return null;
  if (Buffer.isBuffer(file.content)) return file.content;
  if (file.content === undefined || file.content === null) return Buffer.alloc(0);
  if (file.encoding === SKILL_FILE_ENCODING) {
    return Buffer.from(String(file.content), SKILL_FILE_ENCODING);
  }
  return Buffer.from(String(file.content), file.encoding || 'utf8');
}

function hashSkillBackupFiles(files) {
  const hash = crypto.createHash('sha256');
  const normalized = (Array.isArray(files) ? files : [])
    .map(file => {
      const relativePath = normalizeSkillBackupDirectory(file?.path);
      const content = skillBackupFileBuffer(file);
      return relativePath && content ? { path: relativePath, content } : null;
    })
    .filter(Boolean)
    .sort((left, right) => left.path.localeCompare(right.path));

  for (const file of normalized) {
    hash.update(file.path);
    hash.update('\0');
    hash.update(file.content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function getSkillLibraryBackupHelpers() {
  // Lazy require keeps the export service usable without the unified library.
  // eslint-disable-next-line global-require
  return require('./skill-library-service');
}

function isDistributionControlEntry(entry) {
  if (!entry) return false;
  const { DISTRIBUTION_MARKER, DISTRIBUTION_SOURCE_MARKER } = getSkillLibraryBackupHelpers();
  return Boolean(
    entry.projection?.[DISTRIBUTION_MARKER]
    || entry.source?.[DISTRIBUTION_SOURCE_MARKER]
  );
}

function collectSkillBackupContext(registry = getExportRegistry()) {
  const platforms = getSkillPlatforms(registry);
  const services = {};
  const entriesByPlatform = {};

  for (const platform of platforms) {
    try {
      const service = new SkillService(platform, registry ? { registry } : {});
      const controlService = service.controlService;
      if (!controlService || typeof controlService.getEffectiveSnapshot !== 'function') continue;
      const snapshot = controlService.getEffectiveSnapshot({ platform, scope: 'user' });
      const entries = Array.isArray(snapshot?.skills?.active) ? snapshot.skills.active : [];
      services[platform] = service;
      entriesByPlatform[platform] = entries;
    } catch (err) {
      console.warn(`[ConfigExport] Failed to read Skill controls for ${platform}:`, err.message);
    }
  }

  return { registry, platforms, services, entriesByPlatform };
}

function expectedManagedSkillTarget(entry, context) {
  const service = context?.services?.[entry?.platform];
  const installDir = service?.installDir;
  const directory = normalizeSkillBackupDirectory(entry?.targetDirectory || entry?.directory);
  if (!installDir || !directory) return null;
  return resolveSafePath(installDir, directory);
}

function ownedManagedSkillLink(entry, target) {
  if (!entry || !target) return null;
  if (entry.projection?.mode !== 'native-symlink') return null;
  const receipt = entry.projection?.managedLink;
  if (!receipt || typeof receipt.target !== 'string' || typeof receipt.artifactRoot !== 'string') {
    return null;
  }
  if (path.resolve(receipt.target) !== path.resolve(target)) return null;
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (err) {
    return null;
  }
  if (!stat.isSymbolicLink()) return null;
  try {
    const linked = fs.readlinkSync(target);
    // Only a direct match counts; never trust an indirect chain or a foreign link.
    if (path.resolve(path.dirname(target), linked) !== path.resolve(receipt.artifactRoot)) {
      return null;
    }
  } catch (err) {
    return null;
  }
  return {
    target,
    artifactRoot: path.resolve(receipt.artifactRoot)
  };
}

function readOwnedManagedSkillLink(entry, context) {
  const target = expectedManagedSkillTarget(entry, context);
  if (!target) return null;
  const link = ownedManagedSkillLink(entry, target);
  if (!link || !isRealSkillDirectory(link.artifactRoot)) return null;
  return link;
}

function collectManagedSkillBackupLinks(entry, context) {
  if (!entry || !entry.controlKey) {
    return { links: [], artifactVersions: [] };
  }
  const sourceArtifactRoot = entry.artifact?.root;
  const directory = normalizeSkillBackupDirectory(entry.targetDirectory || entry.directory);
  const links = [];
  const versions = new Map();
  const seen = new Set();

  const addLink = (candidate, { source }) => {
    if (!candidate || candidate.enabled !== true) return;
    const targetDirectory = normalizeSkillBackupDirectory(candidate.targetDirectory || candidate.directory);
    if (!targetDirectory) return;
    const key = `${candidate.platform}\0${targetDirectory}`;
    if (seen.has(key)) return;
    const owned = readOwnedManagedSkillLink(candidate, context);
    if (!owned) return;

    let artifactKey = 'current';
    if (!sourceArtifactRoot || owned.artifactRoot !== path.resolve(sourceArtifactRoot)) {
      // A stale target can still be a physically owned link to an earlier
      // approved version. Persist that version once and pin the link to it.
      const versionFiles = collectSkillFilesNoFollow(owned.artifactRoot);
      if (versionFiles.length === 0) return;
      const contentHash = hashSkillBackupFiles(versionFiles);
      artifactKey = `version:${contentHash}`;
      if (!versions.has(artifactKey)) {
        versions.set(artifactKey, {
          key: artifactKey,
          sourceKey: candidate.sourceKey || entry.sourceKey || null,
          format: candidate.artifact?.format || entry.artifact?.format || null,
          contentHash,
          files: versionFiles
        });
      }
    }

    links.push({
      platform: candidate.platform,
      directory: targetDirectory,
      trust: SKILL_BACKUP_TRUST_STATES.has(candidate.trust) ? candidate.trust : 'pending',
      enabled: true,
      source: Boolean(source),
      artifactKey
    });
    seen.add(key);
  };

  addLink(entry, { source: true });

  const { DISTRIBUTION_MARKER, DISTRIBUTION_SOURCE_MARKER } = getSkillLibraryBackupHelpers();
  for (const platform of context?.platforms || getSkillPlatforms()) {
    for (const targetEntry of context?.entriesByPlatform?.[platform] || []) {
      const sourceControlKey = targetEntry?.projection?.[DISTRIBUTION_MARKER]
        || targetEntry?.source?.[DISTRIBUTION_SOURCE_MARKER];
      if (sourceControlKey !== entry.controlKey) continue;
      addLink(targetEntry, { source: false });
    }
  }

  return {
    links,
    artifactVersions: [...versions.values()].sort((left, right) => left.key.localeCompare(right.key))
  };
}

function buildManagedSkillBackupItem(entry, platform, context) {
  if (!entry || entry.kind !== 'skill') return null;
  if ((entry.scope || 'user') !== 'user') return null;
  if (entry.managed === false) return null;
  if (entry.artifact?.state && entry.artifact.state !== 'ready') return null;

  const directory = normalizeSkillBackupDirectory(entry.targetDirectory || entry.directory);
  const artifactRoot = entry.artifact?.root;
  if (!directory || !isRealSkillDirectory(artifactRoot)) return null;

  const files = collectSkillFilesNoFollow(artifactRoot);
  if (files.length === 0) return null;

  const { links, artifactVersions } = collectManagedSkillBackupLinks(entry, context);
  const sourceKey = String(entry.sourceKey || `config-export:${platform}:${directory}`);
  const expectedTarget = expectedManagedSkillTarget(entry, context);
  const hasOwnLink = links.some(link => link.source === true);
  const sourceHash = hashSkillBackupFiles(files);
  const targetFiles = expectedTarget && isRealSkillDirectory(expectedTarget)
    ? collectSkillFilesNoFollow(expectedTarget)
    : [];
  const targetMatchesSource = Boolean(
    targetFiles.length > 0
    && hashSkillBackupFiles(targetFiles) === sourceHash
  );
  const targetIsSamePath = Boolean(
    expectedTarget
    && artifactRoot
    && path.resolve(expectedTarget) === path.resolve(artifactRoot)
  );
  // Only an actual copy of this managed Skill may be restored as a real
  // directory. An unrelated directory that merely occupies the target name is
  // a conflict, not the source of this Skill.
  const nativeDirectory = Boolean(
    !hasOwnLink
    && expectedTarget
    && (targetIsSamePath || targetMatchesSource)
  );

  return {
    platform,
    directory,
    name: entry.name || directory,
    description: entry.description || '',
    scope: 'user',
    managed: true,
    backupVersion: SKILL_BACKUP_VERSION,
    trust: SKILL_BACKUP_TRUST_STATES.has(entry.trust) ? entry.trust : 'pending',
    enabled: entry.enabled === true,
    nativeDirectory,
    source: {
      kind: entry.source?.kind || null,
      repoId: entry.source?.repoId || null,
      fullDirectory: entry.source?.fullDirectory || directory
    },
    artifact: {
      sourceKey,
      format: entry.artifact?.format || null,
      contentHash: sourceHash,
      state: 'ready'
    },
    files,
    ...(links.length > 0 ? { links } : {}),
    ...(artifactVersions.length > 0 ? { artifactVersions } : {})
  };
}

function exportSkillsSnapshot(platform = 'claude', context = null) {
  const skillService = context?.services?.[platform]
    || new SkillService(platform, context?.registry ? { registry: context.registry } : {});
  const baseDir = skillService.installDir;
  const result = [];
  const seenDirectories = new Set();

  // Managed records are the source of truth for artifact-backed and
  // symlink-distributed Skills. Read them first so a linked Skill survives the
  // backup even though native directory scans skip symlinks.
  for (const entry of context?.entriesByPlatform?.[platform] || []) {
    if (isDistributionControlEntry(entry)) continue;
    const item = buildManagedSkillBackupItem(entry, platform, context);
    if (!item || seenDirectories.has(item.directory)) continue;
    result.push(item);
    seenDirectories.add(item.directory);
  }

  // Keep exporting unmanaged native directories that are not represented by a
  // control record (legacy installs, manually installed Skills).
  const installedSkills = skillService.getInstalledSkills();
  for (const skill of installedSkills) {
    const directory = normalizeSkillBackupDirectory(skill.directory);
    if (!directory || seenDirectories.has(directory)) continue;
    const skillDir = resolveSafePath(baseDir, directory);
    if (!skillDir || !isRealSkillDirectory(skillDir)) continue;
    result.push({
      platform,
      directory,
      name: skill.name || directory,
      description: skill.description || '',
      files: collectSkillFiles(skillDir)
    });
    seenDirectories.add(directory);
  }

  return result;
}

function exportSkillsSnapshotByPlatform(registry = getExportRegistry()) {
  let context = null;
  try {
    context = collectSkillBackupContext(registry);
  } catch (err) {
    console.warn('[ConfigExport] Failed to read managed Skill controls:', err.message);
  }

  return getSkillPlatforms(registry).reduce((result, platform) => {
    try {
      result[platform] = exportSkillsSnapshot(platform, context);
    } catch (err) {
      console.warn(`[ConfigExport] Failed to export skills for ${platform}:`, err.message);
      result[platform] = [];
    }
    return result;
  }, {});
}

function exportNativeConfigs(registry = getExportRegistry()) {
  const result = {};
  const platforms = registry && typeof registry.list === 'function'
    ? registry.list({ enabledOnly: true })
      .filter(platform => platform?.key && platform.capabilities?.nativeConfig !== 'unsupported')
      .map(platform => platform.key)
    : getPlatformCatalog().keys({ capability: 'nativeConfig' });
  for (const platform of platforms) {
    const driver = getPlatformCatalog().driver(platform, 'nativeConfig');
    if (!driver || typeof driver.exportSnapshot !== 'function') continue;
    const snapshot = driver.exportSnapshot();
    if (snapshot && Object.keys(snapshot).length > 0) result[platform] = snapshot;
  }
  return result;
}

function exportLegacyPlugins() {
  const plugins = [];

  // Check if legacy plugins directory exists
  if (!fs.existsSync(LEGACY_PLUGINS_DIR)) {
    return plugins;
  }

  // Read registry.json if it exists
  const registry = readJsonFileSafe(LEGACY_PLUGINS_REGISTRY) || {};

  try {
    const pluginDirs = fs.readdirSync(LEGACY_PLUGINS_DIR, { withFileTypes: true });

    for (const entry of pluginDirs) {
      if (!entry.isDirectory()) {
        continue;
      }

      const pluginName = entry.name;
      const pluginDir = path.join(LEGACY_PLUGINS_DIR, pluginName);
      const manifestPath = path.join(pluginDir, 'plugin.json');

      // Read plugin.json manifest
      const manifest = readJsonFileSafe(manifestPath);
      if (!manifest) {
        continue;
      }

      // Collect all files in the plugin directory
      const files = collectPluginFiles(pluginDir);

      plugins.push({
        type: 'legacy',
        name: manifest.name || pluginName,
        version: manifest.version || '1.0.0',
        description: manifest.description || '',
        author: manifest.author || '',
        directory: pluginName,
        manifest: manifest,
        files: files,
        registryEntry: registry[pluginName] || null
      });
    }
  } catch (err) {
    console.warn('[ConfigExport] Failed to export legacy plugins:', err.message);
  }

  return plugins;
}

function exportNativePlugins() {
  const plugins = [];

  // Read installed_plugins.json
  const installedPlugins = readJsonFileSafe(NATIVE_PLUGINS_REGISTRY);
  if (!installedPlugins || typeof installedPlugins !== 'object') {
    return plugins;
  }

  try {
    for (const [pluginId, pluginInfo] of Object.entries(installedPlugins)) {
      if (!pluginInfo || !pluginInfo.installPath) {
        continue;
      }

      const pluginDir = pluginInfo.installPath;
      if (!fs.existsSync(pluginDir)) {
        continue;
      }

      // Read package.json manifest
      const manifestPath = path.join(pluginDir, 'package.json');
      const manifest = readJsonFileSafe(manifestPath);
      if (!manifest) {
        continue;
      }

      // Collect all files in the plugin directory
      const files = collectPluginFiles(pluginDir);

      plugins.push({
        type: 'native',
        id: pluginId,
        name: manifest.name || pluginId,
        version: manifest.version || '1.0.0',
        description: manifest.description || '',
        author: manifest.author || '',
        installPath: pluginDir,
        manifest: manifest,
        files: files,
        registryEntry: pluginInfo
      });
    }
  } catch (err) {
    console.warn('[ConfigExport] Failed to export native plugins:', err.message);
  }

  return plugins;
}

function exportPluginsSnapshot() {
  const legacyPlugins = exportLegacyPlugins();
  const nativePlugins = exportNativePlugins();
  return [...legacyPlugins, ...nativePlugins];
}

function getPluginsByPlatformItems(plugins = [], pluginsByPlatform = {}, registry = getExportRegistry()) {
  const supportedPlatforms = getPluginPlatforms(registry);
  const result = Object.fromEntries(supportedPlatforms.map(platform => [platform, []]));
  const hasStructuredPlugins = pluginsByPlatform
    && typeof pluginsByPlatform === 'object'
    && Object.keys(pluginsByPlatform).length > 0;

  if (hasStructuredPlugins) {
    for (const platform of supportedPlatforms) {
      const platformSnapshot = pluginsByPlatform[platform];
      const platformPlugins = Array.isArray(platformSnapshot?.plugins)
        ? platformSnapshot.plugins
        : (Array.isArray(platformSnapshot) ? platformSnapshot : []);
      result[platform] = platformPlugins.map(plugin => ({
        ...plugin,
        platform
      }));
    }
  }

  if (!hasStructuredPlugins && Array.isArray(plugins)) {
    for (const plugin of plugins) {
      const platform = supportedPlatforms.includes(plugin?.platform)
        ? plugin.platform
        : (supportedPlatforms.includes('claude') ? 'claude' : null);
      if (!platform) continue;
      result[platform].push({ ...plugin, platform });
    }
  }

  return result;
}

function writePluginFiles(pluginDir, files = []) {
  let failed = false;

  for (const file of files) {
    const filePath = resolveSafePath(pluginDir, file.path);
    if (!filePath) {
      failed = true;
      break;
    }

    ensureDir(path.dirname(filePath));

    try {
      if (file.encoding === SKILL_FILE_ENCODING) {
        fs.writeFileSync(filePath, Buffer.from(file.content || '', SKILL_FILE_ENCODING));
      } else {
        fs.writeFileSync(filePath, file.content || '', file.encoding || 'utf8');
      }
    } catch (err) {
      console.error(`[ConfigImport] Failed to write plugin file ${file.path}:`, err);
      failed = true;
      break;
    }
  }

  return !failed && files.length > 0;
}

function pluginNameForPath(plugin = {}) {
  return plugin.name || plugin.id || plugin.directory || 'plugin';
}

function sanitizePackageName(value = '') {
  return String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .pop()
    ?.replace(/[^a-zA-Z0-9._@+-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'plugin';
}

function resolvePluginImportDir(baseDir, plugin = {}) {
  const directory = plugin.directory && !String(plugin.directory).includes('..')
    ? plugin.directory
    : sanitizePackageName(pluginNameForPath(plugin));
  return resolveSafePath(baseDir, directory);
}

function readTomlFileSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return content.trim() ? toml.parse(content) : {};
  } catch (err) {
    return {};
  }
}

function mergeTomlFile(filePath, updates = {}, overwrite = true) {
  if (!filePath || !updates || typeof updates !== 'object') {
    return 'failed';
  }
  if (fs.existsSync(filePath) && !overwrite) {
    return 'skipped';
  }
  const existing = readTomlFileSafe(filePath);
  const nextValue = {
    ...existing,
    ...updates,
    plugins: {
      ...((existing.plugins && typeof existing.plugins === 'object') ? existing.plugins : {}),
      ...((updates.plugins && typeof updates.plugins === 'object') ? updates.plugins : {})
    },
    marketplaces: {
      ...((existing.marketplaces && typeof existing.marketplaces === 'object') ? existing.marketplaces : {}),
      ...((updates.marketplaces && typeof updates.marketplaces === 'object') ? updates.marketplaces : {})
    }
  };
  if (Object.keys(nextValue.plugins).length === 0) delete nextValue.plugins;
  if (Object.keys(nextValue.marketplaces).length === 0) delete nextValue.marketplaces;

  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, tomlStringify(JSON.parse(JSON.stringify(nextValue))), 'utf8');
  return 'success';
}

function mergePluginRepoConfig(platform, snapshot = {}, overwrite = true, registry = getExportRegistry()) {
  const reposPath = getConfiguredStatePath('pluginRepos', platform, registry);
  const marketCachePath = getConfiguredStatePath('pluginMarketCache', platform, registry);
  let changed = 0;
  let skipped = 0;
  let failed = 0;

  const reposContent = snapshot.control?.repos?.content;
  if (reposPath && reposContent && typeof reposContent === 'object') {
    const status = writeJsonFileAbsolute(reposPath, reposContent, overwrite);
    if (status === 'success') changed++;
    else if (status === 'skipped') skipped++;
    else failed++;
  }

  const marketCacheContent = snapshot.control?.marketCache?.content;
  if (marketCachePath && marketCacheContent && typeof marketCacheContent === 'object') {
    const status = writeJsonFileAbsolute(marketCachePath, marketCacheContent, overwrite);
    if (status === 'success') changed++;
    else if (status === 'skipped') skipped++;
    else failed++;
  }

  return { changed, skipped, failed };
}

function mergeCodexPluginConfig(snapshot = {}, plugins = [], overwrite = true, configPath = NATIVE_PATHS.codex.config) {
  const nativeConfig = snapshot.control?.nativeConfig;
  if (nativeConfig?.content !== undefined) {
    return writeNativeConfigAbsolute({ path: configPath, format: 'text' }, nativeConfig, overwrite);
  }

  const pluginEntries = {};
  const marketplaces = {};
  for (const plugin of plugins) {
    if (!plugin?.name) continue;
    const pluginKey = plugin.marketplace ? `${plugin.name}@${plugin.marketplace}` : plugin.name;
    pluginEntries[pluginKey] = { enabled: plugin.enabled !== false };
    if (plugin.marketplace && plugin.repoUrl) {
      marketplaces[plugin.marketplace] = {
        source_type: plugin.repoLocalPath ? 'local' : 'git',
        source: plugin.repoUrl,
        last_updated: new Date().toISOString()
      };
    }
  }

  if (Object.keys(pluginEntries).length === 0 && Object.keys(marketplaces).length === 0) {
    return 'skipped';
  }

  return mergeTomlFile(configPath, {
    ...(Object.keys(pluginEntries).length > 0 ? { plugins: pluginEntries } : {}),
    ...(Object.keys(marketplaces).length > 0 ? { marketplaces } : {})
  }, overwrite);
}

function writeOpenCodePluginConfig(packages = [], overwrite = true, configDir = NATIVE_PATHS.opencode.config) {
  if (packages.length === 0) return 'skipped';
  const openCodePaths = getOpenCodeConfigPaths();
  const configPath = [
    openCodePaths.opencodec,
    openCodePaths.opencode,
    openCodePaths.config
  ].find(filePath => filePath && fs.existsSync(filePath))
    || openCodePaths.opencode
    || path.join(configDir, 'opencode.json');
  const existing = readJsonFileSafe(configPath) || {};
  if (fs.existsSync(configPath) && !overwrite) {
    return 'skipped';
  }
  const existingPlugins = Array.isArray(existing.plugin) ? existing.plugin : [];
  const mergedPlugins = Array.from(new Set([...existingPlugins, ...packages]));
  return writeJsonFileAbsolute(configPath, { ...existing, plugin: mergedPlugins }, true);
}

function writeOmpPluginSettings(plugins = [], snapshot = {}, overwrite = true, settingsPath = OMP_SETTINGS_PATH) {
  const nativeSettings = snapshot.control?.nativeSettings;
  if (nativeSettings?.content !== undefined) {
    return writeNativeConfigAbsolute({ path: settingsPath, format: 'yaml' }, {
      ...nativeSettings,
      format: 'yaml'
    }, overwrite);
  }

  const settings = readYamlFileSafe(settingsPath) || {};
  if (fs.existsSync(settingsPath) && !overwrite) {
    return 'skipped';
  }
  const existingPackages = Array.isArray(settings.packages) ? settings.packages : [];
  const existingDisabled = Array.isArray(settings.disabledPackages) ? settings.disabledPackages : [];
  const packagePlugins = plugins.filter(plugin => plugin.type === 'omp-package' || plugin.pluginType === 'package');
  const packageIdentity = (item) => {
    if (typeof item === 'string') return item;
    if (!item || typeof item !== 'object') return '';
    return item.name || item.installSource || item.source || '';
  };
  const buildPackageEntry = (plugin) => {
    const name = plugin.name || plugin.directory || plugin.installSource || '';
    if (!name) return null;
    const installSource = plugin.installSource || plugin.packageSource || '';
    const resourceTypes = normalizeOmpResourceTypes(plugin.resourceTypes || plugin.resources);
    if (!installSource || installSource === name) {
      if (resourceTypes.length === 0 && !plugin.version && !plugin.description) return name;
    }
    return {
      name,
      ...(installSource ? { source: installSource, installSource } : {}),
      ...(plugin.version ? { version: plugin.version } : {}),
      ...(plugin.description ? { description: plugin.description } : {}),
      ...(resourceTypes.length > 0 ? { resourceTypes } : {})
    };
  };
  const mergePackageEntries = (current, additions) => {
    const result = [];
    const seen = new Set();
    for (const item of [...current, ...additions]) {
      const identity = packageIdentity(item);
      if (!identity || seen.has(identity)) continue;
      seen.add(identity);
      result.push(item);
    }
    return result;
  };
  const packages = packagePlugins.map(buildPackageEntry).filter(Boolean);
  const disabledPackages = packagePlugins
    .filter(plugin => plugin.enabled === false)
    .map(buildPackageEntry)
    .filter(Boolean);

  if (packages.length === 0 && disabledPackages.length === 0) {
    return 'skipped';
  }

  return writeYamlFileAbsolute(settingsPath, {
    ...settings,
    packages: mergePackageEntries(existingPackages, packages),
    disabledPackages: mergePackageEntries(existingDisabled, disabledPackages)
  }, true);
}

function importPluginToDirectory(platform, plugin, baseDir, overwrite, options = {}) {
  const files = Array.isArray(plugin.files) ? plugin.files : [];
  if (files.length === 0) {
    return 'skipped';
  }

  const pluginDir = resolvePluginImportDir(baseDir, plugin);
  if (!pluginDir) {
    return 'failed';
  }

  if (fs.existsSync(pluginDir)) {
    if (!overwrite) {
      return 'skipped';
    }
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }

  ensureDir(pluginDir);
  const wroteFiles = writePluginFiles(pluginDir, files);
  if (!wroteFiles) {
    return 'failed';
  }

  const sourceMeta = {
    repoId: plugin.repoId || '',
    repoProvider: plugin.repoProvider || '',
    repoOwner: plugin.repoOwner || '',
    repoName: plugin.repoName || '',
    repoBranch: plugin.repoBranch || '',
    repoDirectory: plugin.repoDirectory || '',
    repoHost: plugin.repoHost || '',
    repoProjectPath: plugin.repoProjectPath || '',
    repoLocalPath: plugin.repoLocalPath || '',
    repoUrl: plugin.repoUrl || '',
    marketplace: plugin.marketplace || '',
    source: plugin.source || ''
  };
  if (Object.values(sourceMeta).some(Boolean)) {
    writeJsonFileAbsolute(path.join(pluginDir, '.cc-tool-plugin-source.json'), sourceMeta, true);
  }

  if (platform === 'claude') {
    updateClaudePluginRegistry(plugin, pluginDir, options);
  }

  return 'success';
}

function applyImportStatus(results, status) {
  if (status === 'success') {
    results.plugins.success++;
  } else if (status === 'skipped') {
    results.plugins.skipped++;
  } else {
    results.plugins.failed++;
  }
}

function importPluginsByPlatformSnapshot(snapshotByPlatform = {}, legacyPlugins = [], overwrite = true, results, registry = getExportRegistry()) {
  const pluginsByPlatform = getPluginsByPlatformItems(legacyPlugins, snapshotByPlatform, registry);

  for (const platform of getPluginPlatforms(registry)) {
    const pluginPaths = getPlatformPluginPaths(platform, registry);
    const snapshot = snapshotByPlatform?.[platform] && typeof snapshotByPlatform[platform] === 'object'
      ? snapshotByPlatform[platform]
      : {};
    const repoStatus = mergePluginRepoConfig(platform, snapshot, overwrite, registry);
    results.plugins.success += repoStatus.changed;
    results.plugins.skipped += repoStatus.skipped;
    results.plugins.failed += repoStatus.failed;

    const plugins = pluginsByPlatform[platform] || [];
    const hasControl = snapshot?.control && Object.keys(snapshot.control).length > 0;

    if (platform === 'codex' && (hasControl || plugins.length > 0)) {
      applyImportStatus(results, mergeCodexPluginConfig(snapshot, plugins, overwrite, pluginPaths.configPath));
    } else if (platform === 'opencode' && (hasControl || plugins.length > 0)) {
      const packages = plugins
        .filter(plugin => plugin.type === 'opencode-package' || plugin.pluginType === 'npm')
        .map(plugin => plugin.name || plugin.directory)
        .filter(Boolean);
      applyImportStatus(results, writeOpenCodePluginConfig(packages, overwrite, pluginPaths.configDir));
    } else if (platform === 'omp' && (hasControl || plugins.length > 0)) {
      applyImportStatus(results, writeOmpPluginSettings(plugins, snapshot, overwrite, pluginPaths.settingsPath));
    }

    for (const plugin of plugins) {
      try {
        if (platform === 'codex') {
          applyImportStatus(results, importPluginToDirectory(platform, plugin, pluginPaths.cacheDir || CODEX_PLUGINS_CACHE_DIR, overwrite));
        } else if (platform === 'opencode') {
          if (plugin.type === 'opencode-package' || plugin.pluginType === 'npm') {
            continue;
          }
          const openCodePluginsDir = fs.existsSync(pluginPaths.legacyPluginsDir) && !fs.existsSync(pluginPaths.pluginsDir)
            ? pluginPaths.legacyPluginsDir
            : pluginPaths.pluginsDir;
          applyImportStatus(results, importPluginToDirectory(platform, plugin, openCodePluginsDir || getOpenCodePluginsDir(), overwrite));
        } else if (platform === 'omp') {
          if (plugin.type === 'omp-package' || plugin.pluginType === 'package') {
            continue;
          }
          applyImportStatus(results, importPluginToDirectory(platform, plugin, pluginPaths.extensionsDir || OMP_EXTENSIONS_DIR, overwrite));
        } else if (platform === 'claude') {
          const isLegacy = plugin.type === 'legacy';
          applyImportStatus(results, importPluginToDirectory(
            platform,
            plugin,
            isLegacy ? LEGACY_PLUGINS_DIR : (pluginPaths.pluginsDir || CLAUDE_PLUGINS_DIR),
            overwrite,
            isLegacy ? {} : {
              installedRegistryPath: pluginPaths.installedRegistry,
              settingsPath: claudeSettingsPath
            }
          ));
        }
      } catch (err) {
        console.error(`[ConfigImport] Failed to import ${platform} plugin ${plugin?.name}:`, err);
        results.plugins.failed++;
      }
    }
  }
}

function updateClaudePluginRegistry(plugin, pluginDir, { installedRegistryPath = NATIVE_PLUGINS_REGISTRY, settingsPath = CLAUDE_SETTINGS_PATH } = {}) {
  const pluginName = plugin.name || path.basename(pluginDir);
  const marketplace = plugin.marketplace || '';
  const nativeKey = marketplace ? `${pluginName}@${marketplace}` : pluginName;
  const installed = readJsonFileSafe(installedRegistryPath) || { version: 2, plugins: {} };
  installed.version = installed.version || 2;
  installed.plugins = installed.plugins && typeof installed.plugins === 'object' ? installed.plugins : {};
  installed.plugins[nativeKey] = [{
    scope: plugin.scope || 'user',
    installPath: pluginDir,
    version: plugin.version || '1.0.0',
    installedAt: plugin.installedAt || new Date().toISOString(),
    lastUpdated: new Date().toISOString(),
    ...(plugin.source ? { source: plugin.source } : {}),
    ...(plugin.repoUrl ? { repoUrl: plugin.repoUrl } : {}),
    ...(plugin.repoProvider ? { repoProvider: plugin.repoProvider } : {}),
    ...(plugin.repoOwner ? { repoOwner: plugin.repoOwner } : {}),
    ...(plugin.repoName ? { repoName: plugin.repoName } : {}),
    ...(plugin.repoBranch ? { repoBranch: plugin.repoBranch } : {}),
    ...(plugin.repoDirectory ? { repoDirectory: plugin.repoDirectory } : {}),
    ...(plugin.repoHost ? { repoHost: plugin.repoHost } : {}),
    ...(plugin.repoProjectPath ? { repoProjectPath: plugin.repoProjectPath } : {}),
    ...(plugin.repoLocalPath ? { repoLocalPath: plugin.repoLocalPath } : {}),
    ...(plugin.repoId ? { repoId: plugin.repoId } : {})
  }];
  writeJsonFileAbsolute(installedRegistryPath, installed, true);

  const settings = readJsonFileSafe(settingsPath) || {};
  settings.enabledPlugins = settings.enabledPlugins && typeof settings.enabledPlugins === 'object'
    ? settings.enabledPlugins
    : {};
  settings.enabledPlugins[nativeKey] = plugin.enabled !== false;
  writeJsonFileAbsolute(settingsPath, settings, true);
}

function writeTextFile(baseDir, relativePath, content, overwrite) {
  if (!content && content !== '') {
    return 'failed';
  }
  const targetPath = resolveSafePath(baseDir, relativePath);
  if (!targetPath) return 'failed';
  if (fs.existsSync(targetPath) && !overwrite) return 'skipped';

  ensureDir(path.dirname(targetPath));
  fs.writeFileSync(targetPath, content, 'utf8');
  return 'success';
}

function readDriverChannels(driver) {
  const result = typeof driver?.list === 'function' ? driver.list() : null;
  const data = result?.status === 'ok' ? result.data : result;
  return Array.isArray(data) ? data : data?.channels || [];
}

function getAllChannelsByType() {
  return Object.fromEntries(
    getPlatformCatalog().keys({ capability: 'channels' })
      .map(platform => [platform, readDriverChannels(getChannelDriver(platform))])
  );
}
function exportAllConfigs() {
  try {
    const registry = getExportRegistry();
    const claudeNative = getConfiguredNativePaths('claude', registry);
    const claudeSettingsPath = claudeNative.settings || CLAUDE_SETTINGS_PATH;
    // 获取所有配置模板(只导出自定义模板)
    const allConfigTemplates = configTemplatesService.getAllTemplates();
    const customConfigTemplates = allConfigTemplates.filter(t => !t.isBuiltin);

    // 获取所有频道配置（向后兼容：channels 仍保留 Claude 渠道）
    const channelsByType = getAllChannelsByType();
    const channels = channelsByType.claude || [];

    // 获取工作区配置
    const workspaceService = require('./workspace-service');
    const workspaces = workspaceService.loadWorkspaces();

    // 获取收藏配置
    const favoritesService = require('./favorites');
    const favorites = favoritesService.loadFavorites();

    // 获取 Agents / Skills / Commands 配置（多平台）
    const agentsByPlatform = exportAgentsSnapshotByPlatform(registry);
    const skillsByPlatform = exportSkillsSnapshotByPlatform(registry);
    const commandsByPlatform = exportCommandsSnapshotByPlatform(registry);
    const agents = agentsByPlatform.claude || [];
    const skills = skillsByPlatform.claude || [];
    const commands = commandsByPlatform.claude || [];

    // 获取 MCP 配置
    const mcpService = require('./mcp-service');
    const mcpServers = mcpService.getAllServers();

    // 获取 Plugins 配置
    const pluginsByPlatform = exportPluginsSnapshotByPlatform(registry);
    const plugins = Object.values(pluginsByPlatform)
      .flatMap(snapshot => Array.isArray(snapshot?.plugins) ? snapshot.plugins : []);
    const nativeConfigs = exportNativeConfigs(registry);
    const oauthCredentials = readJsonFileSafe(PATHS.oauthCredentials);

    // 读取 Markdown 配置文件
    const markdownFiles = {};
    const mdFileNames = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];

    for (const fileName of mdFileNames) {
      const filePath = path.join(PATHS.base, fileName);
      if (fs.existsSync(filePath)) {
        try {
          markdownFiles[fileName] = fs.readFileSync(filePath, 'utf8');
        } catch (err) {
          console.warn(`无法读取 ${fileName}:`, err.message);
        }
      }
    }

    // 获取 UI / 前端配置
    const { loadUIConfig } = require('./ui-config');
    const { loadConfig } = require('../../config/loader');

    const uiConfigFile = readJsonFileSafe(CC_UI_CONFIG_PATH);
    const uiConfig = uiConfigFile || loadUIConfig();
    const prompts = readJsonFileSafe(CC_PROMPTS_PATH);
    const security = readJsonFileSafe(CC_SECURITY_PATH);
    const appConfig = loadConfig();

    const claudeSettings = readJsonFileSafe(claudeSettingsPath);
    const claudeHooks = {
      uiConfig: readJsonFileSafe(LEGACY_UI_CONFIG_PATH),
      notifyScript: readTextFileSafe(LEGACY_NOTIFY_HOOK_PATH),
      stopHook: claudeSettings?.hooks?.Stop || null
    };

    const exportData = {
      version: CONFIG_VERSION,
      exportedAt: new Date().toISOString(),
      data: {
        configTemplates: customConfigTemplates,
        channels: channels || [],
        channelsByType,
        workspaces: workspaces || { workspaces: [] },
        favorites: favorites || { favorites: [] },
        agents: agents || [],
        agentsByPlatform,
        skills: skills || [],
        skillsByPlatform,
        commands: commands || [],
        commandsByPlatform,
        mcpServers: mcpServers || [],
        plugins: plugins || [],
        pluginsByPlatform,
        markdownFiles: markdownFiles,
        uiConfig: uiConfig,
        prompts: prompts,
        security: security,
        appConfig: appConfig,
        nativeConfigs,
        oauthCredentials,
        claudeHooks: claudeHooks
      }
    };

    return {
      success: true,
      data: exportData
    };
  } catch (error) {
    console.error('[ConfigExport] 导出配置失败:', error);
    return {
      success: false,
      message: error.message
    };
  }
}

/**
 * 导出所有配置为 ZIP
 * @returns {Object} { success, data: Buffer, filename }
 */
function exportAllConfigsZip() {
  const result = exportAllConfigs();
  if (!result.success) {
    return result;
  }

  const exportData = result.data;
  const zip = new AdmZip();
  const jsonContent = JSON.stringify(exportData, null, 2);

  zip.addFile('config.json', Buffer.from(jsonContent, 'utf8'));
  zip.addFile('README.md', Buffer.from(buildExportReadme(exportData), 'utf8'));

  return {
    success: true,
    data: zip.toBuffer(),
    filename: `ctx-config-${new Date().toISOString().split('T')[0]}.zip`
  };
}

function isManagedSkillBackupItem(item) {
  return Boolean(item)
    && item.managed === true
    && item.artifact
    && typeof item.artifact === 'object';
}

function decodeSkillBackupFiles(item) {
  const rawFiles = Array.isArray(item?.files) ? item.files : [];
  const files = [];

  for (const rawFile of rawFiles) {
    if (!rawFile || rawFile.type === 'symlink' || rawFile.symlink || rawFile.linkTarget) {
      return null;
    }
    const relativePath = normalizeSkillBackupDirectory(rawFile.path);
    const content = skillBackupFileBuffer(rawFile);
    if (!relativePath || !content) return null;
    files.push({
      relativePath,
      content,
      mode: Number.isInteger(rawFile.mode) ? rawFile.mode & 0o777 : null
    });
  }

  return files;
}

function pathHasSymlinkComponent(baseDir, targetPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!isPathInsideRoot(resolvedBase, resolvedTarget)) return true;
  let current = resolvedBase;
  const relative = path.relative(resolvedBase, resolvedTarget);
  for (const segment of relative ? relative.split(path.sep) : []) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch (err) {
      if (err.code !== 'ENOENT') return true;
    }
  }
  return false;
}

function writeStagedSkillFiles(baseDir, stagedDir, files) {
  ensureDir(stagedDir);
  if (pathHasSymlinkComponent(baseDir, stagedDir)) return false;
  for (const file of files) {
    const filePath = resolveSafePath(stagedDir, file.relativePath);
    if (!filePath) return false;
    const parent = path.dirname(filePath);
    ensureDir(parent);
    if (pathHasSymlinkComponent(stagedDir, parent)) return false;
    try {
      fs.writeFileSync(filePath, file.content);
      if (file.mode !== null && typeof fs.chmodSync === 'function') {
        fs.chmodSync(filePath, file.mode);
      }
    } catch (err) {
      return false;
    }
  }
  return true;
}

function cleanupTempPath(tempPath) {
  try {
    fs.rmSync(tempPath, { recursive: true, force: true });
  } catch (err) {
    // Best effort cleanup; the staged path is unique per import.
  }
}

function writeSkillBackupFiles(baseDir, directory, files, { overwrite = true, preserveExistingDirectory = false } = {}) {
  const targetDir = resolveSafePath(baseDir, directory);
  if (!targetDir) return 'failed';
  if (pathHasSymlinkComponent(baseDir, targetDir)) return 'failed';

  let existingStat = null;
  if (fs.existsSync(targetDir)) {
    try {
      existingStat = fs.lstatSync(targetDir);
    } catch (err) {
      return 'failed';
    }
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) return 'skipped';
    if (!overwrite) return 'skipped';
  }

  if (existingStat && preserveExistingDirectory) {
    // A real native directory is preserved as a directory: merge the backup
    // files into it without discarding unrelated content. Each file is written
    // through a sibling temporary file so a failed write cannot truncate the
    // installed copy.
    for (const file of files) {
      const filePath = resolveSafePath(targetDir, file.relativePath);
      if (!filePath) return 'failed';
      const parent = path.dirname(filePath);
      if (pathHasSymlinkComponent(targetDir, parent)) return 'failed';
      const tempFile = path.join(parent, `.write-${process.pid}-${crypto.randomUUID()}`);
      try {
        ensureDir(parent);
        if (pathHasSymlinkComponent(targetDir, parent)) return 'failed';
        if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) return 'failed';
        fs.writeFileSync(tempFile, file.content);
        if (file.mode !== null && typeof fs.chmodSync === 'function') {
          fs.chmodSync(tempFile, file.mode);
        }
        if (pathHasSymlinkComponent(targetDir, parent)) {
          cleanupTempPath(tempFile);
          return 'failed';
        }
        fs.renameSync(tempFile, filePath);
      } catch (err) {
        cleanupTempPath(tempFile);
        return 'failed';
      }
    }
    return 'success';
  }

  // Replace (or create) the whole directory atomically: stage the complete tree
  // first, then swap it in with rollback. A malformed archive or a failed write
  // must never destroy the installation that is already on disk.
  const stagingDir = path.join(baseDir, `.import-${process.pid}-${crypto.randomUUID()}`);
  let staged = false;
  try {
    staged = writeStagedSkillFiles(baseDir, stagingDir, files);
  } catch (err) {
    staged = false;
  }
  if (!staged) {
    cleanupTempPath(stagingDir);
    return 'failed';
  }

  try {
    ensureDir(path.dirname(targetDir));
    if (fs.existsSync(targetDir)) {
      const backupDir = `${targetDir}.import-backup-${crypto.randomUUID()}`;
      fs.renameSync(targetDir, backupDir);
      try {
        fs.renameSync(stagingDir, targetDir);
      } catch (err) {
        try {
          fs.renameSync(backupDir, targetDir);
        } catch (restoreErr) {
          // Keep the original directory on disk for manual recovery.
        }
        throw err;
      }
      cleanupTempPath(backupDir);
    } else {
      fs.renameSync(stagingDir, targetDir);
    }
  } catch (err) {
    cleanupTempPath(stagingDir);
    return 'failed';
  }
  return 'success';
}

function restoredSkillTrust(item) {
  const expectedHash = item?.artifact?.contentHash;
  const actualHash = hashSkillBackupFiles(item?.files);
  const verified = typeof expectedHash === 'string'
    && expectedHash.length > 0
    && expectedHash === actualHash;
  const requested = SKILL_BACKUP_TRUST_STATES.has(item?.trust) ? item.trust : 'pending';
  if (requested === 'approved' && !verified) {
    return { trust: 'needs_review', verified: false };
  }
  return { trust: requested, verified };
}

function restoreNativeSkillControlEntry({ platform, directory, targetDir, item, trust }) {
  const service = new SkillService(platform);
  const controlService = service.controlService;
  if (!controlService || typeof controlService.registerSkill !== 'function') return;
  return controlService.registerSkill({
    kind: 'skill',
    platform,
    scope: 'user',
    projectPath: null,
    sourceKey: `native:${platform}:${directory}`,
    source: {
      kind: 'native',
      repoId: null,
      fullDirectory: directory
    },
    artifact: {
      root: targetDir,
      state: 'ready',
      contentHash: hashSkillBackupFiles(item.files),
      format: null
    },
    targetDirectory: directory,
    cached: true,
    enabled: trust === 'approved',
    trust,
    projection: {
      mode: 'native-symlink',
      sourceKey: null,
      path: null,
      state: trust === 'approved' ? 'enabled' : 'disabled',
      updatedAt: null
    },
    managed: true,
    name: item.name || directory,
    description: item.description || '',
    fullDirectory: item.source?.fullDirectory || directory,
    isLocal: true,
    lastError: null
  });
}

function skillControlDisableSucceeded(result) {
  return Boolean(result)
    && result.enabled === false
    && result.status !== 'conflict'
    && result.status !== 'projection_failed'
    && result.projection?.state !== 'conflict'
    && result.projection?.state !== 'error';
}

function hasVerifiableManagedReceipt(entry, target, expectedRoot) {
  const receipt = entry?.projection?.managedLink;
  if (!receipt || typeof receipt.target !== 'string' || typeof receipt.artifactRoot !== 'string') {
    return false;
  }
  if (path.resolve(receipt.target) !== path.resolve(target)) return false;
  if (path.resolve(receipt.artifactRoot) !== path.resolve(expectedRoot)) return false;
  try {
    const linked = fs.readlinkSync(target);
    return path.resolve(path.dirname(target), linked) === path.resolve(expectedRoot);
  } catch (err) {
    return false;
  }
}

function resolveRestoredArtifactVersion({
  link,
  item,
  artifactStore,
  platform,
  sourceKey,
  fallbackFormat,
  restoredVersions,
  current
}) {
  const artifactKey = typeof link?.artifactKey === 'string' && link.artifactKey
    ? link.artifactKey
    : 'current';
  if (artifactKey === 'current') return current;
  if (restoredVersions.has(artifactKey)) return restoredVersions.get(artifactKey);

  const version = (Array.isArray(item.artifactVersions) ? item.artifactVersions : [])
    .find(candidate => candidate && candidate.key === artifactKey);
  if (!version) return null;
  const files = decodeSkillBackupFiles(version);
  if (!files || files.length === 0) return null;
  const actualHash = hashSkillBackupFiles(version.files);
  if (!version.contentHash || actualHash !== version.contentHash) return null;

  const format = String(version.format || fallbackFormat || 'skill-v1');
  const versionSourceKey = String(version.sourceKey || `${sourceKey}:${artifactKey}`);
  let published;
  try {
    published = artifactStore.publishSkill({
      platform,
      sourceKey: versionSourceKey,
      files,
      format,
      metadata: {
        name: item.name || '',
        description: item.description || '',
        targetDirectory: normalizeSkillBackupDirectory(item.directory) || '',
        sourceScope: 'user',
        sourceProvider: 'config-export'
      }
    });
  } catch (err) {
    return null;
  }
  const restored = {
    root: published.root,
    contentHash: published.contentHash,
    format
  };
  restoredVersions.set(artifactKey, restored);
  return restored;
}

function restoreManagedSkillDistributionLink(link, sourceEntry, overwrite) {
  const platform = String(link?.platform || '').trim().toLowerCase();
  if (!platform || !getSkillPlatforms().includes(platform)) return 'skipped';
  const directory = normalizeSkillBackupDirectory(link?.directory);
  if (!directory) return 'failed';

  let targetService;
  try {
    targetService = new SkillService(platform);
  } catch (err) {
    return 'failed';
  }
  const installDir = targetService.installDir;
  const target = installDir ? resolveSafePath(installDir, directory) : null;
  if (!target) return 'failed';
  const expectedRoot = sourceEntry?.artifact?.root;
  if (!expectedRoot || !isRealSkillDirectory(expectedRoot)) return 'failed';

  const controlService = targetService.controlService;
  if (!controlService || typeof controlService.registerSkill !== 'function'
    || typeof controlService.setSkillEnabled !== 'function') {
    return 'failed';
  }

  const { distributionControlKey, DISTRIBUTION_MARKER, DISTRIBUTION_SOURCE_MARKER } = getSkillLibraryBackupHelpers();
  const targetKey = distributionControlKey(platform, sourceEntry.controlKey);
  const existing = typeof controlService.getSkill === 'function'
    ? controlService.getSkill(targetKey, { scope: 'user' })
    : null;
  if (existing && !overwrite) return 'skipped';

  let stat = null;
  try {
    stat = fs.lstatSync(target);
  } catch (err) {
    if (err.code !== 'ENOENT') return 'failed';
  }

  if (stat) {
    if (!stat.isSymbolicLink()) {
      // Preserve real native directories; never replace them with a link.
      return 'skipped';
    }
    // A pre-existing link is retained only when an existing control record
    // proves ownership of exactly this target/version pair. Never synthesize
    // a receipt for a link, even when it points at the expected artifact.
    if (!existing
      || !hasVerifiableManagedReceipt(existing, target, expectedRoot)
      || !existing.artifact?.root
      || path.resolve(existing.artifact.root) !== path.resolve(expectedRoot)) {
      return 'skipped';
    }
    if (existing.enabled === true) return 'success';
    const enabled = controlService.setSkillEnabled({
      platform,
      controlKey: targetKey,
      scope: 'user',
      projectPath: null,
      enabled: true
    });
    if (enabled?.enabled === true) return 'success';
    return enabled?.status === 'conflict' ? 'skipped' : 'failed';
  }

  if (existing && existing.enabled === true) {
    const disabled = controlService.setSkillEnabled({
      platform,
      controlKey: targetKey,
      scope: 'user',
      projectPath: null,
      enabled: false
    });
    if (!skillControlDisableSucceeded(disabled)) {
      // Do not overwrite a control record whose projection could not be disabled.
      return 'failed';
    }
  }

  const current = typeof controlService.getSkill === 'function'
    ? controlService.getSkill(targetKey, { scope: 'user' })
    : null;
  if (current && current.artifact?.root
    && path.resolve(current.artifact.root) === path.resolve(expectedRoot)) {
    const enabled = controlService.setSkillEnabled({
      platform,
      controlKey: targetKey,
      scope: 'user',
      projectPath: null,
      enabled: true
    });
    if (enabled?.enabled === true) return 'success';
    return enabled?.status === 'conflict' ? 'skipped' : 'failed';
  }

  const capability = controlService.projection?.getCapability?.(platform, 'user')
    || { mode: 'native-symlink', format: null };
  if (capability.mode !== 'native-symlink') return 'skipped';

  const targetEntry = {
    kind: 'skill',
    controlKey: targetKey,
    platform,
    scope: 'user',
    projectPath: null,
    // A same-platform distribution target must not share the source identity,
    // or registerSkill would replace the source control record.
    sourceKey: platform === String(sourceEntry.platform || '').trim().toLowerCase()
      ? `${sourceEntry.sourceKey}:link:${directory}`
      : sourceEntry.sourceKey,
    source: {
      ...(sourceEntry.source || {}),
      [DISTRIBUTION_SOURCE_MARKER]: sourceEntry.controlKey
    },
    artifact: { ...sourceEntry.artifact },
    targetDirectory: directory,
    cached: true,
    enabled: false,
    trust: 'approved',
    projection: {
      mode: capability.mode,
      sourceKey: sourceEntry.sourceKey,
      [DISTRIBUTION_MARKER]: sourceEntry.controlKey,
      state: 'disabled',
      path: null,
      updatedAt: null
    },
    managed: true,
    name: sourceEntry.name || directory,
    description: sourceEntry.description || '',
    fullDirectory: sourceEntry.fullDirectory || directory,
    isLocal: sourceEntry.isLocal === true,
    lastError: null
  };

  try {
    controlService.registerSkill(targetEntry);
    const enabled = controlService.setSkillEnabled({
      platform,
      controlKey: targetKey,
      scope: 'user',
      projectPath: null,
      enabled: true
    });
    if (enabled?.enabled === true) return 'success';
    return enabled?.status === 'conflict' ? 'skipped' : 'failed';
  } catch (err) {
    return 'failed';
  }
}

function findRestoredSourceEntry(controlService, platform, sourceKey, directory) {
  if (!controlService || typeof controlService.getEffectiveSnapshot !== 'function') return null;
  let snapshot;
  try {
    snapshot = controlService.getEffectiveSnapshot({ platform, scope: 'user' });
  } catch (err) {
    return null;
  }
  const entries = Array.isArray(snapshot?.skills?.active) ? snapshot.skills.active : [];
  return entries.find(entry => (
    !isDistributionControlEntry(entry)
    && (
      entry.sourceKey === sourceKey
      || (entry.targetDirectory === directory && entry.platform === platform)
    )
  )) || null;
}

function restoreNativeManagedSkillLinks(item, platform, nativeEntry, skillService, overwrite) {
  const outcomes = { failed: 0, skipped: 0 };
  if (!nativeEntry || !Array.isArray(item.links) || item.links.length === 0) return outcomes;
  const ownDirectory = normalizeSkillBackupDirectory(nativeEntry.targetDirectory);
  const links = item.links.filter(link => {
    if (!link || link.source === true) return false;
    return !(
      String(link.platform || '').trim().toLowerCase() === platform
      && normalizeSkillBackupDirectory(link.directory) === ownDirectory
    );
  });
  if (links.length === 0) return outcomes;

  const controlService = skillService.controlService;
  const artifactStore = skillService.artifactStore;
  if (!controlService || !artifactStore || typeof artifactStore.publishSkill !== 'function') {
    outcomes.failed += links.length;
    return outcomes;
  }

  const capability = controlService.projection?.getCapability?.(platform, 'user')
    || { mode: 'native-symlink', format: null };
  if (capability.mode !== 'native-symlink') {
    outcomes.skipped += links.length;
    return outcomes;
  }
  const files = decodeSkillBackupFiles(item);
  if (!files || files.length === 0) {
    outcomes.failed += links.length;
    return outcomes;
  }
  const format = String(item.artifact?.format || capability.format || 'skill-v1');
  const sourceKey = `${nativeEntry.sourceKey}:shared`;

  let published;
  try {
    published = artifactStore.publishSkill({
      platform,
      sourceKey,
      files,
      format,
      metadata: {
        name: item.name || ownDirectory,
        description: item.description || '',
        targetDirectory: ownDirectory,
        sourceScope: 'user',
        sourceProvider: 'config-export'
      }
    });
  } catch (err) {
    console.warn(`[ConfigImport] Failed to restore shared Skill artifact ${ownDirectory}:`, err.message);
    outcomes.failed += links.length;
    return outcomes;
  }

  const sharedSource = {
    ...nativeEntry,
    sourceKey,
    artifact: {
      root: published.root,
      state: 'ready',
      contentHash: published.contentHash,
      format,
      fetchedAt: published.fetchedAt
    }
  };
  const current = {
    root: published.root,
    contentHash: published.contentHash,
    format
  };
  const restoredVersions = new Map();

  for (const link of links) {
    const version = resolveRestoredArtifactVersion({
      link,
      item,
      artifactStore,
      platform,
      sourceKey,
      fallbackFormat: format,
      restoredVersions,
      current
    });
    if (!version) {
      outcomes.failed++;
      continue;
    }
    const linkSource = {
      ...sharedSource,
      artifact: {
        ...sharedSource.artifact,
        root: version.root,
        contentHash: version.contentHash,
        format: version.format
      }
    };
    const outcome = restoreManagedSkillDistributionLink(link, linkSource, overwrite);
    if (outcome === 'failed') outcomes.failed++;
    else if (outcome === 'skipped') outcomes.skipped++;
  }

  return outcomes;
}

function importManagedSkillBackupItem(item, platform, skillService, overwrite, results) {
  if ((item.scope || 'user') !== 'user') {
    results.skills.skipped++;
    return;
  }

  const directory = normalizeSkillBackupDirectory(item.directory);
  const files = decodeSkillBackupFiles(item);
  if (!directory || !files || files.length === 0) {
    results.skills.failed++;
    return;
  }

  const { trust } = restoredSkillTrust(item);
  const baseDir = skillService.installDir;
  const controlService = skillService.controlService;
  const artifactStore = skillService.artifactStore;
  const canRestoreArtifact = Boolean(
    controlService
    && typeof controlService.registerSkill === 'function'
    && typeof controlService.setSkillEnabled === 'function'
    && typeof controlService.getEffectiveSnapshot === 'function'
    && artifactStore
    && typeof artifactStore.publishSkill === 'function'
  );

  // A real native directory is preserved as a directory; the backup only
  // overwrites its files when overwrite is requested.
  if (item.nativeDirectory || !canRestoreArtifact) {
    const status = writeSkillBackupFiles(baseDir, directory, files, {
      overwrite,
      preserveExistingDirectory: Boolean(item.nativeDirectory)
    });
    if (status === 'success' && item.nativeDirectory) {
      try {
        const targetDir = resolveSafePath(baseDir, directory);
        if (targetDir) {
          const nativeEntry = restoreNativeSkillControlEntry({ platform, directory, targetDir, item, trust });
          if (trust === 'approved') {
            const outcomes = restoreNativeManagedSkillLinks(item, platform, nativeEntry, skillService, overwrite);
            results.skills.failed += outcomes.failed;
            results.skills.skipped += outcomes.skipped;
          }
        }
      } catch (err) {
        console.warn('[ConfigImport] Failed to register restored native Skill:', err.message);
      }
    }
    if (status === 'success') results.skills.success++;
    else if (status === 'skipped') results.skills.skipped++;
    else results.skills.failed++;
    return;
  }

  const sourceKey = String(item.artifact?.sourceKey || `config-export:${platform}:${directory}`);
  const existing = findRestoredSourceEntry(controlService, platform, sourceKey, directory);
  if (existing && !overwrite) {
    results.skills.skipped++;
    return;
  }

  if (existing && existing.enabled === true) {
    const disabled = controlService.setSkillEnabled({
      platform,
      controlKey: existing.controlKey,
      scope: 'user',
      projectPath: null,
      enabled: false
    });
    if (!skillControlDisableSucceeded(disabled)) {
      // Preserve the existing control/receipt rather than overwriting it.
      results.skills.skipped++;
      return;
    }
  }

  const capability = controlService.projection?.getCapability?.(platform, 'user')
    || { mode: 'native-symlink', format: null };
  if (capability.mode !== 'native-symlink') {
    results.skills.skipped++;
    return;
  }
  const format = String(item.artifact?.format || capability.format || 'skill-v1');

  let published;
  try {
    published = artifactStore.publishSkill({
      platform,
      sourceKey,
      files,
      format,
      metadata: {
        name: item.name || directory,
        description: item.description || '',
        targetDirectory: directory,
        sourceScope: 'user',
        sourceProvider: item.source?.kind || 'config-export'
      }
    });
  } catch (err) {
    console.warn(`[ConfigImport] Failed to restore Skill artifact ${directory}:`, err.message);
    results.skills.failed++;
    return;
  }

  const sourceEntry = {
    kind: 'skill',
    ...(existing?.controlKey ? { controlKey: existing.controlKey } : {}),
    platform,
    scope: 'user',
    projectPath: null,
    sourceKey,
    source: {
      kind: item.source?.kind || 'config-export',
      repoId: item.source?.repoId || null,
      fullDirectory: item.source?.fullDirectory || directory
    },
    artifact: {
      root: published.root,
      state: 'ready',
      contentHash: published.contentHash,
      format,
      fetchedAt: published.fetchedAt
    },
    targetDirectory: directory,
    cached: true,
    enabled: false,
    trust,
    projection: {
      mode: capability.mode,
      sourceKey,
      path: null,
      state: 'disabled',
      updatedAt: null
    },
    managed: true,
    name: item.name || directory,
    description: item.description || '',
    fullDirectory: item.source?.fullDirectory || directory,
    isLocal: true,
    lastError: null
  };

  let registered;
  try {
    registered = controlService.registerSkill(sourceEntry);
  } catch (err) {
    console.warn(`[ConfigImport] Failed to register restored Skill ${directory}:`, err.message);
    results.skills.failed++;
    return;
  }

  let failedLinks = 0;
  let skippedLinks = 0;
  if (trust === 'approved') {
    const links = Array.isArray(item.links) ? item.links : [];
    const ownLink = links.find(link => (
      link && (
        link.source === true
        || (
          String(link.platform || '').trim().toLowerCase() === platform
          && normalizeSkillBackupDirectory(link.directory) === directory
        )
      )
    ));
    const current = {
      root: registered.artifact.root,
      contentHash: registered.artifact.contentHash,
      format: registered.artifact.format
    };
    const restoredVersions = new Map();

    if (ownLink) {
      const artifactKey = typeof ownLink.artifactKey === 'string' && ownLink.artifactKey
        ? ownLink.artifactKey
        : 'current';
      if (artifactKey === 'current') {
        let outcome;
        try {
          const enabled = controlService.setSkillEnabled({
            platform,
            controlKey: registered.controlKey,
            scope: 'user',
            projectPath: null,
            enabled: true
          });
          outcome = enabled?.enabled === true
            ? 'success'
            : (enabled?.status === 'conflict' ? 'skipped' : 'failed');
        } catch (err) {
          outcome = 'failed';
        }
        if (outcome === 'failed') failedLinks++;
        else if (outcome === 'skipped') skippedLinks++;
      } else {
        const version = resolveRestoredArtifactVersion({
          link: ownLink,
          item,
          artifactStore,
          platform,
          sourceKey,
          fallbackFormat: format,
          restoredVersions,
          current
        });
        if (!version) {
          failedLinks++;
        } else {
          const linkSource = {
            ...registered,
            artifact: {
              ...registered.artifact,
              root: version.root,
              contentHash: version.contentHash,
              format: version.format
            }
          };
          const outcome = restoreManagedSkillDistributionLink(ownLink, linkSource, overwrite);
          if (outcome === 'failed') failedLinks++;
          else if (outcome === 'skipped') skippedLinks++;
        }
      }
    }

    for (const link of links) {
      if (link === ownLink) continue;
      if (link && link.source === true) continue;
      const version = resolveRestoredArtifactVersion({
        link,
        item,
        artifactStore,
        platform,
        sourceKey,
        fallbackFormat: format,
        restoredVersions,
        current
      });
      if (!version) {
        failedLinks++;
        continue;
      }
      const linkSource = {
        ...registered,
        artifact: {
          ...registered.artifact,
          root: version.root,
          contentHash: version.contentHash,
          format: version.format
        }
      };
      const outcome = restoreManagedSkillDistributionLink(link, linkSource, overwrite);
      if (outcome === 'failed') failedLinks++;
      else if (outcome === 'skipped') skippedLinks++;
    }
  }

  results.skills.success++;
  results.skills.failed += failedLinks;
  results.skills.skipped += skippedLinks;
}

/**
 * 导入配置
 * @param {Object} importData - 导入的配置对象
 * @param {Object} options - 导入选项 { overwrite: boolean }
 * @returns {Object} 导入结果
 */
async function importConfigs(importData, options = {}) {
  const { overwrite = true } = options; // 默认覆盖模式
  const registry = options.registry || getExportRegistry();
  const claudeNative = getConfiguredNativePaths('claude', registry);
  const claudeSettingsPath = claudeNative.settings || CLAUDE_SETTINGS_PATH;
  const claudePluginPaths = getPlatformPluginPaths('claude', registry);
  const results = {
    configTemplates: { success: 0, failed: 0, skipped: 0 },
    channels: { success: 0, failed: 0, skipped: 0 },
    workspaces: { success: 0, failed: 0, skipped: 0 },
    favorites: { success: 0, failed: 0, skipped: 0 },
    agents: { success: 0, failed: 0, skipped: 0 },
    skills: { success: 0, failed: 0, skipped: 0 },
    commands: { success: 0, failed: 0, skipped: 0 },
    mcpServers: { success: 0, failed: 0, skipped: 0 },
    plugins: { success: 0, failed: 0, skipped: 0 },
    markdownFiles: { success: 0, failed: 0, skipped: 0 },
    uiConfig: { success: 0, failed: 0, skipped: 0 },
    prompts: { success: 0, failed: 0, skipped: 0 },
    security: { success: 0, failed: 0, skipped: 0 },
    appConfig: { success: 0, failed: 0, skipped: 0 },
    nativeConfigs: { success: 0, failed: 0, skipped: 0 },
    oauthCredentials: { success: 0, failed: 0, skipped: 0 },
    claudeHooks: { success: 0, failed: 0, skipped: 0 }
  };

  try {
    // 验证导入数据格式
    if (!importData || !importData.data) {
      throw new Error('无效的导入数据格式');
    }

    const {
      configTemplates = [],
      channels = [],
      channelsByType = null,
      workspaces = null,
      favorites = null,
      agents = [],
      agentsByPlatform = {},
      skills = [],
      skillsByPlatform = {},
      commands = [],
      commandsByPlatform = {},
      plugins = [],
      pluginsByPlatform = {},
      mcpServers = [],
      markdownFiles = {},
      uiConfig = null,
      prompts = null,
      security = null,
      appConfig = null,
      nativeConfigs = {},
      oauthCredentials = null,
      claudeHooks = null
    } = importData.data;

    const importAgentsByPlatform = normalizePlatformItems(agents, agentsByPlatform, getAgentPlatforms(registry));
    const importSkillsByPlatform = normalizePlatformItems(skills, skillsByPlatform, getSkillPlatforms(registry));
    const importCommandsByPlatform = normalizePlatformItems(commands, commandsByPlatform, getCommandPlatforms(registry));

    const channelPlatforms = getPlatformCatalog().keys({ capability: 'channels' });
    const hasTypedChannels = channelsByType && typeof channelsByType === 'object';
    const importChannelsByType = Object.fromEntries(channelPlatforms.map(platform => [
      platform,
      hasTypedChannels && Array.isArray(channelsByType[platform])
        ? channelsByType[platform]
        : (platform === 'claude' && Array.isArray(channels) ? channels : [])
    ]));

    // 导入配置模板
    for (const template of configTemplates) {
      try {
        const existing = configTemplatesService.getTemplateById(template.id);

        if (existing && !overwrite) {
          results.configTemplates.skipped++;
          continue;
        }

        if (existing && overwrite) {
          configTemplatesService.updateCustomTemplate(template.id, template);
        } else {
          const newTemplate = {
            ...template,
            isBuiltin: false,
            importedAt: new Date().toISOString()
          };
          configTemplatesService.createCustomTemplate(newTemplate);
        }
        results.configTemplates.success++;
      } catch (err) {
        console.error(`[ConfigImport] 导入配置模板失败: ${template.name}`, err);
        results.configTemplates.failed++;
      }
    }

    // 导入频道配置（兼容旧结构 channels 和新结构 channelsByType）
    const importTypedChannels = (platform) => {
      const driver = getChannelDriver(platform);
      const sourceChannels = importChannelsByType[platform] || [];
      if (!driver) {
        results.channels.skipped += sourceChannels.length;
        return;
      }
      for (const channel of sourceChannels) {
        try {
          const existingChannels = readDriverChannels(driver);
          const existing = existingChannels.find(candidate => (
            (channel.id && candidate.id === channel.id)
            || (channel.providerKey && candidate.providerKey === channel.providerKey)
            || (channel.name && channel.baseUrl
              && candidate.name === channel.name
              && candidate.baseUrl === channel.baseUrl)
          ));

          if (existing && !overwrite) {
            results.channels.skipped++;
            continue;
          }

          if (existing && overwrite) {
            driver.update(existing.id, { ...channel, id: existing.id });
          } else {
            driver.create(channel);
          }
          results.channels.success++;
        } catch (err) {
          console.error(`[ConfigImport] 导入${platform}频道失败: ${channel.name}`, err);
          results.channels.failed++;
        }
      }
    };

    for (const platform of channelPlatforms) {
      importTypedChannels(platform);
    }
    for (const platform of channelPlatforms) {
      const driver = getChannelDriver(platform);
      const imported = importChannelsByType[platform] || [];
      if (imported.length > 0 && typeof driver?.syncManagedProviderExtension === 'function') {
        driver.syncManagedProviderExtension(imported);
      }
    }
    if (workspaces && overwrite) {
      try {
        const workspaceService = require('./workspace-service');
        workspaceService.saveWorkspaces(workspaces);
        results.workspaces.success = workspaces.workspaces?.length || 0;
      } catch (err) {
        console.error('[ConfigImport] 导入工作区失败:', err);
        results.workspaces.failed++;
      }
    }

    // 导入收藏配置
    if (favorites && overwrite) {
      try {
        const favoritesService = require('./favorites');
        favoritesService.saveFavorites(favorites);
        const count = Object.values(favorites).reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0);
        results.favorites.success = count;
      } catch (err) {
        console.error('[ConfigImport] 导入收藏失败:', err);
        results.favorites.failed++;
      }
    }

    // 导入 Agents（多平台）
    if (getAgentPlatforms(registry).some(platform => importAgentsByPlatform[platform]?.length > 0)) {
      try {
        for (const platform of getAgentPlatforms(registry)) {
          const platformAgents = importAgentsByPlatform[platform] || [];
          if (platformAgents.length === 0) continue;

          const agentsService = new AgentsService(platform, { registry });
          const baseDir = agentsService.userAgentsDir;

          for (const agent of platformAgents) {
            const filePath = resolveAgentRelativePath(agent, platform);
            const content = agent.fullContent || agent.content || buildAgentContent(agent);
            const status = filePath ? writeTextFile(baseDir, filePath, content, overwrite) : 'failed';

            if (status === 'success') {
              results.agents.success++;
            } else if (status === 'skipped') {
              results.agents.skipped++;
            } else {
              results.agents.failed++;
            }
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Agents 失败:', err);
      }
    }

    // 导入 Skills（多平台）
    if (getSkillPlatforms(registry).some(platform => importSkillsByPlatform[platform]?.length > 0)) {
      try {
        for (const platform of getSkillPlatforms(registry)) {
          const platformSkills = importSkillsByPlatform[platform] || [];
          if (platformSkills.length === 0) continue;

          const skillService = new SkillService(platform, { registry });
          const baseDir = skillService.installDir;
          ensureDir(baseDir);

          for (const skill of platformSkills) {
            if (isManagedSkillBackupItem(skill)) {
              try {
                importManagedSkillBackupItem(skill, platform, skillService, overwrite, results);
              } catch (err) {
                console.error(`[ConfigImport] Failed to restore managed Skill ${skill?.directory || ''}:`, err);
                results.skills.failed++;
              }
              continue;
            }

            // Legacy backups store one real directory per platform.
            const directory = normalizeSkillBackupDirectory(skill.directory);
            const files = decodeSkillBackupFiles(skill);
            if (!directory || !files || files.length === 0) {
              results.skills.failed++;
              continue;
            }

            const status = writeSkillBackupFiles(baseDir, directory, files, { overwrite });
            if (status === 'success') results.skills.success++;
            else if (status === 'skipped') results.skills.skipped++;
            else results.skills.failed++;
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Skills 失败:', err);
      }
    }

    // 导入 Plugins（优先使用多平台结构，兼容旧结构 plugins）
    if (pluginsByPlatform && typeof pluginsByPlatform === 'object' && Object.keys(pluginsByPlatform).length > 0) {
      importPluginsByPlatformSnapshot(pluginsByPlatform, plugins, overwrite, results, registry);
    }

    // 导入旧版 Plugins 结构。新包已经通过 pluginsByPlatform 处理过，避免重复写入。
    if (
      (!pluginsByPlatform || Object.keys(pluginsByPlatform).length === 0) &&
      importData.data.plugins &&
      importData.data.plugins.length > 0
    ) {
      const plugins = importData.data.plugins;

      try {
        for (const plugin of plugins) {
          try {
            const pluginType = plugin.type || 'legacy';

            // Determine target directory based on plugin type
            let targetDir;
            let registryPath;

            if (pluginType === 'legacy') {
              targetDir = path.join(LEGACY_PLUGINS_DIR, plugin.directory || plugin.name);
              registryPath = LEGACY_PLUGINS_REGISTRY;
            } else if (pluginType === 'native') {
              // SECURITY: Never trust installPath from import data - construct it safely
              const pluginId = plugin.id || plugin.name;
              if (!pluginId) {
                console.warn('[ConfigImport] Native plugin missing id/name, skipping');
                results.plugins.failed++;
                continue;
              }
              targetDir = path.join(claudePluginPaths.pluginsDir || CLAUDE_PLUGINS_DIR, pluginId);
              registryPath = claudePluginPaths.installedRegistry || NATIVE_PLUGINS_REGISTRY;
            } else {
              console.warn(`[ConfigImport] Unknown plugin type: ${pluginType}`);
              results.plugins.failed++;
              continue;
            }

            // Check if plugin exists
            if (fs.existsSync(targetDir)) {
              if (!overwrite) {
                results.plugins.skipped++;
                continue;
              }
              // Remove existing plugin directory
              fs.rmSync(targetDir, { recursive: true, force: true });
            }

            // Create plugin directory
            ensureDir(targetDir);

            // Write all plugin files from base64 content
            const files = Array.isArray(plugin.files) ? plugin.files : [];
            let failed = false;

            for (const file of files) {
              const filePath = resolveSafePath(targetDir, file.path);
              if (!filePath) {
                failed = true;
                break;
              }

              ensureDir(path.dirname(filePath));

              try {
                if (file.encoding === SKILL_FILE_ENCODING) {
                  fs.writeFileSync(filePath, Buffer.from(file.content || '', SKILL_FILE_ENCODING));
                } else {
                  fs.writeFileSync(filePath, file.content || '', file.encoding || 'utf8');
                }
              } catch (err) {
                console.error(`[ConfigImport] Failed to write plugin file ${file.path}:`, err);
                failed = true;
                break;
              }
            }

            if (failed || files.length === 0) {
              results.plugins.failed++;
              continue;
            }

            // Update appropriate registry
            try {
              ensureDir(path.dirname(registryPath));

              if (pluginType === 'legacy') {
                // Update legacy registry.json
                const registry = readJsonFileSafe(registryPath) || {};
                const pluginKey = plugin.directory || plugin.name;

                if (plugin.registryEntry) {
                  registry[pluginKey] = plugin.registryEntry;
                } else {
                  registry[pluginKey] = {
                    name: plugin.name,
                    version: plugin.version,
                    description: plugin.description,
                    author: plugin.author,
                    installedAt: new Date().toISOString()
                  };
                }

                fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2), 'utf8');
              } else if (pluginType === 'native') {
                // Update native installed_plugins.json
                const installedPlugins = readJsonFileSafe(registryPath) || {};
                const pluginId = plugin.id || plugin.name;

                if (plugin.registryEntry) {
                  installedPlugins[pluginId] = {
                    ...plugin.registryEntry,
                    installPath: targetDir
                  };
                } else {
                  installedPlugins[pluginId] = {
                    name: plugin.name,
                    version: plugin.version,
                    description: plugin.description,
                    author: plugin.author,
                    installPath: targetDir,
                    installedAt: new Date().toISOString()
                  };
                }

                fs.writeFileSync(registryPath, JSON.stringify(installedPlugins, null, 2), 'utf8');
              }

              results.plugins.success++;
            } catch (err) {
              console.error(`[ConfigImport] Failed to update plugin registry for ${plugin.name}:`, err);
              results.plugins.failed++;
            }
          } catch (err) {
            console.error(`[ConfigImport] Failed to import plugin ${plugin.name}:`, err);
            results.plugins.failed++;
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Plugins 失败:', err);
      }
    }

    // 导入 Commands（多平台）
    if (getCommandPlatforms(registry).some(platform => importCommandsByPlatform[platform]?.length > 0)) {
      try {
        for (const platform of getCommandPlatforms(registry)) {
          const platformCommands = importCommandsByPlatform[platform] || [];
          if (platformCommands.length === 0) continue;

          const commandsService = new CommandsService(platform, { registry });
          const baseDir = commandsService.userCommandsDir;

          for (const command of platformCommands) {
            const relativePath = resolveCommandRelativePath(command, platform);
            const content = command.fullContent || command.content || buildCommandContent(command);

            const status = relativePath ? writeTextFile(baseDir, relativePath, content, overwrite) : 'failed';
            if (status === 'success') {
              results.commands.success++;
            } else if (status === 'skipped') {
              results.commands.skipped++;
            } else {
              results.commands.failed++;
            }
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Commands 失败:', err);
      }
    }

    // 导入 MCP Servers
    const mcpServerList = Array.isArray(mcpServers)
      ? mcpServers
      : Object.values(mcpServers || {});

    if (mcpServerList.length > 0 && overwrite) {
      try {
        const mcpService = require('./mcp-service');
        for (const server of mcpServerList) {
          try {
            await mcpService.saveServer(server, { syncPlatforms: false });
            results.mcpServers.success++;
          } catch (err) {
            console.error(`[ConfigImport] 导入 MCP Server 失败: ${server.name}`, err);
            results.mcpServers.failed++;
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 MCP Servers 失败:', err);
      }
    }

    // 导入 Markdown 文件
    if (markdownFiles && Object.keys(markdownFiles).length > 0 && overwrite) {
      const { PATHS } = require('../../config/paths');
      // SECURITY: Whitelist allowed markdown files to prevent path traversal
      const ALLOWED_MARKDOWN_FILES = new Set(['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']);
      for (const [fileName, content] of Object.entries(markdownFiles)) {
        try {
          if (!ALLOWED_MARKDOWN_FILES.has(fileName)) {
            console.warn(`[ConfigImport] Skipping disallowed markdown file: ${fileName}`);
            results.markdownFiles.failed++;
            continue;
          }
          const filePath = path.join(PATHS.base, fileName);
          fs.writeFileSync(filePath, content, 'utf8');
          results.markdownFiles.success++;
        } catch (err) {
          console.error(`[ConfigImport] 导入 ${fileName} 失败:`, err);
          results.markdownFiles.failed++;
        }
      }
    }

    // 导入 UI 配置
    if (uiConfig && typeof uiConfig === 'object') {
      try {
        if (fs.existsSync(CC_UI_CONFIG_PATH) && !overwrite) {
          results.uiConfig.skipped++;
        } else {
          const { saveUIConfig } = require('./ui-config');
          saveUIConfig(uiConfig);
          results.uiConfig.success++;
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 UI 配置失败:', err);
        results.uiConfig.failed++;
      }
    }

    // 导入 Prompts 配置
    if (prompts && typeof prompts === 'object') {
      try {
        const status = writeJsonFileAbsolute(CC_PROMPTS_PATH, prompts, overwrite);
        if (status === 'success') {
          const promptsService = require('./prompts-service');
          if (prompts.activePresetId && prompts.presets?.[prompts.activePresetId]) {
            await promptsService.activatePreset(prompts.activePresetId);
          } else if (overwrite) {
            await promptsService.deactivatePrompt();
          }
          results.prompts.success++;
        } else if (status === 'skipped') {
          results.prompts.skipped++;
        } else {
          results.prompts.failed++;
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Prompts 失败:', err);
        results.prompts.failed++;
      }
    }

    // 导入安全配置
    if (security && typeof security === 'object') {
      try {
        const status = writeJsonFileAbsolute(CC_SECURITY_PATH, security, overwrite, { mode: 0o600 });
        if (status === 'success') {
          results.security.success++;
        } else if (status === 'skipped') {
          results.security.skipped++;
        } else {
          results.security.failed++;
        }
      } catch (err) {
        console.error('[ConfigImport] 导入安全配置失败:', err);
        results.security.failed++;
      }
    }

    // 导入高级配置（config.json）
    if (appConfig && typeof appConfig === 'object') {
      try {
        const configFilePath = getConfigFilePath();
        if (configFilePath && fs.existsSync(configFilePath) && !overwrite) {
          results.appConfig.skipped++;
        } else {
          const { saveConfig } = require('../../config/loader');
          saveConfig(appConfig);
          results.appConfig.success++;
        }
      } catch (err) {
        console.error('[ConfigImport] 导入高级配置失败:', err);
        results.appConfig.failed++;
      }
    }

    // 导入各平台原生配置
    if (nativeConfigs && typeof nativeConfigs === 'object' && Object.keys(nativeConfigs).length > 0) {
      const catalog = getPlatformCatalog();
      for (const [platform, platformEntries] of Object.entries(nativeConfigs)) {
        if (!platformEntries || typeof platformEntries !== 'object') continue;
        const driver = catalog.driver(platform, 'nativeConfig');
        if (typeof driver?.importSnapshot === 'function') {
          try {
            const imported = driver.importSnapshot(platformEntries, { overwrite });
            results.nativeConfigs.success += imported?.imported ?? imported?.success ?? 0;
            results.nativeConfigs.skipped += imported?.skipped || 0;
            results.nativeConfigs.failed += imported?.failed || 0;
          } catch (err) {
            console.error(`[ConfigImport] 导入 ${platform} 原生配置失败:`, err);
            results.nativeConfigs.failed += Object.keys(platformEntries).length;
          }
          continue;
        }
        results.nativeConfigs.skipped += Object.keys(platformEntries).length;
      }
    }

    if (oauthCredentials && typeof oauthCredentials === 'object') {
      try {
        const status = writeJsonFileAbsolute(PATHS.oauthCredentials, oauthCredentials, overwrite, { mode: 0o600 });
        if (status === 'success') {
          results.oauthCredentials.success++;
        } else if (status === 'skipped') {
          results.oauthCredentials.skipped++;
        } else {
          results.oauthCredentials.failed++;
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 OAuth 凭证失败:', err);
        results.oauthCredentials.failed++;
      }
    }

    // 导入 Claude Hooks 配置
    if (claudeHooks && typeof claudeHooks === 'object') {
      let didWrite = false;
      let didSkip = false;
      let didFail = false;

      try {
        if (claudeHooks.uiConfig && typeof claudeHooks.uiConfig === 'object') {
          const status = writeJsonFileAbsolute(LEGACY_UI_CONFIG_PATH, claudeHooks.uiConfig, overwrite);
          if (status === 'success') didWrite = true;
          else if (status === 'skipped') didSkip = true;
          else didFail = true;
        }

        if (claudeHooks.notifyScript !== undefined && claudeHooks.notifyScript !== null) {
          const status = writeTextFileAbsolute(LEGACY_NOTIFY_HOOK_PATH, claudeHooks.notifyScript, overwrite, { mode: 0o755 });
          if (status === 'success') didWrite = true;
          else if (status === 'skipped') didSkip = true;
          else didFail = true;
        }

        if (claudeHooks.stopHook !== undefined) {
          if (!overwrite && fs.existsSync(claudeSettingsPath)) {
            didSkip = true;
          } else {
            const settings = readJsonFileSafe(claudeSettingsPath) || {};
            settings.hooks = settings.hooks || {};
            if (claudeHooks.stopHook) {
              settings.hooks.Stop = claudeHooks.stopHook;
            } else if (settings.hooks.Stop) {
              delete settings.hooks.Stop;
              if (Object.keys(settings.hooks).length === 0) {
                delete settings.hooks;
              }
            }
            writeJsonFileAbsolute(claudeSettingsPath, settings, true);
            didWrite = true;
          }
        }
      } catch (err) {
        console.error('[ConfigImport] 导入 Claude Hooks 失败:', err);
        didFail = true;
      }

      if (didFail) {
        results.claudeHooks.failed++;
      } else if (didWrite) {
        results.claudeHooks.success++;
      } else if (didSkip) {
        results.claudeHooks.skipped++;
      }
    }

    syncImportedChannelsToNativeConfigs(importChannelsByType, nativeConfigs, overwrite);

    return {
      success: true,
      results,
      message: generateImportSummary(results)
    };
  } catch (error) {
    console.error('[ConfigImport] 导入配置失败:', error);
    return {
      success: false,
      message: error.message,
      results
    };
  }
}

/**
 * 生成导入摘要消息
 */
function generateImportSummary(results) {
  const parts = [];

  const types = [
    { key: 'configTemplates', label: '配置模板' },
    { key: 'channels', label: '频道' },
    { key: 'workspaces', label: '工作区' },
    { key: 'favorites', label: '收藏' },
    { key: 'agents', label: 'Agents' },
    { key: 'skills', label: 'Skills' },
    { key: 'commands', label: 'Commands' },
    { key: 'mcpServers', label: 'MCP服务器' },
    { key: 'plugins', label: '插件' },
    { key: 'markdownFiles', label: 'Markdown文件' },
    { key: 'uiConfig', label: 'UI配置' },
    { key: 'prompts', label: 'Prompts' },
    { key: 'security', label: '安全配置' },
    { key: 'appConfig', label: '高级配置' },
    { key: 'nativeConfigs', label: '原生配置' },
    { key: 'oauthCredentials', label: 'OAuth凭证' },
    { key: 'claudeHooks', label: 'Claude Hooks' }
  ];

  for (const { key, label } of types) {
    if (results[key] && results[key].success > 0) {
      parts.push(`${label}: ${results[key].success}成功`);
    }
  }

  const totalSkipped = Object.values(results).reduce((sum, r) => sum + (r.skipped || 0), 0);
  if (totalSkipped > 0) {
    parts.push(`${totalSkipped}项已跳过`);
  }

  const totalFailed = Object.values(results).reduce((sum, r) => sum + (r.failed || 0), 0);
  if (totalFailed > 0) {
    parts.push(`${totalFailed}项失败`);
  }

  return parts.join(', ') || '无数据导入';
}

module.exports = {
  exportAllConfigs,
  exportAllConfigsZip,
  importConfigs,
  exportPlatformSnapshots,
  getPlatformKeysForType
};
