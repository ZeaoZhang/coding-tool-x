const chalk = require('chalk');
const { startServer } = require('../server');
const open = require('open');
const { loadConfig } = require('../config/loader');
const { hasHostFlag } = require('../utils/cli-flags');

async function handleUI() {
  // 检查是否为 daemon 模式（PM2 启动）
  const isDaemon = process.argv.includes('--daemon');

  // 检查是否启用 LAN 访问 (--host/--hosts 标志)
  const enableHost = hasHostFlag();
  const enableHttps = process.argv.includes('--https');
  const host = enableHost ? '0.0.0.0' : '127.0.0.1';
  const protocol = enableHttps ? 'https' : 'http';

  if (!isDaemon) {
    console.clear();
    console.log(chalk.cyan.bold('\n[NET] 启动 Coding-Tool Web UI...\n'));
    if (enableHost) {
      console.log(chalk.yellow('[WARN]  LAN 访问已启用 (--host/--hosts)\n'));
      console.log(chalk.yellow('[WARN]  LAN 模式默认禁止远程写操作，仅显式设置 CC_TOOL_ALLOW_REMOTE_WRITE=true 才允许\n'));
    }
    if (enableHttps) {
      console.log(chalk.yellow('[LOCK] 已启用本地 HTTPS 模式 (--https)\n'));
    }
  }

  // 从配置加载端口
  const config = loadConfig();
  const port = config.ports?.webUI || 19999;
  const url = `${protocol}://localhost:${port}`;

  try {
    const server = await startServer(port, host, { useHttps: enableHttps });

    // 自动打开浏览器（仅非 daemon 模式）
    if (!isDaemon) {
      const timer = setTimeout(async () => {
        try {
          await open(url);
          console.log(chalk.green(`[OK] 已在浏览器中打开: ${url}\n`));
        } catch (err) {
          console.log(chalk.yellow(`[TIP] 请手动打开: ${url}\n`));
        }
      }, 1000);
      server.once('close', () => clearTimeout(timer));
      console.log(chalk.gray('按 Ctrl+C 停止服务器'));
    } else {
      // Daemon 模式：保持运行
      console.log(chalk.green(`[OK] Coding-Tool 服务已在后台启动 (${protocol.toUpperCase()} 端口: ${port})`));
    }
    return server;

  } catch (error) {
    console.error(chalk.red('启动服务器失败:'), error.message);
    throw error;
  }
}

module.exports = { handleUI };
