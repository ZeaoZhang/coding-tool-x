<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="formTitle"
    :aria-label="formTitle"
    :mask-closable="false"
    style="width: 640px; max-width: 94vw;"
  >
    <template #footer>
      <div class="modal-footer">
        <n-button @click="visible = false">取消</n-button>
        <n-button type="primary" :loading="saving" @click="handleSave">
          {{ isEditing ? '保存' : '添加' }}
        </n-button>
      </div>
    </template>

    <div class="form-body">
      <n-spin :show="loadingPresets">
        <div class="form-content">
          <!-- 预设选择（仅新增时显示） -->
          <div v-if="!isEditing" class="form-group">
            <div class="group-title">
              <n-icon :size="16" class="group-icon"><FlashOutline /></n-icon>
              <span>快速选择</span>
            </div>
            <div class="preset-grid">
              <button
                type="button"
                :aria-pressed="selectedPreset === -1"
                class="preset-chip"
                :class="{ active: selectedPreset === -1 }"
                @click="selectCustom"
              >
                <n-icon :size="14"><AddOutline /></n-icon>
                <span>自定义</span>
              </button>
              <n-tooltip
                v-for="(preset, index) in presets"
                :key="preset.id"
                :disabled="!isPresetInstalled(preset.id)"
              >
                <template #trigger>
                  <button
                    type="button"
                    :aria-pressed="selectedPreset === index"
                    :disabled="isPresetInstalled(preset.id)"
                    class="preset-chip"
                    :class="{
                      active: selectedPreset === index,
                      disabled: isPresetInstalled(preset.id)
                    }"
                    @click="selectPreset(index)"
                  >
                    {{ preset.id }}
                    <n-icon v-if="isPresetInstalled(preset.id)" :size="12" class="installed-icon">
                      <CheckmarkCircleOutline />
                    </n-icon>
                  </button>
                </template>
                已安装
              </n-tooltip>
            </div>
          </div>

          <!-- 基本信息 -->
          <div class="form-group">
            <div class="group-title">
              <n-icon :size="16" class="group-icon"><InformationCircleOutline /></n-icon>
              <span>基本信息</span>
            </div>

            <div class="field">
              <label class="field-label">
                ID <span class="required">*</span>
              </label>
              <n-input
                v-model:value="formData.id"
                :input-props="{ 'aria-label': '服务器 ID', 'aria-required': true, 'aria-invalid': !!idError }"
                placeholder="服务器唯一标识，如 fetch、memory"
                :disabled="isEditing"
                :status="idError ? 'error' : undefined"
              />
              <span v-if="idError" class="field-error" role="alert">{{ idError }}</span>
            </div>

            <div class="field">
              <label class="field-label">显示名称</label>
              <n-input
                v-model:value="formData.name"
                :input-props="{ 'aria-label': '显示名称' }"
                placeholder="可选，用于展示的名称"
              />
            </div>
          </div>

          <!-- 启用平台 -->
          <div v-if="scope !== 'project'" class="form-group">
            <div class="group-title">
              <n-icon :size="16" class="group-icon"><AppsOutline /></n-icon>
              <span>启用平台</span>
            </div>
            <div class="platform-toggles">
              <label
                v-for="platform in mcpPlatforms"
                :key="platform.key"
                class="platform-item"
              >
                <n-switch size="small" v-model:value="formData.apps[platform.key]"
                  :aria-label="platform.label || platform.title || platform.key" />
                <span class="platform-name">{{ platform.label || platform.title || platform.key }}</span>
              </label>
              <span v-if="mcpPlatforms.length === 0" class="platform-empty">
                当前没有可用的 MCP 平台
              </span>
            </div>
          </div>

          <!-- 服务器配置 -->
          <div class="form-group">
            <div class="group-title">
              <n-icon :size="16" class="group-icon"><ServerOutline /></n-icon>
              <span>服务器配置</span>
            </div>

            <div class="field">
              <label class="field-label">类型</label>
              <n-radio-group v-model:value="serverType" class="type-radios" aria-label="服务器类型">
                <n-radio value="stdio">
                  <span class="radio-label">stdio</span>
                  <span class="radio-desc">本地命令</span>
                </n-radio>
                <n-radio value="streamable_http">
                  <span class="radio-label">streamable_http</span>
                </n-radio>
                <n-radio value="sse">
                  <span class="radio-label">sse</span>
                </n-radio>
              </n-radio-group>
            </div>

            <!-- stdio 配置 -->
            <template v-if="serverType === 'stdio'">
              <div class="field">
                <label class="field-label">
                  命令 <span class="required">*</span>
                </label>
                <n-input
                  v-model:value="formData.server.command"
                  :input-props="{ 'aria-label': '命令', 'aria-required': true }"
                  placeholder="如 npx、uvx、node"
                />
              </div>

              <div class="field">
                <label class="field-label">参数</label>
                <n-dynamic-input
                  v-model:value="formData.server.args"
                  placeholder="点击添加参数"
                  :min="0"
                >
                  <template #create-button-default>添加参数</template>
                  <template #action="{ index, create, remove }">
                    <n-button :aria-label="`删除参数 ${index + 1}`" @click="remove(index)">−</n-button>
                    <n-button :aria-label="`在参数 ${index + 1} 后添加`" @click="create(index)">+</n-button>
                  </template>
                </n-dynamic-input>
              </div>

              <div class="field">
                <label class="field-label">环境变量</label>
                <n-dynamic-input
                  v-model:value="envList"
                  :on-create="() => ({ key: '', value: '' })"
                  :min="0"
                >
                  <template #create-button-default>添加环境变量</template>
                  <template #default="{ value, index }">
                    <div class="kv-row">
                      <n-input v-model:value="value.key" placeholder="变量名" class="kv-key"
                        :input-props="{ 'aria-label': `环境变量 ${index + 1} 名称` }" />
                      <span class="kv-sep">=</span>
                      <n-input v-model:value="value.value" placeholder="值" class="kv-value"
                        :input-props="{ 'aria-label': `环境变量 ${index + 1} 值` }" />
                    </div>
                  </template>
                  <template #action="{ index, create, remove }">
                    <n-button :aria-label="`删除环境变量 ${index + 1}`" @click="remove(index)">−</n-button>
                    <n-button :aria-label="`在环境变量 ${index + 1} 后添加`" @click="create(index)">+</n-button>
                  </template>
                </n-dynamic-input>
              </div>
            </template>

            <!-- streamable_http/sse 配置 -->
            <template v-else>
              <div class="field">
                <label class="field-label">
                  URL <span class="required">*</span>
                </label>
                <n-input
                  v-model:value="formData.server.url"
                  :input-props="{ 'aria-label': 'URL', 'aria-required': true }"
                  placeholder="http://localhost:3000/mcp"
                />
              </div>

              <div class="field">
                <label class="field-label">请求头</label>
                <n-dynamic-input
                  v-model:value="headersList"
                  :on-create="() => ({ key: '', value: '' })"
                  :min="0"
                >
                  <template #create-button-default>添加请求头</template>
                  <template #default="{ value, index }">
                    <div class="kv-row">
                      <n-input v-model:value="value.key" placeholder="Header 名" class="kv-key"
                        :input-props="{ 'aria-label': `请求头 ${index + 1} 名称` }" />
                      <span class="kv-sep">:</span>
                      <n-input v-model:value="value.value" placeholder="值" class="kv-value"
                        :input-props="{ 'aria-label': `请求头 ${index + 1} 值` }" />
                    </div>
                  </template>
                  <template #action="{ index, create, remove }">
                    <n-button :aria-label="`删除请求头 ${index + 1}`" @click="remove(index)">−</n-button>
                    <n-button :aria-label="`在请求头 ${index + 1} 后添加`" @click="create(index)">+</n-button>
                  </template>
                </n-dynamic-input>
              </div>
            </template>
          </div>

          <!-- 附加信息（可折叠） -->
          <n-collapse class="extra-collapse">
            <n-collapse-item name="extra">
              <template #header="{ collapsed }">
                <button type="button" class="collapse-header" :aria-expanded="!collapsed">
                  <n-icon :size="16" class="group-icon"><DocumentTextOutline /></n-icon>
                  <span>附加信息</span>
                  <span class="collapse-hint">（可选）</span>
                </button>
              </template>

              <div class="collapse-content">
                <div class="field">
                  <label class="field-label">描述</label>
                  <n-input
                    v-model:value="formData.description"
                    :input-props="{ 'aria-label': '描述' }"
                    type="textarea"
                    placeholder="服务器功能描述"
                    :rows="2"
                  />
                </div>

                <div class="field">
                  <label class="field-label">标签</label>
                  <n-input
                    v-model:value="tagsInput"
                    :input-props="{ 'aria-label': '标签' }"
                    placeholder="用逗号分隔，如 http, web, fetch"
                  />
                </div>

                <div class="field-row">
                  <div class="field">
                    <label class="field-label">主页</label>
                    <n-input
                      v-model:value="formData.homepage"
                      :input-props="{ 'aria-label': '主页' }"
                      placeholder="https://github.com/..."
                    />
                  </div>
                  <div class="field">
                    <label class="field-label">文档</label>
                    <n-input
                      v-model:value="formData.docs"
                      :input-props="{ 'aria-label': '文档' }"
                      placeholder="https://..."
                    />
                  </div>
                </div>
              </div>
            </n-collapse-item>
          </n-collapse>
        </div>
      </n-spin>
    </div>
  </n-modal>
