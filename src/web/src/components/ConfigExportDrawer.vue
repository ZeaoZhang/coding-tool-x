<template>
  <n-drawer v-model:show="visible" :width="drawerWidth" placement="right" :mask-closable="!importing" :close-on-esc="!importing">
    <n-drawer-content :closable="!importing" :native-scrollbar="false">
      <template #header>配置导出与导入</template>
      <section class="section" aria-label="导出配置">
        <n-text strong>导出配置</n-text>
        <n-text depth="2">普通导出仅保存主题、面板显示和内置平台偏好，不含凭据、渠道、脚本或原生配置。</n-text>
        <div class="actions">
          <n-button type="primary" :loading="exporting === 'ordinary'" :disabled="busy" @click="download(false)">
            <template #icon><n-icon><DownloadOutline /></n-icon></template>
            普通导出 ZIP
          </n-button>
          <n-button secondary :disabled="busy" @click="confirmSensitive = true">完整导出（敏感）</n-button>
        </div>
        <n-alert v-if="confirmSensitive" type="warning" title="完整配置包包含敏感信息" role="alert">
          渠道 API Key、OAuth 凭据、原生配置、插件和脚本可能以明文保存。文件未加密，请勿分享或上传，迁移后请安全删除。
          <div class="actions confirm">
            <n-button type="warning" :disabled="busy" @click="download(true)">确认导出敏感 ZIP</n-button>
            <n-button @click="confirmSensitive = false">取消</n-button>
          </div>
        </n-alert>
        <n-text v-if="exporting === 'sensitive'" role="status">正在生成敏感配置包…</n-text>
      </section>

      <n-divider />
      <section class="section" aria-label="导入配置">
        <n-text strong>导入配置</n-text>
        <n-text depth="2">仅导入可信来源的 JSON 或 ZIP，包括旧版配置包。文件可能包含凭据和可执行脚本。预览不会写入配置。</n-text>
        <input ref="picker" hidden type="file" accept=".json,.zip" @change="selectFile">
        <div class="actions">
          <n-button :disabled="busy" @click="picker.click()">
            <template #icon><n-icon><CloudUploadOutline /></n-icon></template>
            {{ selected ? '更换文件' : '选择配置文件' }}
          </n-button>
          <n-text v-if="selected" class="filename" depth="2">{{ selected.name }}</n-text>
        </div>
        <template v-if="selected">
          <n-checkbox :checked="overwrite" :disabled="busy" @update:checked="updateOverwrite">
            允许覆盖已有配置并同步至原生平台
          </n-checkbox>
          <n-text v-if="previewing" role="status">正在比对本机配置…</n-text>
          <template v-if="preview">
            <div class="summary" role="status">
              <n-text strong>导入预览</n-text>
              <n-text v-for="(label, action) in labels" :key="action">{{ label }} {{ counts[action] }}</n-text>
            </div>
            <n-text v-if="!preview.changes.length" depth="2">没有可导入的配置，请选择其他文件。</n-text>
            <ul v-else class="changes" aria-label="用户级配置变更" tabindex="0">
              <li v-for="(change, index) in preview.changes" :key="index">
                <n-text :type="change.action === 'modify' ? 'warning' : change.action === 'create' ? 'success' : 'default'">
                  {{ labels[change.action] }}
                </n-text>
                <div class="change-detail">
                  <n-text strong>{{ change.platform }} · {{ types[change.type] || change.type }} · 用户级</n-text>
                  <code>{{ change.path }}</code>
                  <code v-for="path in change.relatedPaths" :key="path">{{ path }}</code>
                  <n-text depth="2">{{ change.reason || change.diff }}</n-text>
                </div>
              </li>
            </ul>
            <n-text depth="2">{{ preview.rollback }}</n-text>
          </template>
          <n-alert v-if="problem" type="error" role="alert">{{ problem }}</n-alert>
          <div class="actions">
            <n-button v-if="problem" :disabled="busy" @click="refreshPreview">重新预览</n-button>
            <n-button v-else :type="overwrite ? 'warning' : 'primary'" :loading="importing" :disabled="!canApply || busy" @click="applyImport">
              {{ overwrite ? '确认覆盖并导入' : '确认导入' }}
            </n-button>
            <n-button :disabled="importing" @click="resetImport">取消</n-button>
          </div>
        </template>
        <n-alert v-if="outcome" role="status" :type="outcome.partial ? 'warning' : 'success'" :title="outcome.partial ? '部分配置未导入，请检查备份' : '导入完成'">
          {{ outcome.message }}
          <code v-if="outcome.backupPath">本机备份：{{ outcome.backupPath }}</code>
        </n-alert>
      </section>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup>
import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue'
import { NAlert, NButton, NCheckbox, NDivider, NDrawer, NDrawerContent, NIcon, NText } from 'naive-ui'
import { CloudUploadOutline, DownloadOutline } from '@vicons/ionicons5'
import { useResponsiveDrawer } from '../composables/useResponsiveDrawer'
import { exportConfigs, previewImport, previewImportZip, importConfigs, importConfigsZip } from '../api/config-export'
import message from '../utils/message'

