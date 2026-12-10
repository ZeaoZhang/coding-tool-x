<template>
  <div class="project-list-container">
      <!-- Fixed Header -->
      <div class="header">
        <div class="header-text">
          <n-h2 style="margin: 0;">我的项目</n-h2>
          <n-text depth="3">选择一个项目查看会话（共 {{ store.projectsPagination.total || store.projects.length }} 个）</n-text>
        </div>
        <div class="project-tools">
          <n-button type="primary" size="medium" @click="handleNewProjectCommand" title="复制基础启动命令">
            <template #icon>
              <n-icon><AddOutline /></n-icon>
            </template>
            复制启动命令
          </n-button>
          <n-input
            v-model:value="searchQuery"
            placeholder="搜索项目..."
            clearable
            class="search-input"
          >
            <template #prefix>
              <n-icon><SearchOutline /></n-icon>
            </template>
          </n-input>
        </div>
      </div>

      <!-- Scrollable Content -->
      <div class="content" ref="contentEl">

        <!-- Loading -->
        <div v-if="store.projectsLoading && store.projects.length === 0 && !store.projectsPending" class="loading-container">
        <n-spin size="large">
          <template #description>
            加载项目列表...
          </template>
        </n-spin>
      </div>

      <div v-else-if="store.projectsPending" class="loading-container compact">
        <n-spin size="small">
          <template #description>
            正在生成项目列表...
          </template>
        </n-spin>
      </div>

      <!-- Error -->
      <n-alert v-else-if="store.error && store.projects.length === 0" type="error" title="加载失败" style="margin-top: 20px;">
        {{ store.error }}
      </n-alert>

      <!-- Projects Grid -->
      <div v-else-if="orderedProjects.length > 0" class="projects-grid">
        <ProjectCard
          v-for="project in orderedProjects"
          :key="project.name"
          :project="project"
          @click="handleProjectClick(project.name)"
          @delete="handleDeleteProject"
        />
      </div>

      <n-pagination
        v-if="projectPageCount > 1"
        class="projects-pagination"
        :page="projectsPage"
        :page-count="projectPageCount"
        :page-slot="7"
        @update:page="handleProjectsPageChange"
      />

      <!-- Empty State -->
      <n-empty
        v-if="!store.projectsLoading && !store.error && !store.projectsPending && store.projects.length === 0"
        :description="searchQuery ? '没有匹配的项目' : '没有找到项目'"
        style="margin-top: 60px;"
      >
        <template #icon>
          <n-icon><FolderOpenOutline /></n-icon>
        </template>
      </n-empty>
    </div>

    <!-- Global Search Shortcut Hint -->
    <div class="search-hint">
      <n-text depth="3" style="font-size: 12px;">
        <kbd>Cmd</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd> 全局搜索
      </n-text>
    </div>

    <!-- Global Search Modal -->
    <n-modal
      v-model:show="showGlobalSearch"
      preset="card"
      title="全局搜索"
      style="width: 800px; max-width: 90vw;"
      :style="{ marginTop: '80px' }"
    >
      <div style="margin-bottom: 16px;">
        <n-input
          ref="globalSearchInputRef"
          v-model:value="globalSearchQuery"
          placeholder="搜索对话内容..."
          clearable
          @keyup.enter="handleGlobalSearch"
          :disabled="globalSearching"
        >
          <template #prefix>
            <n-icon><SearchOutline /></n-icon>
          </template>
          <template #suffix>
            <n-button text @click="handleGlobalSearch" :disabled="!globalSearchQuery || globalSearching" :loading="globalSearching">
              搜索
            </n-button>
          </template>
        </n-input>
      </div>

      <n-space align="center" style="margin-bottom: 16px;">
        <n-text depth="3">搜索范围</n-text>
        <n-select
          v-model:value="globalSearchScope"
          size="small"
          :options="globalSearchScopeOptions"
          style="width: 130px;"
          :disabled="globalSearching"
        />
        <n-select
          v-if="globalSearchScope === 'project'"
          v-model:value="globalSearchProject"
          size="small"
          filterable
          remote
          clearable
          placeholder="选择项目"
          :options="globalSearchProjectOptions"
          @search="handleGlobalProjectSearch"
          style="min-width: 240px;"
          :disabled="globalSearching"
        />
        <n-tag v-else-if="globalSearchScope === 'current' && currentSearchProject" size="small" :bordered="false">
          {{ currentSearchProjectDisplayName }}
        </n-tag>
      </n-space>

      <div v-if="globalSearchResults" style="max-height: 60vh; overflow-y: auto;">
        <n-alert type="info" style="margin-bottom: 16px;">
          关键词 "{{ globalSearchResults.keyword }}" 共找到 {{ globalSearchResults.totalMatches }} 处匹配
        </n-alert>

        <div v-for="session in globalSearchResults.sessions" :key="`${session.channel || currentChannel}-${session.projectName}-${session.projectFullPath || ''}-${session.sessionId}`" class="search-result-item">
          <div class="search-result-header">
            <div class="search-result-title">
              <n-text strong style="font-size: 15px; font-weight: 700;">
                {{ session.projectDisplayName }}
              </n-text>
              <n-text depth="2" style="margin: 0 8px;">·</n-text>
              <n-text strong>
                {{ session.alias ? `${session.alias} (${session.sessionId.substring(0, 8)})` : session.sessionId.substring(0, 8) }}
              </n-text>
              <n-tag size="small" :bordered="false">{{ session.matchCount }} 个匹配</n-tag>
            </div>
            <n-button v-if="!session.readOnly || session.launchable" size="small" type="primary" @click="handleLaunchTerminalFromGlobal(session.projectName, session.sessionId, session.channel)">
              <template #icon>
                <n-icon><TerminalOutline /></n-icon>
              </template>
              使用对话
            </n-button>
          </div>
          <div v-for="(match, idx) in session.matches" :key="idx" class="search-match">
            <n-tag size="tiny" :type="match.role === 'user' ? 'info' : 'success'" :bordered="false">
              {{ match.role === 'user' ? '用户' : '助手' }}
            </n-tag>
            <n-text depth="3" class="search-match-text" v-html="highlightKeyword(match.context, globalSearchResults.keyword)"></n-text>
          </div>
        </div>

        <n-empty v-if="globalSearchResults.sessions.length === 0" description="没有找到匹配的内容" />
      </div>
    </n-modal>

    <!-- Create Project Dialog (Removed) -->
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NH2, NText, NSpin, NAlert, NEmpty, NIcon, NInput, NModal, NButton, NTag, NSpace, NSelect, NPagination } from 'naive-ui'
import { FolderOpenOutline, SearchOutline, TerminalOutline, AddOutline } from '@vicons/ionicons5'
import { useSessionsStore } from '../stores/sessions'
import ProjectCard from '../components/ProjectCard.vue'
import message, { dialog } from '../utils/message'
import { searchSessionsGlobally, copySessionLaunchCommand } from '../api/sessions'
import { getProjects } from '../api/projects'
import { copyTextToClipboard } from '../utils/clipboard'
import { getRoutePlatform } from '../config/platformCatalog'
import { usePlatformStore } from '../stores/platforms'
import { filterDisplayableProjects, filterDisplayableSessions } from '../utils/session-visibility'

