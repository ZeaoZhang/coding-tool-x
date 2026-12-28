const fs = require('fs');
const { PATHS, NATIVE_PATHS } = require('./config/paths');
const { loadConfig } = require('./config/loader');
const { isPortInUse } = require('./utils/port-helper');
const { recordChange, watchResource, stageNative } = require('./server/services/restore-service');

function parseObject(content, label) {
  try {
    const value = JSON.parse(content);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // JSON 解析异常可能包含凭据。
  }
  throw new Error(`Claude ${label} 格式无效，未恢复配置`);
}

function readSettings(content, label) {
  const settings = parseObject(content, label);
  if ('env' in settings && (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env))) {
    throw new Error(`Claude ${label} 的 env 格式无效`);
  }
  return settings;
}

function restoreField(target, source, field) {
  if (source && Object.hasOwn(source, field)) target[field] = source[field];
  else delete target[field];
}

function channelForDirectMode(marker) {
  const file = PATHS.channels.claude;
  if (!marker || !fs.existsSync(file)) return null;
  const { activeChannelId } = parseObject(marker, '激活渠道记录');
  if (!activeChannelId || !fs.lstatSync(file).isFile()) return null;
  const { channels } = parseObject(fs.readFileSync(file), '渠道配置');
  const channel = Array.isArray(channels) && channels.find(ch => ch?.id === activeChannelId);
  if (!channel || channel.enabled === false || typeof channel.apiKey !== 'string' || !channel.apiKey.trim() ||
      channel.apiKey === 'PROXY_KEY' || !URL.canParse(channel.baseUrl)) return null;
  const url = new URL(channel.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || /^(?:127\.|localhost$|\[::1\]$)/.test(url.hostname)) return null;
  return channel;
}

async function resetConfig() {
  const { settings, settingsBackup } = NATIVE_PATHS.claude;
  const markerPath = PATHS.activeChannel.claude;
  const port = loadConfig().ports?.proxy || 20088;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Claude 代理端口无效，请检查 ctx port');
  const endpoint = `http://127.0.0.1:${port}`;
  const { getProxyStatus, stopProxyServer } = require('./platforms/drivers/claude/proxy-implementation');
  if (getProxyStatus().running) {
    const stopped = await stopProxyServer();
    if (!stopped?.success || getProxyStatus().running) throw new Error('Claude 代理停止失败，未恢复配置');
  }
  if (await isPortInUse(port)) {
    throw new Error(`Claude 端口 ${port} 仍被占用，未结束其他进程。请先检查 ctx claude status 或 ctx port`);
  }

  const { result } = recordChange('reset', () => {
    const marker = watchResource('claude', markerPath).bytes;
    const current = watchResource('claude', settings).bytes;
    const backup = watchResource('claude', settingsBackup).bytes;
    if (!current) throw new Error('未找到 Claude settings.json，未恢复配置');
    const config = readSettings(current, 'settings.json');
    const env = config.env;
    if (env?.ANTHROPIC_BASE_URL !== endpoint || env.ANTHROPIC_API_KEY !== 'PROXY_KEY') {
      if (backup || marker || env?.ANTHROPIC_API_KEY === 'PROXY_KEY' || env?.ANTHROPIC_BASE_URL === endpoint) {
        throw new Error('无法确认 Claude 配置仍由 CTX 托管，已保留当前配置。请检查 ctx restore --list');
      }
      return 'unchanged';
    }
    if (config.apiKeyHelper && !["echo 'PROXY_KEY'", 'cmd /c echo PROXY_KEY'].includes(config.apiKeyHelper)) {
      throw new Error('Claude apiKeyHelper 已变化，未覆盖用户配置');
    }
    if (backup) {
      const original = readSettings(backup, '备份');
      if (original.env?.ANTHROPIC_API_KEY === 'PROXY_KEY' || original.env?.ANTHROPIC_BASE_URL === endpoint) {
        throw new Error('Claude 备份仍指向代理，无法恢复');
      }
      // 只还原 CTX 接管的字段，不撤销后续的权限、Hooks 等用户编辑。
      restoreField(env, original.env, 'ANTHROPIC_BASE_URL');
      restoreField(env, original.env, 'ANTHROPIC_API_KEY');
      restoreField(config, original, 'apiKeyHelper');
      if (!original.env && !Object.keys(env).length) delete config.env;
    } else {
      const channel = channelForDirectMode(marker);
      if (!channel) throw new Error('Claude 缺少有效备份或可用的激活渠道，代理配置未清除。请检查 ctx restore --list');
      env.ANTHROPIC_BASE_URL = channel.baseUrl;
      env.ANTHROPIC_API_KEY = channel.apiKey;
      // 不把渠道密钥拼入可执行的 shell 命令。
      delete config.apiKeyHelper;
    }
    stageNative('claude', settings, JSON.stringify(config, null, 2), 0o600);
    if (backup) stageNative('claude', settingsBackup, null);
    if (marker) stageNative('claude', markerPath, null);
    return backup ? 'restored' : 'direct';
  }, { source: 'cli' });

  if (result === 'unchanged') {
    console.log('Claude 当前未使用 CTX 代理，无需恢复，未修改配置。');
    return;
  }
  console.log(result === 'restored'
    ? '[OK] 已从备份恢复 Claude Code 的代理设置。'
    : '[OK] 无原始备份，Claude Code 已改为当前激活渠道直连，未还原历史配置。');
}

module.exports = { resetConfig };
