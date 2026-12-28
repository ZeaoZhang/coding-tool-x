/**
 * 配置导出/导入服务
 * 支持配置模板、频道配置的导出与导入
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
const { SkillService, getNativeSkillRoot } = require('./skill-service');
const { PluginsService } = require('./plugins-service');
const { PATHS, NATIVE_PATHS } = require('../../config/paths');
const { getPlatformContext } = require('../platform-context');

function getChannelDriver(platform) {
  return getPlatformContext().runtime.getDriver(platform, 'channels');
}

const channelsService = getChannelDriver('claude');
const codexChannelsService = getChannelDriver('codex');
const geminiChannelsService = getChannelDriver('gemini');
const opencodeChannelsService = getChannelDriver('opencode');
const ompChannelsService = getChannelDriver('omp');

const CONFIG_VERSION = '1.4.0';
const SKILL_BACKUP_VERSION = 2;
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
function getPlatformKeysForType(type, registry = getPlatformContext().registry) {
  if (!registry || typeof registry.list !== 'function') return [];
  return registry.list({ enabledOnly: true })
    .filter(platform => {
      if (!platform || !platform.key || platform.capabilities?.resourceSync === 'unsupported') return false;
      const capability = platform.capabilities && Object.prototype.hasOwnProperty.call(platform.capabilities, type)
        ? platform.capabilities[type]
        : null;
      return capability !== 'unsupported';
    })
    .filter(platform => type === 'plugins' || platform.resourceTypes?.[type] !== false)
    .map(platform => platform.key);
}

const AGENT_PLATFORMS = getPlatformKeysForType('agents');
const COMMAND_PLATFORMS = getPlatformKeysForType('commands');
const SKILL_PLATFORMS = getPlatformKeysForType('skills');
const PLUGIN_PLATFORMS = getPlatformKeysForType('plugins');

function exportPlatformSnapshots({ registry = getPlatformContext().registry, exportByPlatform } = {}) {
  if (!registry || typeof registry.list !== 'function' || typeof exportByPlatform !== 'function') {
    return {};
  }
  return Object.fromEntries(
    registry.list({ enabledOnly: true })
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

function getNativeConfigSpecs() {
  const openCodeConfigPaths = getOpenCodeConfigPaths();
  const openCodeNotificationPluginPath = getOpenCodeNotificationPluginPath();
  const ompDir = NATIVE_PATHS.omp.dir || path.dirname(NATIVE_PATHS.omp.settings);
  return {
    claude: {
      settings: { path: NATIVE_PATHS.claude.settings, format: 'json' }
    },
    codex: {
      config: { path: NATIVE_PATHS.codex.config, format: 'text' },
      auth: { path: NATIVE_PATHS.codex.auth, format: 'json', mode: 0o600 }
    },
    gemini: {
      env: { path: NATIVE_PATHS.gemini.env, format: 'text', mode: 0o600 },
      settings: { path: GEMINI_SETTINGS_PATH, format: 'json' }
    },
    opencode: {
      opencodeJsonc: { path: openCodeConfigPaths.opencodec, format: 'text' },
      opencodeJson: { path: openCodeConfigPaths.opencode, format: 'text' },
      configJson: { path: openCodeConfigPaths.config, format: 'text' },
      ...(openCodeNotificationPluginPath
        ? { codingToolNotifyPlugin: { path: openCodeNotificationPluginPath, format: 'text' } }
        : {})
    },
    omp: {
      settings: { path: NATIVE_PATHS.omp.settings, format: 'yaml' },
      auth: { path: NATIVE_PATHS.omp.auth, format: 'json', mode: 0o600 },
      models: { path: NATIVE_PATHS.omp.models, format: 'yaml' },
      commands: { path: NATIVE_PATHS.omp.commands || path.join(ompDir, 'commands'), format: 'directory' },
      prompts: { path: NATIVE_PATHS.omp.prompts, format: 'directory' },
      skills: { path: NATIVE_PATHS.omp.skills, format: 'directory' },
      extensions: { path: NATIVE_PATHS.omp.extensions, format: 'directory' },
      themes: { path: NATIVE_PATHS.omp.themes || path.join(ompDir, 'themes'), format: 'directory' },
      packages: { path: NATIVE_PATHS.omp.packages || path.join(ompDir, 'packages'), format: 'directory' },
      npmPackages: { path: path.join(ompDir, 'npm'), format: 'directory' },
      gitPackages: { path: path.join(ompDir, 'git'), format: 'directory' }
    }
  };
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
  if (data === undefined) return 'failed';
  return writeTextFileAbsolute(filePath, JSON.stringify(data, null, 2), overwrite, options);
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
  if (content == null) return 'failed';
  const current = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (current && (!overwrite || !current.isFile())) return 'skipped';
  ensureDir(path.dirname(filePath));
  const temp = filePath + '.' + crypto.randomUUID() + '.tmp';
  const mode = options.mode || (current ? current.mode & 0o777 : 0o600);
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    if (!fs.readFileSync(temp).equals(Buffer.from(content))) throw new Error('配置回读失败');
    fs.chmodSync(temp, mode);
    if (overwrite) fs.renameSync(temp, filePath);
    else fs.linkSync(temp, filePath);
    return 'success';
  } finally {
    fs.rmSync(temp, { force: true });
  }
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
  if (!dirPath || !files.length) return 'skipped';
  if (fs.existsSync(dirPath) && !overwrite) return 'skipped';
  ensureDir(path.dirname(dirPath));
  const stage = fs.mkdtempSync(dirPath + '.import-');
  const old = stage + '.previous';
  try {
    if (!writePluginFiles(stage, files)) return 'failed';
    if (fs.existsSync(dirPath)) fs.renameSync(dirPath, old);
    try {
      fs.renameSync(stage, dirPath);
    } catch (error) {
      if (fs.existsSync(old)) fs.renameSync(old, dirPath);
      throw error;
    }
    fs.rmSync(old, { recursive: true, force: true });
    return 'success';
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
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
  if (!exportData.sensitive) {
    return `# Coding Tool 普通配置包（不含凭据）

导出时间: ${exportedAt}
仅包含界面显示偏好，不含渠道、原生配置、脚本或其他文件。迁移配置不能撤销单次操作。
`;
  }
  return `# Coding Tool 配置导出包

导出时间: ${exportedAt}
版本: ${exportData.version || CONFIG_VERSION}

## [PKG] 包含内容
- 配置模板、频道配置、工作区、收藏
- Agents / Skills / Commands
- 插件 (Plugins)
- MCP 服务器配置
- OAuth 凭证管理池
- 各平台原生配置（Claude / Codex / Gemini / OpenCode / OMP）
- UI 配置（主题、面板显示、排序等）
- Prompts 预设
- 安全配置
- 高级配置（端口、日志、性能等）
- 通知 Hook / 插件脚本（如 notify-hook.js）

> 敏感：此包可能包含明文 API Key、OAuth 凭据及 Webhook。请勿分享或上传，迁移后请安全删除。
`;
}

function resolveSafePath(baseDir, relativePath) {
  if (!relativePath || typeof relativePath !== 'string') return null;
  const normalized = path.normalize(relativePath);
  if (path.isAbsolute(normalized)) return null;
  const resolved = path.resolve(baseDir, normalized);
  const relative = path.relative(baseDir, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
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

function exportAgentsSnapshotByPlatform() {
  return AGENT_PLATFORMS.reduce((result, platform) => {
    let agentsService;
    try {
      agentsService = new AgentsService(platform);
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

function exportCommandsSnapshotByPlatform() {
  return COMMAND_PLATFORMS.reduce((result, platform) => {
    let commandsService;
    try {
      commandsService = new CommandsService(platform);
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
  const reposPath = PATHS.pluginRepos?.[platform];
  const marketCachePath = PATHS.pluginMarketCache?.[platform];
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
  const installedPlugins = service.listPlugins().plugins || [];
  const plugins = [];

  for (const plugin of installedPlugins) {
    if (plugin.installPath && fs.existsSync(plugin.installPath)) {
      const pluginDir = assertPathInside(CLAUDE_PLUGINS_DIR, plugin.installPath)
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
            directory: path.relative(CLAUDE_PLUGINS_DIR, pluginDir),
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
  const installedRegistry = readJsonConfigSnapshot(NATIVE_PLUGINS_REGISTRY);
  const knownMarketplaces = readJsonConfigSnapshot(CLAUDE_MARKETPLACES_REGISTRY);
  const legacyRegistry = readJsonConfigSnapshot(LEGACY_PLUGINS_REGISTRY);
  if (installedRegistry) control.installedRegistry = installedRegistry;
  if (knownMarketplaces) control.knownMarketplaces = knownMarketplaces;
  if (legacyRegistry) control.legacyRegistry = legacyRegistry;

  return { plugins, control };
}

function exportCodexPluginsByPlatform(service) {
  const plugins = (service.listPlugins().plugins || [])
    .map(plugin => buildManagedPluginExportItem(plugin, 'codex', CODEX_PLUGINS_CACHE_DIR, {
      type: 'codex-cache',
      pluginType: 'cache',
      manifestCandidates: ['.codex-plugin/plugin.json', 'plugin.json', 'package.json']
    }))
    .filter(Boolean);
  const control = exportPluginControlSnapshot('codex', service);
  const codexConfig = readNativeConfigSnapshot({ path: NATIVE_PATHS.codex.config, format: 'text' });
  if (codexConfig) {
    control.nativeConfig = codexConfig;
  }
  return { plugins, control };
}

function exportOpenCodePluginsByPlatform(service) {
  const pluginsDir = getOpenCodePluginsDir();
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
      return buildManagedPluginExportItem(plugin, 'omp', OMP_EXTENSIONS_DIR, {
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

function exportPluginsSnapshotByPlatform() {
  return PLUGIN_PLATFORMS.reduce((result, platform) => {
    try {
      const service = new PluginsService(platform);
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

function collectSkillBackupContext() {
  const services = {};
  const entriesByPlatform = {};

  for (const platform of SKILL_PLATFORMS) {
    try {
      const service = new SkillService(platform);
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

  return { services, entriesByPlatform };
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
      // active version. Persist that version once and pin the link to it.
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
      enabled: true,
      source: Boolean(source),
      artifactKey
    });
    seen.add(key);
  };

  addLink(entry, { source: true });

  const { DISTRIBUTION_MARKER, DISTRIBUTION_SOURCE_MARKER } = getSkillLibraryBackupHelpers();
  for (const platform of SKILL_PLATFORMS) {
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
  const skillService = context?.services?.[platform] || new SkillService(platform);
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

function exportSkillsSnapshotByPlatform() {
  let context = null;
  try {
    context = collectSkillBackupContext();
  } catch (err) {
    console.warn('[ConfigExport] Failed to read managed Skill controls:', err.message);
  }

  return SKILL_PLATFORMS.reduce((result, platform) => {
    try {
      result[platform] = exportSkillsSnapshot(platform, context);
    } catch (err) {
      console.warn(`[ConfigExport] Failed to export skills for ${platform}:`, err.message);
      result[platform] = [];
    }
    return result;
  }, {});
}

function exportNativeConfigs() {
  const specs = getNativeConfigSpecs();
  return Object.entries(specs).reduce((result, [platform, platformSpecs]) => {
    const exportedEntries = Object.entries(platformSpecs).reduce((entries, [key, spec]) => {
      const snapshot = readNativeConfigSnapshot(spec);
      if (snapshot) {
        entries[key] = snapshot;
      }
      return entries;
    }, {});

    if (Object.keys(exportedEntries).length > 0) {
      result[platform] = exportedEntries;
    }
    return result;
  }, {});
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

function getPluginsByPlatformItems(plugins = [], pluginsByPlatform = {}) {
  const result = Object.fromEntries(PLUGIN_PLATFORMS.map(platform => [platform, []]));
  const hasStructuredPlugins = pluginsByPlatform
    && typeof pluginsByPlatform === 'object'
    && Object.keys(pluginsByPlatform).length > 0;

  if (hasStructuredPlugins) {
    for (const platform of PLUGIN_PLATFORMS) {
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
      const platform = PLUGIN_PLATFORMS.includes(plugin?.platform) ? plugin.platform : 'claude';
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

function mergeCodexPluginConfig(snapshot = {}, plugins = [], overwrite = true) {
  const nativeConfig = snapshot.control?.nativeConfig;
  if (nativeConfig?.content !== undefined) {
    return writeNativeConfigAbsolute({ path: NATIVE_PATHS.codex.config, format: 'text' }, nativeConfig, overwrite);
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

  return mergeTomlFile(NATIVE_PATHS.codex.config, {
    ...(Object.keys(pluginEntries).length > 0 ? { plugins: pluginEntries } : {}),
    ...(Object.keys(marketplaces).length > 0 ? { marketplaces } : {})
  }, overwrite);
}

function writeOpenCodePluginConfig(packages = [], overwrite = true) {
  if (packages.length === 0) return 'skipped';
  const openCodePaths = getOpenCodeConfigPaths();
  const configPath = [
    openCodePaths.opencodec,
    openCodePaths.opencode,
    openCodePaths.config
  ].find(filePath => filePath && fs.existsSync(filePath))
    || openCodePaths.opencode
    || path.join(NATIVE_PATHS.opencode.config, 'opencode.json');
  const existing = readJsonFileSafe(configPath) || {};
  if (fs.existsSync(configPath) && !overwrite) {
    return 'skipped';
  }
  const existingPlugins = Array.isArray(existing.plugin) ? existing.plugin : [];
  const mergedPlugins = Array.from(new Set([...existingPlugins, ...packages]));
  return writeJsonFileAbsolute(configPath, { ...existing, plugin: mergedPlugins }, true);
}

function writeOmpPluginSettings(plugins = [], snapshot = {}, overwrite = true) {
  const nativeSettings = snapshot.control?.nativeSettings;
  if (nativeSettings?.content !== undefined) {
    return writeNativeConfigAbsolute({ path: OMP_SETTINGS_PATH, format: 'yaml' }, {
      ...nativeSettings,
      format: 'yaml'
    }, overwrite);
  }

  const settings = readYamlFileSafe(OMP_SETTINGS_PATH) || {};
  if (fs.existsSync(OMP_SETTINGS_PATH) && !overwrite) {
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

  return writeYamlFileAbsolute(OMP_SETTINGS_PATH, {
    ...settings,
    packages: mergePackageEntries(existingPackages, packages),
    disabledPackages: mergePackageEntries(existingDisabled, disabledPackages)
  }, true);
}

function importPluginToDirectory(platform, plugin, baseDir, overwrite) {
  const files = Array.isArray(plugin.files) ? plugin.files : [];
  if (files.length === 0) {
    return 'skipped';
  }

  const pluginDir = resolvePluginImportDir(baseDir, plugin);
  if (!pluginDir) {
    return 'failed';
  }

  const status = writeNativeDirectoryAbsolute(pluginDir, files, overwrite);
  if (status !== 'success') return status;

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

  if (platform === 'claude' && overwrite) {
    updateClaudePluginRegistry(plugin, pluginDir);
  }

  return 'success';
}

function updateClaudePluginRegistry(plugin, pluginDir) {
  const pluginName = plugin.name || path.basename(pluginDir);
  const marketplace = plugin.marketplace || '';
  const nativeKey = marketplace ? `${pluginName}@${marketplace}` : pluginName;
  const installed = readJsonFileSafe(NATIVE_PLUGINS_REGISTRY) || { version: 2, plugins: {} };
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
  writeJsonFileAbsolute(NATIVE_PLUGINS_REGISTRY, installed, true);

  const settings = readJsonFileSafe(CLAUDE_SETTINGS_PATH) || {};
  settings.enabledPlugins = settings.enabledPlugins && typeof settings.enabledPlugins === 'object'
    ? settings.enabledPlugins
    : {};
  settings.enabledPlugins[nativeKey] = plugin.enabled !== false;
  writeJsonFileAbsolute(CLAUDE_SETTINGS_PATH, settings, true);
}

function readDriverChannels(driver) {
  const result = typeof driver?.list === 'function' ? driver.list() : null;
  const data = result?.status === 'ok' ? result.data : result;
  return Array.isArray(data) ? data : data?.channels || [];
}

function getAllChannelsByType() {
  return {
    claude: readDriverChannels(channelsService),
    codex: readDriverChannels(codexChannelsService),
    gemini: readDriverChannels(geminiChannelsService),
    opencode: readDriverChannels(opencodeChannelsService),
    omp: readDriverChannels(ompChannelsService)
  };
}

// Build ordinary archives from finite values only. Even names, URLs, custom
// platform IDs and base64 resource files can contain credentials.
function exportDisplayPreferences() {
  const source = readJsonFileSafe(CC_UI_CONFIG_PATH) || require('./ui-config').loadUIConfig();
  const platforms = ['claude', 'codex', 'gemini', 'opencode', 'omp'];
  const preferences = {};
  if (['dark', 'light', 'auto', 'system'].includes(source.theme)) preferences.theme = source.theme;
  if (Array.isArray(source.enabledCliPlatforms)) {
    preferences.enabledCliPlatforms = source.enabledCliPlatforms.filter(key => platforms.includes(key));
  }
  for (const [group, keys] of Object.entries({
    panelVisibility: ['showChannels', 'showLogs'],
    channelBalance: ['showRemaining'],
    channelLocks: platforms
  })) {
    for (const key of keys) {
      const value = source[group]?.[key];
      if (typeof value === 'boolean') (preferences[group] ||= {})[key] = value;
    }
  }
  return preferences;
}

/**
 * 导出所有配置为JSON
 * @returns {Object} 配置导出对象
 */
