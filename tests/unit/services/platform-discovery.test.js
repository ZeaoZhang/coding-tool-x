const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverPlatforms } = require('../../../src/server/services/platform-discovery');

it('discovers local history independently of command availability, without creating native directories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-discovery-'));
  try {
    const sessions = path.join(root, 'sessions');
    fs.mkdirSync(sessions);
    fs.writeFileSync(path.join(sessions, 'sample.jsonl'), '{}');
    const binary = process.platform === 'win32' ? 'claude.cmd' : 'claude';
    fs.writeFileSync(path.join(root, binary), 'exit 1', { mode: 0o755 });
    const projects = path.join(root, 'missing');
    const platforms = ['codex', 'claude'].map(key => ({ key, command: key, capabilities: { sessions: 'native' } }));
    platforms.push({ key: 'dsh', command: 'dsh', capabilities: {} });
    const results = await discoverPlatforms({ list: () => platforms }, {
      native: { codex: { sessions }, claude: { projects } }, env: { PATH: root }
    });
    expect(results).toEqual([
      { key: 'codex', history: 'found', path: sessions, commandFound: false },
      { key: 'claude', history: 'empty', path: projects, commandFound: true },
      { key: 'dsh', history: 'unsupported', path: null, commandFound: false }
    ]);
    expect(fs.existsSync(projects)).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('uses the configured Claude projects root before checking native defaults', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-projects-'));
  try {
    const registry = { list: () => [{ key: 'claude', capabilities: { sessions: 'native' } }] };
    const [result] = await discoverPlatforms(registry, { native: {}, projectsDir: root });
    expect(result).toMatchObject({ history: 'empty', path: root });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
