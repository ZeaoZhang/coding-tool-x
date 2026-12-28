const http = require('http');
const https = require('https');
const express = require('express');
const path = require('path');
const chalk = require('chalk');
const { loadConfig } = require('../config/loader');
const { PATHS, ensureStorageDirMigrated } = require('../config/paths');
const { startWebSocketServer: attachWebSocketServer, stopWebSocketServer } = require('./websocket-server');
const { attachServerShutdownHandling, expediteServerShutdown } = require('./services/server-shutdown');
const { isPortInUse } = require('../utils/port-helper');
const { unwrapDriverResult } = require('../shared/driver-result');
const {
  createRemoteMutationGuard,
  isRemoteMutationAllowedByEnv,
  createSameOriginGuard
} = require('./services/network-access');
const { createApiRequestLogger } = require('./services/request-logger');
const { inspectWebBuildState, ensureWebDistReady } = require('./services/web-build');
const { ensureHttpsCredentials } = require('./services/https-cert');
const fs = require('fs');

function portConflict(port) {
  return Object.assign(new Error(`端口 ${port} 已被占用，未结束任何进程。请运行 ctx port 更换端口`), {
    code: 'EADDRINUSE'
  });
}

async function startServer(port, host = '127.0.0.1', options = {}) {
  ensureStorageDirMigrated();
  const config = loadConfig();
  // 使用配置的端口，如果没有传入参数
  if (!port) {
    port = config.ports?.webUI || 19999;
  }

  if (await isPortInUse(port, host)) throw portConflict(port);

  const webBuildState = inspectWebBuildState();
  if (webBuildState.needsBuild) {
    const reasonText = webBuildState.reason === 'dist-missing'
      ? '缺少 Web UI 静态资源'
      : '检测到 Web UI 静态资源已过期';
    console.log(chalk.cyan(`[BUILD] ${reasonText}，正在重新构建...`));

    const buildResult = await ensureWebDistReady({ state: webBuildState });
    if (buildResult.built) {
      console.log(chalk.green('[OK] Web UI 静态资源已更新\n'));
    }
  }

  const app = express();
  const useHttps = options.useHttps === true || process.argv.includes('--https');
  const lanMode = host === '0.0.0.0';
  const allowRemoteMutation = isRemoteMutationAllowedByEnv(process.env);

  // Middleware
  app.use(express.json({ limit: '100mb' }));
  app.use(express.urlencoded({ limit: '100mb', extended: true }));

  // CORS for development
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  // API 请求日志（由 CC_TOOL_LOG_API_REQUESTS=true 环境变量控制，默认关闭）
  app.use('/api', createApiRequestLogger());

  if (lanMode) {
    app.use('/api', createRemoteMutationGuard({
      enabled: true,
      allowRemoteMutation,
      message: 'LAN 模式下远程写操作已被 CC_TOOL_ALLOW_REMOTE_WRITE=false 禁止。'
    }));

  }
  app.use(['/api/skills', '/api/project-config', '/api/mcp', '/api/config-registry'], createSameOriginGuard({
    enabled: true,
    message: 'Skill/MCP/project configuration requires same-origin access.'
  }));

  app.use('/api/restore', createSameOriginGuard({ enabled: true }), require('./api/restore'));
  app.use('/api/discovery', require('./api/discovery'));
  app.use('/api/hooks', require('./api/hooks'));

  const { getPlatformContext } = require('./platform-context');
  const platformContext = getPlatformContext({ dependencies: { config } });
  app.use('/api/platforms', require('./api/platforms')({
    ...platformContext,
    config
  }));
  app.use('/api', require('./api/platform-routes')({
    ...platformContext,
    config
  }));

  app.use('/api/aliases', require('./api/aliases')());
  app.use('/api/favorites', require('./api/favorites'));
  app.use('/api/ui-config', require('./api/ui-config'));
  app.use('/api/channel-balances', require('./api/channel-balances'));
  app.use('/api/security', require('./api/security'));
  app.use('/api/settings', require('./api/settings'));
  app.use('/api/config', require('./api/config'));
  app.use('/api/convert', require('./api/convert'));
  app.use('/api/statistics', require('./api/statistics'));
  app.use('/api/pm2-autostart', require('./api/pm2-autostart')());
  app.use('/api/dashboard', require('./api/dashboard'));
  app.use('/api/mcp', require('./api/mcp'));
  app.use('/api/prompts', require('./api/prompts'));
  app.use('/api/env', require('./api/env'));
  app.use('/api/skills', require('./api/skills'));
  app.use('/api/project-config', require('./api/project-config'));

  // Claude Code 专有功能 API
  app.use('/api/commands', require('./api/commands'));
  app.use('/api/agents', require('./api/agents'));
  app.use('/api/plugins', require('./api/plugins'));

  // 工作区 API
  app.use('/api/workspaces', require('./api/workspaces'));

  // 配置模板 API
  app.use('/api/config-templates', require('./api/config-templates'));

  // 配置导出/导入 API
  app.use('/api/config-export', require('./api/config-export'));
  app.use('/api/oauth-credentials', require('./api/oauth-credentials'));

  // 配置同步 API
  app.use('/api/config-sync', require('./api/config-sync'));

  // 配置注册表 API (集中管理 skills/commands/agents/plugins 的启用/禁用)
  app.use('/api/config-registry', require('./api/config-registry'));


  // Serve static files in production
  const distPath = path.join(__dirname, '../../dist/web');
  if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Start server（确保监听成功后才返回，避免命令误报“已启动”）
  const server = useHttps ? https.createServer(ensureHttpsCredentials(), app) : http.createServer(app);
  attachServerShutdownHandling(server);
  await new Promise((resolve, reject) => {
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };

    const onError = (err) => {
      server.off('listening', onListening);
      reject(err.code === 'EADDRINUSE' ? portConflict(port) : err);
    };

    server.once('listening', onListening);
    server.once('error', onError);
    server.listen(port, host);
  });

  console.log(`\n[START] Coding-Tool Web UI running at:`);
  const protocol = useHttps ? 'https' : 'http';
  const wsProtocol = useHttps ? 'wss' : 'ws';
  if (host === '0.0.0.0') {
    console.log(chalk.yellow(`   [WARN]  警告: 服务正在监听所有网络接口 (LAN 可访问)`));
    console.log(`   ${protocol}://localhost:${port}`);
    console.log(chalk.gray(`   ${protocol}://<your-ip>:${port} (LAN 访问)`));
  } else {
    console.log(`   ${protocol}://localhost:${port}`);
  }

  // 附加 WebSocket 服务器到同一个端口
  attachWebSocketServer(server, { host });
  console.log(`   ${wsProtocol}://localhost:${port}/ws\n`);

  if (useHttps) {
    console.log(chalk.gray('   [TIP] 首次访问自签名证书时，浏览器可能会提示手动信任本地证书'));
  }

  if (host === '0.0.0.0') {
    if (allowRemoteMutation) {
      console.log(chalk.yellow('   [WARN]  LAN 远程写操作已启用（显式授权）'));
      console.log(chalk.gray('   默认远程写操作关闭；如需关闭显式授权，请移除 CC_TOOL_ALLOW_REMOTE_WRITE=true'));
    } else {
      console.log(chalk.yellow('   [LOCK] 已启用 LAN 安全保护：远程写操作默认关闭'));
    }
  }
  // 等待恢复结束，避免信号处理与启动事务交错执行。
  await autoRestoreProxies({ ...platformContext, config });

  return server;
}

