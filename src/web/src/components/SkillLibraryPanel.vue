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
        <n-button text :focusable="false" @click="handleImport" :loading="importing" :disabled="operationPlatform !== 'claude'" class="action-btn">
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
        <n-button text :focusable="false" @click="handleImport" :loading="importing" :disabled="operationPlatform !== 'claude'" class="action-btn">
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
      <span class="asset-summary-item">
        <span class="asset-summary-label">待审批</span>
        <span class="asset-summary-value">{{ pendingCount }}</span>
      </span>
      <span
        v-for="platform in platforms"
        :key="`summary-${platform.key}`"
        class="asset-summary-item"
      >
        <span class="asset-summary-label">{{ platform.label || platform.key }}</span>
        <span class="asset-summary-value">{{ countByPlatform(platform.key) }}</span>
      </span>
      <n-select
        v-if="platforms.length > 1"
        v-model:value="operationPlatform"
        :options="operationPlatformOptions"
        size="tiny"
        class="operation-platform-select"
        aria-label="操作平台"
      />
    </div>

    <!-- 搜索筛选 -->
    <div class="asset-filter-bar">
      <n-input v-model:value="searchQuery" placeholder="搜索技能名称、描述或目录" clearable size="small" class="asset-search">
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <n-select v-model:value="filterStatus" :options="filterOptions" size="small" class="asset-filter" />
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
            <div class="asset-card-main skill-library-main" @click="openDetail(skill)">
              <div class="asset-card-top">
                <div class="asset-card-title-stack">
                  <div class="asset-card-title-row">
                    <span class="asset-status-dot" :class="{ active: isDistributed(skill) }"></span>
                    <span class="asset-name">{{ skill.name || skill.directory }}</span>
                  </div>
                  <div class="asset-tags">
                    <n-tag v-if="skill.platform" type="info" size="tiny" :bordered="false">{{ platformLabel(skill.platform) }}</n-tag>
                    <n-tag v-if="skill.trust === 'approved'" type="success" size="tiny" :bordered="false">已批准</n-tag>
                    <n-tag v-else-if="skill.trust === 'blocked'" type="error" size="tiny" :bordered="false">已阻止</n-tag>
                    <n-tag v-else-if="skill.trust === 'pending'" type="warning" size="tiny" :bordered="false">待审批</n-tag>
                    <n-tag v-else-if="skill.trust === 'needs_review'" type="warning" size="tiny" :bordered="false">需复审</n-tag>
                  </div>
                </div>
              </div>
              <div class="asset-description" v-if="skill.description">{{ truncate(skill.description, 120) }}</div>
              <div class="asset-meta">
                <span class="asset-meta-item mono">{{ skill.directory }}</span>
              </div>
            </div>
            <div class="asset-card-actions skill-library-actions" @click.stop>
              <div class="library-targets">
                <label
                  v-for="platform in platforms"
                  :key="`${skill.controlKey}-${platform.key}`"
                  class="library-target"
                  :class="{ 'is-enabled': targetOf(skill, platform.key)?.enabled }"
                  :title="`${platform.label || platform.key} 分发`"
                >
                  <n-switch
                    size="small"
                    :value="targetOf(skill, platform.key)?.enabled === true"
                    :loading="isToggling(skill, platform.key)"
                    :disabled="isTargetDisabled(skill, platform.key)"
                    :aria-label="`${skill.name || skill.directory} 分发到 ${platform.label || platform.key}`"
                    @update:value="value => handleDistributionToggle(skill, platform.key, value)"
                  />
                  <span class="library-target-label">{{ platform.label || platform.key }}</span>
                  <n-tag
                    v-if="targetStatusMeta(skill, platform.key)"
                    :type="targetStatusMeta(skill, platform.key).type"
                    size="tiny"
                    :bordered="false"
                  >{{ targetStatusMeta(skill, platform.key).label }}</n-tag>
                </label>
              </div>
              <n-button
                v-if="['pending', 'needs_review'].includes(skill.trust)"
                size="tiny"
                tertiary
                type="warning"
                :loading="approvingKey === skill.controlKey"
                @click="handleApprove(skill)"
              >审批</n-button>
              <n-button
                v-if="stalePlatformKeys(skill).length > 0"
                size="tiny"
                tertiary
                type="warning"
                :loading="isToggling(skill, stalePlatformKeys(skill)[0])"
                @click="handleReEnableStale(skill)"
              >重新启用</n-button>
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
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { NButton, NIcon, NInput, NSelect, NSpin, NEmpty, NTag, NSwitch, useMessage } from 'naive-ui'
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
  setSkillTrust,
  refreshSkills,
  getSkillRefreshTask
} from '../api/skills'
import { importFromClaude } from '../api/config-registry'
import SkillRepoManager from './SkillRepoManager.vue'
import SkillCreateModal from './SkillCreateModal.vue'
import SkillDetailDrawer from './SkillDetailDrawer.vue'
import OmpSkillSettingsModal from './OmpSkillSettingsModal.vue'
import { completeOmpSkillSettingsSave } from '../utils/omp-skill-settings'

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
const filterStatus = ref('all')
const operationPlatform = ref(String(props.platform || '').trim().toLowerCase() || 'claude')
const showRepoManager = ref(false)
const showCreateModal = ref(false)
const showDetailDrawer = ref(false)
const showOmpSettingsModal = ref(false)
const ompSettingsEpoch = ref(0)
const selectedSkill = ref(null)
const detailPlatform = ref('')
const togglingKeys = ref({})
const approvingKey = ref('')
const refreshing = ref(false)
const refreshTask = ref(null)
const importing = ref(false)
const loadRequestId = ref(0)

