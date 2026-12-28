<template>
  <div class="skill-library-panel" :class="{ 'in-drawer': inDrawer }">
    <header v-if="!inDrawer" class="library-header">
      <n-button v-if="!hideBack" quaternary aria-label="返回" @click="$emit('back')">
        <template #icon><n-icon aria-hidden="true"><ArrowBackOutline /></n-icon></template>
      </n-button>
      <h1>技能库</h1>
    </header>
    <nav class="library-nav" aria-label="技能库视图">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        :aria-pressed="page === tab.id"
        @click="switchPage(tab.id)"
      >{{ tab.label }}</button>
    </nav>
    <div v-if="page !== 'history'" class="library-tools">
      <div class="library-actions">
        <span v-if="!platforms.length && !loading && !libraryError" class="library-note">暂无可用 CLI 平台</span>
        <div class="library-action-buttons">
          <template v-if="page === 'local'">
            <n-dropdown trigger="click" :options="platformOptions" @select="createPlatform = $event; showCreateModal = true">
              <n-button type="primary" :disabled="!platforms.length">
                <template #icon><n-icon aria-hidden="true"><AddOutline /></n-icon></template>创建
              </n-button>
            </n-dropdown>
            <n-button v-if="platformKeySet.has('claude')" :loading="importing" @click="handleImport">
              <template #icon><n-icon aria-hidden="true"><CloudDownloadOutline /></n-icon></template>导入
            </n-button>
            <n-button v-if="showOmpSettings" aria-label="OMP 技能设置" @click="openOmpSettings">
              <template #icon><n-icon aria-hidden="true"><SettingsOutline /></n-icon></template>设置
            </n-button>
            <n-button :loading="migrationBusy" :disabled="loading || !!libraryError" @click="openMigrationPreview">
              <template #icon><n-icon aria-hidden="true"><ScanOutline /></n-icon></template>
              扫描新安装的技能
            </n-button>
          </template>
          <template v-else>
            <n-dropdown trigger="click" :options="platformOptions" @select="openRepoManager">
              <n-button type="primary" :disabled="!platforms.length">
                <template #icon><n-icon aria-hidden="true"><GitBranchOutline /></n-icon></template>管理仓库源
              </n-button>
            </n-dropdown>
            <n-dropdown trigger="click" :options="platformOptions" @select="refreshPlatformSkills">
              <n-button :loading="refreshing" :disabled="!platforms.length || refreshing">
                <template #icon><n-icon aria-hidden="true"><RefreshOutline /></n-icon></template>刷新远端
              </n-button>
            </n-dropdown>
          </template>
        </div>
      </div>
      <div v-if="page === 'local'" class="library-filters">
        <n-input
          ref="searchInput"
          v-model:value="searchQuery"
          placeholder="搜索技能名称、描述或目录"
          :input-props="{ 'aria-label': '搜索技能' }"
          clearable
          class="library-search"
        >
          <template #prefix><n-icon aria-hidden="true"><SearchOutline /></n-icon></template>
        </n-input>
        <select v-model="sourceFilter" class="resource-select" aria-label="技能来源">
          <option value="all">全部来源</option>
          <option value="shared">中心库</option>
          <option v-for="item in platforms" :key="item.key" :value="item.key">{{ platformLabel(item.key) }}</option>
        </select>
        <select v-model="filterStatus" class="resource-select" aria-label="分发状态">
          <option value="all">全部状态</option>
          <option value="distributed">已分发</option>
          <option value="undistributed">未分发</option>
        </select>
      </div>
    </div>
    <section v-if="page === 'history'" class="library-content" aria-label="迁移记录">
      <p v-if="historyLoading" class="library-state" role="status">正在读取迁移记录…</p>
      <div v-else-if="historyError" class="library-state" role="alert">
        <span>{{ historyError }}</span>
        <n-button size="small" @click="loadHistory">重试</n-button>
      </div>
      <p v-else-if="!records.length" class="library-state">暂无迁移记录</p>
      <ul v-if="records.length" class="resource-list" role="list">
        <li v-for="record in records" :key="record.id" class="history-row">
          <strong>{{ formatDate(record.createdAt) }} · {{ recordLabels[record.status] || record.status }}</strong>
          <div v-for="group in record.groups" :key="group.name">
            {{ group.name }}<code v-for="path in group.paths" :key="path">{{ path }}</code>
          </div>
          <div v-if="record.backupPaths?.length && !['restored', 'rolled_back'].includes(record.status)">
            备份位置<code v-for="path in record.backupPaths" :key="path">{{ path }}</code>
          </div>
          <n-button v-if="record.status === 'applied'" size="small" @click="restoreRecord = record; restoreError = ''">恢复原件</n-button>
        </li>
      </ul>
    </section>
    <section v-else class="library-content" :aria-label="page === 'local' ? '本地技能' : '仓库与更新'">
      <details v-if="page === 'local' && library.scanPaths" class="scan-paths">
        <summary>扫描路径</summary>
        <dl>
          <template v-for="(path, key) in library.scanPaths" :key="key">
            <dt>{{ key === 'shared' ? '中心库' : platformLabel(key) }}</dt>
            <dd><code>{{ path }}</code></dd>
          </template>
        </dl>
      </details>
      <div v-if="page === 'repos' && (refreshing || refreshStatusText || failedSources.length)" class="report">
        <p role="status">
          {{ platformLabel(refreshPlatform) }} · {{ refreshStatusText || '正在刷新远端…' }}
          <span v-if="refreshTask?.fetchedSkills !== undefined"> · 已处理 {{ refreshTask.fetchedSkills }} 个技能</span>
        </p>
        <div v-for="repo in failedSources" :key="repo.repoId" class="report-line">
          <span>{{ repo.repoId }} · {{ repo.error || '刷新失败' }}</span>
          <n-button size="small" :disabled="refreshing" @click="handleRefresh(repo.repoId)">仅重试此源</n-button>
        </div>
      </div>
      <div v-if="page === 'local' && migrationReport" class="report">
        <div role="status">
          {{ migrationReport.text }}
          <code v-for="path in migrationReport.backupPaths" :key="path">备份：{{ path }}</code>
          <div v-for="item in migrationReport.skipped" :key="item.path">{{ item.reason }} · {{ item.path }}</div>
        </div>
        <n-button size="small" quaternary @click="migrationReport = null">收起</n-button>
      </div>
      <div v-for="warning in library.warnings" :key="warning" class="report" role="alert">{{ warning }}</div>
      <div v-if="libraryError" class="library-state" role="alert">
        <span>{{ libraryError }}</span>
        <n-button size="small" :loading="loading" @click="loadLibrary()">重新加载</n-button>
      </div>
      <n-spin :show="loading" :class="{ 'is-loading': loading }">
        <template #description><span role="status">正在加载技能库…</span></template>
        <div v-if="!loading && !filteredSkills.length && !libraryError" class="library-state" role="status">
          <n-empty :description="emptyText">
            <template #icon><n-icon size="24" aria-hidden="true"><ExtensionPuzzleOutline /></n-icon></template>
            <template #extra>
              <n-button v-if="page === 'local' && hasFilters" size="small" @click="resetFilters">清除筛选</n-button>
              <n-button v-else-if="page === 'local' && platforms.length" size="small" @click="switchPage('repos')">配置仓库源</n-button>
            </template>
          </n-empty>
        </div>
        <template v-if="filteredSkills.length">
          <p class="results-label" role="status">
            {{ page === 'repos' ? `待更新技能 · ${filteredSkills.length}` : `${filteredSkills.length} 个技能` }}
          </p>
          <ul :key="page" class="resource-list" role="list">
            <li
              v-for="skill in filteredSkills"
              :key="skill.controlKey || `${skill.platform}:${skill.directory}`"
              class="skill-row"
            >
              <div class="skill-identity">
                <span class="skill-glyph" :class="{ 'is-distributed': isDistributed(skill) }" aria-hidden="true">
                  <n-icon size="18"><ExtensionPuzzleOutline /></n-icon>
                </span>
                <div class="skill-info">
                  <button class="skill-detail-trigger" type="button" @click="openDetail(skill)">{{ skill.name || skill.directory }}</button>
                  <p v-if="skill.description" class="skill-description">{{ skill.description }}</p>
                  <div class="skill-meta">
                    <code v-if="skill.directory && skill.directory !== (skill.name || skill.directory)">{{ skill.directory }}</code>
                    <span>{{ skill.shared ? '中心库' : sourceLabel(skill) }}</span>
                    <span v-if="skill.shared">来源：{{ platformLabel(skill.platform) }}</span>
                    <span v-if="skill.revision">版本 {{ String(skill.revision).slice(0, 12) }}</span>
                    <span v-else-if="skill.updatedAt">{{ formatDate(skill.updatedAt) }}</span>
                    <span v-if="skill.targets?.[skill.platform]?.status === 'native'">原生受保护</span>
                    <span v-if="hasStatus(skill, 'stale')">需更新</span>
                    <span v-if="hasStatus(skill, 'conflict')">占用冲突</span>
                  </div>
                </div>
              </div>
              <div v-if="distributionPlatforms(skill).length" class="library-targets"
                role="group" :aria-label="`${skill.name || skill.directory} 的 CLI 分发开关`">
                <div v-for="platform in distributionPlatforms(skill)" :key="platform.key" class="library-target">
                  <label class="library-target-control">
                    <span>{{ targetLabel(skill, platform.key) }}</span>
                    <n-switch
                      size="small"
                      :value="targetOf(skill, platform.key)?.enabled === true"
                      :loading="isToggling(skill, platform.key)"
                      :disabled="isTargetDisabled(skill, platform.key)"
                      :aria-label="`${skill.name || skill.directory} 分发到 ${targetLabel(skill, platform.key)}`"
                      @update:value="value => handleDistributionToggle(skill, platform.key, value)"
                    />
                  </label>
                  <n-button
                    v-if="targetOf(skill, platform.key)?.status === 'stale'"
                    size="small"
                    text
                    :disabled="isToggling(skill, platform.key)"
                    :aria-label="`更新 ${platformLabel(platform.key)} 使用的 ${skill.name || skill.directory}`"
                    @click="openUpdate(skill, platform.key)"
                  >更新</n-button>
                </div>
              </div>
            </li>
          </ul>
        </template>
      </n-spin>
    </section>

    <!-- 弹窗组件 -->
    <SkillRepoManager v-model:visible="showRepoManager" :platform="repoPlatform" @updated="loadLibrary" />
    <SkillCreateModal
      v-model:visible="showCreateModal"
      :platform="createPlatform"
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
      title="用户级技能迁移预览"
      class="skill-migration-modal"
      :closable="!migrationBusy"
      :mask-closable="false"
      :close-on-esc="!migrationBusy"
      @update:show="closeMigration"
    >
      <p v-if="!migrationPlan && migrationBusy" role="status">正在扫描本地目录…</p>
      <n-alert v-if="migrationError" type="error" role="alert">{{ migrationError }}</n-alert>
      <template v-if="migrationPlan">
        <p>新增 {{ migrationSummary.added }} · 无需变更 {{ migrationSummary.unchanged }} · 冲突 {{ migrationSummary.conflicts }} · 跳过 {{ migrationSummary.skipped }}</p>
        <p>已选 {{ selectedGroupIds.length }} 组。确认后备份原件，中心库保存所选版本，原路径改为链接。取消勾选可跳过整组。</p>
        <div class="migration-conflicts">
          <fieldset v-for="group in migrationGroups" :key="group.id" class="migration-conflict" :disabled="migrationBusy">
            <legend><label><input v-model="selectedGroupIds" type="checkbox" :value="group.id" />
              {{ group.name }} · {{ group.status === 'conflict' ? '版本冲突' : '新增' }}</label></legend>
            <div v-for="location in group.locations" :key="location.path" class="migration-path">{{ platformLabel(location.platform) }} · {{ location.path }}</div>
            <div v-if="group.target" class="migration-path">中心库：{{ group.target }}</div>
            <div v-for="file in group.linkedPaths" :key="file" class="migration-path">现有链接：{{ file }}</div>
            <div v-for="file in group.backupPaths" :key="file" class="migration-path">备份：{{ file }}</div>
            <div v-if="group.differentFiles?.length" class="migration-path">差异文件：{{ group.differentFiles.join('、') }}</div>
            <div v-if="group.status === 'conflict'" class="versions">
              <div v-for="candidate in group.candidates" :key="candidate.id">
                <label>
                  <input v-model="migrationSelections[group.id]" type="radio" :name="group.id" :value="candidate.id" :disabled="!selectedGroupIds.includes(group.id)" />
                  {{ candidate.label }}<span class="migration-path">{{ candidate.path }}</span>
                </label>
                <pre v-if="candidate.content">{{ candidate.content }}</pre>
              </div>
            </div>
          </fieldset>
          <div v-for="item in migrationPlan.unchanged" :key="item.path">无需变更 · {{ item.name }} · {{ item.path }}</div>
          <div v-for="item in migrationPlan.skipped" :key="item.path">{{ item.reason }} · {{ item.path }}</div>
        </div>
      </template>
      <template #footer>
        <n-space justify="end">
          <n-button :disabled="migrationBusy" @click="closeMigration">稍后</n-button>
          <n-button v-if="migrationPlan" type="primary" :loading="migrationBusy" :disabled="!migrationReady" @click="submitMigration">
            确认迁移
          </n-button>
          <n-button v-else-if="migrationError" @click="openMigrationPreview">重新扫描</n-button>
        </n-space>
      </template>
    </n-modal>
    <n-modal :show="!!restoreRecord" preset="card" class="skill-migration-modal" title="恢复迁移前的版本"
      :closable="!restoring" :mask-closable="false" :close-on-esc="!restoring" @update:show="restoreRecord = null">
      <p>仅还原此记录的原件及中心库版本。链接、内容或备份已变化时，将保留当前版本并停止恢复。</p>
      <div v-for="group in restoreRecord?.groups" :key="group.name">
        {{ group.name }}<code v-for="path in group.paths" :key="path">{{ path }}</code>
      </div>
      <p v-if="restoreError" role="alert">{{ restoreError }}</p>
      <template #footer>
        <n-space justify="end">
          <n-button :disabled="restoring" @click="restoreRecord = null">取消</n-button>
          <n-button type="primary" :loading="restoring" @click="restore">确认恢复</n-button>
        </n-space>
      </template>
    </n-modal>
    <n-modal :show="!!updatePlan" preset="card" class="skill-migration-modal" title="更新目标版本"
      :closable="!updating" :mask-closable="false" :close-on-esc="!updating" @update:show="updatePlan = null">
      <template v-if="updatePlan">
        <p>仅更新 {{ platformLabel(updatePlan.platform) }} · {{ updatePlan.skill.name }}，其他目标保持不变。</p>
        <code>{{ updatePlan.path }}</code>
        <div v-for="item in updatePlan.changes" :key="item.file">{{ item.type }} · {{ item.file }}</div>
        <div class="versions">
          <div>当前 SKILL.md<pre>{{ updatePlan.before }}</pre></div>
          <div>新版 SKILL.md<pre>{{ updatePlan.after }}</pre></div>
        </div>
      </template>
      <template #footer>
        <n-space justify="end">
          <n-button :disabled="updating" @click="updatePlan = null">取消</n-button>
          <n-button type="primary" :loading="updating" @click="confirmUpdate">确认更新</n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { NAlert, NButton, NDropdown, NIcon, NInput, NModal, NSpace, NSpin, NEmpty, NSwitch, useMessage } from 'naive-ui'
