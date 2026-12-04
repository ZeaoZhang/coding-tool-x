'use strict';

const express = require('express');
const http = require('http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SharedSkillLibrary } = require('../../../src/server/services/shared-skill-library');

let libraryService;
let temporary;
let platforms;

function buildApp() {
  delete require.cache[require.resolve('../../../src/server/api/skills')];
  const router = require('../../../src/server/api/skills');
  router.createRouter({ libraryService, sharedLibrary: new SharedSkillLibrary({
    root: path.join(temporary, 'ctx'), platforms: () => platforms
  }) });
  const app = express();
  app.use(express.json());
  app.use('/', router);
  return app;
}

function call(app, method, url, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const bodyStr = body ? JSON.stringify(body) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path: url,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {})
        }
      }, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          server.close();
          let parsed = data;
          try { parsed = JSON.parse(data); } catch { /* keep text */ }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.on('error', error => { server.close(); reject(error); });
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  });
}

beforeEach(() => {
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-skills-api-'));
  platforms = ['claude', 'codex'].map(key => ({ key, label: key, root: path.join(temporary, key, 'skills') }));
  libraryService = {
    listLibrary: vi.fn(() => ({
      platforms: [
        { key: 'claude', label: 'Claude Code' },
        { key: 'codex', label: 'Codex' }
      ],
      skills: [{
        controlKey: 'skill:claude:user:user:native:claude:alpha',
        name: 'alpha',
        directory: 'alpha',
        description: 'alpha description',
        platform: 'claude',
        targets: {
          claude: { enabled: true, status: 'native' },
          codex: { enabled: false, status: 'disabled' }
        }
      }]
    })),
    setDistribution: vi.fn(() => ({ success: true, status: 'enabled' }))
  };
});

afterEach(() => {
  delete require.cache[require.resolve('../../../src/server/api/skills')];
  fs.rmSync(temporary, { recursive: true, force: true });
});

describe('GET /api/skills/library', () => {
  test('returns unified library rows and platform labels', async () => {
    const app = buildApp();
    const res = await call(app, 'GET', '/library');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      platforms: [
        { key: 'claude', label: 'Claude Code' },
        { key: 'codex', label: 'Codex' }
      ]
    }));
    expect(res.body.skills).toHaveLength(1);
    expect(res.body.skills[0].controlKey).toBe('skill:claude:user:user:native:claude:alpha');
    expect(libraryService.listLibrary).toHaveBeenCalledOnce();
  });

  test('rejects project scope because the library is user scoped', async () => {
    const app = buildApp();
    const res = await call(app, 'GET', '/library?scope=project');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.status).toBe('invalid_request');
    expect(libraryService.listLibrary).not.toHaveBeenCalled();
  });

  test('returns an API error when the library cannot be read', async () => {
    libraryService.listLibrary.mockImplementation(() => {
      throw new Error('manifest read failed');
    });
    const app = buildApp();
    const res = await call(app, 'GET', '/library');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: 'manifest read failed' });
  });
});

test('migrates both CLI paths to the chosen version and preserves the originals', async () => {
  const app = buildApp();
  const paths = platforms.map(({ key, root }) => {
    const directory = path.join(root, 'alpha');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), `---\nname: alpha\n---\n${key} version`);
    fs.writeFileSync(path.join(directory, 'support.txt'), key);
    return directory;
  });
  const before = await call(app, 'GET', '/library');
  expect(before.body.management.enabled).toBe(false);
  const initial = await call(app, 'GET', '/library/migration');
  const missing = await call(app, 'PUT', '/library/migration', { fingerprint: initial.body.fingerprint, selections: {} });
  expect(missing).toMatchObject({ status: 400, body: { status: 'missing_choice' } });
  expect(paths.every(directory => fs.lstatSync(directory).isDirectory())).toBe(true);

  fs.writeFileSync(path.join(paths[1], 'support.txt'), 'updated');
  const conflict = initial.body.conflicts[0];
  const selections = { [conflict.id]: conflict.candidates.find(item => item.platform === 'codex').id };
  const stale = await call(app, 'PUT', '/library/migration', { fingerprint: initial.body.fingerprint, selections });
  expect(stale).toMatchObject({ status: 409, body: { status: 'plan_changed' } });

  const preview = await call(app, 'GET', '/library/migration');
  const done = await call(app, 'PUT', '/library/migration', { fingerprint: preview.body.fingerprint, selections });
  expect(done.status).toBe(200);
  expect(done.body.backupPaths.map(root => fs.readFileSync(path.join(root, 'alpha', 'SKILL.md'), 'utf8')))
    .toEqual([expect.stringContaining('claude version'), expect.stringContaining('codex version')]);
  const central = path.join(temporary, 'ctx', 'skills', 'alpha');
  expect(paths.map(directory => fs.readlinkSync(directory))).toEqual([central, central]);
  expect(fs.readFileSync(path.join(central, 'support.txt'), 'utf8')).toBe('updated');
  const result = await call(app, 'GET', '/library');
  expect(result.body.management.enabled).toBe(true);
  expect(result.body.skills.map(skill => skill.controlKey)).toEqual(['shared-skill:alpha']);
  const rescan = await call(app, 'GET', '/library/migration');
  expect(rescan.body.conflicts).toEqual([]);

  const disabled = await call(app, 'PUT', '/distribution', { controlKey: 'shared-skill:alpha', platform: 'claude', enabled: false });
  expect(disabled.body.status).toBe('disabled');
  expect(fs.existsSync(paths[0])).toBe(false);
  expect(fs.existsSync(paths[1])).toBe(true);
});

