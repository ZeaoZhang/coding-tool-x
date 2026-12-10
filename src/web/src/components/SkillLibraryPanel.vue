<template>
  <div class="skills-panel asset-panel skill-library-panel" :class="{ 'in-drawer': inDrawer }">
    <!-- 独立模式头部 -->
    <div class="asset-panel-header" v-if="!inDrawer">
      <div class="asset-title-group">
        <n-button v-if="!hideBack" text @click="$emit('back')" class="back-btn">
          <template #icon><n-icon><ArrowBackOutline /></n-icon></template>
        </n-button>
        <div class="asset-heading">
          <div class="asset-title-row">
            <span class="asset-title">技能库</span>
            <span class="asset-platform-pill">统一管理</span>
          </div>
          <div class="asset-subtitle">一处维护技能，按 CLI 平台分发</div>
        </div>
      </div>
      <div class="asset-action-row">
        <n-button text :focusable="false" :disabled="!supportsOperationPlatform" @click="showCreateModal = true" class="action-btn">
          <template #icon><n-icon><AddOutline /></n-icon></template>
          创建
        </n-button>
        <n-button text :focusable="false" :disabled="!supportsOperationPlatform" @click="showRepoManager = true" class="action-btn">
          <template #icon><n-icon><GitBranchOutline /></n-icon></template>
          仓库
        </n-button>
        <n-button v-if="platformKeySet.has('claude')" text :focusable="false" @click="handleImport" :loading="importing" class="action-btn">
          <template #icon><n-icon><CloudDownloadOutline /></n-icon></template>
          导入
        </n-button>
        <n-button v-if="showOmpSettings" text aria-label="OMP 技能设置" @click="openOmpSettings" class="action-btn">
          <template #icon><n-icon><SettingsOutline /></n-icon></template>
          设置
        </n-button>
        <n-button text :focusable="false" @click="handleRefresh" :loading="refreshing || loading" :disabled="!supportsOperationPlatform" class="action-btn">
          <template #icon><n-icon><RefreshOutline /></n-icon></template>
          刷新远端
        </n-button>
      </div>
    </div>

    <!-- 抽屉模式头部 -->
    <div class="asset-drawer-toolbar" v-if="inDrawer">
      <div class="asset-action-row">
        <n-button text :focusable="false" :disabled="!supportsOperationPlatform" @click="showCreateModal = true" class="action-btn">
          <template #icon><n-icon><AddOutline /></n-icon></template>
          创建
        </n-button>
        <n-button text :focusable="false" :disabled="!supportsOperationPlatform" @click="showRepoManager = true" class="action-btn">
          <template #icon><n-icon><GitBranchOutline /></n-icon></template>
          仓库
        </n-button>
        <n-button v-if="platformKeySet.has('claude')" text :focusable="false" @click="handleImport" :loading="importing" class="action-btn">
          <template #icon><n-icon><CloudDownloadOutline /></n-icon></template>
          导入
        </n-button>
        <n-button v-if="showOmpSettings" text aria-label="OMP 技能设置" @click="openOmpSettings" class="action-btn">
          <template #icon><n-icon><SettingsOutline /></n-icon></template>
          设置
        </n-button>
        <n-button text :focusable="false" @click="handleRefresh" :loading="refreshing || loading" :disabled="!supportsOperationPlatform" class="action-btn">
          <template #icon><n-icon><RefreshOutline /></n-icon></template>
          刷新远端
        </n-button>
      </div>
    </div>

    <!-- 统计栏 -->
    <div class="asset-summary">
      <span class="asset-summary-item">
        <span class="asset-summary-label">技能</span>
        <span class="asset-summary-value">{{ skills.length }}</span>
      </span>
      <span class="asset-summary-item">
        <span class="asset-summary-label">已分发</span>
        <span class="asset-summary-value">{{ distributedCount }}</span>
      </span>
      <n-button v-if="library.management?.enabled === false" text size="small" @click="showMigration = true">
        设置统一管理
      </n-button>
      <n-button v-else-if="library.management?.enabled" text size="small" @click="openMigrationPreview">
        扫描新安装的技能
      </n-button>
    </div>

    <!-- 搜索筛选 -->
    <div class="asset-filter-bar">
      <n-input v-model:value="searchQuery" placeholder="搜索技能名称、描述或目录" clearable size="small" class="asset-search">
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
    </div>

    <!-- 内容区域 -->
    <div class="asset-panel-content">
      <n-spin :show="loading">
        <div v-if="libraryError" class="asset-empty" role="alert">
          <span>{{ libraryError }}</span>
          <n-button size="small" :loading="loading" @click="loadLibrary()">重新加载</n-button>
        </div>
        <div v-if="filteredSkills.length === 0 && !loading && !libraryError" class="asset-empty">
          <n-empty :description="emptyText">
            <template #icon><n-icon size="48" color="var(--text-quaternary)"><ExtensionPuzzleOutline /></n-icon></template>
            <template #extra>
              <n-button v-if="supportsOperationPlatform && skills.length === 0" size="small" @click="showRepoManager = true">配置仓库源</n-button>
            </template>
          </n-empty>
        </div>
        <div v-else class="asset-list">
          <div
            v-for="skill in filteredSkills"
            :key="skill.controlKey || `${skill.platform}:${skill.directory}`"
            class="asset-card skill-library-card"
            :class="{ 'is-enabled': isDistributed(skill) }"
          >
            <div class="asset-card-main skill-library-main">
              <div class="asset-card-top">
                <div class="asset-card-title-stack">
                  <div class="asset-card-title-row">
                    <span class="asset-status-dot" :class="{ active: isDistributed(skill) }"></span>
                    <n-button text class="asset-name skill-detail-trigger" @click="openDetail(skill)">
                      {{ skill.name || skill.directory }}
                    </n-button>
                  </div>
                </div>
              </div>
              <div class="asset-description" v-if="skill.description">{{ truncate(skill.description, 120) }}</div>
              <div class="asset-meta">
                <span class="asset-meta-item mono">{{ skill.directory }}</span>
              </div>
            </div>
            <div v-if="distributionPlatforms(skill).length" class="library-targets" aria-label="CLI 分发开关">
              <div v-for="platform in distributionPlatforms(skill)" :key="platform.key" class="library-target">
                <label class="library-target-control" :title="targetLabel(skill, platform.key)">
                  <n-switch
                    size="small"
                    :value="targetOf(skill, platform.key)?.enabled === true"
                    :loading="isToggling(skill, platform.key)"
                    :disabled="isTargetDisabled(skill, platform.key)"
                    :aria-label="`${skill.name || skill.directory} 分发到 ${targetLabel(skill, platform.key)}`"
                    @update:value="value => handleDistributionToggle(skill, platform.key, value)"
                  />
                  <span class="library-target-label">{{ platformLabel(platform.key) }}</span>
                </label>
                <n-button
                  v-if="targetOf(skill, platform.key)?.status === 'stale'"
                  text
                  size="tiny"
                  :disabled="isToggling(skill, platform.key)"
                  :aria-label="`更新 ${platformLabel(platform.key)} 使用的 Skill`"
                  @click="handleDistributionToggle(skill, platform.key, true)"
                >更新</n-button>
              </div>
            </div>
          </div>
        </div>
      </n-spin>
    </div>

    <!-- 底部提示 -->
    <div class="asset-footer">
      <n-icon size="14" class="asset-info-icon"><InformationCircleOutline /></n-icon>
      <span>分发开关会直接写入对应 CLI 的技能目录；远端仓库刷新只在手动点击后执行</span>
    </div>
    <div v-if="refreshStatusText" class="asset-refresh-status">
      刷新任务：{{ refreshStatusText }}
      <span v-if="refreshTask?.fetchedSkills !== undefined"> · 已处理 {{ refreshTask.fetchedSkills }} 个 Skill</span>
      <span v-if="refreshTask?.failedRepos?.length"> · 失败仓库 {{ refreshTask.failedRepos.length }}</span>
    </div>

    <!-- 弹窗组件 -->
    <SkillRepoManager v-model:visible="showRepoManager" :platform="operationPlatform" @updated="loadLibrary" />
    <SkillCreateModal
      v-model:visible="showCreateModal"
      :platform="operationPlatform"
      @created="loadLibrary"
    />
    <SkillDetailDrawer
      v-model:visible="showDetailDrawer"
      :skill="selectedSkill"
      :platform="detailPlatform"
      @updated="loadLibrary"
    />
    <OmpSkillSettingsModal v-model:visible="showOmpSettingsModal" :operation-token="ompSettingsEpoch" @saved="handleOmpSettingsSaved" />
    <n-modal
      :show="showMigration"
      preset="card"
      title="统一管理 Skills"
      style="width: min(560px, calc(100vw - 32px))"
      :closable="!migrationBusy"
      :mask-closable="false"
      :close-on-esc="!migrationBusy"
      @update:show="closeMigration"
    >
      <p v-if="!migrationPlan">扫描各 CLI 的用户技能，将集中版本存入 ctx 数据目录。各 CLI 通过原路径的软链接读取，原版本会保留备份。</p>
      <n-alert v-if="migrationError" type="error" role="alert">{{ migrationError }}</n-alert>
      <template v-if="migrationPlan?.conflicts.length">
        <p>为同名技能选择统一版本。可以优先采用某个 CLI 的版本，剩余冲突可逐项选择。</p>
        <div v-if="migrationSourceOptions.length" class="migration-source" role="group" aria-label="优先技能来源">
          <n-button
            v-for="source in migrationSourceOptions"
            :key="source.key"
            size="small"
            secondary
            :disabled="migrationBusy"
            @click="selectMigrationSource(source.key)"
          >优先 {{ source.label }}</n-button>
        </div>
      </template>
      <div v-if="migrationPlan?.conflicts.length" class="migration-conflicts">
        <fieldset v-for="conflict in migrationPlan.conflicts" :key="conflict.id" class="migration-conflict">
          <legend>{{ conflict.name }}</legend>
          <n-radio-group v-model:value="migrationSelections[conflict.id]" :name="conflict.id">
            <n-radio v-for="candidate in conflict.candidates" :key="candidate.id" :value="candidate.id">
              {{ candidate.label }}
              <span class="migration-path" :title="candidate.path">{{ candidate.path }}</span>
            </n-radio>
          </n-radio-group>
        </fieldset>
      </div>
      <template #footer>
        <n-space justify="end">
          <n-button :disabled="migrationBusy" @click="closeMigration">稍后</n-button>
          <n-button v-if="migrationPlan" type="primary" :loading="migrationBusy" :disabled="!migrationReady" @click="submitMigration">
            确认迁移
          </n-button>
          <n-button v-else type="primary" :loading="migrationBusy" @click="openMigrationPreview">检查并统一管理</n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { NAlert, NButton, NIcon, NInput, NModal, NRadio, NRadioGroup, NSpace, NSpin, NEmpty, NSwitch, useMessage } from 'naive-ui'
