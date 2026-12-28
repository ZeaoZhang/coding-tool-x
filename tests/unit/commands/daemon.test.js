'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
let logs;
function managed(pid = 1234) {
  return {
    name: 'cc-tool', pid, pm_id: 0,
    pm2_env: {
      pm_exec_path: require.resolve('../../../src/index'),
      args: ['ui', '--daemon'],
      status: pid ? 'online' : 'stopped',
      CC_TOOL_PORT: '19999'
    }
  };
}
const PM2_PATH = require.resolve('pm2');
const CONFIG_PATH = require.resolve('../../../src/config/loader');
const PATHS_PATH = require.resolve('../../../src/config/paths');
const PORT_HELPER_PATH = require.resolve('../../../src/utils/port-helper');
const MODULE_PATH = require.resolve('../../../src/commands/daemon');

let processList;
let pm2Mock;
let loadConfig;
let findProcessByPort;
let killProcessByPort;
let waitForPortRelease;
let getPortToolIssue;
let formatPortToolIssue;
let daemon;
let logSpy;
let errorSpy;

function loadModule() {
  delete require.cache[MODULE_PATH];
  daemon = require('../../../src/commands/daemon');
}

beforeEach(() => {
  processList = [];
  logs = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-daemon-'));

  pm2Mock = {
    connect: vi.fn((cb) => cb(null)),
    disconnect: vi.fn(),
    list: vi.fn((cb) => cb(null, processList)),
    stop: vi.fn((id, cb) => {
      processList = [managed(0)];
      cb(null);
    }),
    start: vi.fn((options, cb) => cb(null)),
    delete: vi.fn((id, cb) => {
      processList = [];
      cb(null);
    }),
    dump: vi.fn((force, cb) => {
      const callback = typeof force === 'function' ? force : cb;
      callback && callback(null);
    })
  };

  loadConfig = vi.fn(() => ({
    ports: {
      webUI: 19999,
      proxy: 20088,
      codexProxy: 20089,
      geminiProxy: 20090,
      opencodeProxy: 20091,
      ompProxy: 20092
    }
  }));

  findProcessByPort = vi.fn(() => ['1234']);
  killProcessByPort = vi.fn(() => false);
  waitForPortRelease = vi.fn(() => Promise.resolve(true));
  getPortToolIssue = vi.fn(() => null);
  formatPortToolIssue = vi.fn(() => []);

  require.cache[PM2_PATH] = {
    id: PM2_PATH,
    filename: PM2_PATH,
    loaded: true,
    exports: pm2Mock
  };
  require.cache[CONFIG_PATH] = {
    id: CONFIG_PATH,
    filename: CONFIG_PATH,
    loaded: true,
    exports: { loadConfig }
  };
  require.cache[PATHS_PATH] = {
    id: PATHS_PATH,
    filename: PATHS_PATH,
    loaded: true,
      exports: {
      PATHS: {
        logs,
        activeChannel: {
          claude: '/tmp/channels/claude.json',
          codex: '/tmp/channels/codex.json',
          gemini: '/tmp/channels/gemini.json',
          opencode: '/tmp/channels/opencode.json',
          omp: '/tmp/channels/omp.json'
        }
      },
      ensureStorageDirMigrated: vi.fn()
    }
  };
  require.cache[PORT_HELPER_PATH] = {
    id: PORT_HELPER_PATH,
    filename: PORT_HELPER_PATH,
    loaded: true,
    exports: {
      isPortInUse: vi.fn(async () => false),
      findProcessByPort,
      killProcessByPort,
      waitForPortRelease,
      getPortToolIssue,
      formatPortToolIssue
    }
  };

  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

  loadModule();
});

afterEach(() => {
  fs.rmSync(logs, { force: true, recursive: true });
  logSpy.mockRestore();
  errorSpy.mockRestore();
  [
    MODULE_PATH,
    PM2_PATH,
    CONFIG_PATH,
    PATHS_PATH,
    PORT_HELPER_PATH
  ].forEach((mod) => {
    delete require.cache[mod];
  });
});