import {
  ArrowBackOutline,
  AddOutline,
  GitBranchOutline,
  RefreshOutline,
  SearchOutline,
  ScanOutline,
  ExtensionPuzzleOutline,
  CloudDownloadOutline,
  SettingsOutline
} from '@vicons/ionicons5'
import {
  getSkillLibrary,
  setSkillDistribution,
  previewSkillMigration,
  applySkillMigration,
  getSkillMigrations,
  restoreSkillMigration,
  previewSkillUpdate,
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
const searchInput = ref(null)
const searchQuery = ref('')
const filterStatus = ref('all')
const sourceFilter = ref('all')
const page = ref('local')
const tabs = [{ id: 'local', label: '本地技能' }, { id: 'repos', label: '仓库与更新' }, { id: 'history', label: '迁移记录' }]
const records = ref([])
const historyLoading = ref(false)
const historyError = ref('')
const restoreError = ref('')
const restoreRecord = ref(null)
const restoring = ref(false)
const recordLabels = {
  applied: '已迁移', restored: '已恢复', rolled_back: '已撤回',
  applying: '迁移未完成，请检查备份', restoring: '恢复未完成，请检查备份', needs_recovery: '需手动恢复'
}
const updatePlan = ref(null)
const updating = ref(false)
const failedSources = ref([])
const createPlatform = ref('')
const repoPlatform = ref('')
const refreshPlatform = ref('')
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
const migrationReport = ref(null)
const selectedGroupIds = ref([])
const migrationGroups = computed(() => migrationPlan.value?.groups ??
  (migrationPlan.value?.conflicts || []).map(group => ({ ...group, status: 'conflict' })))
const migrationSummary = computed(() => migrationPlan.value?.summary || {
  added: migrationGroups.value.filter(group => group.status !== 'conflict').length,
  conflicts: migrationPlan.value?.conflicts?.length || 0,
  skipped: migrationPlan.value?.skipped?.length || 0, unchanged: migrationPlan.value?.unchanged?.length || 0
})
const migrationReady = computed(() => selectedGroupIds.value.length > 0 && migrationGroups.value.every(group =>
  !selectedGroupIds.value.includes(group.id) || group.status !== 'conflict' || migrationSelections.value[group.id]))
const refreshing = ref(false)
const refreshTask = ref(null)
const importing = ref(false)
const loadRequestId = ref(0)

const { byCapability } = useEnabledCliPlatforms()
const platforms = computed(() => byCapability('skills').filter(platform => (
  library.value.platforms.some(item => item.key === platform.key)
)))
const skills = computed(() => (Array.isArray(library.value.skills) ? library.value.skills : []))
const platformKeySet = computed(() => new Set(platforms.value.map(platform => platform.key)))
const platformOptions = computed(() => platforms.value.map(({ key, label }) => ({ key, label: label || key })))

const hasFilters = computed(() => !!searchQuery.value.trim() || sourceFilter.value !== 'all' || filterStatus.value !== 'all')

const showOmpSettings = computed(() => platformKeySet.value.has('omp'))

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
  if (page.value === 'repos') return result.filter(skill => hasStatus(skill, 'stale'))
  if (sourceFilter.value === 'shared') result = result.filter(skill => skill.shared)
  else if (sourceFilter.value !== 'all') result = result.filter(skill =>
    !skill.shared && (skill.sourcePlatforms || [skill.platform]).includes(sourceFilter.value))
  if (filterStatus.value === 'distributed') result = result.filter(isDistributed)
  else if (filterStatus.value === 'undistributed') result = result.filter(skill => !isDistributed(skill))
  const query = searchQuery.value.trim().toLowerCase()
  if (query) {
    result = result.filter(skill => (
      skill.name?.toLowerCase().includes(query)
      || skill.description?.toLowerCase().includes(query)
      || skill.directory?.toLowerCase().includes(query)
    ))
  }
  return [...result].sort((a, b) => (isDistributed(a) === isDistributed(b) ? 0 : isDistributed(a) ? -1 : 1))
})