const props = defineProps({ visible: Boolean })
const emit = defineEmits(['update:visible'])
const { drawerWidth } = useResponsiveDrawer(520, 480)
const visible = computed({ get: () => props.visible, set: value => emit('update:visible', value) })
const labels = { create: '新增', modify: '修改', skip: '跳过' }
const types = {
  configTemplates: '配置模板', channels: '渠道', workspaces: '工作区', favorites: '收藏',
  agents: '智能体', commands: '命令', skills: '技能', plugins: '插件', mcpServers: 'MCP 服务',
  markdownFiles: 'Markdown 文件', uiConfig: '界面偏好', appConfig: '高级配置', prompts: '提示词',
  nativeConfigs: '原生配置', security: '安全配置', oauthCredentials: 'OAuth 凭据', claudeHooks: '通知钩子'
}
const exporting = ref('')
const confirmSensitive = ref(false)
const picker = ref(null)
const selected = shallowRef(null)
const overwrite = ref(false)
const preview = shallowRef(null)
const previewing = ref(false)
const importing = ref(false)
const problem = ref('')
const outcome = shallowRef(null)
const busy = computed(() => Boolean(exporting.value || importing.value || previewing.value))
const counts = computed(() => {
  const result = { create: 0, modify: 0, skip: 0 }
  for (const change of preview.value?.changes || []) result[change.action]++
  return result
})
const canApply = computed(() => preview.value?.fingerprint && (counts.value.create > 0 || counts.value.modify > 0))
let revision = 0

async function download(sensitive) {
  if (busy.value || (sensitive && !confirmSensitive.value)) return
  confirmSensitive.value = false
  exporting.value = sensitive ? 'sensitive' : 'ordinary'
  try {
    const blob = await exportConfigs('zip', sensitive)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `ctx-config-${sensitive ? 'sensitive-' : ''}${new Date().toISOString().slice(0, 10)}.zip`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    message.success(sensitive ? '敏感配置包已生成，请妥善保管' : '普通配置包已生成')
  } catch {
    message.error('导出失败，请检查访问权限和服务状态后重试')
  } finally {
    exporting.value = ''
  }
}

function resetImport() {
  revision++
  selected.value = null
  preview.value = null
  overwrite.value = false
  previewing.value = false
  problem.value = ''
  outcome.value = null
}

function selectFile(event) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file || busy.value) return
  resetImport()
  confirmSensitive.value = false
  selected.value = file
  refreshPreview()
}

function updateOverwrite(value) {
  overwrite.value = value === true
  refreshPreview()
}

const isZip = computed(() => /\.zip$/i.test(selected.value?.name))
async function requestPlan(apply) {
  const request = isZip.value ? (apply ? importConfigsZip : previewImportZip) : (apply ? importConfigs : previewImport)
  const payload = isZip.value ? selected.value : JSON.parse(await selected.value.text())
  return request(payload, overwrite.value, preview.value?.fingerprint)
}

async function refreshPreview() {
  const id = ++revision
  preview.value = null
  previewing.value = true
  problem.value = ''
  try {
    const result = await requestPlan(false)
    if (id !== revision) return
    if (!result.success || !result.data?.fingerprint) throw new Error()
    preview.value = result.data
  } catch (error) {
    if (id === revision) problem.value = error.status === 403 ? '当前访问权限不足，请在本机操作。' : '无法预览，请检查文件格式和读取权限，或更换配置包。'
  } finally {
    if (id === revision) previewing.value = false
  }
}

async function applyImport() {
  if (!canApply.value || busy.value) return
  const id = revision
  importing.value = true
  try {
    const result = await requestPlan(true)
    if (id !== revision) return
    if (!result.success) {
      problem.value = [result.message, result.backupPath].filter(Boolean).join(' · ')
      preview.value = null
      return
    }
    resetImport()
    outcome.value = result
  } catch (error) {
    if (id !== revision) return
    preview.value = null
    problem.value = error.status === 409 ? '配置或目标已变化，请重新预览并确认。'
      : error.status === 403 ? '当前访问权限不足，请在本机操作。' : '无法确认导入结果，请检查本机配置和备份后重新预览。'
  } finally {
    importing.value = false
  }
}

function clearDrawer() {
  confirmSensitive.value = false
  resetImport()
}
watch(visible, show => { if (!show) clearDrawer() })
onBeforeUnmount(clearDrawer)
</script>

<style scoped>
.section, .change-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.actions, .summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.confirm { margin-top: 12px; }
.filename { flex: 1 1 120px; overflow-wrap: anywhere; }
.summary { font-variant-numeric: tabular-nums; }
.summary > :first-child { margin-right: auto; }
.changes {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: min(32vh, 320px);
  overflow: auto;
  border-block: 1px solid var(--border-primary);
}
.changes li {
  display: grid;
  grid-template-columns: 3em 1fr;
  padding: 10px 0;
}
.changes li + li { border-top: 1px solid var(--border-primary); }
.change-detail { gap: 3px; font-size: 13px; }
code { display: block; overflow-wrap: anywhere; font-size: 12px; }
</style>