function readRecord(file, fsImpl) {
  if (!fsImpl.lstatSync(file).isFile()) throw new Error('无效的托管记录');
  return JSON.parse(fsImpl.readFileSync(file, 'utf8'));
}

// OMP 的动态路由由网关密钥、渠道和路由组共同决定。仅有 ctx- 前缀
// 或 active 文件不能证明可接管整套 models.yml。
function ownsOmpGateway(marker, port, fsImpl) {
  const { gateway } = marker;
  if (marker.version !== 2 || gateway?.host !== '127.0.0.1' || gateway.port !== port ||
      !gateway.secret || typeof gateway.secret !== 'string') return false;
  if (fsImpl.existsSync(PATHS.ompGatewaySecret) &&
      fsImpl.readFileSync(PATHS.ompGatewaySecret, 'utf8').trim() !== gateway.secret) return false;

  const { getEnabledChannels } = require('../platforms/drivers/omp/channels-implementation');
  const { prepareManagedOmpChannels } = require('../platforms/drivers/omp/gateway-routing');
  const { isDeepStrictEqual } = require('util');
  const { readModelsConfig, buildProviderEntry, isManagedProviderId, getManagedProviderId, readOmpSettingsConfig } =
    require('../platforms/drivers/omp/native-config-implementation');
  const paths = require('../platforms/drivers/omp/config').getOmpPaths(process.env, { resolveRuntime: false });
  const visibility = readRecord(paths.managedVisibilityState, fsImpl);
  const settings = readOmpSettingsConfig(paths.settings);
  if (visibility.active !== true || visibility.settingsPath !== paths.settings ||
      !isDeepStrictEqual(visibility.managedEnabledModelsForSettings, settings.enabledModels) ||
      !isDeepStrictEqual(visibility.applied?.modelRoles, settings.modelRoles) ||
      !isDeepStrictEqual(visibility.applied?.retryFallbackChains, settings.retry?.fallbackChains)) return false;
  const channels = getEnabledChannels();
  if (marker.activeChannelId && !channels.some(channel => channel.id === marker.activeChannelId)) return false;
  const { managedChannels } = prepareManagedOmpChannels(channels, gateway);
  const { providers } = readModelsConfig();
  if (!managedChannels.length || Object.keys(providers).filter(isManagedProviderId).length !== managedChannels.length) return false;
  return managedChannels.every(channel => {
    const entry = providers[getManagedProviderId(channel)];
    return isDeepStrictEqual(entry, buildProviderEntry(channel));
  });
}

