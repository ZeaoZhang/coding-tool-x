'use strict';

const { listRecords, previewRestore, applyRestore } = require('../server/services/restore-service');

function handleRestore(args = []) {
  const [id, action] = args;
  let result;
  if (args.length === 1 && id === '--list') {
    result = listRecords();
  } else if (args.length === 2 && ['--preview', '--apply'].includes(action)) {
    const preview = previewRestore(id);
    if (action === '--apply') {
      if (!preview.canApply) throw new Error(preview.reason);
      result = applyRestore(id, preview.fingerprint, 'cli');
    } else {
      result = preview;
    }
  } else {
    throw new Error('用法：ctx restore --list 或 ctx restore <记录ID> --preview|--apply');
  }
  console.log(JSON.stringify(result, null, 2));
  return result;
}

module.exports = { handleRestore };