import {
  ArrowBackOutline,
  AddOutline,
  GitBranchOutline,
  RefreshOutline,
  SearchOutline,
  ExtensionPuzzleOutline,
  InformationCircleOutline,
  CloudDownloadOutline,
  SettingsOutline
} from '@vicons/ionicons5'
import {
  getSkillLibrary,
  setSkillDistribution,
  previewSkillMigration,
  applySkillMigration,
  refreshSkills,
  getSkillRefreshTask
} from '../api/skills'
import { importFromClaude } from '../api/config-registry'
import SkillRepoManager from './SkillRepoManager.vue'
import SkillCreateModal from './SkillCreateModal.vue'
import SkillDetailDrawer from './SkillDetailDrawer.vue'
import OmpSkillSettingsModal from './OmpSkillSettingsModal.vue'
import { completeOmpSkillSettingsSave } from '../utils/omp-skill-settings'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'

const props = defineProps({
  inDrawer: { type: Boolean, default: false },
  hideBack: { type: Boolean, default: false },
  drawerVisible: { type: Boolean, default: false },
  platform: { type: String, default: '' }
})

defineEmits(['back', 'updated'])

const message = useMessage()
const loading = ref(false)
const libraryError = ref('')
const library = ref({ platforms: [], skills: [] })
const searchQuery = ref('')
const operationPlatform = ref(String(props.platform || '').trim().toLowerCase() || 'claude')
const showRepoManager = ref(false)
const showCreateModal = ref(false)
const showDetailDrawer = ref(false)
const showOmpSettingsModal = ref(false)
const ompSettingsEpoch = ref(0)
const selectedSkill = ref(null)
const detailPlatform = ref('')
const togglingKeys = ref({})
const showMigration = ref(false)
const migrationBusy = ref(false)
const migrationPlan = ref(null)
const migrationSelections = ref({})
const migrationError = ref('')
let promptedThisOpening = false
const migrationReady = computed(() => migrationPlan.value?.conflicts.every(conflict => migrationSelections.value[conflict.id]))
const refreshing = ref(false)
const refreshTask = ref(null)
const importing = ref(false)
const loadRequestId = ref(0)