test('migrates a DSH Markdown file to a shared bundle and restores the file link after toggling', async () => {
  const dshRoot = path.join(temporary, 'dsh-home', 'skills');
  platforms.push({ key: 'dsh', label: 'DSH', root: dshRoot, flatSkills: true });
  const flat = path.join(dshRoot, 'alpha.md');
  const content = '---\nname: alpha\ndescription: Native DSH guide\n---\nDSH version\n';
  fs.mkdirSync(dshRoot, { recursive: true });
  fs.writeFileSync(flat, content);
  fs.writeFileSync(path.join(dshRoot, 'README.md'), 'Notes without Skill metadata');
  fs.mkdirSync(path.join(dshRoot, 'nested', 'not-a-skill'), { recursive: true });
  fs.writeFileSync(path.join(dshRoot, 'nested', 'not-a-skill', 'SKILL.md'), content);
  const claude = path.join(platforms[0].root, 'alpha');
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(claude, 'SKILL.md'), '---\nname: alpha\ndescription: Claude guide\n---\nClaude version\n');

  const app = buildApp();
  const { body: preview } = await call(app, 'GET', '/library/migration');
  const [conflict] = preview.conflicts;
  expect(conflict.candidates.map(candidate => candidate.platform)).toEqual(['claude', 'dsh']);
  const { status, body } = await call(app, 'PUT', '/library/migration', {
    fingerprint: preview.fingerprint,
    selections: { [conflict.id]: conflict.candidates.find(candidate => candidate.platform === 'dsh').id }
  });
  expect(status).toBe(200);
  expect(fs.readFileSync(path.join(body.backupPaths[1], 'alpha.md'), 'utf8')).toBe(content);
  expect(fs.readFileSync(path.join(claude, 'SKILL.md'), 'utf8')).toBe(content);
  const central = path.join(temporary, 'ctx', 'skills', 'alpha', 'SKILL.md');
  expect(fs.realpathSync(flat)).toBe(fs.realpathSync(central));
  expect((await call(app, 'GET', '/library/migration')).body.conflicts).toEqual([]);

  const controlKey = 'shared-skill:alpha';
  const { body: library } = await call(app, 'GET', '/library');
  expect(library.skills.find(skill => skill.controlKey === controlKey).targets.dsh.enabled).toBe(true);
  await call(app, 'PUT', '/distribution', { controlKey, platform: 'dsh', enabled: false });
  expect(fs.existsSync(flat)).toBe(false);
  await call(app, 'PUT', '/distribution', { controlKey, platform: 'dsh', enabled: true });
  expect(fs.realpathSync(flat)).toBe(fs.realpathSync(central));
});

describe('PUT /api/skills/distribution', () => {
  const sourceKey = 'skill:claude:user:user:native:claude:alpha';

  test('passes only controlKey, platform and enabled to the service', async () => {
    const app = buildApp();
    const res = await call(app, 'PUT', '/distribution', {
      controlKey: sourceKey,
      platform: 'codex',
      enabled: true,
      directory: '../../escape',
      artifactRoot: '/tmp/evil'
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, status: 'enabled' });
    expect(libraryService.setDistribution).toHaveBeenCalledWith({
      controlKey: sourceKey,
      platform: 'codex',
      enabled: true
    });
  });

  test('returns success:false with the refusal status without pretending success', async () => {
    libraryService.setDistribution.mockReturnValue({
      success: false,
      status: 'conflict',
      message: 'Destination directory is already occupied'
    });
    const app = buildApp();
    const res = await call(app, 'PUT', '/distribution', {
      controlKey: sourceKey,
      platform: 'codex',
      enabled: true
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: false,
      status: 'conflict',
      message: 'Destination directory is already occupied'
    });
  });

  test('maps service HTTP statuses for not found and invalid targets', async () => {
    libraryService.setDistribution.mockReturnValueOnce({
      success: false,
      status: 'not_found',
      message: 'Skill library entry not found',
      httpStatus: 404
    });
    const app = buildApp();
    const missing = await call(app, 'PUT', '/distribution', {
      controlKey: 'missing',
      platform: 'codex',
      enabled: true
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({
      success: false,
      status: 'not_found',
      message: 'Skill library entry not found'
    });

    libraryService.setDistribution.mockReturnValueOnce({
      success: false,
      status: 'invalid_target',
      message: 'Unknown platform: nope',
      httpStatus: 400
    });
    const invalid = await call(app, 'PUT', '/distribution', {
      controlKey: sourceKey,
      platform: 'nope',
      enabled: true
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.status).toBe('invalid_target');
  });

  test('returns an API error when distribution throws', async () => {
    libraryService.setDistribution.mockImplementation(() => {
      throw new Error('projection exploded');
    });
    const app = buildApp();
    const res = await call(app, 'PUT', '/distribution', {
      controlKey: sourceKey,
      platform: 'codex',
      enabled: true
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      status: 'projection_failed',
      message: 'projection exploded'
    });
  });
});
