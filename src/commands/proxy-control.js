const chalk = require('chalk');
const http = require('http');
const { loadConfig } = require('../config/loader');
const { normalizePlatformKey } = require('../shared/platforms');

function getDefaultRegistry() {
  return require('../platforms/runtime').getPlatformRegistry();
}

function getSupportedPlatformKeys(registry = getDefaultRegistry()) {
  if (!registry || typeof registry.list !== 'function') return [];
  return registry.list().map(platform => platform && platform.key).filter(Boolean);
}

function getPlatformInfo(channel, registry = getDefaultRegistry()) {
  const key = normalizePlatformKey(channel);
  const definition = registry && typeof registry.resolve === 'function'
    ? registry.resolve(key)
    : null;
  if (!definition) return null;

  const labels = definition.proxyLabels && typeof definition.proxyLabels === 'object'
    ? definition.proxyLabels
    : {};
  const configuredPath = definition.apiBasePath || `/api/platforms/${key}`;
  const aompPath = configuredPath.replace(/\/+$/, '').endsWith('/proxy')
    ? configuredPath.replace(/\/+$/, '')
    : `${configuredPath.replace(/\/+$/, '')}/proxy`;
  return {
    ...labels,
    key,
    name: definition.label || definition.title || key,
    icon: labels.icon || '[*]',
    aompPath,
    defaultPort: definition.defaultPort,
    portKey: definition.portKey,
    managedProviderConfig: definition.proxyMode === 'managed'
  };
}

function createHttpRequest(loadConfigImpl = loadConfig) {
  return function request(method, requestPath, data = null) {
    const config = loadConfigImpl();
    const port = config.ports?.webUI || 19999;
    const useHttps = config.useHttps || process.argv.includes('--https');

    return new Promise((resolve, reject) => {
      const postData = data ? JSON.stringify(data) : null;
      const options = {
        hostname: '127.0.0.1',
        port,
        path: requestPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(postData && { 'Content-Length': Buffer.byteLength(postData) })
        },
        timeout: 5000
      };

      if (useHttps) {
        // 仅信任本机 CTX 证书；不为查询状态生成或更换证书。
        const { PATHS } = require('../config/paths');
        const certificate = require('path').join(PATHS.config, 'https', 'localhost-cert.pem');
        options.ca = require('fs').readFileSync(certificate);
      }
      const transport = useHttps ? require('https') : http;
      const req = transport.request(options, (res) => {
        let responseData = '';
        res.on('error', reject);

        res.on('data', (chunk) => {
          responseData += chunk;
        });

        res.on('end', () => {
          try {
            const json = JSON.parse(responseData);
            resolve({ data: json, status: res.statusCode });
          } catch (err) {
            reject(new Error('Invalid JSON response'));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      if (postData) req.write(postData);
      req.end();
    });
  };
}

function createProxyControl({ registry = getDefaultRegistry(), httpRequest: request, loadConfig: loadConfigImpl } = {}) {
  const requestImpl = request || createHttpRequest(loadConfigImpl || loadConfig);

  function resolve(channel) {
    const info = getPlatformInfo(channel, registry);
    if (!info) {
      const error = new Error(`Invalid platform: ${channel}`);
      error.code = 'INVALID_PLATFORM';
      throw error;
    }
    return info;
  }

  async function send(channel, action) {
    const info = resolve(channel);
    const read = action === 'status';
    const response = await requestImpl(read ? 'GET' : 'POST', `${info.aompPath}/${action}`);
    const payload = response.data;
    const state = payload?.proxy || payload;
    if (!(response.status >= 200 && response.status < 300) || payload?.error ||
        payload?.success === false || (payload?.status && payload.status !== 'ok') ||
        (read ? typeof state?.running !== 'boolean' : payload?.success !== true)) {
      const reason = payload?.error?.error || payload?.error?.message || payload?.message || payload?.error;
      throw new Error(`${info.name} ${action} 失败: ${reason || `无效响应 (HTTP ${response.status})`}`);
    }
    return { info, response };
  }

  async function stop(channel) {
    const result = await send(channel, 'stop');
    const { response } = await send(channel, 'status');
    if ((response.data.proxy || response.data).running) {
      throw new Error(`${result.info.name} 代理仍在运行，停止失败`);
    }
    return result;
  }

  return {
    resolve,
    start: channel => send(channel, 'start'),
    stop,
    status: channel => send(channel, 'status'),
    async restart(channel) {
      await stop(channel);
      return send(channel, 'start');
    }
  };
}

async function runProxyCommand(action, channel, dependencies) {
  const control = createProxyControl(dependencies);
  try {
    // 先检查所选平台的状态，不能把其他平台的可用性当作成功依据。
    const { info, response } = await control.status(channel);
    const state = response.data.proxy || response.data;
    if (action === 'status') {
      console.log(chalk.cyan(getServiceLabel(info)));
      console.log(state.running
        ? chalk.green(`[OK] ${info.runningText || '运行中'}`)
        : chalk.gray('[STOP] 未运行'));
      if (state.running && state.port) console.log(`${info.portLabel || '端口'}: ${state.port}`);
      if (state.running && state.runtime) console.log(`运行时长: ${formatRuntime(state.runtime)}`);
      return;
    }

    const result = await control[action](channel);
    if (action === 'stop') {
      console.log(chalk.green(`[OK] ${info.stoppedMessage || `${getServiceLabel(info)}已停止`}`));
      return;
    }
    const check = await control.status(channel);
    const current = check.response.data.proxy || check.response.data;
    if (!current.running) throw new Error(`${getServiceLabel(info)}未运行`);
    console.log(chalk.green(`[OK] ${info.startedMessage || `${getServiceLabel(info)}已启动`}`));
    const port = current.port || result.response.data.port;
    if (port) console.log(`${info.portLabel || '代理端口'}: ${port}`);
  } catch (error) {
    if (error.code === 'ECONNREFUSED') {
      throw new Error('无法连接到 UI 服务，请先运行 ctx ui 或 ctx start');
    }
    if (error.code === 'INVALID_PLATFORM') {
      throw new Error(`无效的平台: ${channel}，支持的平台: ${getSupportedPlatformKeys(dependencies?.registry).join(', ')}`);
    }
    throw error;
  }
}

function handleProxyStart(channel, dependencies) {
  return runProxyCommand('start', channel, dependencies);
}

function handleProxyStop(channel, dependencies) {
  return runProxyCommand('stop', channel, dependencies);
}

function handleProxyRestart(channel, dependencies) {
  return runProxyCommand('restart', channel, dependencies);
}

function handleProxyStatus(channel, dependencies) {
  return runProxyCommand('status', channel, dependencies);
}

function getServiceLabel(channelInfo) {
  return channelInfo.serviceLabel || `${channelInfo.name} 代理服务`;
}

function formatRuntime(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    return `${days}天 ${hours % 24}小时`;
  } else if (hours > 0) {
    return `${hours}小时 ${minutes % 60}分钟`;
  } else if (minutes > 0) {
    return `${minutes}分钟`;
  }
  return `${seconds}秒`;
}

module.exports = {
  handleProxyStart,
  handleProxyStop,
  handleProxyRestart,
  handleProxyStatus,
  createProxyControl,
  _test: {
    createHttpRequest,
    getPlatformInfo,
    getSupportedPlatformKeys,
    formatRuntime
  }
};