const router = useRouter()
const route = useRoute()
const store = useSessionsStore()
const platformStore = usePlatformStore()

// 当前渠道
const currentChannel = computed(() => getRoutePlatform(route))
// Keep teardown scoped to the channel this view started with. During a route
// switch Vue may update the shared route object before the old view unmounts.
const mountedChannel = currentChannel.value

// Search query
const searchQuery = ref('')
let projectSearchTimer = null

// Keep a stable local array while a page refresh is in flight.
const orderedProjects = ref([])

// Content element ref for scroll preservation
const contentEl = ref(null)

// Global search
const showGlobalSearch = ref(false)
const globalSearchQuery = ref('')
const globalSearchResults = ref(null)
const globalSearching = ref(false)
const globalSearchInputRef = ref(null)
const globalSearchScope = ref('workspace')
const globalSearchProject = ref(null)
const globalSearchScopeOptions = [
  { label: '全工作区', value: 'workspace' },
  { label: '当前项目', value: 'current' },
  { label: '指定项目', value: 'project' }
]

const currentSearchProject = computed(() => store.currentProject || orderedProjects.value[0]?.name || null)
const currentSearchProjectDisplayName = computed(() => {
  const project = orderedProjects.value.find(item => item.name === currentSearchProject.value)
  return project?.displayName || project?.name || currentSearchProject.value || '未选择项目'
})
const projectOptionsFor = projects => projects.map(project => ({
  label: project.displayName && project.displayName !== project.name
    ? `${project.displayName} (${project.name})`
    : project.name,
  value: project.name
}))
const globalSearchProjectOptions = ref([])