const { byCapability } = useEnabledCliPlatforms()
const platforms = computed(() => byCapability('skills').filter(platform => (
  library.value.platforms.some(item => item.key === platform.key)
)))
const skills = computed(() => library.value.skills.filter(skill => (
  skill.platform ? platformKeySet.value.has(skill.platform) : platforms.value.length > 0
)))
const platformKeySet = computed(() => new Set(platforms.value.map(platform => platform.key)))
const supportsOperationPlatform = computed(() => platformKeySet.value.has(operationPlatform.value))

const migrationSourceOptions = computed(() => {
  const keys = new Set()
  for (const conflict of migrationPlan.value?.conflicts ?? []) {
    for (const candidate of conflict.candidates) {
      for (const key of candidate.platforms ?? [candidate.platform]) keys.add(key)
    }
  }
  return platforms.value.filter(platform => keys.has(platform.key))
})

const showOmpSettings = computed(() => supportsOperationPlatform.value && operationPlatform.value === 'omp')

const distributedCount = computed(() => skills.value.filter(isDistributed).length)

const refreshStatusText = computed(() => {
  const status = refreshTask.value?.status || refreshTask.value?.state
  return ({
    never_fetched: '从未刷新',
    queued: '排队中',
    running: '刷新中',
    succeeded: '已完成',
    partial: '部分成功',
    failed: '失败',
    interrupted: '已中断',
    idle: '已完成'
  })[status] || ''
})