describe('daemon handleStop', () => {
  test('stops pm2-managed process and dumps state when service is online', async () => {
    processList = [managed()];

    await daemon.handleStop();

    expect(pm2Mock.stop).toHaveBeenCalledWith(0, expect.any(Function));
    expect(pm2Mock.delete).toHaveBeenCalledWith(0, expect.any(Function));
    expect(pm2Mock.dump).toHaveBeenCalledWith(true, expect.any(Function));
    expect(pm2Mock.disconnect).toHaveBeenCalled();
    expect(killProcessByPort).not.toHaveBeenCalled();
  });

  test('forces pm2 dump after deleting the last process to clear stale startup state', async () => {
    processList = [managed(0)];
    pm2Mock.dump.mockImplementation((force, cb) => {
      cb(force ? null : new Error('Process list empty, cannot save empty list'));
    });

    await daemon.handleStop();

    expect(pm2Mock.delete).toHaveBeenCalledWith(0, expect.any(Function));
    expect(pm2Mock.dump).toHaveBeenCalledWith(true, expect.any(Function));
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('Process list empty'));
  });

  test.each([{ records: [] }, { records: [managed(0)] }])('does not take over an occupied port on restart', async ({ records }) => {
    processList = records;
    waitForPortRelease.mockResolvedValueOnce(false);
    await expect(daemon.handleRestart()).rejects.toThrow(/19999.*ctx port/);
    expect(killProcessByPort).not.toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('服务已停止'));
  });

  test.each([
    { name: 'cc-tool', pid: 1234, pm2_env: { status: 'online' } },
    { ...managed(), pm2_env: { ...managed().pm2_env, pm_exec_path: '/another/src/index.js' } },
    { ...managed(), pm2_env: { ...managed().pm2_env, args: ['ui'] } },
    managed(9876)
  ])('never controls an unverified PM2 process: %j', async (record) => {
    processList = [record];
    await expect(daemon.handleRestart()).rejects.toThrow();
    expect(pm2Mock.stop).not.toHaveBeenCalled();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
    expect(pm2Mock.disconnect).toHaveBeenCalled();
  });

  test('an application without the instance receipt cannot claim the daemon PID', async () => {
    const proc = managed();
    proc.pm2_env.CC_TOOL_INSTANCE_ID = require('crypto').randomUUID();
    processList = [proc];
    await expect(daemon.handleStop()).rejects.toThrow();
    expect(pm2Mock.stop).not.toHaveBeenCalled();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
  });

  test('a stop without a child cleanup acknowledgement prevents restart', async () => {
    const proc = managed();
    const token = require('crypto').randomUUID();
    proc.pm2_env.CC_TOOL_INSTANCE_ID = token;
    processList = [proc];
    fs.writeFileSync(path.join(logs, `daemon-${token}.json`), JSON.stringify({ pid: 1234, state: 'ready' }));
    await expect(daemon.handleRestart()).rejects.toThrow(/安全退出/);
    expect(pm2Mock.delete).not.toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
  });

  test('PM2 records with different IDs are never deleted after a status transition', async () => {
    processList = [managed()];
    pm2Mock.stop.mockImplementation((id, cb) => {
      processList = [{ ...managed(0), pm_id: 7 }];
      cb(null);
    });
    await expect(daemon.handleStop()).rejects.toThrow();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
  });

  test('a conflict during startup does not perform cleanup by name', async () => {
    pm2Mock.start.mockImplementation((options, cb) => {
      processList = [{ ...managed(0), pm2_env: { status: 'errored' } }];
      cb(null);
    });
    await expect(daemon.handleStart()).rejects.toThrow();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
  });

  test('an error deleting a managed PM2 record fails the restart', async () => {
    processList = [managed()];
    pm2Mock.delete.mockImplementation((id, cb) => cb(new Error('delete failed')));
    await expect(daemon.handleRestart()).rejects.toThrow('delete failed');
    expect(pm2Mock.start).not.toHaveBeenCalled();
  });

  test('refuses to start over a same-name or duplicate record', async () => {
    processList = [managed(), managed(2345)];
    await expect(daemon.handleStart()).rejects.toThrow();
    expect(pm2Mock.start).not.toHaveBeenCalled();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
  });

  test('a failed PM2 stop never falls through to delete or restart', async () => {
    processList = [managed()];
    pm2Mock.stop.mockImplementation((id, cb) => cb(new Error('denied')));
    await expect(daemon.handleRestart()).rejects.toThrow('denied');
    expect(pm2Mock.delete).not.toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
  });

  test('rechecks the record after stop instead of deleting a replacement', async () => {
    processList = [managed()];
    pm2Mock.stop.mockImplementation((id, cb) => {
      processList = [managed(4567)];
      cb(null);
    });
    await expect(daemon.handleRestart()).rejects.toThrow();
    expect(pm2Mock.delete).not.toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
  });

  test('a failed PM2 dump prevents restart', async () => {
    processList = [managed()];
    pm2Mock.dump.mockImplementation((force, cb) => cb(new Error('write failed')));
    await expect(daemon.handleRestart()).rejects.toThrow('write failed');
    expect(pm2Mock.disconnect).toHaveBeenCalled();
    expect(pm2Mock.start).not.toHaveBeenCalled();
  });
});

