/**
 * 配置导出/导入 API 路由
 */

const express = require('express');
const configExportService = require('../services/config-export-service');
const AdmZip = require('adm-zip');

const router = express.Router();

function parseConfigZip(buffer) {
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry('config.json');
  if (!entry) {
    throw new Error('配置包缺少 config.json');
  }
  if (entry.header?.size > 100 * 1024 * 1024) throw new Error('配置过大');
  const content = entry.getData().toString('utf8');
  return JSON.parse(content);
}

function resolveChannelsByType(exportData) {
  const raw = exportData?.data || {};
  const typed = raw.channelsByType && typeof raw.channelsByType === 'object' ? raw.channelsByType : {};
  return {
    claude: Array.isArray(typed.claude) ? typed.claude : (Array.isArray(raw.channels) ? raw.channels : []),
    codex: Array.isArray(typed.codex) ? typed.codex : [],
    gemini: Array.isArray(typed.gemini) ? typed.gemini : [],
    opencode: Array.isArray(typed.opencode) ? typed.opencode : [],
    omp: Array.isArray(typed.omp) ? typed.omp: []
  };
}

function buildPreviewSummary(data) {
  const channelsByType = resolveChannelsByType(data);
  const pluginsByPlatform = data?.data?.pluginsByPlatform && typeof data.data.pluginsByPlatform === 'object'
    ? data.data.pluginsByPlatform
    : {};
  const platformPlugins = Object.values(pluginsByPlatform).flatMap((snapshot) => (
    Array.isArray(snapshot?.plugins) ? snapshot.plugins : []
  ));
  const plugins = platformPlugins.length > 0
    ? platformPlugins
    : (Array.isArray(data.data.plugins) ? data.data.plugins : []);
  const allChannels = [
    ...channelsByType.claude.map(c => ({ ...c, type: c.type || 'claude' })),
    ...channelsByType.codex.map(c => ({ ...c, type: c.type || 'codex' })),
    ...channelsByType.gemini.map(c => ({ ...c, type: c.type || 'gemini' })),
    ...channelsByType.opencode.map(c => ({ ...c, type: c.type || 'opencode' })),
    ...channelsByType.omp.map(c => ({ ...c, type: c.type || 'omp' }))
  ];

  return {
    version: data.version,
    exportedAt: data.exportedAt,
    counts: {
      configTemplates: (data.data.configTemplates || []).length,
      channels: allChannels.length,
      plugins: plugins.length
    },
    items: {
      configTemplates: (data.data.configTemplates || []).map(t => ({
        id: t.id,
        name: t.name
      })),
      channels: allChannels.map(c => ({
        id: c.id,
        name: c.name,
        type: c.type
      })),
      plugins: plugins.map(p => ({
        name: p.name,
        type: p.type,
        platform: p.platform,
        version: p.version
      }))
    }
  };
}

function sendExport(res, format, options) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const zip = String(format).toLowerCase() === 'zip';
    const result = zip
      ? configExportService.exportAllConfigsZip(options)
      : configExportService.exportAllConfigs(options);
    if (!result.success) return res.status(500).json({ success: false, message: result.message });
    const prefix = options.includeSensitive ? 'ctx-config-sensitive' : 'ctx-config';
    const filename = result.filename || `${prefix}-${new Date().toISOString().slice(0, 10)}.${zip ? 'zip' : 'json'}`;
    res.attachment(filename);
    return zip ? res.type('application/zip').send(result.data) : res.json(result.data);
  } catch {
    return res.status(500).json({ success: false, message: '导出失败，请检查配置和访问权限' });
  }
}

// A link, including a bookmarked or prefetched URL, can only download the ordinary package.
router.get('/', (req, res) => sendExport(res, req.query.format, { includeSensitive: false }));

router.post('/sensitive', (req, res) => {
  if (req.body?.confirmSensitive !== true) {
    return res.status(400).json({ success: false, message: '请确认导出包含明文凭据的完整配置' });
  }
  return sendExport(res, req.body.format, { includeSensitive: true, confirmSensitive: true });
});

const zipBody = express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '100mb' });

function importRequest({ zip = false, preview = false }) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const invalid = message => res.status(400).json({ success: false, message });
    const value = zip ? req.query.overwrite : req.body?.overwrite;
    if (value !== undefined && !(zip ? ['true', 'false'] : [true, false]).includes(value)) {
      return invalid('覆盖选项无效');
    }
    const overwrite = zip ? value === 'true' : value === true;
    let data = req.body?.data;
    if (zip) {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return invalid('缺少 ZIP 文件内容');
      try {
        data = parseConfigZip(req.body);
      } catch {
        return invalid('请检查 ZIP 中的 config.json 是否有效且不超过 100 MB');
      }
    }
    if (!data?.data || typeof data.data !== 'object' || Array.isArray(data.data)) {
      return invalid('无效的导入数据格式');
    }
    try {
      if (preview) {
        const plan = configExportService.previewImport(data, { overwrite });
        return res.json({ success: true, data: { ...buildPreviewSummary(data), ...plan } });
      }
      const fingerprint = zip ? req.get('X-Import-Fingerprint') : req.body.fingerprint;
      if (typeof fingerprint !== 'string' || !fingerprint) return invalid('请先预览导入变更');
      const result = await configExportService.importConfigs(data, { overwrite, fingerprint });
      return res.status(result.code === 'STALE_PLAN' ? 409 : 200).json(result);
    } catch {
      return invalid('无法读取导入计划，请检查配置格式和文件权限');
    }
  };
}

router.post('/preview', importRequest({ preview: true }));
router.post('/preview-zip', zipBody, importRequest({ zip: true, preview: true }));
router.post('/import', importRequest({}));
router.post('/import-zip', zipBody, importRequest({ zip: true }));

module.exports = router;
