const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

let testDir;
let consoleErrorSpy;
let consoleWarnSpy;

function loadRepoScannerBase() {
  delete require.cache[require.resolve('../../../src/server/services/repo-scanner-base')];
  return require('../../../src/server/services/repo-scanner-base');
}

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-scanner-base-'));

  const pathsModulePath = require.resolve('../../../src/config/paths');
  require.cache[pathsModulePath] = {
    id: pathsModulePath,
    filename: pathsModulePath,
    loaded: true,
    exports: {
      PATHS: {
        config: path.join(testDir, 'config')
      },
      getRepoScannerReposPath: (type) => path.join(testDir, 'repos', `${type}.json`),
      getRepoScannerCachePath: (type) => path.join(testDir, 'cache', `${type}.json`)
    }
  };

  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
  consoleWarnSpy.mockRestore();
  fs.rmSync(testDir, { recursive: true, force: true });

  [
    '../../../src/server/services/repo-scanner-base',
    '../../../src/config/paths'
  ].forEach((mod) => {
    try {
      delete require.cache[require.resolve(mod)];
    } catch (_) {}
  });
});

function createScanner(defaultRepos = [{ owner: 'alpha', name: 'one', branch: 'main', enabled: true }]) {
  const { RepoScannerBase } = loadRepoScannerBase();

  return new class extends RepoScannerBase {
    constructor() {
      super({
        type: 'test-items',
        installDir: path.join(testDir, 'installed'),
        markerFile: 'ITEM.md',
        defaultRepos
      });
      this.itemsByRepo = {};
    }

    async fetchRepoItems(repo) {
      return this.itemsByRepo[`${repo.owner}/${repo.name}`] || [];
    }
  }();
}

describe('repo-scanner-base repository config and caching', () => {
  test('loads default repos and supports add, toggle, update, and remove', () => {
    const scanner = createScanner();

    expect(scanner.loadRepos()).toEqual([{ owner: 'alpha', name: 'one', branch: 'main', enabled: true }]);
    expect(fs.existsSync(scanner.installDir)).toBe(false);

    scanner.addRepo({ owner: 'beta', name: 'two', branch: 'dev', enabled: true, directory: 'nested' });
    scanner.addRepo({ owner: 'beta', name: 'two', branch: 'release', enabled: true, directory: 'nested' });
    scanner.toggleRepo('beta', 'two', 'nested', false);

    expect(scanner.loadRepos()).toEqual([
      { owner: 'alpha', name: 'one', branch: 'main', enabled: true },
      { owner: 'beta', name: 'two', branch: 'release', enabled: false, directory: 'nested' }
    ]);

    scanner.removeRepo('alpha', 'one');
    expect(scanner.loadRepos()).toEqual([
      { owner: 'beta', name: 'two', branch: 'release', enabled: false, directory: 'nested' }
    ]);
  });

  test('listRemoteItems deduplicates, sorts, and reuses memory and file caches', async () => {
    const scanner = createScanner([
      { owner: 'alpha', name: 'one', branch: 'main', enabled: true },
      { owner: 'beta', name: 'two', branch: 'main', enabled: true }
    ]);
    const fetchSpy = vi.spyOn(scanner, 'fetchRepoItems');

    scanner.itemsByRepo = {
      'alpha/one': [
        { name: 'Zulu', installed: false },
        { name: 'alpha', installed: false }
      ],
      'beta/two': [
        { name: 'alpha', installed: true },
        { name: 'beta', installed: false }
      ]
    };

    const firstPass = await scanner.listRemoteItems();
    const secondPass = await scanner.listRemoteItems();

    expect(firstPass).toEqual([
      { name: 'alpha', installed: true },
      { name: 'beta', installed: false },
      { name: 'Zulu', installed: false }
    ]);
    expect(secondPass).toEqual(firstPass);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const scannerFromFileCache = createScanner([
      { owner: 'alpha', name: 'one', branch: 'main', enabled: true },
      { owner: 'beta', name: 'two', branch: 'main', enabled: true }
    ]);
    const fileCacheSpy = vi.spyOn(scannerFromFileCache, 'fetchRepoItems');

    const cachedItems = await scannerFromFileCache.listRemoteItems();

    expect(cachedItems).toEqual(firstPass);
    expect(fileCacheSpy).not.toHaveBeenCalled();
  });
});