const filteredSkills = computed(() => {
  let result = skills.value
  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase()
    result = result.filter(skill => (
      skill.name?.toLowerCase().includes(query)
      || skill.description?.toLowerCase().includes(query)
      || skill.directory?.toLowerCase().includes(query)
    ))
  }
  return [...result].sort((a, b) => (isDistributed(a) === isDistributed(b) ? 0 : isDistributed(a) ? -1 : 1))
})

const emptyText = computed(() => {
  if (!platforms.value.length) return '暂无已启用且支持技能管理的 CLI'
  if (searchQuery.value) return '没有匹配的技能'
  return '技能库为空，请配置仓库源或创建技能'
})

function platformLabel(key) {
  return platforms.value.find(platform => platform.key === key)?.label || key
}

function targetOf(skill, platform) {
  return skill?.targets?.[platform] || null
}

function isDistributed(skill) {
  return platforms.value.some(platform => targetOf(skill, platform.key)?.enabled === true)
}

function distributionPlatforms(skill) {
  return platforms.value.filter(platform => targetOf(skill, platform.key))
}

function toggleKey(skill, platform) {
  return `${skill.controlKey}::${platform}`
}

function isToggling(skill, platform) {
  return togglingKeys.value[toggleKey(skill, platform)] === true
}

function isTargetDisabled(skill, platform) {
  const status = targetOf(skill, platform)?.status
  // native 目录由平台自身持有，connect/断开必须走原生配置；其余拒绝态也在此拦截，
  // 避免用户操作后必然被后端拒绝。
  return ['native', 'unsupported', 'conflict', 'error'].includes(status)
}

