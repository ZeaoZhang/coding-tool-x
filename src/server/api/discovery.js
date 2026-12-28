'use strict';

const router = require('express').Router();
const { getPlatformContext } = require('../platform-context');
const { discoverPlatforms } = require('../services/platform-discovery');
const { createSameOriginGuard, createRemoteRouteGuard } = require('../services/network-access');

router.get('/', createSameOriginGuard(), createRemoteRouteGuard({ enabled: true }), async (req, res) => {
  try {
    const { registry, dependencies } = getPlatformContext();
    const platforms = await discoverPlatforms(registry, { projectsDir: dependencies.config?.projectsDir });
    res.set('Cache-Control', 'no-store').json({ platforms });
  } catch {
    res.status(503).json({ error: '无法检测本地 CLI，请稍后重试' });
  }
});

module.exports = router;