describe('RepoScannerBase refresh singleflight', () => {
  test('coalesces concurrent remote refreshes for one scanner', async () => {
    const scanner = createScanner([
      { owner: 'alpha', name: 'one', branch: 'main', enabled: true }
    ]);
    let resolveFetch;
    const fetchResult = new Promise(resolve => {
      resolveFetch = resolve;
    });
    const fetchSpy = vi.spyOn(scanner, 'fetchRepoItems').mockReturnValue(fetchResult);

    const first = scanner.listRemoteItems();
    const second = scanner.listRemoteItems();
    await Promise.resolve();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    resolveFetch([{ name: 'shared' }]);
    await expect(Promise.all([first, second])).resolves.toEqual([
      [{ name: 'shared' }],
      [{ name: 'shared' }]
    ]);
  });

  test('force refresh reuses an existing refresh promise', async () => {
    const scanner = createScanner();
    let resolveFetch;
    const fetchResult = new Promise(resolve => {
      resolveFetch = resolve;
    });
    const fetchSpy = vi.spyOn(scanner, 'fetchRepoItems').mockReturnValue(fetchResult);

    const first = scanner.listRemoteItems(true);
    const second = scanner.listRemoteItems(true);
    await Promise.resolve();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    resolveFetch([{ name: 'forced' }]);
    await Promise.all([first, second]);
  });
});
describe('RepoScannerBase credential cache', () => {
  test('shares host credential resolution across scanner instances', () => {
    const cache = require('../../../src/server/services/remote-credential-cache');
    const previousToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    try {
      cache.clear();
      const first = createScanner([]);
      const second = createScanner([]);
      first.getTokenFromCommand = vi.fn(() => 'scanner-token');
      second.getTokenFromCommand = vi.fn(() => 'unexpected-token');
      first.getTokenFromGitCredential = vi.fn(() => null);
      second.getTokenFromGitCredential = vi.fn(() => null);

      expect(first.getGitHubToken('https://github.example')).toBe('scanner-token');
      expect(second.getGitHubToken('https://github.example')).toBe('scanner-token');
      expect(first.getTokenFromCommand).toHaveBeenCalledTimes(1);
      expect(second.getTokenFromCommand).not.toHaveBeenCalled();
    } finally {
      if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = previousToken;
      cache.clear();
    }
  });
});

describe('repo-scanner-base install and utility helpers', () => {
  test('installFromRepo downloads and copies a file into the install directory', async () => {
    const scanner = createScanner([]);
    const repo = { owner: 'demo', name: 'repo', branch: 'main' };
    vi.spyOn(scanner, 'downloadFile').mockImplementation(async (_url, zipPath) => {
      const zip = new AdmZip();
      zip.addFile('repo-main/items/hello.md', Buffer.from('# hello world'));
      zip.writeZip(zipPath);
    });

    const result = await scanner.installFromRepo('items/hello.md', repo, 'hello.md');

    expect(result).toEqual({ success: true, message: 'Installed successfully' });
    expect(fs.readFileSync(path.join(testDir, 'installed', 'hello.md'), 'utf8')).toBe('# hello world');
  });

  test('installFromRepo rejects unsafe source paths before downloading', async () => {
    const scanner = createScanner([]);

    await expect(
      scanner.installFromRepo('../secrets.txt', { owner: 'demo', name: 'repo', branch: 'main' }, 'hello.md')
    ).rejects.toThrow('Invalid item path');
  });

  test('installFromRepo rejects unsafe target paths before downloading', async () => {
    const scanner = createScanner([]);
    const downloadSpy = vi.spyOn(scanner, 'downloadFile');

    await expect(
      scanner.installFromRepo('items/hello.md', { owner: 'demo', name: 'repo', branch: 'main' }, '../hello.md')
    ).rejects.toThrow('Invalid target name');
    await expect(
      scanner.installFromRepo('items/hello.md', { owner: 'demo', name: 'repo', branch: 'main' }, '/tmp/hello.md')
    ).rejects.toThrow('Invalid target name');
    await expect(
      scanner.installFromRepo('items/hello.md', { owner: 'demo', name: 'repo', branch: 'main' }, 'C:\\temp\\hello.md')
    ).rejects.toThrow('Invalid target name');
    await expect(
      scanner.installFromRepo('items/hello.md', { owner: 'demo', name: 'repo', branch: 'main' }, 'bad\0hello.md')
    ).rejects.toThrow('Invalid target name');
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  test('uninstall removes directories and reports missing targets as not installed', () => {
    const scanner = createScanner([]);
    const installedDir = path.join(testDir, 'installed', 'bundle');
    fs.mkdirSync(installedDir, { recursive: true });
    fs.writeFileSync(path.join(installedDir, 'index.js'), 'module.exports = {};', 'utf8');

    expect(scanner.uninstall('bundle')).toEqual({ success: true, message: 'Uninstalled successfully' });
    expect(fs.existsSync(installedDir)).toBe(false);
    expect(scanner.uninstall('bundle')).toEqual({ success: true, message: 'Not installed' });
  });

  test('uninstall supports nested targets and rejects unsafe paths', () => {
    const scanner = createScanner([]);
    const nestedFile = path.join(testDir, 'installed', 'team', 'review.md');
    fs.mkdirSync(path.dirname(nestedFile), { recursive: true });
    fs.writeFileSync(nestedFile, 'review', 'utf8');

    expect(scanner.uninstall('team/review.md')).toEqual({ success: true, message: 'Uninstalled successfully' });
    expect(fs.existsSync(nestedFile)).toBe(false);
    expect(() => scanner.uninstall('../victim.md')).toThrow('Invalid target name');
    expect(() => scanner.uninstall('/tmp/victim.md')).toThrow('Invalid target name');
    expect(() => scanner.uninstall('C:\\temp\\victim.md')).toThrow('Invalid target name');
    expect(() => scanner.uninstall('bad\0victim.md')).toThrow('Invalid target name');
  });

  test('parseFrontmatter strips BOM and returns metadata plus trimmed body', () => {
    const scanner = createScanner([]);
    const parsed = scanner.parseFrontmatter('\uFEFF---\ntitle: "Demo"\nauthor: tester\n---\n\nBody text\n');

    expect(parsed).toEqual({
      frontmatter: {
        title: 'Demo',
        author: 'tester'
      },
      body: 'Body text'
    });
  });
});
