const express = require('express');
const router = express.Router();
const notificationHooks = require('../../platforms/notification-hooks');
const { createSameOriginGuard, isLoopbackRequest, isRemoteMutationAllowedByEnv } = require('../services/network-access');

router.use(createSameOriginGuard({
  message: '禁止跨站访问通知配置接口'
}));

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!isLoopbackRequest(req) && !isRemoteMutationAllowedByEnv()) {
    return res.status(403).json({ error: '请在本机访问通知配置。' });
  }
  next();
});

router.get('/', (req, res) => {
  try {
    res.json(notificationHooks.getNotificationSettings());
  } catch (error) {
    console.error('Error getting notification hook settings:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

router.post('/preview', (req, res) => {
  try {
    res.json(notificationHooks.previewNotificationSettings(req.body || {}));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : '无法预览通知设置。' });
  }
});

router.post('/', (req, res) => {
  try {
    const result = notificationHooks.saveNotificationSettings(req.body || {});
    res.json({
      ...result,
      message: '通知设置已保存'
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

router.post('/test', async (req, res) => {
  try {
    await notificationHooks.testNotification(req.body || {});
    const providerName = req.body?.provider?.name || req.body?.provider?.type;
    res.json({
      success: true,
      message: providerName
        ? `${providerName} 测试通知已发送`
        : '系统测试通知已发送'
    });
  } catch (error) {
    console.error('Error testing notification hook settings:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

router.post('/browser-event', (req, res) => {
  if (!isLoopbackRequest(req)) {
    return res.status(403).json({ error: '仅允许本机通知脚本访问浏览器通知接口' });
  }

  try {
    const payload = notificationHooks.emitBrowserNotification(req.body || {});
    res.json({
      success: true,
      notification: payload
    });
  } catch (error) {
    console.error('Error dispatching browser notification event:', error);
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});

module.exports = router;
