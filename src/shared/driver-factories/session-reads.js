'use strict';

// HTTP launch is a copy operation, never the interactive CLI driver's launch().
const RESUME = Object.freeze({
  claude: 'claude --resume', codex: 'codex resume', gemini: 'gemini --resume',
  omp: 'omp --session', opencode: 'opencode --session', dsh: 'dsh --profile tui --resume'
});

function ok(data) {
  return { status: 'ok', data };
}

function searchResult(rows, projectName) {
  const sessions = [];
  let totalMatches = 0;
  for (const row of rows) {
    if (projectName && row.projectName !== projectName) continue;
    // The index also carries the complete content of each matching message.
    const matches = row.matches.slice(0, 5).map(({ ordinal, messageIndex, messageId, role, context, timestamp }) => (
      { ordinal, messageIndex, messageId, role, context, timestamp }
    ));
    totalMatches += row.matchCount ?? matches.length;
    sessions.push({ ...row, matches });
  }
  return ok({ sessions, totalMatches });
}

// OpenCode reads its own SQLite schema, not the file-backed history index.
async function openCodePage(driver, projectName, sessionId, { page, limit, order }, operation) {
  const result = await driver.getSessionById(sessionId);
  if (result.status !== 'ok') return result;
  const session = result.data;
  if (!session || session.projectName !== projectName) return { status: 'unavailable' };
  const { messages, mtime } = session;
  if (operation === 'status') return ok({ sessionId, lastModified: mtime });
  if (operation === 'outline') {
    const items = messages.filter(m => m.role === 'user').map((m, i) => ({
      userMessageNumber: i + 1, preview: m.content.slice(0, 42), timestamp: m.timestamp
    }));
    return ok({ sessionId, items });
  }
  const offset = (page - 1) * limit;
  const total = messages.length;
  if (order === 'desc') messages.reverse();
  return ok({ messages: messages.slice(offset, offset + limit), metadata: { sessionId },
    pagination: { page, limit, total, hasMore: offset + limit < total } });
}

async function readSessionOperation(context, { platform, runtime, sessionHistoryIndex: index, operation }) {
  const { sessionId, projectName } = context.params;
  const { query, body } = context;
  if (!Object.hasOwn(RESUME, platform)) return { status: 'unsupported' };
  if (operation === 'launch') {
    // Never interpolate a directory or untrusted shell characters. The UI separately
    // displays the originating project directory, including when it no longer exists.
    if (!/^[\w][\w.-]{0,255}$/.test(sessionId)) return { status: 'invalid' };
    const rollout = platform === 'codex' && /^rollout-(?:\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.exec(sessionId);
    const command = `${RESUME[platform]} ${rollout ? rollout[1] : sessionId}`;
    return ok({ command, copyCommand: command });
  }
  const native = platform === 'opencode' ? runtime.getDriver(platform, 'sessions') : null;
  if (!native && !index) return { status: 'unsupported' };
  const options = { force: query.fresh === '1' };
  if (platform === 'claude') options.config = context.config;
  if (operation === 'recent') {
    const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 5));
    if (native) return native.recent(limit);
    return ok(await index.getRecentSessions(platform, limit, options));
  }
  if (operation === 'search' || operation === 'searchAcrossProjects') {
    const keyword = body?.keyword ?? query.keyword ?? query.q ?? query.query;
    if (typeof keyword !== 'string' || !keyword.trim() || keyword.length > 2048) return { status: 'invalid' };
    if (native) {
      const result = await native.search(keyword);
      return result.status === 'ok' ? searchResult(result.data, projectName) : result;
    }
    const contextLength = Math.max(1, Math.min(160, Number(body?.context ?? query.context) || 35));
    return searchResult(await index.searchSessions(platform, keyword, { ...options, projectName, contextLength }), projectName);
  }
  const pagination = {
    page: Math.max(1, parseInt(query.page, 10) || 1),
    limit: Math.max(1, Math.min(100, parseInt(query.limit, 10) || 50)),
    order: query.order === 'asc' ? 'asc' : 'desc'
  };
  if (native) return openCodePage(native, projectName, sessionId, pagination, operation);
  const scope = platform === 'dsh' ? { projectName } : undefined;
  if (operation === 'status' || operation === 'outline') {
    const method = operation === 'status' ? 'getSessionStatus' : 'getSessionOutline';
    const data = scope ? await index[method](platform, sessionId, scope) : await index[method](platform, sessionId);
    return scope && !data ? { status: 'unavailable' } : ok(data);
  }
  const data = await index.getMessagePage(platform, sessionId, scope ? { ...pagination, ...scope } : pagination);
  return data ? ok(data) : { status: 'unavailable' };
}

module.exports = { readSessionOperation };