const platforms = computed(() => (Array.isArray(library.value.platforms) ? library.value.platforms : []))
const skills = computed(() => (Array.isArray(library.value.skills) ? library.value.skills : []))
const platformKeySet = computed(() => new Set(platforms.value.map(platform => platform.key)))
const supportsOperationPlatform = computed(() => platformKeySet.value.has(operationPlatform.value))

const operationPlatformOptions = computed(() => platforms.value.map(platform => ({
  label: platform.label || platform.key,
  value: platform.key
})))

const showOmpSettings = computed(() => supportsOperationPlatform.value && operationPlatform.value === 'omp')

const filterOptions = [
  { label: '全部', value: 'all' },
  { label: '已分发', value: 'distributed' },
  { label: '未分发', value: 'undistributed' },
  { label: '待审批 / 需复审', value: 'pending' }
]

const distributedCount = computed(() => skills.value.filter(isDistributed).length)
const pendingCount = computed(() => skills.value.filter(skill => ['pending', 'needs_review'].includes(skill.trust)).length)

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
  if (filterStatus.value === 'distributed') result = result.filter(isDistributed)
  else if (filterStatus.value === 'undistributed') result = result.filter(skill => !isDistributed(skill))
  else if (filterStatus.value === 'pending') result = result.filter(skill => ['pending', 'needs_review'].includes(skill.trust))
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
  if (searchQuery.value) return '没有匹配的技能'
  if (filterStatus.value === 'distributed') return '暂无已分发的技能'
  if (filterStatus.value === 'undistributed') return '暂无未分发的技能'
  if (filterStatus.value === 'pending') return '暂无待审批的技能'
  return '技能库为空，请配置仓库源或创建技能'
})

function platformLabel(key) {
  return platforms.value.find(platform => platform.key === key)?.label || key
}

function targetOf(skill, platform) {
  return skill?.targets?.[platform] || null
}

function isDistributed(skill) {
  return Object.values(skill?.targets || {}).some(target => target?.enabled === true)
}

function countByPlatform(platform) {
  return skills.value.filter(skill => targetOf(skill, platform)?.enabled === true).length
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
  return ['native', 'unsupported', 'blocked', 'conflict', 'needs_approval'].includes(status)
}

