const express = require('express');
const router = express.Router();
const { createSameOriginGuard } = require('../services/network-access');
const {
  DEFAULT_UI_CONFIG,
  displayPreferences,
  loadUIConfig,
  saveUIConfig,
  updateUIConfig,
  updateNestedUIConfig
} = require('../services/ui-config');

router.use(createSameOriginGuard({
  message: '禁止跨站访问 UI 配置接口'
}));

function sendPreferences(res, config) {
  res.json({ success: true, config: displayPreferences(config) });
}

router.get('/', (req, res) => {
  try {
    sendPreferences(res, loadUIConfig());
  } catch (error) {
    console.error('Error getting UI config:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update entire UI config
router.post('/', (req, res) => {
  try {
    const { config } = req.body;
    if (!config) {
      return res.status(400).json({ error: 'Missing config' });
    }
    sendPreferences(res, saveUIConfig(displayPreferences(config)));
  } catch (error) {
    console.error('Error saving UI config:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update specific config key
router.put('/:key', (req, res) => {
  try {
    const { key } = req.params;
    const { value } = req.body;
    if (!Object.hasOwn(DEFAULT_UI_CONFIG, key)) {
      return res.status(400).json({ error: 'Unknown display preference' });
    }

    sendPreferences(res, updateUIConfig(key, value));
  } catch (error) {
    console.error('Error updating UI config:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update nested config
router.put('/:parentKey/:childKey', (req, res) => {
  try {
    const { parentKey, childKey } = req.params;
    const { value } = req.body;
    if (!Object.hasOwn(DEFAULT_UI_CONFIG, parentKey) || typeof DEFAULT_UI_CONFIG[parentKey] !== 'object') {
      return res.status(400).json({ error: 'Unknown display preference group' });
    }

    sendPreferences(res, updateNestedUIConfig(parentKey, childKey, value));
  } catch (error) {
    console.error('Error updating nested UI config:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
