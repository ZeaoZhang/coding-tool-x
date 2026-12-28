'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const zlib = require('node:zlib');

const LOG_NAME = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

async function entriesAt(dir) {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function inventory({ sessionsDir = require('../../runtime').getPlatformRegistry().resolvePaths('dsh').sessions } = {}) {
  const files = [];
  for (const project of await entriesAt(sessionsDir)) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(sessionsDir, project.name);
    for (const session of await entriesAt(projectDir)) {
      if (!session.isDirectory()) continue;
      const sessionDir = path.join(projectDir, session.name);
      let latest;
      for (const entry of await entriesAt(sessionDir)) {
        if (!entry.isFile()) continue;
        const match = LOG_NAME.exec(entry.name);
        if (!match) continue;
        const version = Number(match[1] || 0);
        if (latest && version < latest.version) continue;
        const filePath = path.join(sessionDir, entry.name);
        const stat = await fs.promises.stat(filePath).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (!stat?.size) continue;
        if (!latest || version > latest.version || stat.mtimeMs > latest.mtimeMs ||
            (stat.mtimeMs === latest.mtimeMs && filePath < latest.filePath)) {
          latest = { filePath, version, size: stat.size, mtimeMs: stat.mtimeMs };
        }
      }
      if (latest) {
        // DSH escapes the ID's unsafe UTF-16 code units as ~XXXX for its folder.
        const sessionId = session.name.replace(/~([0-9a-f]{4})/gi, (_, unit) => String.fromCharCode(parseInt(unit, 16)));
        files.push({ ...latest, sessionId });
      }
    }
  }
  return files;
}

// DSH appends independent Zstandard frames. Node's one-shot decoder reads
// only the first frame, so feed it one complete frame at a time.
function frameEnd(bytes, start) {
  if (start + 5 > bytes.length) return 0;
  if (bytes.readUInt32LE(start) !== 0xfd2fb528) throw new Error('Invalid DSH Zstandard frame');
  const descriptor = bytes[start + 4];
  if (descriptor & 0x18) throw new Error('Invalid DSH Zstandard frame header');
  const singleSegment = Boolean(descriptor & 0x20);
  const dictIdSize = [0, 1, 2, 4][descriptor & 3];
  const contentSizeCode = descriptor >>> 6;
  const contentSize = contentSizeCode ? 1 << contentSizeCode : Number(singleSegment);
  let offset = start + 5 + Number(!singleSegment) + dictIdSize + contentSize;
  while (offset + 3 <= bytes.length) {
    const block = bytes.readUIntLE(offset, 3);
    const blockType = (block >>> 1) & 3;
    if (blockType === 3) throw new Error('Invalid DSH Zstandard block');
    offset += 3 + (blockType === 1 ? 1 : block >>> 3);
    if (block & 1) {
      const end = offset + (descriptor & 4 ? 4 : 0);
      return end <= bytes.length ? end : 0;
    }
  }
  // A concurrent append can leave the last frame temporarily incomplete.
  return 0;
}

async function* readLines(filePath) {
  if (!filePath.endsWith('.zstd')) {
    const input = fs.createReadStream(filePath);
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      yield* lines;
    } finally {
      lines.close();
      input.destroy();
    }
    return;
  }
  if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('This Node.js version cannot read Zstandard-compressed DSH sessions');
  const bytes = await fs.promises.readFile(filePath);
  for (let start = 0; start < bytes.length;) {
    const end = frameEnd(bytes, start);
    if (!end) break;
    const text = zlib.zstdDecompressSync(bytes.subarray(start, end)).toString('utf8');
    // DSH writes full newline-terminated rows in each frame.
    yield* text.split('\n');
    start = end;
  }
}

function textContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
}

const tokenKeys = ['input', 'output', 'cached', 'cacheWrite', 'reasoning', 'total'];
const emptyTokens = () => ({ input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: 0, total: 0 });
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function parseUsage(usage) {
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  const cached = count(usage.cacheReadTokens);
  const cacheWrite = count(usage.cacheWriteTokens);
  const reasoning = count(usage.reasoningTokens);
  // Reasoning is a subset of output. DSH reports disjoint cache and input counts.
  const total = count(usage.totalTokens) || input + output + cached + cacheWrite;
  return { input, output, cached, cacheWrite, reasoning, total };
}

function addTokens(target, usage) {
  for (const key of tokenKeys) target[key] += usage[key];
}

async function parse({ filePath, mtimeMs }) {
  const messages = [];
  const usage = emptyTokens();
  let header;
  let title;
  let provider;
  let model;
  let firstMessage;
  let updatedAt;
  let userMessageNumber = 0;
  let inheritedMessageCount = 0;
  let endOfSeed = false;
  for await (const line of readLines(filePath)) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!header) {
      if (event?.type !== 'session' || typeof event.id !== 'string' || !event.id) break;
      header = event;
      updatedAt = count(header.createdAt);
      continue;
    }
    if (!event?.data) continue;
    const { type, data, seq } = event;
    const timestamp = count(event.time) || null;
    if (type === 'session/end-seed' && data.inherited === true) {
      endOfSeed = true;
      inheritedMessageCount = messages.length;
      continue;
    }
    const inherited = header.version < 2 ? seq < (header.seedLength || 0) : header.isSeeded === true && !endOfSeed;
    if (!inherited && timestamp > updatedAt) updatedAt = timestamp;
    if (type === 'session/title') {
      if (typeof data.title === 'string' && data.title.trim()) title = data.title.trim();
      continue;
    }
    const isUser = type === 'user/message' && data.source?.kind === 'user';
    if (!isUser && type !== 'assistant/message') continue;
    const content = textContent(isUser ? data.content : data.message?.content);
    const source = data.message?.source;
    const messageModel = source?.model || null;
    const messageProvider = source?.provider || null;
    const tokens = !isUser && !inherited && data.usage && typeof data.usage === 'object' ? parseUsage(data.usage) : null;
    if (isUser && !firstMessage && content.trim()) firstMessage = content;
    if (messageModel) model = messageModel;
    if (messageProvider) provider = messageProvider;
    if (tokens) addTokens(usage, tokens);
    const role = isUser ? 'user' : 'assistant';
    messages.push({
      messageId: (isUser ? data.id : data.message?.id) || `dsh-${seq ?? messages.length}`,
      role,
      type: role,
      content,
      timestamp,
      model: messageModel,
      provider: messageProvider,
      userMessageNumber: isUser ? ++userMessageNumber : null,
      extraJson: tokens ? JSON.stringify({ usage: tokens }) : null
    });
  }
  if (!header) throw new Error('Missing DSH session header');
  const cwd = typeof header.cwd === 'string' && path.isAbsolute(header.cwd) ? header.cwd : '';
  // DSH directory keys are lossy. The exact cwd in the header distinguishes
  // projects even when native persistence puts them under the same folder.
  const projectName = cwd ? `dsh-${createHash('sha256').update(cwd).digest('hex')}` : '_no-cwd';
  return {
    session: {
      sessionId: header.id,
      projectName,
      projectDisplayName: cwd ? path.basename(cwd) || cwd : 'No project folder',
      projectFullPath: cwd,
      firstMessage: firstMessage || null,
      provider,
      model,
      startedAt: count(header.createdAt) || null,
      updatedAt: updatedAt || mtimeMs,
      usageJson: JSON.stringify(usage),
      extraJson: JSON.stringify({ title, parentSession: header.parentSession, inheritedMessageCount })
    },
    messages
  };
}

module.exports = { inventory, parse, emptyTokens, addTokens };