function exportAllConfigs(options = {}) {
  try {
    if (options.includeSensitive !== true) {
      return {
        success: true,
        data: {
          version: CONFIG_VERSION,
          exportedAt: new Date().toISOString(),
          sensitive: false,
          data: { uiConfig: exportDisplayPreferences() }
        }
      };
    }
    if (options.confirmSensitive !== true) {
      return { success: false, message: '完整导出包含明文凭据，请明确确认' };
    }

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
    const agentsByPlatform = exportAgentsSnapshotByPlatform();
    const skillsByPlatform = exportSkillsSnapshotByPlatform();
    const commandsByPlatform = exportCommandsSnapshotByPlatform();
    const agents = agentsByPlatform.claude || [];
    const skills = skillsByPlatform.claude || [];
    const commands = commandsByPlatform.claude || [];

    // 获取 MCP 配置
    const mcpService = require('./mcp-service');
    const mcpServers = mcpService.getAllServers();

    // 获取 Plugins 配置
    const plugins = exportPluginsSnapshot();
    const pluginsByPlatform = exportPluginsSnapshotByPlatform();
    const nativeConfigs = exportNativeConfigs();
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

    const claudeSettings = readJsonFileSafe(CLAUDE_SETTINGS_PATH);
    const claudeHooks = {
      uiConfig: readJsonFileSafe(LEGACY_UI_CONFIG_PATH),
      notifyScript: readTextFileSafe(LEGACY_NOTIFY_HOOK_PATH),
      stopHook: claudeSettings?.hooks?.Stop || null
    };

    const exportData = {
      version: CONFIG_VERSION,
      sensitive: true,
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
  } catch {
    return { success: false, message: '无法读取导出配置，请检查文件和访问权限' };
  }
}

/**
 * 导出所有配置为 ZIP
 * @returns {Object} { success, data: Buffer, filename }
 */
function exportAllConfigsZip(options) {
  const result = exportAllConfigs(options);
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
    filename: `ctx-config-${exportData.sensitive ? 'sensitive-' : ''}${exportData.exportedAt.slice(0, 10)}.zip`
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

function writeSkillBackupFiles(baseDir, directory, files, { overwrite = true, preserveExistingDirectory = false } = {}) {
  const targetDir = resolveSafePath(baseDir, directory);
  if (!targetDir) return 'failed';

  if (fs.existsSync(targetDir)) {
    let stat;
    try {
      stat = fs.lstatSync(targetDir);
    } catch (err) {
      return 'failed';
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return 'skipped';
    if (!overwrite) return 'skipped';
    if (!preserveExistingDirectory) {
      try {
        fs.rmSync(targetDir, { recursive: true, force: true });
      } catch (err) {
        return 'failed';
      }
    }
  }

  if (pathHasSymlinkComponent(baseDir, targetDir)) return 'failed';
  ensureDir(targetDir);
  if (pathHasSymlinkComponent(baseDir, targetDir)) return 'failed';
  for (const file of files) {
    const filePath = resolveSafePath(targetDir, file.relativePath);
    if (!filePath) return 'failed';
    const parent = path.dirname(filePath);
    if (pathHasSymlinkComponent(targetDir, parent)) return 'failed';
    ensureDir(parent);
    if (pathHasSymlinkComponent(targetDir, parent)) return 'failed';
    try {
      if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) return 'failed';
      fs.writeFileSync(filePath, file.content);
      if (file.mode !== null && typeof fs.chmodSync === 'function') {
        fs.chmodSync(filePath, file.mode);
      }
    } catch (err) {
      return 'failed';
    }
  }
  return 'success';
}

function hasVerifiedSkillBackup(item) {
  const expectedHash = item?.artifact?.contentHash;
  const actualHash = hashSkillBackupFiles(item?.files);
  return typeof expectedHash === 'string'
    && expectedHash.length > 0
    && expectedHash === actualHash;
}

function restoreNativeSkillControlEntry({ platform, directory, targetDir, item }) {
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
    enabled: true,
    projection: {
      mode: 'native-symlink',
      sourceKey: null,
      path: null,
      state: 'enabled',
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
  if (!platform || !SKILL_PLATFORMS.includes(platform)) return 'skipped';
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

  const verified = hasVerifiedSkillBackup(item);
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
          const nativeEntry = restoreNativeSkillControlEntry({ platform, directory, targetDir, item });
          if (verified) {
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
  if (verified) {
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

// The same server-resolved operations drive preview and execution. Public changes
// contain paths and action metadata, never the imported values or the originals.
const PLAN_KEY = crypto.randomBytes(32);
const IMPORT_TYPES = [
  'configTemplates', 'channels', 'workspaces', 'favorites', 'agents', 'skills', 'commands',
  'mcpServers', 'plugins', 'markdownFiles', 'uiConfig', 'prompts', 'security', 'appConfig',
  'nativeConfigs', 'oauthCredentials', 'claudeHooks'
];

function targetDigest(target) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return null;
  const hash = crypto.createHash('sha256').update(String(stat.mode));
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(target).sort()) {
      hash.update(JSON.stringify([name, targetDigest(path.join(target, name))]));
    }
  } else if (stat.isSymbolicLink()) {
    hash.update(fs.readlinkSync(target));
  } else if (stat.isFile()) {
    hash.update(fs.readFileSync(target));
  } else {
    throw new Error('不支持的文件类型');
  }
  return hash.digest('hex');
}

function safeImportTarget(base, name) {
  if (!base || typeof name !== 'string' || name.includes('\0')) return null;
  const target = resolveSafePath(base, name);
  if (!target || fs.lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  return pathHasSymlinkComponent(base, target) ? null : target;
}

// AgentsService and CommandsService create directories in their constructors.
// Resolve user paths without instantiating either service during preview.
function resourceRoot(platform, type) {
  if (type === 'skills') return getNativeSkillRoot(platform);
  const native = NATIVE_PATHS[platform];
  if (!native) return null;
  if (native[type]) return native[type];
  if (platform !== 'opencode') return native.dir && path.join(native.dir, type);
  const modern = path.join(native.config, type);
  const legacy = path.join(native.config, type.slice(0, -1));
  return fs.existsSync(legacy) && !fs.existsSync(modern) ? legacy : modern;
}

function validDirectoryFiles(target, files) {
  return target && Array.isArray(files) && files.length > 0 && files.every(file =>
    typeof file?.content === 'string' && !file.symlink && file.type !== 'symlink'
    && (!file.encoding || Buffer.isEncoding(file.encoding)) && resolveSafePath(target, file.path));
}

function planResources(data, overwrite, add) {
  for (const [type, platforms] of [['agents', AGENT_PLATFORMS], ['commands', COMMAND_PLATFORMS], ['skills', SKILL_PLATFORMS]]) {
    const groups = normalizePlatformItems(data[type], data[type + 'ByPlatform'], platforms);
    for (const [platform, items] of Object.entries(groups)) {
      if (!items.length) continue;
      const root = resourceRoot(platform, type);
      for (const item of items) {
        if (type === 'skills') {
          const directory = normalizeSkillBackupDirectory(item.directory);
          const managed = isManagedSkillBackupItem(item);
          // Managed restore validates receipt ownership itself. Never traverse
          // a link in a parent, but let it check an existing leaf link.
          const candidate = root && resolveSafePath(root, directory);
          const managedLink = managed && !item.nativeDirectory && candidate
            && !pathHasSymlinkComponent(root, path.dirname(candidate));
          const target = managedLink ? candidate : safeImportTarget(root, directory);
          const files = decodeSkillBackupFiles(item);
          const extra = [];
          if (managed) {
            extra.push(PATHS.effectiveControlManifest);
            for (const link of item.links || []) {
              if (!SKILL_PLATFORMS.includes(link.platform)) continue;
              const dest = safeImportTarget(getNativeSkillRoot(link.platform), link.directory || directory);
              if (dest && dest !== target) extra.push(dest);
            }
          }
          add(type, platform, target, results => {
            if (managed) {
              importManagedSkillBackupItem(item, platform, new SkillService(platform), overwrite, results);
              return 'counted';
            }
            return writeSkillBackupFiles(root, directory, files, { overwrite });
          }, { extra, managedLink, invalid: !files?.length,
            // Restoring the control record does not grant ownership of existing
            // links. The managed importer checks the source key and each receipt.
            exists: managedLink && !overwrite ? false : undefined,
            reason: managed && item.scope && item.scope !== 'user' ? '仅支持用户级技能' : '' });
          continue;
        }
        const agent = type === 'agents';
        const relative = agent ? resolveAgentRelativePath(item, platform) : resolveCommandRelativePath(item, platform);
        const target = safeImportTarget(root, relative);
        add(type, platform, target, () => writeTextFileAbsolute(target,
          item.fullContent || item.content || (agent ? buildAgentContent(item) : buildCommandContent(item)), overwrite));
      }
    }
  }
}

function preferredOpenCodePath() {
  const paths = getOpenCodeConfigPaths();
  return [paths.opencodec, paths.opencode, paths.config].find(file => file && fs.existsSync(file))
    || paths.opencode || path.join(NATIVE_PATHS.opencode.config, 'opencode.json');
}

function planPlugins(data, overwrite, add) {
  const typed = Object.keys(data.pluginsByPlatform || {}).length > 0;
  if (!typed) {
    for (const plugin of data.plugins || []) {
      const native = plugin.type === 'native';
      const key = native ? plugin.id || plugin.name : plugin.directory || plugin.name;
      const target = safeImportTarget(native ? CLAUDE_PLUGINS_DIR : LEGACY_PLUGINS_DIR, key);
      const registry = native ? NATIVE_PLUGINS_REGISTRY : LEGACY_PLUGINS_REGISTRY;
      const invalid = (plugin.type && !['legacy', 'native'].includes(plugin.type)) || !validDirectoryFiles(target, plugin.files);
      add('plugins', 'claude', target, () => {
        const status = writeNativeDirectoryAbsolute(target, plugin.files, overwrite);
        if (status !== 'success') return status;
        const entries = readJsonFileSafe(registry) || {};
        const entry = plugin.registryEntry || {
          name: plugin.name, version: plugin.version, description: plugin.description,
          author: plugin.author, installedAt: new Date().toISOString()
        };
        entries[key] = native ? { ...entry, installPath: target } : entry;
        return writeJsonFileAbsolute(registry, entries, true);
      }, { invalid, extra: [registry], reason: !overwrite && readJsonFileSafe(registry)?.[key] ? '插件已登记' : '' });
    }
    return;
  }
  const groups = getPluginsByPlatformItems(data.plugins, data.pluginsByPlatform);
  for (const [platform, plugins] of Object.entries(groups)) {
    const snapshot = data.pluginsByPlatform[platform] || {};
    const control = snapshot.control || {};
    const pluginWrite = (target, run, options) => add('plugins', platform, target, run, options);
    for (const [key, target] of [['repos', PATHS.pluginRepos?.[platform]], ['marketCache', PATHS.pluginMarketCache?.[platform]]]) {
      const content = control[key]?.content;
      if (target && content) pluginWrite(target, () => writeJsonFileAbsolute(target, content, overwrite));
    }
    const isPackage = plugin => platform === 'opencode'
      ? plugin.type === 'opencode-package' || plugin.pluginType === 'npm'
      : platform === 'omp' && (plugin.type === 'omp-package' || plugin.pluginType === 'package');
    const packages = plugins.filter(isPackage);
    if (platform === 'codex' && (control.nativeConfig || plugins.length)) {
      pluginWrite(NATIVE_PATHS.codex.config, () => mergeCodexPluginConfig(snapshot, plugins, overwrite));
    } else if (platform === 'opencode' && packages.length) {
      pluginWrite(preferredOpenCodePath(), () => writeOpenCodePluginConfig(packages.map(p => p.name || p.directory).filter(Boolean), overwrite));
    } else if (platform === 'omp' && (control.nativeSettings || packages.length)) {
      pluginWrite(OMP_SETTINGS_PATH, () => writeOmpPluginSettings(plugins, snapshot, overwrite));
    }
    for (const plugin of plugins) {
      if (isPackage(plugin)) continue;
      const root = { claude: plugin.type === 'legacy' ? LEGACY_PLUGINS_DIR : CLAUDE_PLUGINS_DIR,
        codex: CODEX_PLUGINS_CACHE_DIR, opencode: getOpenCodePluginsDir(), omp: OMP_EXTENSIONS_DIR }[platform];
      const dir = root && resolvePluginImportDir(root, plugin);
      const target = dir && safeImportTarget(root, path.relative(root, dir));
      pluginWrite(target, () => importPluginToDirectory(platform, plugin, root, overwrite), {
        invalid: !validDirectoryFiles(target, plugin.files),
        extra: platform === 'claude' && overwrite ? [NATIVE_PLUGINS_REGISTRY, CLAUDE_SETTINGS_PATH] : []
      });
    }
  }
}

function planChannels(data, overwrite, add) {
  const drivers = { claude: channelsService, codex: codexChannelsService, gemini: geminiChannelsService,
    opencode: opencodeChannelsService, omp: ompChannelsService };
  for (const [platform, driver] of Object.entries(drivers)) {
    const source = data.channelsByType?.[platform] ?? (platform === 'claude' ? data.channels : []);
    if (!source?.length) continue;
    const file = PATHS.channels?.[platform];
    // Some drivers initialize channel storage from native settings when listing.
    const stored = file ? readJsonFileSafe(file) : readDriverChannels(driver);
    const current = Array.isArray(stored) ? stored : stored?.channels || [];
    const target = file || path.join(PATHS.base, 'storage', 'channels', platform + '.json');
    const matches = (a, b) => (b.id && a.id === b.id)
      || (['codex', 'opencode', 'omp'].includes(platform) && b.providerKey && a.providerKey === b.providerKey)
      || (platform === 'gemini' && b.name && a.name === b.name)
      || (['omp', 'opencode'].includes(platform) && b.name && b.baseUrl && a.name === b.name && a.baseUrl === b.baseUrl);
    const selected = [];
    const written = [];
    for (const item of source) {
      const existing = current.find(c => matches(c, item));
      const planned = add('channels', platform, target, () => {
        const result = existing ? driver.update(existing.id, { ...item, id: existing.id }) : driver.create(item);
        if (result?.success === false || (result?.status && result.status !== 'ok')) return 'failed';
        written.push(item);
        return 'success';
      }, { exists: Boolean(existing), reason: selected.some(c => matches(c, item)) ? '包内重复渠道' : '' });
      if (planned) selected.push(item);
    }
    if (!selected.length || !overwrite) continue;
    if (platform === 'omp') {
      if (typeof driver.syncManagedProviderExtension === 'function') {
        add('channels', platform, OMP_EXTENSIONS_DIR, () => {
          if (!written.length) return 'skipped';
          driver.syncManagedProviderExtension();
        });
      }
      continue;
    }
    if (Object.keys(data.nativeConfigs?.[platform] || {}).length) continue;
    const native = NATIVE_PATHS[platform];
    const dest = { claude: CLAUDE_SETTINGS_PATH, codex: native.config, gemini: native.env,
      opencode: preferredOpenCodePath() }[platform];
    add('nativeConfigs', platform, dest, () => {
      if (!written.length) return 'skipped';
      if (platform === 'codex') driver.writeMultiChannelConfig(written);
      else if (platform === 'opencode') return writeJsonFileAbsolute(dest, buildOpenCodeNativeConfig(written), true);
      else {
        const channel = findMatchingPersistedChannel(readDriverChannels(driver), pickPrimaryChannel(written), [
          (a, b) => a.name === b.name && a.baseUrl === b.baseUrl
        ]);
        if (!channel?.id) return 'skipped';
        driver.applyNativeConfig(channel.id);
      }
    }, { extra: platform === 'codex' ? [native.auth] : [] });
  }
}

function describeDifference(target, proposed, merge) {
  const { isDeepStrictEqual } = require('node:util');
  if (typeof proposed === 'string') {
    const before = fs.readFileSync(target, 'utf8');
    if (before === proposed) return { same: true };
    return { diff: `文本长度 ${before.length} → ${proposed.length}（内容已隐藏）` };
  }
  const before = readJsonFileSafe(target);
  if (!before || typeof before !== 'object' || !proposed || typeof proposed !== 'object') return {};
  let added = 0;
  let changed = 0;
  for (const key of Object.keys(proposed)) {
    if (!Object.hasOwn(before, key)) added++;
    else if (!isDeepStrictEqual(before[key], proposed[key])) changed++;
  }
  const removed = merge ? 0 : Object.keys(before).filter(key => !Object.hasOwn(proposed, key)).length;
  return {
    same: added + changed + removed === 0,
    diff: `新增 ${added} · 修改 ${changed} · 移除 ${removed} 个字段（值已隐藏）`
  };
}

function buildImportPlan(payload, overwrite) {
  const data = payload?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的导入数据格式');
  const operations = [];
  const changes = [];
  const states = new Map();
  const targets = new Set();
  function add(type, platform, target, run, options = {}) {
    const paths = [target, ...(options.extra || [])].filter(Boolean);
    const invalid = Boolean(options.invalid || !target || paths.some(file =>
      !(options.managedLink && file === target) && fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()));
    if (!invalid) {
      for (const file of paths) if (!states.has(file)) states.set(file, targetDigest(file));
    }
    const exists = options.exists ?? Boolean(states.get(target));
    const comparison = !invalid && exists && !targets.has(target) && options.proposed !== undefined
      ? describeDifference(target, options.proposed, options.merge)
      : {};
    const reason = invalid ? '无效或不安全的配置目标' : options.reason
      || (comparison.same ? '内容相同' : exists && !overwrite ? '已存在，未授权覆盖' : '');
    const action = reason ? 'skip' : exists ? 'modify' : 'create';
    changes.push({ type, platform, scope: 'user', path: target || '—', action, reason,
      diff: reason || comparison.diff || (exists ? '更新已有配置（内容已隐藏）' : '新增配置（内容已隐藏）'),
      relatedPaths: paths.slice(1) });
    operations.push({ type, action, run, invalid });
    if (!reason) for (const file of paths) targets.add(file);
    return !reason;
  }
  const configPath = name => path.join(PATHS.config, name + '.json');
  for (const template of data.configTemplates || []) {
    const existing = configTemplatesService.getTemplateById(template.id);
    add('configTemplates', 'ctx', configPath('config-templates'), () => {
      if (existing) configTemplatesService.updateCustomTemplate(template.id, template);
      else configTemplatesService.createCustomTemplate({ ...template, isBuiltin: false, importedAt: new Date().toISOString() });
    }, { exists: Boolean(existing), reason: existing?.isBuiltin ? '内置模板不可替换' : '' });
  }
  planChannels(data, overwrite, add);
  if (data.workspaces) add('workspaces', 'ctx', PATHS.workspaces || configPath('workspaces'), () => {
    require('./workspace-service').saveWorkspaces(data.workspaces);
  });
  if (data.favorites) add('favorites', 'ctx', PATHS.favorites || configPath('favorites'), () => {
    require('./favorites').saveFavorites(data.favorites);
  });
  planResources(data, overwrite, add);
  planPlugins(data, overwrite, add);
  for (const server of Object.values(data.mcpServers || {})) {
    add('mcpServers', 'ctx', PATHS.mcpServers || configPath('mcp-servers'), async () => {
      await require('./mcp-service').saveServer(server, { syncPlatforms: false });
    });
  }
  for (const [name, content] of Object.entries(data.markdownFiles || {})) {
    const target = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].includes(name) ? path.join(PATHS.base, name) : null;
    add('markdownFiles', 'ctx', target, () => writeTextFileAbsolute(target, content, overwrite), { proposed: content });
  }
  const hooks = data.claudeHooks || {};
  const ui = data.uiConfig || hooks.uiConfig;
  if (ui) add('uiConfig', 'ctx', CC_UI_CONFIG_PATH, () => { require('./ui-config').saveUIConfig(ui); },
    { proposed: ui, merge: true });
  if (data.prompts) {
    const prompts = data.prompts;
    add('prompts', 'ctx', CC_PROMPTS_PATH, async () => {
      const status = writeJsonFileAbsolute(CC_PROMPTS_PATH, prompts, overwrite);
      if (status !== 'success' || !overwrite) return status;
      const service = require('./prompts-service');
      if (prompts.activePresetId && prompts.presets?.[prompts.activePresetId]) await service.activatePreset(prompts.activePresetId);
      else await service.deactivatePrompt();
    }, { extra: overwrite ? Object.values(NATIVE_PATHS).map(p => p.prompt).filter(Boolean) : [] });
  }
  for (const [type, target] of [['security', CC_SECURITY_PATH], ['oauthCredentials', PATHS.oauthCredentials]]) {
    if (data[type]) add(type, 'ctx', target, () => writeJsonFileAbsolute(target, data[type], overwrite, { mode: 0o600 }),
      { proposed: data[type] });
  }
  if (data.appConfig) add('appConfig', 'ctx', getConfigFilePath(), () => { require('../../config/loader').saveConfig(data.appConfig); });
  const specs = getNativeConfigSpecs();
  for (const [platform, entries] of Object.entries(data.nativeConfigs || {})) {
    for (const [key, entry] of Object.entries(entries || {})) {
      const spec = Object.hasOwn(specs, platform) && Object.hasOwn(specs[platform], key) && specs[platform][key];
      const dir = spec?.format === 'directory';
      add('nativeConfigs', spec ? platform : 'unknown', spec?.path, () => writeNativeConfigAbsolute(spec, entry, overwrite), {
        invalid: dir ? entry?.content !== undefined || !validDirectoryFiles(spec.path, entry?.files) : entry?.content == null,
        proposed: !dir && spec?.format !== 'yaml' ? entry?.content : undefined
      });
    }
  }
  if (hooks.notifyScript != null) add('claudeHooks', 'claude', LEGACY_NOTIFY_HOOK_PATH,
    () => writeTextFileAbsolute(LEGACY_NOTIFY_HOOK_PATH, hooks.notifyScript, overwrite, { mode: 0o700 }));
  if (hooks.stopHook !== undefined && !data.nativeConfigs?.claude?.settings) {
    add('claudeHooks', 'claude', CLAUDE_SETTINGS_PATH, () => {
      const settings = readJsonFileSafe(CLAUDE_SETTINGS_PATH) || {};
      settings.hooks ||= {};
      if (hooks.stopHook) settings.hooks.Stop = hooks.stopHook;
      else delete settings.hooks.Stop;
      return writeJsonFileAbsolute(CLAUDE_SETTINGS_PATH, settings, overwrite);
    });
  }
  const fingerprint = crypto.createHmac('sha256', PLAN_KEY).update(JSON.stringify(payload))
    .update(JSON.stringify([overwrite, changes, [...states]])).digest('hex');
  const summary = { fingerprint, changes, overwrite,
    rollback: '写入前在本机保留原件，需手动恢复。配置迁移不是单次撤销。' };
  return { operations, summary, targets: [...targets], states };
}

function previewImport(payload, options = {}) {
  return buildImportPlan(payload, options.overwrite === true).summary;
}

function prepareImportBackup(plan) {
  const root = path.join(PATHS.storage || path.join(PATHS.base, 'storage'), 'backups', 'config-import');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const backupPath = fs.mkdtempSync(path.join(root, 'import-'));
  fs.chmodSync(backupPath, 0o700);
  const targets = plan.targets.map((target, index) => ({
    target, original: plan.states.get(target) ? String(index) : null,
    before: plan.states.get(target)
  }));
  function record(status) {
    writeJsonFileAbsolute(path.join(backupPath, 'manifest.json'), {
      status, fingerprint: plan.summary.fingerprint, targets
    }, true, { mode: 0o600 });
  }
  record('preparing');
  for (const entry of targets) {
    if (entry.original) {
      const copy = path.join(backupPath, entry.original);
      fs.cpSync(entry.target, copy, { recursive: true, verbatimSymlinks: true });
      if (targetDigest(copy) !== entry.before) throw new Error('备份校验失败');
    } else if (targetDigest(entry.target) !== null) {
      throw new Error('目标已变化');
    }
  }
  record('applying');
  return { backupPath, finish(status) {
    for (const entry of targets) entry.after = targetDigest(entry.target);
    record(status);
  } };
}

// Imports can share stores and native paths. Recompute the plan inside the
// serialized section so a queued confirmation cannot use an obsolete preview.
let importQueue = Promise.resolve();
function importConfigs(payload, options = {}) {
  const result = importQueue.then(() => applyImport(payload, options));
  importQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function applyImport(payload, options) {
  const results = Object.fromEntries(IMPORT_TYPES.map(type => [type, { success: 0, skipped: 0, failed: 0 }]));
  let plan;
  try {
    plan = buildImportPlan(payload, options.overwrite === true);
  } catch {
    return { success: false, results, message: '无效的导入数据格式或目标不可读取' };
  }
  if (options.fingerprint !== undefined && options.fingerprint !== plan.summary.fingerprint) {
    return { success: false, code: 'STALE_PLAN', results, message: '配置或目标已变化，请重新预览' };
  }
  let backup;
  try {
    if (plan.targets.length) backup = prepareImportBackup(plan);
  } catch {
    return { success: false, results, message: '无法安全备份现有配置，未执行导入。请检查权限和磁盘空间后重新预览。' };
  }
  for (const { type, action, invalid, run } of plan.operations) {
    if (action === 'skip') {
      results[type][invalid ? 'failed' : 'skipped']++;
      continue;
    }
    try {
      const status = await run(results);
      if (status !== 'counted') results[type][status || 'success']++;
    } catch {
      results[type].failed++;
    }
  }
  const partial = Object.values(results).some(result => result.failed > 0);
  try {
    backup?.finish(partial ? 'needs-review' : 'completed');
  } catch {
    return { success: false, results, backupPath: backup.backupPath, message: '导入后验证失败，请检查本机备份并手动恢复' };
  }
  return { success: true, partial, results, backupPath: backup?.backupPath, message: generateImportSummary(results) };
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
  previewImport,
  importConfigs,
  exportPlatformSnapshots,
  getPlatformKeysForType
};