function ownsProxyTarget(platform, runtime, config, fsImpl) {
  const { key, portKey, defaultPort } = platform;
  const port = config.ports?.[portKey] ?? defaultPort;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  const marker = readRecord(PATHS.activeChannel[key], fsImpl);
  if (key === 'omp') return ownsOmpGateway(marker, port, fsImpl);
  if (!marker?.activeChannelId) return false;
  const { channels } = readRecord(PATHS.channels[key], fsImpl);
  if (!channels.some(ch => ch.id === marker.activeChannelId && ch.enabled !== false)) return false;
  const native = runtime.getDriver(key, 'nativeConfig');
  const base = `http://127.0.0.1:${port}`;
  switch (key) {
    case 'claude': {
      const { env } = native.readSettings();
      return env?.ANTHROPIC_BASE_URL === base && env.ANTHROPIC_API_KEY === 'PROXY_KEY';
    }
    case 'codex': {
      const current = native.readConfig();
      const provider = current.model_providers?.['cc-proxy'];
      return current.model_provider === 'cc-proxy' && provider?.base_url === `${base}/v1` &&
        provider.env_key === 'CC_PROXY_KEY';
    }
    case 'gemini': {
      const env = native.readEnv();
      return env.GOOGLE_GEMINI_BASE_URL === base && env.GEMINI_API_KEY === 'PROXY_KEY' &&
        native.readSettings()?.security?.auth?.selectedType === 'gemini-api-key';
    }
    case 'opencode': {
      const current = native.readConfig(native.selectConfigPath());
      const selected = current.model?.split('/')[0];
      const options = current.provider?.[selected || 'ctx-proxy']?.options;
      return options?.baseURL === `${base}/v1` && options.apiKey === 'PROXY_KEY';
    }
    default:
      return false;
  }
}

async function autoRestoreProxies({ registry, runtime, config, fsImpl = fs } = {}) {
  const resolvedRegistry = registry || require('../platforms/runtime').getPlatformRegistry();
  const resolvedRuntime = runtime || require('../platforms/runtime').getPlatformRuntime();
  const resolvedConfig = config || loadConfig();
  for (const platform of resolvedRegistry.list({ enabledOnly: true })) {
    const key = platform.key;
    const marker = PATHS.activeChannel?.[key];
    if (!marker || !fsImpl.existsSync(marker)) continue;
    const label = platform.label || key;
    let owned = false;
    try {
      owned = ownsProxyTarget(platform, resolvedRuntime, resolvedConfig, fsImpl);
    } catch {
      // JSON/YAML 解析异常可能含凭据；只报告无法验证，不打印原文。
    }
    if (!owned) {
      console.warn(chalk.yellow(`[WARN] ${label} 无法验证托管记录与原生指向，跳过自动恢复。请检查 ctx restore --list`));
      continue;
    }
    try {
      const driver = resolvedRuntime.getDriver(key, 'proxy');
      const result = unwrapDriverResult(await driver.restoreOnBoot({ config: resolvedConfig }));
      const status = unwrapDriverResult(await driver.status());
      if (result?.success === false || !status?.running || status.port !== (resolvedConfig.ports?.[platform.portKey] ?? platform.defaultPort)) {
        throw new Error('代理状态与托管配置不符');
      }
      console.log(chalk.green(`[OK] ${label} 已恢复，端口: ${status.port}`));
    } catch (error) {
      console.error(chalk.red(`[ERROR] ${label} 代理恢复失败: ${error.message}。请检查 ctx port 和 ctx restore --list`));
    }
  }
}

async function stopServer(server) {
  const closed = new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  const timer = expediteServerShutdown(server, { forceAfterMs: 3000 });
  try {
    stopWebSocketServer();
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

// 只停止 driver 本进程持有的监听器。其他进程的端口和遗留标记不是运行证据。
async function stopOwnedProxies({ preserveManagedMode = false } = {}) {
  const { getPlatformRuntime, getPlatformRegistry } = require('../platforms/runtime');
  const runtime = getPlatformRuntime();
  const failures = [];
  await Promise.all(getPlatformRegistry().list().map(async platform => {
    const { key } = platform;
    try {
      const driver = runtime.getDriver(key, 'proxy');
      if (typeof driver?.status !== 'function') return;
      const state = unwrapDriverResult(await driver.status());
      if (state?.running !== true) return;
      let preserve = preserveManagedMode;
      if (key === 'omp' && !preserve) {
        try {
          preserve = !ownsProxyTarget(platform, runtime, loadConfig(), fs);
        } catch {
          preserve = true;
        }
        if (preserve) failures.push('OMP 原生配置已变化，未覆盖。请检查 ctx restore --list');
      }
      const result = unwrapDriverResult(await driver.stop({ forceAfterMs: 1500, preserveManagedMode: preserve }));
      const after = unwrapDriverResult(await driver.status());
      if (result?.success !== true || after?.running !== false) throw new Error('未确认代理已停止');
    } catch (error) {
      failures.push(`${key}: ${error.message}`);
    }
  }));
  if (failures.length) throw new Error(failures.join('；'));
}

module.exports = {
  startServer,
  stopServer,
  stopOwnedProxies,
  _test: { autoRestoreProxies }
};