watch(orderedProjects, (projects) => {
  globalSearchProjectOptions.value = projectOptionsFor(projects)
}, { immediate: true })

// Sync with store
watch(() => store.projects, (newProjects) => {
  orderedProjects.value = [...newProjects]
})

watch(searchQuery, (query) => {
  if (projectSearchTimer) clearTimeout(projectSearchTimer)
  projectSearchTimer = setTimeout(() => {
    store.fetchProjects({ page: 1, query }).catch(() => {})
  }, 180)
})

const projectsPage = computed(() => store.projectsPagination.page || 1)
const projectPageCount = computed(() => {
  const pagination = store.projectsPagination || {}
  const limit = Number(pagination.limit) || 20
  const total = Number(pagination.total) || 0
  return Math.max(1, Math.ceil(total / limit))
})

async function handleProjectsPageChange(page) {
  if (page === projectsPage.value) return
  await store.fetchProjects({ page, query: searchQuery.value }).catch(() => {})
  if (contentEl.value) contentEl.value.scrollTo?.({ top: 0, behavior: 'smooth' })
}

function handleProjectClick(projectName) {
  router.push({
    name: 'cli-sessions',
    params: { platform: currentChannel.value, projectName }
  })
}

function handleDeleteProject(project) {
  if (project?.readOnly) return
  // 使用解析后的完整路径
  const projectPath = project.fullPath || project.name
  const sessionCount = project.sessionCount || 0

  dialog.warning({
    title: '删除项目',
    content: `确定要删除项目 "${projectPath}" 吗？\n\n当前项目包含 ${sessionCount} 个会话，删除后所有会话数据将无法恢复！`,
    positiveText: '确定删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.deleteProject(project.name)
        message.success('项目已删除')
      } catch (err) {
        message.error('删除失败: ' + err.message)
      }
    }
  })
}

function getChannelBaseCommand(channel) {
  return platformStore.get(channel)?.command || channel
}

// 新建项目入口改为复制基础启动命令
async function handleNewProjectCommand() {
  try {
    const command = getChannelBaseCommand(currentChannel.value)
    const copyResult = await copyTextToClipboard(command)
    if (copyResult?.method === 'manual') {
      message.warning('自动复制失败，已弹出手动复制框')
      return
    }
    message.success('基础启动命令已复制到剪贴板')
  } catch (err) {
    message.error('复制失败: ' + err.message)
  }
}