const TARGET_STATUS_LABELS = {
  native: '原生',
  stale: '需更新',
  unsupported: '不支持',
  conflict: '占用冲突',
  error: '异常'
}

function targetLabel(skill, platform) {
  const label = platformLabel(platform)
  const status = TARGET_STATUS_LABELS[targetOf(skill, platform)?.status]
  return status ? `${label}（${status}）` : label
}

const REFUSAL_STATUS_META = {
  unsupported: { level: 'error', text: '当前平台不支持该技能投影' },
  conflict: { level: 'warning', text: '目标 Skill 目录已被其他来源占用' },
  stale: { level: 'warning', text: '技能版本需更新，请重新启用或刷新远端' },
  native: { level: 'warning', text: '该平台使用原生技能目录，无法在此关闭' },
  projection_failed: { level: 'error', text: 'Skill 投影失败' },
  not_found: { level: 'error', text: '技能不存在，可能已被移除' },
  invalid_request: { level: 'error', text: '分发请求参数无效' },
  invalid_target: { level: 'error', text: '不支持的平台目标' },
  missing_source: { level: 'error', text: '技能来源缺失，无法分发' }
}

// 即使响应带 success:true，这些 status 也代表拒绝；status 是权威状态。
const REFUSAL_STATUSES = new Set([
  'unsupported',
  'conflict',
  'stale',
  'projection_failed',
  'not_found',
  'invalid_request',
  'invalid_target',
  'missing_source'
])

function refusalMessage(result) {
  const status = result?.status
  const meta = REFUSAL_STATUS_META[status]
  if (meta) {
    return { level: meta.level, text: result?.message ? `${meta.text}：${result.message}` : meta.text }
  }
  return {
    level: 'error',
    text: result?.message || `分发失败${status ? `（${status}）` : ''}`
  }
}

function errorText(error, fallback) {
  return error?.response?.data?.message || error?.message || fallback
}

function notifyRefusal(result) {
  const { level, text } = refusalMessage(result)
  if (level === 'warning') message.warning(text)
  else message.error(text)
}

async function loadLibrary({ notifyError = true, silent = false } = {}) {
  const requestId = ++loadRequestId.value
  if (!silent) loading.value = true
  try {
    const data = await getSkillLibrary()
    if (requestId !== loadRequestId.value) return false
    if (data?.success === false) {
      throw new Error(data.message || '加载技能库失败')
    }
    libraryError.value = ''
    library.value = {
      platforms: Array.isArray(data?.platforms) ? data.platforms : [],
      management: data?.management,
      skills: Array.isArray(data?.skills) ? data.skills : []
    }
    if (data?.management?.enabled === false && !promptedThisOpening && (!props.inDrawer || props.drawerVisible)) {
      promptedThisOpening = true
      showMigration.value = true
    }
    return true
  } catch (error) {
    if (requestId !== loadRequestId.value) return false
    libraryError.value = '加载技能库失败：' + errorText(error, '未知错误')
    if (notifyError) message.error(libraryError.value)
    return false
  } finally {
    if (requestId === loadRequestId.value) loading.value = false
  }
}