const emptyText = computed(() => {
  if (page.value === 'repos') return '没有待更新的分发目标'
  return hasFilters.value ? '没有匹配的技能' : '暂无技能'
})

function resetFilters() {
  searchQuery.value = ''
  sourceFilter.value = 'all'
  filterStatus.value = 'all'
  searchInput.value?.focus()
}

function platformLabel(key) {
  return platforms.value.find(platform => platform.key === key)?.label || key
}

function targetOf(skill, platform) {
  return skill?.targets?.[platform] || null
}

function isDistributed(skill) {
  return distributionPlatforms(skill).some(({ key }) => {
    const target = skill.targets[key]
    return target.enabled && !['native', 'unsupported'].includes(target.status)
  })
}

function distributionPlatforms(skill) {
  return platforms.value.filter(platform => targetOf(skill, platform.key))
}

function hasStatus(skill, status) {
  return distributionPlatforms(skill).some(({ key }) => skill.targets[key].status === status)
}

function sourceLabel(skill) {
  return [...(skill.sourcePlatforms || [skill.platform]).map(platformLabel), skill.repoId].filter(Boolean).join(' · ')
}

function formatDate(date) {
  return date ? new Date(date).toLocaleString() : ''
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
  return skill.protected || skill.readonly || !['enabled', 'disabled', 'stale'].includes(status)
}

