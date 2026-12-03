'use strict';

const express = require('express');
const http = require('http');

let libraryService;
let controlService;

function buildApp() {
  delete require.cache[require.resolve('../../../src/server/api/skills')];
  const router = require('../../../src/server/api/skills');
  router.createRouter({ libraryService, controlService });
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

const CONTROL_KEY = 'skill:claude:user:user:repo:org/repo:alpha';

beforeEach(() => {
  controlService = {
    getSkill: vi.fn(() => ({ kind: 'skill', controlKey: CONTROL_KEY, platform: 'claude' })),
    getEffectiveSnapshot: vi.fn(() => ({ skills: { active: [] } })),
    setSkillTrust: vi.fn()
  };
  libraryService = {
    setTrust: vi.fn(() => ({
      success: true,
      trust: 'approved',
      controlKey: CONTROL_KEY,
      affectedControlKeys: [CONTROL_KEY],
      disabledControlKeys: []
    }))
  };
});

afterEach(() => {
  delete require.cache[require.resolve('../../../src/server/api/skills')];
});

describe('PUT /api/skills/trust (library service)', () => {
  test('reports a partial revocation failure instead of pretending success', async () => {
    libraryService.setTrust.mockReturnValue({
      success: false,
      status: 'partial_failure',
      trust: 'blocked',
      controlKey: CONTROL_KEY,
      affectedControlKeys: [CONTROL_KEY],
      disabledControlKeys: [],
      failures: [{
        controlKey: 'skill:codex:user:user:skill-distribution:abc',
        platform: 'codex',
        status: 'conflict',
        message: 'Destination conflicts with native-directory'
      }],
      message: 'Failed to revoke 1 Skill distribution record(s)',
      httpStatus: 500
    });

    const app = buildApp();
    const res = await call(app, 'PUT', '/trust', {
      controlKey: CONTROL_KEY,
      trust: 'blocked',
      platform: 'claude'
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual(expect.objectContaining({
      success: false,
      status: 'partial_failure',
      trust: 'blocked',
      failures: [expect.objectContaining({
        platform: 'codex',
        status: 'conflict'
      })]
    }));
    expect(libraryService.setTrust).toHaveBeenCalledWith({
      controlKey: CONTROL_KEY,
      trust: 'blocked',
      platform: 'claude'
    });
  });

  test('passes successful trust updates through without forcing success true', async () => {
    const app = buildApp();
    const res = await call(app, 'PUT', '/trust', {
      controlKey: CONTROL_KEY,
      trust: 'approved',
      platform: 'claude'
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({
      success: true,
      trust: 'approved',
      platform: 'claude'
    }));
  });

  test('maps invalid trust requests to their HTTP status', async () => {
    libraryService.setTrust.mockReturnValue({
      success: false,
      status: 'invalid_request',
      message: 'trust must be one of pending, approved, blocked, needs_review',
      httpStatus: 400
    });

    const app = buildApp();
    const res = await call(app, 'PUT', '/trust', {
      controlKey: CONTROL_KEY,
      trust: 'trusted',
      platform: 'claude'
    });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      status: 'invalid_request',
      message: 'trust must be one of pending, approved, blocked, needs_review'
    });
  });
});