async function handleDistributionToggle(skill, platform, enabled) {
  const key = toggleKey(skill, platform)
  if (togglingKeys.value[key]) return
  const target = targetOf(skill, platform)
  if (!target) {
    message.error(`技能缺少 ${platformLabel(platform)} 的分发信息`)
    return
  }
  if (isTargetDisabled(skill, platform)) {
    message.warning(TARGET_STATUS_LABELS[target.status] || '无法切换该 CLI 的分发状态')
    return
  }

  togglingKeys.value[key] = true
  try {
    const result = await setSkillDistribution(skill.controlKey, platform, enabled)
    if (result?.success === true && !REFUSAL_STATUSES.has(result.status)) {
      const nextEnabled = result.status === 'enabled' || result.status === 'native'
        ? true
        : result.status === 'disabled' ? false : enabled
      skill.targets = {
        ...(skill.targets || {}),
        [platform]: {
          ...target,
          enabled: nextEnabled,
          status: result.status || (nextEnabled ? 'enabled' : 'disabled')
        }
      }
      message.success(nextEnabled ? '已分发到 ' + platformLabel(platform) : '已停止分发到 ' + platformLabel(platform))
    } else {
      notifyRefusal(result)
    }
    // 冲突/归属真相来自文件系统，任何 PUT 后都以接口重新拉取为准。
    await loadLibrary({ notifyError: false, silent: true })
  } catch (error) {
    const refusal = error?.response?.data
    if (refusal?.status) notifyRefusal(refusal)
    else message.error('分发失败: ' + errorText(error, '未知错误'))
    await loadLibrary({ notifyError: false, silent: true })
  } finally {
    delete togglingKeys.value[key]
  }
}

function closeMigration() {
  if (migrationBusy.value) return
  showMigration.value = false
  migrationPlan.value = null
  migrationSelections.value = {}
  migrationError.value = ''
}

function selectMigrationSource(platform) {
  const selections = { ...migrationSelections.value }
  for (const conflict of migrationPlan.value.conflicts) {
    const matches = conflict.candidates.filter(candidate => (
      (candidate.platforms ?? [candidate.platform]).includes(platform)
    ))
    if (matches.length === 1) selections[conflict.id] = matches[0].id
  }
  migrationSelections.value = selections
}

async function loadMigrationPlan() {
  migrationPlan.value = null
  migrationSelections.value = {}
  migrationPlan.value = await previewSkillMigration()
}

async function openMigrationPreview() {
  showMigration.value = true
  migrationBusy.value = true
  migrationError.value = ''
  try {
    await loadMigrationPlan()
  } catch (error) {
    migrationError.value = errorText(error, '无法检查技能目录')
  } finally {
    migrationBusy.value = false
  }
  if (migrationPlan.value?.conflicts.length === 0) await submitMigration()
}

async function submitMigration() {
  if (!migrationReady.value || migrationBusy.value) return
  migrationBusy.value = true
  migrationError.value = ''
  let completed = false
  try {
    const result = await applySkillMigration(migrationPlan.value.fingerprint, migrationSelections.value)
    completed = true
    message.success(result.backupPaths?.length ? '统一管理已启用，原版本备份在各技能目录旁' : '统一管理已启用')
    await loadLibrary()
  } catch (error) {
    migrationError.value = errorText(error, '迁移失败')
    if (error?.response?.data?.status === 'plan_changed') {
      try {
        await loadMigrationPlan()
      } catch (previewError) {
        migrationError.value = errorText(previewError, '无法重新检查技能目录')
      }
    }
  } finally {
    migrationBusy.value = false
    if (completed) closeMigration()
  }
}

async function handleImport() {
  if (!platformKeySet.value.has('claude')) return
  importing.value = true
  try {
    const result = await importFromClaude('skills')
    if (result?.success) {
      message.success(`成功导入 ${result.imported} 个技能`)
      await loadLibrary()
    } else {
      message.error(result?.message || '导入失败')
    }
  } catch (error) {
    message.error('导入失败: ' + errorText(error, '未知错误'))
  } finally {
    importing.value = false
  }
}

