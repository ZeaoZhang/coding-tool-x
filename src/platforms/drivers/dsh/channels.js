'use strict';

const path = require('path');
const { isMap, visit } = require('yaml');
const { ok, invalid, failed } = require('../../../shared/driver-result');
const { recordChange, stageNative, watchResource } = require('../../../server/services/restore-service');
const { PATCH_FILE, dshHome, literal, readDshDocument } = require('./config');

const CREDENTIALS_FILE = '.credentials.yaml';
const KEY_REF = 'CTX_DSH_API_KEY';
const ID = 'deepseek-official';
const DEFAULT_URL = 'https://api.deepseek.com/anthropic';
const DEFAULT_MODEL = 'deepseek-flash';
const MANAGED = ' Coding Tool X native DSH connection';
const PROVIDER = 'llm-deepseek';
const MODEL = 'agent-default-model';

function managedId(row) {
  if (!isMap(row) || row.commentBefore !== MANAGED || row.tag || row.anchor || row.items.length !== 2) return;
  const id = literal(row.get('id', true));
  const config = row.get('config', true);
  if ((id === PROVIDER || id === MODEL) && isMap(config) && !config.tag && !config.anchor) return id;
}

// A URL override can inherit a native apiKeyEnv. A matching name alone
// doesn't make that credential ours, especially if another plugin uses it.
function keyUsage(document) {
  let managed = false;
  let shared = false;
  for (const row of document.contents.items) {
    if (managedId(row) === PROVIDER && literal(row.getIn(['config', 'apiKeyEnv'], true)) === KEY_REF) {
      managed = true;
      continue;
    }
    visit(row, {
      Scalar(_, node) {
        if (node.value === KEY_REF) {
          shared = true;
          return visit.BREAK;
        }
      }
    });
    if (shared) break;
  }
  return { managed, shared };
}

function findRows(document, id) {
  return document.contents.items.filter(row => isMap(row) && !row.has('insert') && literal(row.get('id', true)) === id);
}

function currentConfig(document, id) {
  return findRows(document, id).findLast(row => row.has('config'))?.get('config', true);
}

function setConfig(document, id, fields) {
  const previous = currentConfig(document, id);
  if (previous !== undefined && (!isMap(previous) || previous.tag || previous.anchor)) {
    throw new InputError(`DSH entry ${id} does not have an editable configuration mapping`);
  }
  const config = previous?.clone() || document.createNode({});
  for (const [key, value] of Object.entries(fields)) config.set(key, document.createNode(value));
  document.contents.items = document.contents.items.filter(row => managedId(row) !== id);
  const row = document.createNode({ id, config });
  row.commentBefore = MANAGED;
  document.add(row);
}

class InputError extends Error {}

function firstText(...values) {
  return values.find(value => typeof value === 'string' && value.trim());
}

function safeBaseUrl(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return value;
  } catch { /* invalid URL */ }
  throw new InputError('DSH requires a Messages-compatible HTTP(S) base URL without credentials, query or fragment');
}

function credentialRefs(document) {
  if (!document.contents.has('version')) {
    for (const pair of document.contents.items) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(literal(pair.key) || '') || !firstText(literal(pair.value))) {
        throw new InputError('DSH credentials file has an unknown format');
      }
    }
    document.contents = document.createNode({ version: 1, refs: document.contents });
  }
  if (literal(document.contents.get('version', true)) !== 1) throw new InputError('DSH credentials version is unsupported');
  if (!document.has('refs') || document.get('refs') === null) document.set('refs', document.createNode({}));
  const refs = document.get('refs', true);
  if (!isMap(refs) || refs.tag || refs.anchor) throw new InputError('DSH credentials refs must be a mapping');
  return refs;
}