// 全局搜索相关函数
async function handleGlobalSearch() {
  if (!globalSearchQuery.value) return

  let projectName = null
  if (globalSearchScope.value === 'current') {
    projectName = currentSearchProject.value
    if (!projectName) {
      message.warning('当前没有可搜索的项目')
      return
    }
  } else if (globalSearchScope.value === 'project') {
    projectName = globalSearchProject.value
    if (!projectName) {
      message.warning('请选择要搜索的项目')
      return
    }
  }

  globalSearching.value = true
  try {
    const data = await searchSessionsGlobally(globalSearchQuery.value, 35, currentChannel.value, {
      projectName,
      limit: 35
    })
    const sessions = filterDisplayableSessions(
      Array.isArray(data?.sessions) ? data.sessions : (Array.isArray(data) ? data : [])
    )
    globalSearchResults.value = {
      ...(data && typeof data === 'object' && !Array.isArray(data) ? data : {}),
      keyword: globalSearchQuery.value,
      sessions,
      totalMatches: sessions.reduce((sum, session) => sum + (Number(session.matchCount) || 0), 0),
      scope: globalSearchScope.value,
      projectName
    }
  } catch (err) {
    message.error('搜索失败: ' + err.message)
  } finally {
    globalSearching.value = false
  }
}

async function handleGlobalProjectSearch(query) {
  const normalizedQuery = String(query || '').trim()
  if (!normalizedQuery) {
    globalSearchProjectOptions.value = projectOptionsFor(orderedProjects.value)
    return
  }
  try {
    const data = await getProjects(currentChannel.value, { page: 1, limit: 50, query: normalizedQuery })
    const projects = filterDisplayableProjects(data?.projects)
    globalSearchProjectOptions.value = projectOptionsFor(projects)
  } catch (_) {
    // Keep the already loaded project choices usable when remote filtering fails.
  }
}

async function handleLaunchTerminalFromGlobal(projectName, sessionId, channel = currentChannel.value) {
  try {
    const { copyResult } = await copySessionLaunchCommand(projectName, sessionId, channel || currentChannel.value)
    if (copyResult?.method === 'manual') {
      message.warning('自动复制失败，已弹出手动复制框')
    } else {
      message.success('启动命令已复制到剪贴板')
    }
    showGlobalSearch.value = false
  } catch (err) {
    message.error('复制失败: ' + err.message)
  }
}

// 高亮关键字
function highlightKeyword(text, keyword) {
  if (!keyword || !text) return text
  const regex = new RegExp(`(${keyword})`, 'gi')
  return text.replace(regex, '<mark style="background-color: #ffd700; padding: 2px 4px; border-radius: 2px; font-weight: 600;">$1</mark>')
}

// 快捷键监听
function handleKeyDown(e) {
  // Command/Ctrl + K
  if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
    e.preventDefault()
    showGlobalSearch.value = true
    // 等待弹窗打开后聚焦输入框
    nextTick(() => {
      globalSearchInputRef.value?.focus()
    })
  }
}

// 监听弹窗关闭，清空搜索结果
watch(showGlobalSearch, (newVal) => {
  if (!newVal) {
    globalSearchQuery.value = ''
    globalSearchResults.value = null
    globalSearchScope.value = 'workspace'
    globalSearchProject.value = null
  }
})

// 监听 channel 变化
watch(currentChannel, (newChannel) => {
  store.setChannel(newChannel)
  store.fetchProjects()
}, { immediate: true })

onMounted(() => {
  // 【暂时移除】添加事件监听 - 每次切换回来就刷新，体验不好
  // document.addEventListener('visibilitychange', handleVisibilityChange)
  // window.addEventListener('focus', handleWindowFocus)
  document.addEventListener('keydown', handleKeyDown)
})

onUnmounted(() => {
  if (projectSearchTimer) clearTimeout(projectSearchTimer)
  store.pauseProjectRefresh(mountedChannel)
  // 【暂时移除】清理事件监听
  // document.removeEventListener('visibilitychange', handleVisibilityChange)
  // window.removeEventListener('focus', handleWindowFocus)
  document.removeEventListener('keydown', handleKeyDown)
})
</script>

<style scoped>
.project-list-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.header {
  flex-shrink: 0;
  padding: 24px 24px 20px 24px;
  background: var(--gradient-bg);
  border-bottom: 1px solid var(--border-primary);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 12px 24px;
  position: relative;
}

.header::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(24, 160, 88, 0.1), transparent);
}

