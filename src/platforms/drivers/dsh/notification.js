'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { isMap, isSeq } = require('yaml');
const { PATCH_FILE, dshHome, literal, readDshDocument } = require('./config');

const NOTIFY_FILE = 'coding-tool-notify.mjs';
const ID = 'coding-tool-notify';

function buildDshNotificationScript(type, scriptPath) {
  return `// Managed by Coding Tool. Do not edit manually.
// mode:${type}
import { spawn } from 'node:child_process';

export function apply(ctx) {
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return;
    const child = spawn(process.execPath, [
      ${JSON.stringify(scriptPath)}, '--source=dsh', '--event-type=turn/end',
      ${JSON.stringify(`--mode=${type}`)}
    ], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  });
}
`;
}

function readDshNotification(home = dshHome()) {
  const file = path.join(home, NOTIFY_FILE);
  const document = readDshDocument(home, PATCH_FILE, []);
  const specifier = pathToFileURL(file).href;
  const entries = [];
  const overrides = [];
  for (const row of document.contents.items) {
    if (!isMap(row)) continue;
    const insert = row.get('insert', true);
    if (isSeq(insert)) {
      for (const [index, entry] of insert.items.entries()) {
        if (literal(entry?.get?.('id', true)) === ID) entries.push({ index, insert, row, entry });
      }
    } else if (literal(row.get('id', true)) === ID) overrides.push(row);
  }
  const owned = entries.length <= 1 && !overrides.length && entries.every(({ row, entry }) =>
    !row.has('id') && entry.items.length === 2 && literal(entry.get('name', true)) === specifier
  );
  return { file, document, specifier, entries, owned };
}

module.exports = { NOTIFY_FILE, ID, buildDshNotificationScript, readDshNotification };
