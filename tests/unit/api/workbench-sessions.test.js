'use strict';

const express = require('express');
const { once } = require('node:events');
const { createPlatformRegistry } = require('../../../src/platforms/registry');
const { createPlatformRuntime } = require('../../../src/platforms/runtime');
const { getDriverRegistry } = require('../../../src/platforms/driver-registry');
const createPlatformApiRouter = require('../../../src/server/api/platform-routes');
const aliases = require('../../../src/server/services/alias');

beforeEach(() => vi.spyOn(aliases, 'loadAliases').mockReturnValue({ alpha: '继续付款' }));
afterEach(() => vi.restoreAllMocks());

async function request(path, body, sessionHistoryIndex = {}) {
  const registry = createPlatformRegistry({ userFile: null });
  const runtime = createPlatformRuntime({ registry, driverRegistry: getDriverRegistry(), dependencies: { sessionHistoryIndex } });
  const app = express();
  app.use(express.json());
  app.use('/api', createPlatformApiRouter({ registry, runtime, config: { projectsDir: '/claude-only' } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    return { status: response.status, data };
  } finally {
    server.close();
  }
}

it('does not use the Claude projects override as a Codex sessions directory', async () => {
  const index = {
    getRecentSessions: async (platform, limit, options) => options.config?.projectsDir
      ? [] : [{ sessionId: 'native-codex', projectName: 'payments' }]
  };
  expect(await request('/codex/sessions/recent/list', undefined, index)).toMatchObject({
    status: 200, data: { sessions: [{ sessionId: 'native-codex' }] }
  });
});

it('copies the Codex session UUID, not the timestamped rollout file name', async () => {
  const id = '01abf2ac-5e7f-4cd4-b4e9-e02c43176122';
  const response = await request(`/codex/sessions/app/rollout-2026-12-10T11-23-03-${id}/launch`, {});
  expect(response.data.copyCommand).toBe(`codex resume ${id}`);
});

it('searches only the requested source and project with a literal POST body, returning snippets and message positions, not raw messages', async () => {
  const keyword = '超时 [a].*';
  const index = {
    searchSessions: async (platform, needle, { projectName }) => {
      if (platform !== 'codex' || projectName !== '支付/app' || needle !== keyword) return [];
      return [{ projectName, sessionId: 'x', matches: [{ ordinal: 30, content: 'unrelated secrets', context: keyword }] }];
    },
    getSourceIndexMeta: () => ({ refreshing: true, generatedAt: 200 })
  };
  const result = await request('/codex/sessions/支付%2Fapp/search', { keyword }, index);
  expect(result).toMatchObject({ status: 200, data: { sessions: [{ sessionId: 'x', matches: [{ ordinal: 30, context: keyword }] }], meta: { refreshing: true } } });
  expect(JSON.stringify(result)).not.toContain('unrelated secrets');
});

it('uses the same index across projects without widening to other platforms', async () => {
  const { status, data } = await request('/gemini/sessions/search/global', { keyword: 'ctx' }, {
    searchSessions: async (platform, keyword, options) => platform === 'gemini' && keyword === 'ctx' && !options.projectName
      ? [{ projectName: 'app', sessionId: 'beta', matches: [{ ordinal: 1, context: 'ctx' }] }]
      : []
  });
  expect(status).toBe(200);
  expect(data.sessions[0].sessionId).toBe('beta');
  expect((await request('/gemini/sessions/search/global', { keyword: ' ' })).status).toBe(400);
});

it('reads bounded recent metadata and passes the actual page and sort order when opening a hit', async () => {
  const index = {
    getRecentSessions: async (key, limit) => key === 'claude' && limit === 5 ? [{ projectName: 'p', sessionId: 'alpha' }] : [],
    getMessagePage: async (key, id, options) => ({
      messages: key === 'claude' && id === 'alpha' && options.page === 2 && options.limit === 30 && options.order === 'asc'
        ? [{ content: 'found' }] : []
    })
  };
  expect(await request('/sessions/recent/list?limit=5', undefined, index)).toMatchObject({
    status: 200, data: { sessions: [{ sessionId: 'alpha', alias: '继续付款' }] }
  });
  expect(await request('/sessions/p/alpha/messages?page=2&limit=30&order=asc', undefined, index)).toMatchObject({
    status: 200, data: { messages: [{ content: 'found' }] }
  });
});

it.each([
  ['', 'claude --resume abc-123'],
  ['/codex', 'codex resume abc-123'], ['/gemini', 'gemini --resume abc-123'],
  ['/omp', 'omp --session abc-123'], ['/opencode', 'opencode --session abc-123']
])('returns only the copyable command for %s and rejects shell syntax', async (prefix, command) => {
  const response = await request(`${prefix}/sessions/app/abc-123/launch`, {});
  expect(response).toMatchObject({ status: 200, data: { copyCommand: command } });
  expect((await request(`${prefix}/sessions/app/%24%28id%29/launch`, {})).status).toBe(400);
});

it('looks up the session rather than proxy status when both operations are named status', async () => {
  const result = await request('/codex/sessions/p/my-session/status', undefined, {
    getSessionStatus: async (platform, sessionId) => ({ platform, sessionId, lastModified: 42 })
  });
  expect(result).toMatchObject({ status: 200, data: { platform: 'codex', sessionId: 'my-session', lastModified: 42 } });
});

it('does not expose a missing message page as a successful response', async () => {
  expect(await request('/codex/sessions/p/removed/messages', undefined, {
    getMessagePage: async () => null
  })).toMatchObject({ status: 503, data: { error: { status: 'unavailable' } } });
});
