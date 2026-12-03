'use strict';

const express = require('express');
const http = require('http');

let libraryService;

function buildApp() {
  delete require.cache[require.resolve('../../../src/server/api/skills')];
  const router = require('../../../src/server/api/skills');
  router.createRouter({ libraryService });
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
        trust: 'approved',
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
