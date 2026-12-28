'use strict';

// A throwaway instance for manual browser regression. No credentials or user
// profiles are inherited. Run after the web build: node tests/smoke/workbench.smoke.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');

async function reservePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-workbench-'));
  const cwd = path.join(home, 'payments');
  const root = path.resolve(__dirname, '../..');
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, PM2_HOME: path.join(home, '.pm2'),
    OMP_COMMAND: path.join(home, 'not-installed'), PI_CODING_AGENT_DIR: path.join(home, '.omp/agent'),
    CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    DSH_HOME: path.join(home, '.dsh'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    TMPDIR: home, NODE_ENV: 'production'
  };
  if (process.platform === 'win32') Object.assign(env, { SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home });
  function seed(file, data) {
    const target = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  const ports = ['webUI', 'proxy', 'codexProxy', 'geminiProxy', 'opencodeProxy', 'ompProxy'];
  const reservations = [];
  let child;
  try {
    while (reservations.length < ports.length) reservations.push(await reservePort());
    const reserved = Object.fromEntries(ports.map((key, i) => [key, reservations[i].address().port]));
    seed('.cc-tool/config/config.json', JSON.stringify({ ports: reserved }));
    fs.mkdirSync(cwd);
    const timestamp = new Date().toISOString();
    const sessionId = randomUUID();
    const project = cwd.replace(/[^a-zA-Z0-9]/g, '-');
    seed(`.claude/projects/${project}/${sessionId}.jsonl`, JSON.stringify({ type: 'user', uuid: randomUUID(),
      sessionId, cwd, timestamp, message: { role: 'user', content: '支付超时：检查重试策略' } }) + '\n');
    const id = randomUUID();
    seed(`.codex/sessions/rollout-${id}.jsonl`, [
      { timestamp, type: 'session_meta', payload: { id, cwd, timestamp } },
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '支付超时：核对日志' }] } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const now = Date.now();
    seed('.dsh/sessions/test-project/session-demo/session.v4.jsonl', [
      { type: 'session', version: 4, id: 'session-demo', createdAt: now, cwd, isSeeded: false, delegationDepth: 0 },
      { type: 'user/message', seq: 1, time: now, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '支付超时：DSH 排查' }] } },
      { type: 'assistant/message', seq: 2, time: now + 1, data: { message: { role: 'assistant', source: { model: 'deepseek-v4-pro', provider: 'deepseek' }, content: [{ type: 'text', text: 'DSH answer' }] }, usage: { inputTokens: 100, outputTokens: 20 } } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    seed('.claude/skills/checkout/SKILL.md', '---\nname: checkout\ndescription: 核对支付流程\n---\nReview checkout.\n');
    for (const socket of reservations) socket.close();
    const url = `http://127.0.0.1:${reserved.webUI}`;
    child = spawn(process.execPath, [path.join(root, 'bin/ctx.js'), 'ui', '--daemon'], { cwd: home, env, stdio: ['ignore', 'pipe', 'inherit'] });
    const done = once(child, 'exit');
    process.once('SIGINT', () => child.kill('SIGINT'));
    process.once('SIGTERM', () => child.kill('SIGTERM'));
    let ready = false;
    for await (const line of require('node:readline').createInterface({ input: child.stdout })) {
      console.log(line);
      if (ready || !line.includes(`http://localhost:${reserved.webUI}`)) continue;
      const get = async route => {
        const res = await fetch(`${url}/api/${route}`);
        assert.equal(res.status, 200, route);
        return res.json();
      };
      const { config } = await get('ui-config');
      assert.equal(config.startPage, 'workbench');
      const { platforms } = await get('discovery');
      for (const key of ['claude', 'codex', 'dsh']) assert.equal(platforms.find(p => p.key === key)?.history, 'found');
      await get('dashboard/init');
      for (const prefix of ['', 'codex/', 'gemini/', 'opencode/', 'omp/']) {
        const pool = await get(`${prefix}channels/pool/status`);
        assert.deepEqual(pool.scheduler, { channels: [], pending: 0 });
      }
      for (const [prefix, text] of [['', '检查重试策略'], ['codex/', '核对日志'], ['platforms/dsh/', 'DSH 排查']]) {
        const route = `${prefix}sessions/recent/list?limit=5`;
        let result = await get(route);
        const deadline = Date.now() + 15000;
        while (result.meta?.refreshing && !result.sessions.length && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 100));
          result = await get(route);
        }
        const row = result.sessions.find(item => item.firstMessage?.includes(text));
        assert.equal(row?.projectFullPath, cwd, `${route} should identify the original working directory`);
      }
      assert.equal(fs.existsSync(path.join(home, '.claude/settings.json')), false);
      assert.deepEqual(fs.readdirSync(cwd), []);
      console.log(`Isolated workbench ready: ${url}`);
      ready = true;
    }
    const [code] = await done;
    assert.ok(ready, `Service exited before readiness (${code})`);
  } finally {
    for (const socket of reservations) if (socket.listening) socket.close();
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    fs.rmSync(home, { force: true, recursive: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