async function handleRefresh() {
  if (!supportsOperationPlatform.value || refreshing.value) return
  const platform = operationPlatform.value
  const isCurrent = () => platform === operationPlatform.value

  refreshing.value = true
  try {
    const result = await refreshSkills(platform, {})
    if (!isCurrent()) return
    refreshTask.value = result?.task || null
    let task = result?.task
    while (task && ['queued', 'running'].includes(task.status)) {
      await new Promise(resolve => setTimeout(resolve, 250))
      const taskResult = await getSkillRefreshTask(task.id, { platform })
      if (!isCurrent()) return
      task = taskResult?.task
      refreshTask.value = task
    }
    if (!isCurrent()) return
    if (task?.status === 'failed') {
      message.error(task.error || '远端刷新失败')
      return
    }
    if (task?.status === 'partial') {
      message.warning('远端刷新部分成功')
    } else {
      message.success('远端技能刷新完成')
    }
    await loadLibrary()
  } catch (error) {
    if (isCurrent()) message.error('刷新失败: ' + errorText(error, '未知错误'))
  } finally {
    if (isCurrent()) refreshing.value = false
  }
}

function openOmpSettings() {
  if (!showOmpSettings.value) return
  ompSettingsEpoch.value += 1
  showOmpSettingsModal.value = true
}

async function handleOmpSettingsSaved(_settings, operationToken) {
  if (!showOmpSettings.value || !showOmpSettingsModal.value || operationToken !== ompSettingsEpoch.value) return
  showOmpSettingsModal.value = false
  const refreshed = await completeOmpSkillSettingsSave(() => {}, loadLibrary)
  if (operationToken !== ompSettingsEpoch.value) return
  if (refreshed) message.success('技能扫描设置已保存')
  else message.error('设置已保存，但技能列表刷新失败')
}

function openDetail(skill) {
  if (!skill?.directory) return
  selectedSkill.value = skill
  detailPlatform.value = skill.platform || operationPlatform.value
  showDetailDrawer.value = true
}

function truncate(text, length) {
  return text?.length > length ? text.slice(0, length) + '...' : text
}

function applyOperationPlatformFromProps() {
  const candidate = String(props.platform || '').trim().toLowerCase()
  if (candidate && platformKeySet.value.has(candidate)) {
    operationPlatform.value = candidate
  }
}

watch(platforms, (current, previous) => {
  if (!previous.length && current.length) applyOperationPlatformFromProps()
  if (!supportsOperationPlatform.value) operationPlatform.value = current[0]?.key || ''
})

watch(() => props.platform, () => {
  applyOperationPlatformFromProps()
})

onMounted(() => {
  if (!props.inDrawer || props.drawerVisible) {
    loadLibrary()
  }
})

watch(() => props.drawerVisible, value => {
  if (value) loadLibrary()
  else {
    promptedThisOpening = false
    closeMigration()
  }
})

watch(operationPlatform, platform => {
  ompSettingsEpoch.value += 1
  refreshTask.value = null
  refreshing.value = false
  if (platform !== 'omp') showOmpSettingsModal.value = false
})
</script>

<style scoped>
.back-btn { padding: 4px; }
.action-btn { padding: 4px 8px; }

.asset-summary { flex-wrap: wrap; }

.skill-library-card.asset-card {
  flex-direction: column;
  align-items: stretch;
  cursor: default;
}

.skill-detail-trigger {
  min-width: 0;
  justify-content: flex-start;
}

.skill-detail-trigger :deep(.n-button__content),
.library-target-label {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  min-width: 0;
  padding-top: 8px;
  border-top: 1px solid var(--border-primary);
}

.library-target,
.library-target-control {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.library-target-control :deep(.n-switch),
.library-target > .n-button { flex: none; }
.library-target-label { font-size: 12px; }

@media (max-width: 720px) {
  .skill-library-panel .asset-filter-bar {
    width: auto;
  }
}

.migration-source { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.migration-conflicts { display: grid; gap: 12px; max-height: 52vh; overflow: auto; }
.migration-conflict { min-width: 0; border: 1px solid var(--border-primary); border-radius: 6px; }
.migration-conflict :deep(.n-radio-group) { display: grid; gap: 8px; }
.migration-path { display: block; color: var(--text-tertiary); overflow-wrap: anywhere; }
</style>
