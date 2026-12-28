'use strict';

const { isMap, isSeq } = require('yaml');
const { ok, failed } = require('../../../shared/driver-result');
const { validateMcpId } = require('../../../shared/project-config');
const { PATCH_FILE, dshHome, literal, readLiteral, readDshDocument, writeDshDocument } = require('./config');

const PLUGIN = '@deepseek-ai/dsh-mcp-client';
const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/;

function serverName(value) {
  const id = validateMcpId(value);
  if (!SERVER_NAME.test(id)) throw new Error('DSH MCP IDs must be 1–32 letters, digits, underscores, or hyphens');
  return id;
}

function toConfig(id, spec) {
  const type = spec.type || 'stdio';
  const config = { serverName: serverName(id) };
  if (type === 'stdio' && typeof spec.command === 'string' && spec.command.trim()) {
    config.transport = 'stdio';
    config.command = spec.command;
    for (const key of ['args', 'env', 'cwd']) if (spec[key] != null) config[key] = spec[key];
  } else if (type === 'streamable_http' && typeof spec.url === 'string' && /^https?:\/\//i.test(spec.url)) {
    config.transport = 'streamable-http';
    config.url = spec.url;
    if (spec.headers != null) config.headers = spec.headers;
  } else throw new Error('DSH MCP requires a stdio command or a Streamable HTTP URL');
  if (Number.isFinite(spec.timeout) && spec.timeout > 0) config.toolCallTimeoutMs = spec.timeout;
  return config;
}

function fromConfig(config) {
  const { serverName: id, transport, toolCallTimeoutMs, ...values } = config;
  const spec = { type: transport === 'streamable-http' ? 'streamable_http' : transport };
  const keys = spec.type === 'stdio' ? ['command', 'args', 'env', 'cwd'] : ['url', 'headers'];
  for (const key of keys) if (values[key] !== undefined) spec[key] = values[key];
  if (toolCallTimeoutMs !== undefined) spec.timeout = toolCallTimeoutMs;
  return spec;
}

function readRows(document) {
  const entries = new Map();
  for (const row of document.contents.items) {
    if (!isMap(row)) continue;
    const inserted = row.get('insert', true);
    if (isSeq(inserted) && !row.has('id')) {
      for (const entry of inserted.items) {
        if (literal(entry?.get?.('name', true)) !== PLUGIN) continue;
        const entryId = literal(entry.get('id', true));
        if (!entryId) continue;
        entries.set(entryId, { row, inserted, entry, config: entry.get('config', true), disabled: entry.get('disabled', true) });
      }
      continue;
    }
    const record = entries.get(literal(row.get('id', true)));
    const name = literal(row.get('name', true));
    if (!record || (row.has('name') && name !== PLUGIN)) continue;
    if (row.has('config')) record.config = row.get('config', true);
    if (row.has('disabled')) record.disabled = row.get('disabled', true);
  }
  return entries;
}

function nativeEntries(document) {
  const entries = [];
  for (const record of readRows(document).values()) {
    if (record.disabled != null && literal(record.disabled) !== false) continue;
    const config = readLiteral(record.config);
    const id = config?.serverName;
    if (!SERVER_NAME.test(id || '')) continue;
    try { serverName(id); } catch { continue; }
    if (config.transport !== 'stdio' && config.transport !== 'streamable-http') continue;
    entries.push([id, fromConfig(config)]);
  }
  return Object.fromEntries(entries);
}

function createMcpDriver({ manifest, fsImpl } = {}) {
  const home = dshHome(manifest);
  const read = () => readDshDocument(home, PATCH_FILE, [], fsImpl);
  const operations = {
    entries: () => nativeEntries(read()),
    normalize: spec => spec,
    sync(server) {
      const config = toConfig(server.id, server.server);
      const document = read();
      const managedId = `ctx-mcp-${config.serverName}`;
      const inserts = readRows(document);
      const matches = [...inserts].filter(([, row]) => literal(row.config?.get?.('serverName', true)) === config.serverName);
      if (matches.length > 1) throw new Error('More than one native DSH MCP entry uses this server name');
      if (matches.length) {
        const [id, record] = matches[0];
        if (!isMap(record.config) || record.config.tag || record.config.anchor) throw new Error('DSH MCP config must be a literal mapping before editing');
        const next = record.config.clone();
        for (const key of ['command', 'args', 'env', 'cwd', 'url', 'headers', 'toolCallTimeoutMs']) {
          if (!Object.hasOwn(config, key)) next.delete(key);
        }
        for (const [key, value] of Object.entries(config)) next.set(key, value);
        document.add({ id, name: PLUGIN, config: next, disabled: false });
      } else {
        if (inserts.has(managedId) || document.contents.items.some(row => row?.get?.('insert', true)?.items?.some(entry => literal(entry?.get?.('id', true)) === managedId))) {
          throw new Error(`DSH entry ID already exists: ${managedId}`);
        }
        document.add({ insert: [{ id: managedId, name: PLUGIN, config }] });
      }
      writeDshDocument(home, PATCH_FILE, document, fsImpl);
    },
    remove(id) {
      id = serverName(id);
      const document = read();
      const matches = [...readRows(document)].filter(([, record]) => literal(record.config?.get?.('serverName', true)) === id);
      for (const [entryId, record] of matches) {
        const keep = row => literal(row?.get?.('id', true)) !== entryId || row.has('insert');
        const index = record.inserted.items.indexOf(record.entry);
        record.inserted.items.splice(index, 1);
        document.contents.items = document.contents.items.filter(row => (row !== record.row || record.inserted.items.length) && keep(row));
      }
      if (matches.length) writeDshDocument(home, PATCH_FILE, document, fsImpl);
    },
    import(servers) {
      const entries = Object.entries(nativeEntries(read()));
      const now = Date.now();
      for (const [id, spec] of entries) {
        if (Object.hasOwn(servers, id)) (servers[id].apps ||= {}).dsh = true;
        else servers[id] = { id, name: id, server: spec, apps: { dsh: true }, createdAt: now, updatedAt: now };
      }
      return entries.length;
    },
    export(servers) {
      const insert = Object.entries(servers).flatMap(([id, server]) => server.apps?.dsh
        ? [{ id: `ctx-mcp-${serverName(id)}`, name: PLUGIN, config: toConfig(id, server.server) }]
        : []);
      const document = new (require('yaml').Document)(insert.length ? [{ insert }] : []);
      return { format: 'dsh', content: String(document), contentType: 'application/yaml', filename: PATCH_FILE };
    }
  };
  return Object.fromEntries(Object.entries(operations).map(([operation, invoke]) => [operation, (...args) => {
    try { return ok('dsh', 'mcp', operation, invoke(...args)); }
    catch (error) { return failed('dsh', 'mcp', operation, error); }
  }]));
}

module.exports = { createMcpDriver };