const TARGET_STATUS_LABELS = {
  native: '原生受保护',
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
      scanPaths: data?.scanPaths,
      warnings: data?.warnings,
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

async function openUpdate(skill, platform) {
  try {
    const plan = await previewSkillUpdate(skill.controlKey, platform)
    if (!plan.fingerprint || plan.success === false) throw new Error(plan.message || '无法验证目标版本')
    updatePlan.value = { ...plan, skill, platform }
  } catch (error) {
    message.error(errorText(error, '无法预览更新'))
  }
}

async function confirmUpdate() {
  if (updating.value || !updatePlan.value) return
  const { skill, platform, fingerprint } = updatePlan.value
  updating.value = true
  try {
    await handleDistributionToggle(skill, platform, true, fingerprint)
  } finally {
    updating.value = false
    updatePlan.value = null
  }
}

async function handleDistributionToggle(skill, platform, enabled, fingerprint) {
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
  if (enabled && target.status === 'stale' && !fingerprint) return openUpdate(skill, platform)

  togglingKeys.value[key] = true
  try {
    const result = fingerprint
      ? await setSkillDistribution(skill.controlKey, platform, enabled, fingerprint)
      : await setSkillDistribution(skill.controlKey, platform, enabled)
    if (result?.success === true && result.status === (enabled ? 'enabled' : 'disabled')) {
      message.success(enabled ? '已分发到 ' + platformLabel(platform) : '已停止分发到 ' + platformLabel(platform))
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
  selectedGroupIds.value = []
  migrationError.value = ''
}

async function loadMigrationPlan() {
  migrationPlan.value = null
  migrationSelections.value = {}
  selectedGroupIds.value = []
  const plan = await previewSkillMigration()
  if (!plan?.fingerprint || plan.success === false) throw new Error(plan?.message || '迁移预览不可用')
  migrationPlan.value = plan
  selectedGroupIds.value = migrationGroups.value.map(group => group.id)
  if (!migrationGroups.value.length) {
    migrationReport.value = {
      text: `没有待迁移的技能 · 无需变更 ${migrationSummary.value.unchanged} · 跳过 ${migrationSummary.value.skipped}`,
      skipped: migrationPlan.value.skipped
    }
    showMigration.value = false
  }
}

async function openMigrationPreview() {
  if (migrationBusy.value) return
  migrationReport.value = null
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
}

async function submitMigration() {
  if (!migrationReady.value || migrationBusy.value) return
  migrationBusy.value = true
  migrationError.value = ''
  let completed = false
  try {
    const ids = selectedGroupIds.value
    const selections = Object.fromEntries(Object.entries(migrationSelections.value).filter(([id]) => ids.includes(id)))
    const result = await applySkillMigration(migrationPlan.value.fingerprint, selections, ids)
    if (!result.success) throw new Error(result.message || '迁移失败')
    migrationReport.value = {
      text: `已迁移 ${result.summary?.migrated ?? ids.length} 组 · 跳过 ${result.summary?.skipped ?? 0} · 可在迁移记录中恢复`,
      backupPaths: result.backupPaths
    }
    completed = true
    message.success('所选技能迁移完成')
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

function switchPage(value) {
  page.value = value
  if (value === 'history') loadHistory()
}

async function loadHistory() {
  if (historyLoading.value) return
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await getSkillMigrations()
    if (!Array.isArray(result.records)) throw new Error(result.message || '无法读取迁移记录')
    records.value = result.records
  } catch (error) {
    historyError.value = errorText(error, '无法读取迁移记录')
  } finally {
    historyLoading.value = false
  }
}

async function restore() {
  if (restoring.value || !restoreRecord.value) return
  restoring.value = true
  restoreError.value = ''
  try {
    const result = await restoreSkillMigration(restoreRecord.value.id)
    if (!result.success || result.status !== 'restored') throw new Error(result.message || '恢复未完成')
    restoreRecord.value = null
    migrationReport.value = null
    message.success('已恢复迁移前的技能')
    await Promise.all([loadHistory(), loadLibrary()])
  } catch (error) {
    restoreError.value = errorText(error, '恢复失败，请检查备份')
  } finally {
    restoring.value = false
  }
}

async function handleImport() {
  if (!platformKeySet.value.has('claude') || importing.value) return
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

function openRepoManager(platform) {
  repoPlatform.value = platform
  showRepoManager.value = true
}

function refreshPlatformSkills(platform) {
  if (refreshing.value) return
  refreshPlatform.value = platform
  failedSources.value = []
  refreshTask.value = null
  return handleRefresh()
}

async function handleRefresh(repoId) {
  const platform = refreshPlatform.value
  if (!platformKeySet.value.has(platform) || refreshing.value) return

  refreshing.value = true
  try {
    const result = await refreshSkills(platform, repoId ? { repoId } : {})
    refreshTask.value = result?.task || null
    let task = result?.task
    while (task && ['queued', 'running'].includes(task.status)) {
      await new Promise(resolve => setTimeout(resolve, 250))
      const taskResult = await getSkillRefreshTask(task.id, { platform })
      task = taskResult?.task
      refreshTask.value = task
    }
    const remaining = repoId ? failedSources.value.filter(item => item.repoId !== repoId) : []
    failedSources.value = [...remaining, ...(task?.failedRepos || [])]
    if (!['partial', 'succeeded'].includes(task?.status)) {
      message.error(task?.error || '远端刷新失败或已中断')
      return
    }
    if (task?.status === 'partial') {
      message.warning('远端刷新部分成功')
    } else {
      message.success('远端技能刷新完成')
    }
    await loadLibrary()
  } catch (error) {
    message.error('刷新失败: ' + errorText(error, '未知错误'))
  } finally {
    refreshing.value = false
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
  selectedSkill.value = { ...skill, labels: Object.fromEntries(platforms.value.map(item => [item.key, platformLabel(item.key)])) }
  detailPlatform.value = skill.platform || props.platform || platforms.value[0]?.key || ''
  showDetailDrawer.value = true
}

onMounted(() => {
  if (!props.inDrawer || props.drawerVisible) {
    loadLibrary()
  }
})

watch(() => props.drawerVisible, value => {
  if (value) loadLibrary()
  else {
    page.value = 'local'
    if (!restoring.value) restoreRecord.value = null
    if (!updating.value) updatePlan.value = null
    closeMigration()
  }
})

watch(showOmpSettings, available => {
  if (available) return
  ompSettingsEpoch.value += 1
  showOmpSettingsModal.value = false
})
</script>

<style scoped src="../styles/resource-select.css"></style>

<style scoped>
.skill-library-panel {
  --library-gutter: 18px;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--border-primary);
  border-radius: 10px;
  background: var(--bg-primary);
  color: var(--text-primary);
}

.skill-library-panel.in-drawer {
  --library-gutter: 14px;
  flex: 1;
  border: 0;
  border-radius: 0;
}

.library-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 18px var(--library-gutter) 3px;
}

.library-header h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 650;
}

.library-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 0 clamp(12px, 4cqi, 24px);
  padding-inline: var(--library-gutter);
  border-bottom: 1px solid var(--border-primary);
}

.library-nav button {
  min-height: 44px;
  margin-bottom: -1px;
  padding: 0 2px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}

.library-nav button[aria-pressed="true"] {
  border-color: var(--brand-title-color);
  color: var(--text-primary);
  font-weight: 650;
}

.library-nav button:hover,
.skill-detail-trigger:hover {
  color: var(--brand-title-color);
}

.library-nav button:focus-visible,
.skill-detail-trigger:focus-visible,
.library-content summary:focus-visible,
.skill-library-panel :deep(.n-button:focus-visible),
.library-target-control :deep(.n-switch:focus-visible) {
  outline: 2px solid var(--brand-title-color);
  outline-offset: 2px;
}

.library-tools {
  display: grid;
  gap: 10px;
  padding: 14px var(--library-gutter);
  border-bottom: 1px solid var(--border-primary);
  background: var(--bg-secondary);
}

.library-actions,
.library-action-buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.library-actions { gap: 10px 16px; }
.library-note { color: var(--text-secondary); font-size: 13px; }

.library-filters {
  display: grid;
  grid-template-columns: minmax(0, 1fr) repeat(2, minmax(7rem, 9rem));
  gap: 8px;
}

.library-content {
  min-width: 0;
  padding: 12px var(--library-gutter) 18px;
}
.in-drawer .library-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.library-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 148px;
  margin: 0;
  padding: 14px;
  color: var(--text-secondary);
  text-align: center;
  overflow-wrap: anywhere;
}
.library-state[role="alert"] {
  min-height: 0;
  margin-bottom: 10px;
  border: 1px solid var(--border-primary);
  border-radius: 6px;
}
.is-loading :deep(.n-spin-content) { min-height: 148px; }

.results-label {
  margin: 6px 0 8px;
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.resource-list {
  margin: 0;
  padding: 0;
  border-block: 1px solid var(--border-primary);
  list-style: none;
}
.resource-list > li + li { border-top: 1px solid var(--border-primary); }

.skill-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  padding: 14px 0;
}

.skill-identity {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  align-items: start;
  gap: 10px;
}

.skill-glyph {
  display: grid;
  place-items: center;
  height: 36px;
  border-radius: 7px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
}
.skill-glyph.is-distributed {
  background: var(--primary-color-soft);
  color: var(--brand-title-color);
}

.skill-detail-trigger {
  max-width: 100%;
  min-height: 26px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 15px;
  font-weight: 650;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.skill-detail-trigger:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.skill-description {
  display: -webkit-box;
  margin: 2px 0 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.skill-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 5px;
  color: var(--text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.library-content code { font-family: var(--font-mono); }

.scan-paths {
  margin-bottom: 8px;
  overflow-wrap: anywhere;
}
.scan-paths dl {
  display: grid;
  grid-template-columns: minmax(0, auto) minmax(0, 1fr);
  gap: 4px 12px;
  margin: 0;
  padding: 6px 0;
  font-size: 12px;
}
.scan-paths dd {
  margin: 0;
  color: var(--text-secondary);
}

.library-content summary {
  width: fit-content;
  max-width: 100%;
  padding: 6px 8px;
  border-radius: 5px;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}
.library-content summary:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}
.library-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-inline-start: 46px;
}
.library-target, .library-target-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.library-target-control {
  min-height: 32px;
  font-size: 13px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.library-target-control :deep(.n-switch) {
  flex: none;
  min-height: 24px;
}

.history-row {
  display: grid;
  justify-items: start;
  gap: 8px;
  padding: 14px 0;
  overflow-wrap: anywhere;
}
.report {
  display: grid;
  justify-items: start;
  gap: 8px;
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--bg-secondary);
  overflow-wrap: anywhere;
}
.report p { margin: 0; }
.report-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.history-row > div, .versions > div {
  min-width: 0;
  max-width: 100%;
}
.history-row code, .report code, .skill-migration-modal code {
  display: block;
  color: var(--text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

@container (max-width: 520px) {
  .library-action-buttons { width: 100%; }
  .library-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .library-search { grid-column: 1 / -1; }
  .library-targets { margin-inline-start: 0; }
}

@media (pointer: coarse) {
  .library-actions :deep(.n-button), .library-content summary { min-height: 44px; }
  .library-target-control { min-height: 44px; }
  .library-search { min-height: 44px; }
  .library-content summary { padding-block: 11px; }
}

.skill-migration-modal { width: min(760px, calc(100vw - 32px)); max-height: 92dvh; overflow: auto; overflow-wrap: anywhere; }
.migration-conflicts { display: grid; gap: 12px; max-height: 50dvh; overflow: auto; }
.migration-conflict { min-width: 0; border: 1px solid var(--border-primary); border-radius: 6px; padding: 10px; }
.migration-conflict label { display: block; padding-block: 6px; cursor: pointer; }
.migration-path { display: block; font-size: 12px; color: var(--text-secondary); overflow-wrap: anywhere; }
.versions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); gap: 12px; }
.versions pre { max-height: 25dvh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
</style>
