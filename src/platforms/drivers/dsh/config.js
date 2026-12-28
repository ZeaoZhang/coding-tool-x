'use strict';

const fs = require('fs');
const { isMap, isScalar, isSeq, parseDocument } = require('yaml');
const { getDshHome } = require('../../../config/paths');
const { readTextFile, writeTextFileAtomic } = require('../../../shared/project-config');

const PATCH_FILE = 'cordis.patch.yml';

function readDshDocument(home, filename, empty, fsImpl = fs) {
  const { content } = readTextFile(home, filename, fsImpl);
  const document = parseDocument(content);
  if (document.errors.length) throw new Error(`Invalid DSH YAML: ${filename}`);
  if (document.contents == null) document.contents = document.createNode(empty);
  if (Array.isArray(empty) ? !isSeq(document.contents) : !isMap(document.contents)) {
    throw new Error(`Invalid DSH document structure: ${filename}`);
  }
  return document;
}

function writeDshDocument(home, filename, document, fsImpl = fs) {
  fsImpl.mkdirSync(home, { recursive: true });
  return writeTextFileAtomic(home, filename, String(document), fsImpl);
}

function dshHome(manifest) {
  return manifest?.paths?.home || getDshHome();
}

// Only trust literal scalars. In particular, Cordis !!js expressions must remain data.
function literal(node) {
  return isScalar(node) && !node.tag ? node.value : undefined;
}

function readLiteral(node) {
  if (isSeq(node) && !node.tag) return node.items.map(readLiteral);
  if (isMap(node) && !node.tag) {
    return Object.fromEntries(node.items.flatMap(({ key, value }) => {
      const name = literal(key);
      const plain = readLiteral(value);
      return typeof name === 'string' && plain !== undefined ? [[name, plain]] : [];
    }));
  }
  return literal(node);
}

module.exports = { PATCH_FILE, dshHome, literal, readLiteral, readDshDocument, writeDshDocument };
