/**
 * 配置导出/导入 API
 */

import { client } from './client'

/**
 * 导出所有配置
 */
export async function exportConfigs(format = 'zip', confirmSensitive = false) {
  const options = { responseType: 'blob' }
  const response = confirmSensitive === true
    ? await client.post('/config-export/sensitive', { format, confirmSensitive: true }, options)
    : await client.get(`/config-export?format=${encodeURIComponent(format)}`, options)
  return response.data
}

/**
 * 预览导入配置
 */
export async function previewImport(data, overwrite = false) {
  const response = await client.post('/config-export/preview', { data, overwrite })
  return response.data
}

/**
 * 预览 ZIP 导入配置
 */
export async function previewImportZip(file, overwrite = false) {
  const response = await client.post(`/config-export/preview-zip?overwrite=${overwrite === true}`, file, {
    headers: {
      'Content-Type': 'application/zip'
    }
  })
  return response.data
}

/**
 * 导入配置
 */
export async function importConfigs(data, overwrite = false, fingerprint) {
  const response = await client.post('/config-export/import', { data, overwrite, fingerprint })
  return response.data
}

/**
 * 导入 ZIP 配置
 */
export async function importConfigsZip(file, overwrite = false, fingerprint) {
  const response = await client.post(`/config-export/import-zip?overwrite=${overwrite === true}`, file, {
    headers: {
      'X-Import-Fingerprint': fingerprint,
      'Content-Type': 'application/zip'
    }
  })
  return response.data
}