</template>

<script setup>
import { ref, computed, watch, reactive } from 'vue'
import {
  NModal, NButton, NIcon, NInput, NSwitch,
  NRadioGroup, NRadio, NDynamicInput, NCollapse, NCollapseItem, NSpin, NTooltip
} from 'naive-ui'
import {
  FlashOutline, AddOutline, InformationCircleOutline,
  AppsOutline, ServerOutline, DocumentTextOutline, CheckmarkCircleOutline
} from '@vicons/ionicons5'
import { getPresets, saveServer } from '../api/mcp'
import { saveProjectMcp } from '../api/project-config'
import message from '../utils/message'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'

const props = defineProps({
  visible: {
    type: Boolean,
    default: false
  },
  editingServer: {
    type: Object,
    default: null
  },
  existingIds: {
    type: Array,
    default: () => []
  },
  platforms: {
    type: Array,
    default: () => []
  },
  platform: {
    type: String,
    default: 'claude'
  },
  scope: {
    type: String,
    default: 'user'
  },
  projectPath: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['update:visible', 'saved'])

const visible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

const isEditing = computed(() => !!props.editingServer)
const formTitle = computed(() => isEditing.value ? '编辑 MCP 服务器' : '添加 MCP 服务器')

const presets = ref([])
const loadingPresets = ref(false)
const selectedPreset = ref(-1)
const saving = ref(false)

const { byCapability } = useEnabledCliPlatforms()
const mcpPlatforms = computed(() => (
  props.platforms.length > 0 ? props.platforms : byCapability('mcp')
))

function buildDefaultApps() {
  return Object.fromEntries(
    mcpPlatforms.value.map((platform, index) => [platform.key, index === 0])
  )
}

// 表单数据
const formData = reactive({
  id: '',
  name: '',
  description: '',
  homepage: '',
  docs: '',
  apps: {},
  server: {
    type: 'stdio',
    command: '',
    args: [],
    env: {},
    url: '',
    headers: {}
  }
})

const serverType = ref('stdio')
const envList = ref([])
const headersList = ref([])
const tagsInput = ref('')

// ID 验证
const idError = computed(() => {
  if (!formData.id.trim()) return ''
  if (!isEditing.value && props.existingIds.includes(formData.id.trim())) {
    return '该 ID 已存在'
  }
  return ''
})

// 检查预设是否已安装
function isPresetInstalled(presetId) {
  return props.existingIds.includes(presetId)
}

// 加载预设
async function loadPresets() {
  loadingPresets.value = true
  try {
    const result = await getPresets()
    if (result.success) {
      presets.value = result.presets
    }
  } catch (err) {
    console.error('Failed to load presets:', err)
  } finally {
    loadingPresets.value = false
  }
}

// 选择自定义
function selectCustom() {
  selectedPreset.value = -1
  resetForm()
}

// 选择预设
function selectPreset(index) {
  selectedPreset.value = index
  const preset = presets.value[index]
  if (!preset) return

  // 生成唯一 ID
  let newId = preset.id
  let counter = 1
  while (props.existingIds.includes(newId)) {
    newId = `${preset.id}-${counter}`
    counter++
  }

  formData.id = newId
  formData.name = preset.name || preset.id
  formData.description = preset.description || ''
  formData.homepage = preset.homepage || ''
  formData.docs = preset.docs || ''
  tagsInput.value = (preset.tags || []).join(', ')

  if (preset.server) {
    serverType.value = preset.server.type || 'stdio'
    formData.server = { ...preset.server }
    formData.server.type = serverType.value

    if (preset.server.env) {
      envList.value = Object.entries(preset.server.env).map(([key, value]) => ({ key, value }))
    } else {
      envList.value = []
    }

    if (preset.server.headers) {
      headersList.value = Object.entries(preset.server.headers).map(([key, value]) => ({ key, value }))
    } else {
      headersList.value = []
    }
  }
}

// 重置表单
function resetForm() {
  formData.id = ''
  formData.name = ''
  formData.description = ''
  formData.homepage = ''
  formData.docs = ''
  formData.apps = buildDefaultApps()
  formData.server = {
    type: 'stdio',
    command: '',
    args: [],
    env: {},
    url: '',
    headers: {}
  }
  serverType.value = 'stdio'
  envList.value = []
  headersList.value = []
  tagsInput.value = ''
}

// 填充编辑数据
function fillEditingData() {
  const server = props.editingServer
  if (!server) return

  formData.id = server.id
  formData.name = server.name || ''
  formData.description = server.description || ''
  formData.homepage = server.homepage || ''
  formData.docs = server.docs || ''
  formData.apps = server.apps ? { ...server.apps } : buildDefaultApps()
  tagsInput.value = (server.tags || []).join(', ')

  if (server.server) {
    serverType.value = server.server.type || 'stdio'
    formData.server = { ...server.server }
    formData.server.type = serverType.value

    if (server.server.env && typeof server.server.env === 'object') {
      envList.value = Object.entries(server.server.env).map(([key, value]) => ({ key, value }))
    } else {
      envList.value = []
    }

    if (server.server.headers && typeof server.server.headers === 'object') {
      headersList.value = Object.entries(server.server.headers).map(([key, value]) => ({ key, value }))
    } else {
      headersList.value = []
    }
  }
}

// 保存
async function handleSave() {
  // 验证
  if (!formData.id.trim()) {
    message.error('请输入服务器 ID')
    return
  }

  if (idError.value) {
    message.error(idError.value)
    return
  }

  if (serverType.value === 'stdio' && !formData.server.command?.trim()) {
    message.error('请输入命令')
    return
  }

  if ((serverType.value === 'streamable_http' || serverType.value === 'sse') && !formData.server.url?.trim()) {
    message.error('请输入 URL')
    return
  }

  // 构建服务器配置
  const serverSpec = {
    type: serverType.value
  }

  if (serverType.value === 'stdio') {
    serverSpec.command = formData.server.command
    if (formData.server.args?.length) {
      serverSpec.args = formData.server.args.filter(a => a.trim())
    }
    // 转换环境变量
    const env = {}
    envList.value.forEach(item => {
      const key = item.key.trim()
      if (key && item.value !== '[REDACTED]') {
        env[key] = item.value
      }
    })
    if (Object.keys(env).length > 0) {
      serverSpec.env = env
    }
  } else {
    serverSpec.url = formData.server.url
    // 转换请求头
    const headers = {}
    headersList.value.forEach(item => {
      const key = item.key.trim()
      if (key && item.value !== '[REDACTED]') {
        headers[key] = item.value
      }
    })
    if (Object.keys(headers).length > 0) {
      serverSpec.headers = headers
    }
  }

  // 构建完整数据
  const data = {
    id: formData.id.trim(),
    name: formData.name.trim() || formData.id.trim(),
    server: serverSpec,
    apps: isEditing.value
      ? { ...formData.apps }
      : Object.fromEntries(mcpPlatforms.value.map(platform => [
        platform.key,
        formData.apps[platform.key] === true
      ]))
  }

  if (formData.description.trim()) {
    data.description = formData.description.trim()
  }

  if (formData.homepage.trim()) {
    data.homepage = formData.homepage.trim()
  }

  if (formData.docs.trim()) {
    data.docs = formData.docs.trim()
  }

  if (tagsInput.value.trim()) {
    data.tags = tagsInput.value.split(',').map(t => t.trim()).filter(t => t)
  }

  saving.value = true
  try {
    const result = props.scope === 'project'
      ? await saveProjectMcp(props.projectPath, props.platform, data.id, data.server)
      : await saveServer(data)
    if (result.success) {
      message.success(isEditing.value ? '保存成功' : '添加成功')
      emit('saved')
      visible.value = false
    }
  } catch (err) {
    console.error('Failed to save server:', err)
    message.error(err.response?.data?.error || '保存失败')
  } finally {
    saving.value = false
  }
}

watch(() => props.visible, (val) => {
  if (val) {
    loadPresets()
    if (props.editingServer) {
      fillEditingData()
    } else {
      resetForm()
      selectedPreset.value = -1
    }
  }
}, { immediate: true })

// 监听服务器类型变化
watch(serverType, (newType) => {
  formData.server.type = newType
})
</script>

<style scoped>
.form-body {
  max-height: min(68vh, calc(100dvh - 170px));
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 3px;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}

.form-content {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

/* 表单分组 */
.form-group {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.group-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-primary);
}

.group-icon {
  color: #18a058;
}

/* 预设选择 */
.preset-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.preset-chip {
  display: inline-flex;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-family: inherit;
  align-items: center;
  gap: 4px;
  padding: 6px 12px;
  font-size: 13px;
  border-radius: 16px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-primary);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.2s ease;
}