describe('daemon restart flow', () => {
  test('restarts by stopping the existing service before starting again', async () => {
    processList = [managed()];
    pm2Mock.start.mockImplementation((options, cb) => {
      processList = [managed(5678)];
      const token = options.env.CC_TOOL_INSTANCE_ID;
      processList[0].pm2_env.CC_TOOL_INSTANCE_ID = token;
      fs.writeFileSync(path.join(logs, `daemon-${token}.json`), JSON.stringify({ pid: 5678, state: 'ready' }));
      findProcessByPort.mockReturnValue(['5678']);
      cb(null);
    });

    await daemon.handleRestart();

    expect(pm2Mock.stop).toHaveBeenCalledWith(0, expect.any(Function));
    expect(pm2Mock.delete).toHaveBeenCalledWith(0, expect.any(Function));
    expect(pm2Mock.start).toHaveBeenCalledWith(expect.objectContaining({
      name: 'cc-tool',
      treekill: false
    }), expect.any(Function));
    expect(pm2Mock.disconnect).toHaveBeenCalled();
  });
});

describe('daemon stop helpers', () => {
  test('maps LAN host mode to a canonical --host daemon arg', () => {
    expect(daemon._test.buildStartOptions(19999, true, false).args).toContain('--host');
  });
  test('allows PM2 enough time for graceful gateway shutdown', () => {
    expect(daemon._test.buildStartOptions(19999, false, false).kill_timeout).toBeGreaterThanOrEqual(5000);
  });

  test('should only send stop to active pm2 states', () => {
    expect(daemon._test.shouldStopPM2Process('online')).toBe(true);
    expect(daemon._test.shouldStopPM2Process('stopped')).toBe(false);
  });

  test('detects stale pm2 runtime path from startup log', () => {
    const issue = daemon._test.detectStalePm2RuntimeIssue(
      "Error: Cannot find module '/Users/zhangzeao/workspace/coding-tool/node_modules/pm2/lib/ProcessContainerFork.js'"
    );

    expect(issue).toEqual({
      missingPath: '/Users/zhangzeao/workspace/coding-tool/node_modules/pm2/lib/ProcessContainerFork.js',
      currentPath: require.resolve('pm2/lib/ProcessContainerFork')
    });
  });

  test('ignores current pm2 runtime path in startup log', () => {
    const currentForkPath = require.resolve('pm2/lib/ProcessContainerFork');

    expect(
      daemon._test.detectStalePm2RuntimeIssue(
        `Error: Cannot find module '${currentForkPath}'`
      )
    ).toBeNull();
  });
});

describe('daemon registry-backed proxy status', () => {
  test('reads status for arbitrary enabled registry platforms', async () => {
    const status = vi.fn(async () => ({ running: true, port: 23100 }));
    const entries = await daemon._test.getProxyStatusEntries({
      registry: {
        list: vi.fn(() => [{ key: 'demo-cli', label: 'Demo CLI', portKey: 'demoProxy', defaultPort: 23100 }])
      },
      runtime: {
        getDriver: vi.fn((platform, capability) => {
          expect(platform).toBe('demo-cli');
          expect(capability).toBe('proxy');
          return { status };
        })
      },
      config: { ports: { demoProxy: 23101 } }
    });

    expect(entries).toEqual([expect.objectContaining({
      platform: expect.objectContaining({ key: 'demo-cli' }),
      state: { running: true, port: 23100 },
      port: 23101
    })]);
    expect(status).toHaveBeenCalledTimes(1);
  });
});