.header-text {
  flex: 1 0 min(100%, 15rem);
}

.header-text :deep(.n-h2) {
  font-size: 26px;
  font-weight: 700;
  background: linear-gradient(135deg, #1f2937 0%, #374151 100%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
  letter-spacing: -0.5px;
}

[data-theme="dark"] .header-text :deep(.n-h2) {
  background: linear-gradient(135deg, #f9fafb 0%, #d1d5db 100%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.project-tools {
  display: flex;
  flex: 1 1 24rem;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

.search-input {
  flex: 1 1 14rem;
  min-width: 0;
  max-width: 320px;
}

@media (max-width: 640px) {
  .header {
    padding: 12px 16px;
  }

  .header-text :deep(.n-h2) {
    font-size: 20px;
  }

  .project-tools {
    justify-content: flex-start;
  }

  .search-input {
    max-width: none;
  }

  .project-list-container .content {
    padding: 12px 16px;
  }
}

.search-input :deep(.n-input) {
  border-radius: 10px;
  background: var(--bg-primary);
  border: 1px solid var(--border-primary);
  transition: all 0.2s ease;
}

.search-input :deep(.n-input:hover) {
  border-color: var(--border-secondary);
  box-shadow: var(--shadow-sm);
}

.search-input :deep(.n-input:focus-within) {
  border-color: #18a058;
  box-shadow: 0 0 0 3px rgba(24, 160, 88, 0.1);
}

.content {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px 24px 24px;
  background: var(--gradient-bg);
}

.loading-container {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 400px;
}

.loading-container.compact {
  min-height: 180px;
}

.projects-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
  gap: 12px;
}

.projects-pagination {
  display: flex;
  justify-content: center;
  margin: 18px 0 8px;
}

/* 拖动时的半透明虚影 */
.ghost {
  opacity: 0.4;
}

/* 被选中开始拖动的元素 */
.chosen {
  transform: scale(1.05);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2) !important;
  cursor: move !important;
}

/* 正在拖动中的元素 */
.drag {
  opacity: 0.8;
  transform: rotate(2deg);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25) !important;
}

/* 全局搜索快捷键提示 */
.search-hint {
  position: fixed;
  bottom: 24px;
  left: 24px;
  padding: 10px 14px;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid var(--border-primary);
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  z-index: 10;
  backdrop-filter: blur(10px);
  opacity: 0.8;
  transition: all 0.2s ease;
}

[data-theme="dark"] .search-hint {
  background: rgba(30, 41, 59, 0.95);
  border: 1px solid rgba(71, 85, 105, 0.6);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
}

.search-hint:hover {
  opacity: 1;
  transform: translateY(-2px);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.12);
}

[data-theme="dark"] .search-hint:hover {
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
}

.search-hint kbd {
  display: inline-block;
  padding: 4px 8px;
  font-family: 'SF Mono', Monaco, monospace;
  font-size: 12px;
  line-height: 1.4;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-primary);
  border: 1px solid var(--border-secondary);
  border-radius: 4px;
  box-shadow: 0 2px 0 var(--border-primary), 0 1px 3px rgba(0, 0, 0, 0.1);
}

[data-theme="dark"] .search-hint kbd {
  background: rgba(51, 65, 85, 0.6);
  border: 1px solid rgba(71, 85, 105, 0.8);
  box-shadow: 0 2px 0 rgba(30, 41, 59, 0.8), 0 1px 4px rgba(0, 0, 0, 0.4);
  color: #e2e8f0;
}

/* 搜索结果样式 */
.search-result-item {
  margin-bottom: 16px;
  padding: 12px;
  border: 1px solid var(--border-primary);
  border-radius: 6px;
  background: var(--bg-elevated);
}

.search-result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.search-result-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.search-match {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 6px;
  padding: 6px;
  background: var(--bg-secondary);
  border-radius: 4px;
}

.search-match-text {
  flex: 1;
  line-height: 1.6;
}
</style>