.preset-chip:hover {
  border-color: rgba(24, 160, 88, 0.4);
  color: var(--text-primary);
}

.preset-chip.active {
  background: rgba(24, 160, 88, 0.1);
  border-color: #18a058;
  color: #18a058;
}

[data-theme="dark"] .preset-chip.active {
  background: rgba(24, 160, 88, 0.15);
  color: #36ad6a;
}

.preset-chip.disabled {
  opacity: 0.6;
  cursor: not-allowed;
  background: var(--bg-tertiary);
}

.preset-chip.disabled:hover {
  border-color: var(--border-primary);
  color: var(--text-secondary);
}

.installed-icon {
  color: #18a058;
  margin-left: 2px;
}

/* 字段 */
.field {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.required {
  color: #f56c6c;
}

.field-error {
  font-size: 12px;
  color: #f56c6c;
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

/* 平台切换 */
.platform-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
}

.platform-item {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.platform-name {
  font-size: 14px;
  color: var(--text-primary);
  user-select: none;
}

/* 类型单选 */
.type-radios {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.radio-label {
  font-weight: 500;
}

.radio-desc {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-left: 4px;
}

/* 键值对行 */
.kv-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
}

.kv-key {
  flex: 1;
}

.kv-sep {
  color: var(--text-tertiary);
  font-weight: 600;
  flex-shrink: 0;
}

.kv-value {
  flex: 1.5;
}

/* 折叠面板 */
.extra-collapse {
  border: none;
}

.collapse-header {
  border: none;
  background: none;
  cursor: pointer;
  font-family: inherit;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.collapse-hint {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-tertiary);
}

.collapse-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 8px;
}

.preset-chip:focus-visible,
.collapse-header:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

@media (max-width: 540px) {
  .field-row { grid-template-columns: 1fr; }
  .platform-toggles, .type-radios { gap: 12px; }
}

/* Naive UI 组件覆盖 */
:deep(.n-dynamic-input) {
  width: 100%;
}

:deep(.n-collapse-item__header-main) {
  font-weight: 600 !important;
}

:deep(.n-collapse-item) {
  border: none !important;
  margin: 0 !important;
}

:deep(.n-collapse-item__content-inner) {
  padding-top: 0 !important;
}

:deep(.n-radio) {
  display: inline-flex;
  align-items: center;
}
</style>