const TARGET_STATUS_META = {
  native: { label: '原生', type: 'info' },
  stale: { label: '需更新', type: 'warning' },
  blocked: { label: '已阻止', type: 'error' },
  unsupported: { label: '不支持', type: 'warning' },
  conflict: { label: '占用冲突', type: 'warning' },
  needs_approval: { label: '待审批', type: 'warning' },
  error: { label: '异常', type: 'error' }
}

function targetStatusMeta(skill, platform) {
  return TARGET_STATUS_META[targetOf(skill, platform)?.status] || null
}

function stalePlatformKeys(skill) {
  return Object.entries(skill?.targets || {})
    .filter(([, target]) => target?.status === 'stale')
    .map(([platform]) => platform)
}

const REFUSAL_STATUS_META = {
  needs_approval: { level: 'warning', text: '该技能需要先审批' },
  blocked: { level: 'error', text: '该技能已被阻止' },
  unsupported: { level: 'error', text: '当前平台不支持该技能投影' },
  conflict: { level: 'warning', text: '目标 Skill 目录已被其他来源占用' },
  stale: { level: 'warning', text: '该技能内容已变更，需要重新启用或审批' },
  native: { level: 'warning', text: '该平台使用原生技能目录，无法在此关闭' },
  projection_failed: { level: 'error', text: 'Skill 投影失败' },
  not_found: { level: 'error', text: '技能不存在，可能已被移除' },
  invalid_request: { level: 'error', text: '分发请求参数无效' },
  invalid_target: { level: 'error', text: '不支持的平台目标' },
  missing_source: { level: 'error', text: '技能来源缺失，无法分发' }
}

// 即使响应带 success:true，这些 status 也代表拒绝；status 是权威状态。
const REFUSAL_STATUSES = new Set([
  'needs_approval',
  'blocked',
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
      skills: Array.isArray(data?.skills) ? data.skills : []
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
    message.error(target.status === 'blocked' ? '该平台目标已被阻止' : '当前平台不支持该技能投影')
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

async function handleReEnableStale(skill) {
  for (const platform of stalePlatformKeys(skill)) {
    await handleDistributionToggle(skill, platform, true)
  }
}

async function handleApprove(skill) {
  if (!skill?.controlKey || !['pending', 'needs_review'].includes(skill.trust)) return
  const platform = skill.platform || operationPlatform.value
  approvingKey.value = skill.controlKey
  try {
    const result = await setSkillTrust(skill.controlKey, 'approved', platform, {})
    if (result?.success === false) {
      message.error(result.message || '审批失败')
      return
    }
    skill.trust = result?.trust || 'approved'
    message.success(`技能 "${skill.name || skill.directory}" 已批准，分发开关仍需手动开启`)
    await loadLibrary({ notifyError: false, silent: true })
  } catch (error) {
    message.error('审批失败: ' + errorText(error, '未知错误'))
  } finally {
    approvingKey.value = ''
  }
}

async function handleImport() {
  if (!supportsOperationPlatform.value || operationPlatform.value !== 'claude') return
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
  if (operationPlatform.value !== 'omp' || !showOmpSettingsModal.value || operationToken !== ompSettingsEpoch.value) return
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

watch(platforms, () => {
  if (platforms.value.length === 0) return
  if (!platformKeySet.value.has(operationPlatform.value)) {
    operationPlatform.value = platforms.value[0].key
  }
}, { immediate: true })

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
.operation-platform-select { width: 132px; margin-left: auto; }

.skill-library-card {
  align-items: center;
}

.skill-library-main {
  cursor: pointer;
}

.skill-library-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.library-targets {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px 10px;
  max-width: 360px;
}

.library-target {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-tertiary);
  font-size: 11px;
  cursor: pointer;
}

.library-target.is-enabled {
  color: var(--text-secondary);
}

.library-target-label {
  white-space: nowrap;
}
</style>