function createChannelsDriver({ manifest } = {}) {
  const home = dshHome(manifest);
  const patch = path.join(home, PATCH_FILE);
  const credentials = path.join(home, CREDENTIALS_FILE);
  const readPatch = () => readDshDocument(home, PATCH_FILE, []);

  function connection(document) {
    const provider = currentConfig(document, PROVIDER);
    const model = currentConfig(document, MODEL);
    const rawUrl = firstText(literal(provider?.get?.('baseURL', true)), process.env.DEEPSEEK_BASE_URL, DEFAULT_URL);
    let baseUrl;
    try { baseUrl = safeBaseUrl(rawUrl); } catch { /* Do not expose a URL containing credentials. */ }
    return {
      id: ID,
      name: 'DeepSeek',
      baseUrl,
      model: firstText(literal(model?.get?.('model', true)), DEFAULT_MODEL),
      wireApi: 'anthropic-messages',
      enabled: true,
      managed: document.contents.items.some(managedId)
    };
  }

  function update(input) {
    const { baseUrl, model, apiKey } = input || {};
    const fields = {};
    if (baseUrl !== undefined) fields.baseURL = safeBaseUrl(baseUrl);
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) throw new InputError('A DSH model ID is required');
    if (apiKey !== undefined && (typeof apiKey !== 'string' || /[\r\n\0]/.test(apiKey))) throw new InputError('Invalid DSH API key');
    const key = apiKey?.trim();
    return recordChange('config', () => {
      watchResource('dsh', patch);
      const document = readPatch();
      if (fields.baseURL !== undefined || key) {
        if (key) {
          watchResource('dsh', credentials);
          const keys = readDshDocument(home, CREDENTIALS_FILE, {});
          const refs = credentialRefs(keys);
          const { managed, shared } = keyUsage(document);
          if (shared || (!managed && refs.has(KEY_REF))) {
            throw new InputError('DSH credential reference is already in use outside this connection');
          }
          refs.set(KEY_REF, key);
          fields.apiKeyEnv = KEY_REF;
          stageNative('dsh', credentials, String(keys), 0o600);
        }
        setConfig(document, PROVIDER, fields);
      }
      if (model !== undefined) setConfig(document, MODEL, { provider: ID, model: model.trim() });
      if (Object.keys(fields).length || model !== undefined) stageNative('dsh', patch, String(document));
      return connection(document);
    }).result;
  }

  function remove() {
    return recordChange('config', () => {
      watchResource('dsh', patch);
      const document = readPatch();
      if (!document.contents.items.some(managedId)) return { success: true };
      const { managed, shared } = keyUsage(document);
      document.contents.items = document.contents.items.filter(row => !managedId(row));
      stageNative('dsh', patch, String(document));
      if (managed && !shared) {
        watchResource('dsh', credentials);
        const keys = readDshDocument(home, CREDENTIALS_FILE, {});
        const refs = credentialRefs(keys);
        if (refs.delete(KEY_REF)) stageNative('dsh', credentials, String(keys), 0o600);
      }
      return { success: true };
    }).result;
  }

  const validateId = id => { if (id !== ID) throw new InputError('Unknown DSH connection'); };
  const operations = {
    list: () => ({ channels: [connection(readPatch())] }),
    create: update,
    update: (id, input) => { validateId(id); return update(input); },
    remove: id => { validateId(id); return remove(); }
  };
  const invoke = (operation, fn, args) => {
    try { return ok('dsh', 'channels', operation, fn(...args)); }
    catch (error) { return (error instanceof InputError ? invalid : failed)('dsh', 'channels', operation, error); }
  };
  const driver = Object.fromEntries(Object.entries(operations).map(([name, fn]) => [name, (...args) => invoke(name, fn, args)]));
  if (!manifest?.api?.routes) return driver;
  return {
    ...driver,
    route(operation, { body, params } = {}) {
      const args = operation === 'create' ? [body] : operation === 'list' ? [] : [params?.channelId, body];
      return driver[operation](...args);
    }
  };
}

module.exports = { createChannelsDriver, CREDENTIALS_FILE };
