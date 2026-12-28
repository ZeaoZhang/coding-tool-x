'use strict';

const express = require('express');
const { createSameOriginGuard, isLoopbackRequest, isRemoteMutationAllowedByEnv } = require('../services/network-access');
const { listRecords, previewRestore, applyRestore } = require('../services/restore-service');

const router = express.Router();
const canWrite = req => isLoopbackRequest(req) || isRemoteMutationAllowedByEnv();
router.use(createSameOriginGuard());

function respond(handler) {
  return (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(handler(req));
    } catch (error) {
      res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : '操作失败，请检查本机配置与备份权限。' });
    }
  };
}

router.get('/', respond(req => ({ records: listRecords(), canWrite: canWrite(req) })));
router.get('/:id/preview', respond(req => previewRestore(req.params.id)));
router.post('/:id/apply', respond(req => {
  if (!canWrite(req)) throw Object.assign(new Error('当前为远程只读访问，请在本机恢复。'), { statusCode: 403 });
  if (!req.body || Object.keys(req.body).some(key => key !== 'fingerprint')) {
    throw Object.assign(new Error('只接受恢复预览指纹。'), { statusCode: 400 });
  }
  return applyRestore(req.params.id, req.body.fingerprint, 'web');
}));

module.exports = router;
