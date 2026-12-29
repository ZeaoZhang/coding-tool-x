const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const geminiPricing = require('../../../src/config/model-metadata.json').models['gemini-2.5-pro'].pricing;

let testDir;
let homeDir;
let geminiDir;
let geminiSessions;

function hashPath(filePath) {
  return crypto.createHash('sha256').update(filePath).digest('hex');
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function createGeminiSession(projectHash, fileName, session) {
  const sessionPath = path.join(geminiDir, 'tmp', projectHash, 'chats', fileName);
  writeJson(sessionPath, session);
  const updatedAt = new Date(session.lastUpdated);
  fs.utimesSync(sessionPath, updatedAt, updatedAt);
  return sessionPath;
}

function createGeminiJsonlSession(storageName, fileName, header, records = [], projectRoot = null) {
  const projectDir = path.join(geminiDir, 'tmp', storageName);
  const sessionPath = path.join(projectDir, 'chats', fileName);
  fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
  if (projectRoot) {
    fs.writeFileSync(path.join(projectDir, '.project_root'), projectRoot, 'utf8');
  }
  fs.writeFileSync(
    sessionPath,
    [header, ...records].map(record => JSON.stringify(record)).join('\n') + '\n',
    'utf8'
  );
  const updatedAt = records.find(record => record.$set?.lastUpdated)?.$set?.lastUpdated || header.lastUpdated;
  fs.utimesSync(sessionPath, new Date(updatedAt), new Date(updatedAt));
  return sessionPath;
}

beforeEach(() => {
  testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-sessions-service-'));
  homeDir = path.join(testDir, 'home');
  geminiDir = path.join(testDir, '.gemini');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  require.cache[require.resolve('../../../src/config/paths')] = {
    id: require.resolve('../../../src/config/paths'),
    filename: require.resolve('../../../src/config/paths'),
    loaded: true,
    exports: {
      HOME_DIR: homeDir,
      PATHS: {
        base: testDir,
        configFile: path.join(testDir, 'config.json'),
        sessionHistoryIndex: path.join(testDir, 'session-history.sqlite')
      },
      NATIVE_PATHS: {
        claude: { projects: path.join(testDir, '.claude', 'projects') },
        codex: { config: path.join(testDir, '.codex', 'config.toml') },
        gemini: { env: path.join(geminiDir, '.env') }
      },
      ensureStorageDirMigrated: vi.fn()
    }
  };

  require.cache[require.resolve('../../../src/platforms/drivers/gemini/config')] = {
    id: require.resolve('../../../src/platforms/drivers/gemini/config'),
    filename: require.resolve('../../../src/platforms/drivers/gemini/config'),
    loaded: true,
    exports: {
      getGeminiDir: vi.fn(() => geminiDir)
    }
  };

  writeJson(path.join(testDir, 'config.json'), {});
  delete require.cache[require.resolve('../../../src/config/loader')];
  delete require.cache[require.resolve('../../../src/server/utils/pricing')];
  delete require.cache[require.resolve('../../../src/server/services/session-history-index')];
  delete require.cache[require.resolve('../../../src/platforms/session-history-adapters')];
  delete require.cache[require.resolve('../../../src/platforms/drivers/gemini/session-history-adapter')];
  delete require.cache[require.resolve('../../../src/platforms/drivers/gemini/sessions-implementation')];
  geminiSessions = require('../../../src/platforms/drivers/gemini/sessions-implementation');
});

afterEach(() => {
  const indexPath = require.resolve('../../../src/server/services/session-history-index');
  if (require.cache[indexPath]) require(indexPath).closeSessionHistoryIndex();
  vi.restoreAllMocks();
  fs.rmSync(testDir, { recursive: true, force: true });
  [
    '../../../src/platforms/drivers/gemini/sessions-implementation',
    '../../../src/server/services/session-history-index',
    '../../../src/platforms/session-history-adapters',
    '../../../src/platforms/drivers/gemini/session-history-adapter',
    '../../../src/server/utils/pricing',
    '../../../src/config/loader',
    '../../../src/config/paths',
    '../../../src/platforms/drivers/gemini/config'
  ].forEach((mod) => {
    try {
      delete require.cache[require.resolve(mod)];
    } catch (_) {}
  });
});

describe('gemini-sessions project discovery and querying', () => {
  test('resolves project paths from hashes and builds project summaries', async () => {
    const projectPath = path.join(homeDir, 'workspace', 'demo-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const resolvedHash = hashPath(projectPath);
    const unresolvedHash = hashPath('/external/demo-app');

    createGeminiSession(resolvedHash, 'session-2026-03-17T10-00-aaaa1111.json', {
      sessionId: 'resolved-session',
      projectHash: resolvedHash,
      startTime: '2026-03-17T09:00:00.000Z',
      lastUpdated: '2026-03-17T10:00:00.000Z',
      messages: [{ type: 'user', content: 'resolved' }]
    });
    createGeminiSession(unresolvedHash, 'session-2026-03-18T10-00-bbbb2222.json', {
      sessionId: 'unresolved-session',
      projectHash: unresolvedHash,
      startTime: '2026-03-18T09:00:00.000Z',
      lastUpdated: '2026-03-18T10:00:00.000Z',
      messages: [{ type: 'user', content: 'unresolved' }]
    });

    expect(geminiSessions.getProjectPath(resolvedHash)).toBe(projectPath);
    expect(geminiSessions.getProjectPath(unresolvedHash)).toBeNull();
    expect(await geminiSessions.getProjects()).toEqual([
      expect.objectContaining({
        name: unresolvedHash,
        displayName: `Project ${unresolvedHash.substring(0, 8)}`,
        path: null,
        fullPath: null,
        sessionCount: 1,
        lastUpdated: '2026-03-18T10:00:00.000Z',
        source: 'gemini'
      }),
      expect.objectContaining({
        name: resolvedHash,
        displayName: 'demo-app',
        path: projectPath,
        fullPath: projectPath,
        sessionCount: 1,
        lastUpdated: '2026-03-17T10:00:00.000Z',
        source: 'gemini'
      })
    ]);
  });

  test('discovers current Gemini slug directories and parses JSONL session streams', async () => {
    const projectPath = path.join(homeDir, 'workspace', 'slug-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);
    const jsonlPath = createGeminiJsonlSession(
      'slug-app',
      'session-2026-05-16T13-48-d5bee61b.jsonl',
      {
        sessionId: 'jsonl-session',
        projectHash,
        startTime: '2026-05-16T13:48:39.855Z',
        lastUpdated: '2026-05-16T13:48:39.855Z',
        kind: 'main'
      },
      [
        {
          id: 'user-1',
          timestamp: '2026-05-16T13:49:00.000Z',
          type: 'user',
          content: [{ text: 'Find JSONL needle' }]
        },
        {
          $set: {
            lastUpdated: '2026-05-16T13:50:00.000Z'
          }
        },
        {
          id: 'assistant-1',
          timestamp: '2026-05-16T13:50:00.000Z',
          type: 'gemini',
          content: 'JSONL Needle answer',
          model: 'gemini-3.1-pro-preview',
          tokens: { total: 12, input: 5, output: 7 }
        },
        {
          id: 'assistant-1',
          timestamp: '2026-05-16T13:50:01.000Z',
          type: 'gemini',
          content: 'JSONL Needle answer',
          model: 'gemini-3.1-pro-preview',
          tokens: { total: 12, input: 5, output: 7 },
          toolCalls: [{ name: 'read_file' }]
        }
      ],
      projectPath
    );

    expect(await geminiSessions.getProjectAndSessionCounts()).toEqual({ projectCount: 1, sessionCount: 1 });
    expect(await geminiSessions.getSessionLaunchCommand('jsonl-session', { projectName: projectHash })).toEqual({
      command: 'gemini --resume jsonl-session',
      args: ['gemini', '--resume', 'jsonl-session'],
      cwd: projectPath
    });
    expect(geminiSessions.getProjectPath(projectHash)).toBe(projectPath);
    expect(await geminiSessions.getProjects()).toEqual([
      expect.objectContaining({
        name: projectHash,
        displayName: 'slug-app',
        path: projectPath,
        fullPath: projectPath,
        storageName: 'slug-app',
        sessionCount: 1,
        lastUpdated: '2026-05-16T13:50:00.000Z',
        source: 'gemini'
      })
    ]);
    expect(await geminiSessions.getProjectSessions(projectHash)).toEqual([
      expect.objectContaining({
        sessionId: 'jsonl-session',
        filePath: jsonlPath,
        firstMessage: 'Find JSONL needle',
        projectHash,
        projectName: projectHash,
        storageName: 'slug-app',
        projectRoot: projectPath,
        model: 'gemini-3.1-pro-preview',
        tokens: 12,
        source: 'gemini'
      })
    ]);
    expect((await geminiSessions.getSessionById('jsonl-session')).messages).toEqual([
      expect.objectContaining({ type: 'user', content: 'Find JSONL needle' }),
      expect.objectContaining({ type: 'gemini', content: 'JSONL Needle answer', toolCalls: [{ name: 'read_file' }] })
    ]);
    expect(await geminiSessions.searchSessions('needle')).toEqual([
      expect.objectContaining({
        sessionId: 'jsonl-session',
        projectHash,
        matchCount: 1,
        matches: [
          expect.objectContaining({ role: 'user', context: 'Find JSONL needle' })
        ]
      })
    ]);
  });

  test('derives the project hash and native session id from a slug session header', async () => {
    const projectPath = path.join(homeDir, 'workspace', 'header-only-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);
    const sessionId = 'd5bee61b-bcdf-406c-ba9a-51700c608d26';
    createGeminiJsonlSession(
      'header-only-app',
      'session-2026-05-16T13-48-d5bee61b.jsonl',
      {
        sessionId,
        cwd: projectPath,
        lastUpdated: '2026-05-16T13:48:39.855Z'
      },
      [{ type: 'user', content: 'header path', timestamp: '2026-05-16T13:49:00.000Z' }]
    );

    const adapter = require('../../../src/platforms/drivers/gemini/session-history-adapter');
    const [descriptor] = await adapter.inventory();

    expect(descriptor).toMatchObject({ sessionId, projectName: projectHash, projectRoot: projectPath });
    expect(await geminiSessions.getProjects()).toEqual([
      expect.objectContaining({ name: projectHash, fullPath: projectPath })
    ]);
    expect(await geminiSessions.getProjectSessions(projectHash)).toEqual([
      expect.objectContaining({ sessionId, projectRoot: projectPath })
    ]);
  });

  test('resolves legacy hash storage names from known project roots', async () => {
    const projectPath = path.join(homeDir, 'workspace', 'legacy-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);
    writeJson(path.join(homeDir, '.claude.json'), {
      projects: { [projectPath]: { allowedTools: [] } }
    });
    const sessionId = 'd5bee61b-bcdf-406c-ba9a-51700c608d27';
    createGeminiJsonlSession(
      projectHash,
      'session-2026-05-16T13-50-d5bee61b.jsonl',
      {
        sessionId,
        projectHash,
        projectPath: projectHash,
        lastUpdated: '2026-05-16T13:50:39.855Z'
      },
      [{ type: 'user', content: 'hash path', timestamp: '2026-05-16T13:51:00.000Z' }]
    );

    const adapter = require('../../../src/platforms/drivers/gemini/session-history-adapter');
    const [descriptor] = await adapter.inventory();

    expect(descriptor).toMatchObject({ sessionId, projectName: projectHash, projectRoot: projectPath });
    const summary = await adapter.summarize(descriptor);
    expect(summary.session).toMatchObject({
      sessionId,
      projectName: projectHash,
      projectDisplayName: 'legacy-app',
      projectFullPath: projectPath
    });
  });

  test('groups multiple files for one native session id before choosing the newest descriptor', async () => {
    const sessionId = 'd5bee61b-bcdf-406c-ba9a-51700c608d26';
    createGeminiJsonlSession(
      'duplicate-app',
      'session-2026-05-16T13-48-d5bee61b.jsonl',
      { sessionId, lastUpdated: '2026-05-16T13:48:39.855Z' },
      []
    );
    createGeminiJsonlSession(
      'duplicate-app',
      'session-2026-05-16T14-48-d5bee61b.jsonl',
      { sessionId, lastUpdated: '2026-05-16T14:48:39.855Z' },
      []
    );

    const adapter = require('../../../src/platforms/drivers/gemini/session-history-adapter');
    const descriptors = await adapter.inventory();

    expect(descriptors.map(descriptor => descriptor.sessionId)).toEqual([sessionId, sessionId]);
  });

  test.each([
    { tariff: 'packaged', cost: 20 * (geminiPricing.input + geminiPricing.output) / 1000000 },
    { tariff: 'custom', pricing: { input: 1.25, output: 10, cacheRead: 0.125 }, cost: 0.000225 }
  ])('reads, normalizes, searches, and returns recent Gemini sessions with $tariff pricing', async ({ pricing, cost }) => {
    if (pricing) {
      writeJson(path.join(testDir, 'config.json'), {
        modelMetadataOverrides: { 'gemini-2.5-pro': { pricing } }
      });
    }
    const projectPath = path.join(homeDir, 'workspace', 'notes-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);

    const olderPath = createGeminiSession(projectHash, 'session-2026-03-17T09-00-aaaa1111.json', {
      sessionId: 'older-session',
      projectHash,
      startTime: '2026-03-17T09:00:00.000Z',
      lastUpdated: '2026-03-17T09:05:00.000Z',
      messages: [
        {
          type: 'user',
          content: 'Find the needle in this message',
          timestamp: '2026-03-17T09:00:00.000Z'
        },
        {
          type: 'assistant',
          content: 'Needle summary',
          timestamp: '2026-03-17T09:01:00.000Z',
          model: 'gemini-2.5-pro',
          tokens: { total: 40, input: 20, output: 20 }
        }
      ]
    });
    const newerPath = createGeminiSession(projectHash, 'session-2026-03-18T09-00-bbbb2222.json', {
      sessionId: 'newer-session',
      projectHash,
      startTime: '2026-03-18T09:00:00.000Z',
      lastUpdated: '2026-03-18T09:05:00.000Z',
      messages: [
        {
          type: 'user',
          content: 'Another message without the keyword',
          timestamp: '2026-03-18T09:00:00.000Z'
        }
      ]
    });

    const allSessions = await geminiSessions.getAllSessions();
    expect(allSessions.map((session) => session.sessionId)).toEqual(['newer-session', 'older-session']);
    expect(allSessions[1]).toEqual(expect.objectContaining({
      filePath: olderPath,
      firstMessage: 'Find the needle in this message',
      tokens: 40,
      model: 'gemini-2.5-pro',
      source: 'gemini'
    }));
    expect(allSessions[1].cost).toBeCloseTo(cost, 8);

    expect(await geminiSessions.getProjectSessions(projectHash)).toEqual([
      {
        sessionId: 'newer-session',
        mtime: expect.any(String),
        size: fs.statSync(newerPath).size,
        filePath: newerPath,
        gitBranch: null,
        firstMessage: 'Another message without the keyword',
        forkedFrom: null,
        source: 'gemini',
        tokens: 0,
        cost: 0,
        model: 'gemini-2.5-pro',
        projectHash,
        projectName: projectHash,
        storageName: projectHash,
        projectRoot: null
      },
      {
        sessionId: 'older-session',
        mtime: expect.any(String),
        size: fs.statSync(olderPath).size,
        filePath: olderPath,
        gitBranch: null,
        firstMessage: 'Find the needle in this message',
        forkedFrom: null,
        source: 'gemini',
        tokens: 40,
        cost: expect.any(Number),
        model: 'gemini-2.5-pro',
        projectHash,
        projectName: projectHash,
        storageName: projectHash,
        projectRoot: null
      }
    ]);
    expect(await geminiSessions.getRecentSessions(1)).toEqual([
      expect.objectContaining({
        sessionId: 'newer-session',
        projectHash
      })
    ]);
    expect(await geminiSessions.getSessionById('older-session')).toEqual(expect.objectContaining({
      sessionId: 'older-session',
      filePath: olderPath,
      source: 'gemini'
    }));
    expect(await geminiSessions.getSession('older-session')).toEqual(expect.objectContaining({
      sessionId: 'older-session',
      projectHash
    }));
    expect(await geminiSessions.searchSessions('needle', 5)).toEqual([
      {
        sessionId: 'older-session',
        projectHash,
        firstMessage: 'Find the needle in this message',
        lastUpdated: new Date('2026-03-17T09:05:00.000Z').getTime(),
        matches: [
          {
            messageIndex: 0,
            role: 'user',
            context: '... the needle in t...',
            timestamp: '2026-03-17T09:00:00.000Z'
          }
        ],
        matchCount: 1,
        source: 'gemini'
      }
    ]);
  });

  test('forks, deletes, and counts sessions and projects', async () => {
    const projectPath = path.join(homeDir, 'workspace', 'fork-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);

    const originalPath = createGeminiSession(projectHash, 'session-2026-03-19T09-00-aaaa1111.json', {
      sessionId: 'source-session',
      projectHash,
      startTime: '2026-03-19T09:00:00.000Z',
      lastUpdated: '2026-03-19T09:05:00.000Z',
      messages: [
        {
          type: 'user',
          content: 'fork me',
          timestamp: '2026-03-19T09:00:00.000Z'
        }
      ]
    });

    vi.spyOn(require('crypto'), 'randomUUID').mockReturnValue('forked-session-id');
    vi.spyOn(require('crypto'), 'randomBytes').mockReturnValue(Buffer.from('abcd1234', 'hex'));

    const beforeCounts = await geminiSessions.getProjectAndSessionCounts();
    const forked = geminiSessions.forkSession('source-session');
    const forkedSession = JSON.parse(fs.readFileSync(forked.filePath, 'utf8'));
    const deleted = geminiSessions.deleteSession('source-session');
    const afterDeleteCounts = await geminiSessions.getProjectAndSessionCounts();
    const removedProject = geminiSessions.deleteProject(projectHash);
    const finalCounts = await geminiSessions.getProjectAndSessionCounts();

    expect(beforeCounts).toEqual({ projectCount: 1, sessionCount: 1 });
    expect(forked).toEqual({
      success: true,
      sessionId: 'forked-session-id',
      filePath: forked.filePath,
      forkedFrom: 'source-session',
      alias: null,
      afterUserMessageNumber: null
    });
    expect(forkedSession).toEqual(expect.objectContaining({
      sessionId: 'forked-session-id',
      forkedFrom: 'source-session'
    }));
    expect(path.dirname(forked.filePath)).toBe(path.dirname(originalPath));
    expect(deleted).toEqual({ success: true, sessionId: 'source-session' });
    expect(fs.existsSync(originalPath)).toBe(false);
    expect(afterDeleteCounts).toEqual({ projectCount: 1, sessionCount: 1 });
    expect(removedProject).toEqual({ success: true, projectHash });
    expect(finalCounts).toEqual({ projectCount: 0, sessionCount: 0 });
  });

  test('fork can keep the selected user turn with assistant output and assign an alias', () => {
    const projectPath = path.join(homeDir, 'workspace', 'fork-range-app');
    fs.mkdirSync(projectPath, { recursive: true });
    const projectHash = hashPath(projectPath);

    createGeminiSession(projectHash, 'session-2026-03-20T09-00-bbbb2222.json', {
      sessionId: 'range-source',
      projectHash,
      startTime: '2026-03-20T09:00:00.000Z',
      lastUpdated: '2026-03-20T09:05:00.000Z',
      messages: [
        { type: 'user', content: 'Question 1', timestamp: '2026-03-20T09:00:00.000Z' },
        { type: 'assistant', content: 'Answer 1', timestamp: '2026-03-20T09:00:10.000Z' },
        { type: 'user', content: 'Question 2', timestamp: '2026-03-20T09:01:00.000Z' }
      ]
    });

    const setAliasMock = vi.fn();
    require.cache[require.resolve('../../../src/server/services/alias')] = {
      id: require.resolve('../../../src/server/services/alias'),
      filename: require.resolve('../../../src/server/services/alias'),
      loaded: true,
      exports: { setAlias: setAliasMock, loadAliases: vi.fn(() => ({})) }
    };

    vi.spyOn(require('crypto'), 'randomUUID').mockReturnValue('range-fork-id');
    vi.spyOn(require('crypto'), 'randomBytes').mockReturnValue(Buffer.from('abcd5678', 'hex'));

    const forked = geminiSessions.forkSession('range-source', {
      afterUserMessageNumber: 1,
      alias: 'fork-range'
    });
    const forkedSession = JSON.parse(fs.readFileSync(forked.filePath, 'utf8'));

    expect(forked).toEqual({
      success: true,
      sessionId: 'range-fork-id',
      filePath: forked.filePath,
      forkedFrom: 'range-source',
      alias: 'fork-range',
      afterUserMessageNumber: 1
    });
    expect(forkedSession.messages).toEqual([
      expect.objectContaining({ type: 'user', content: 'Question 1' }),
      expect.objectContaining({ type: 'assistant', content: 'Answer 1' })
    ]);
    expect(setAliasMock).toHaveBeenCalledWith('range-fork-id', 'fork-range');
  });
});
