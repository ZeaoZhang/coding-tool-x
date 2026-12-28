<template>
  <div class="session-list-container">
      <!-- Fixed Header -->
      <div class="header">
      <div class="title-bar">
        <n-button size="small" aria-label="返回项目列表" @click="goBack" class="back-button">
          <template #icon>
            <n-icon size="18"><ArrowBackOutline /></n-icon>
          </template>
        </n-button>

        <div class="title-section">
          <div class="title-with-count">
            <n-h2>{{ projectDisplayName }}</n-h2>
            <n-text depth="3" class="session-count">{{ currentChannel }} · {{ store.sessions.length }} 个会话</n-text>
            <n-tag size="small" :bordered="false" type="info" class="total-size-tag">
              {{ formatSize(store.totalSize) }}
            </n-tag>
            <div class="header-actions">
              <template v-if="selectionMode">
                <n-checkbox
                  :checked="allSessionsSelected"
                  :indeterminate="partiallySelected"
                  :disabled="orderedSessions.length === 0 || batchDeleting"
                  @update:checked="handleToggleSelectAll"
                >
                  全选
                </n-checkbox>
                <n-text depth="3">已选 {{ selectedCount }} 个</n-text>
                <n-button
                  size="small"
                  type="error"
                  :disabled="selectedCount === 0"
                  :loading="batchDeleting"
                  @click="handleBatchDelete"
                >
                  <template #icon>
                    <n-icon><TrashOutline /></n-icon>
                  </template>
                  永久删除
                </n-button>
                <n-button size="small" :disabled="batchDeleting" @click="exitSelectionMode">
                  完成
                </n-button>
              </template>
              <template v-else>
                <n-button v-if="supportsActions" size="small" type="error" secondary @click="enterSelectionMode">
                  <template #icon>
                    <n-icon><TrashOutline /></n-icon>
                  </template>
                  管理
                </n-button>
                <n-button
                  size="small"
                  type="primary"
                  secondary
                  :disabled="!displayProjectPath"
                  @click="showProjectConfig = true"
                >
                  项目配置
                </n-button>
              </template>
            </div>
          </div>
          <n-text depth="3" class="project-path">{{ displayProjectPath }}</n-text>
        </div>

        <!-- Search Bar -->
        <n-input
          v-model:value="searchQuery"
          :disabled="selectionMode"
          placeholder="搜索当前项目 · ⌘ / Ctrl K"
          clearable
          class="search-input"
          @keydown.enter="handleSearch"
        >
          <template #prefix>
            <n-icon><SearchOutline /></n-icon>
          </template>
          <template #suffix>
            <n-button text @click="handleSearch">
              搜索
            </n-button>
          </template>
        </n-input>
      </div>
    </div>

    <!-- Scrollable Content -->
    <div class="content" ref="contentEl">
      <n-alert v-if="store.sessions.length && store.sessionsUsingFallback" type="warning">
        正在显示缓存会话。<span v-if="store.sessionsMeta?.generatedAt">缓存更新于 {{ new Date(store.sessionsMeta.generatedAt).toLocaleString('zh-CN') }}</span>
        <n-button text @click="reload">重试</n-button>
      </n-alert>
      <!-- Loading -->
      <div v-if="store.loading && store.sessions.length === 0 && !store.sessionsPending" class="loading-container">
        <n-spin size="large">
          <template #description>
            加载会话列表...
          </template>
        </n-spin>
      </div>

      <div v-else-if="store.sessionsPending" class="loading-container compact">
        <n-spin size="small">
          <template #description>
            正在生成会话列表...
          </template>
        </n-spin>
      </div>

      <!-- Error -->
      <n-alert v-else-if="store.error && store.sessions.length === 0" type="error" title="加载失败" style="margin-bottom: 16px;">
        {{ store.error }}
        <n-button text @click="reload">重试</n-button>
      </n-alert>

      <!-- Sessions List with Draggable -->
    <draggable
      v-else-if="filteredSessions.length > 0"
      :model-value="filteredSessions"
      @update:model-value="orderedSessions = $event"
      item-key="sessionId"
      class="sessions-list"
      handle=".drag-handle"
      :disabled="selectionMode || batchDeleting || Boolean(searchQuery)"
      v-bind="dragOptions"
      ghost-class="ghost"
      chosen-class="chosen"
      animation="200"
      @end="handleDragEnd"
    >
      <template #item="{ element: session }">
        <div
          class="session-item"
          :class="{
            'session-item-selected': isSessionSelected(session.sessionId),
            'session-item-selection-mode': selectionMode
          }"
          tabindex="0"
          @keydown.enter.self="handleSessionClick(session)"
          @click="handleSessionClick(session)"
        >
          <!-- Drag Handle -->
          <div v-if="!selectionMode && !searchQuery" class="drag-handle">
            <n-icon size="16" color="#999">
              <ReorderThreeOutline />
            </n-icon>
          </div>

          <div v-else-if="selectionMode" class="selection-checkbox" @click.stop>
            <n-checkbox
              :checked="isSessionSelected(session.sessionId)"
              @update:checked="toggleSessionSelection(session.sessionId, $event)"
            />
          </div>

          <!-- Left Content -->
          <div class="session-left">
            <div class="session-icon">
              <n-icon size="24" color="#18a058">
                <ChatbubbleEllipsesOutline />
              </n-icon>
            </div>

            <div class="session-info">
              <div class="session-header">
                <div class="session-title-row">
                  <span class="session-title">{{ session.alias || session.title || session.summary || session.sessionId }}</span>
                  <n-tooltip v-if="session.forkedFrom" placement="top">
                    <template #trigger>
                      <n-tag size="small" type="warning" :bordered="false" style="margin-left: 8px; cursor: help;">
                        <template #icon>
                          <n-icon><GitBranchOutline /></n-icon>
                        </template>
                        Fork
                      </n-tag>
                    </template>
                    Fork 自: {{ session.forkedFrom }}
                  </n-tooltip>
                </div>
              </div>

              <div class="session-meta">
                <n-text depth="3">{{ formatTime(session.mtime) }}</n-text>
                <n-text depth="3">•</n-text>
                <n-tag size="small" :bordered="false">{{ formatSize(session.size) }}</n-tag>
              </div>

              <n-text depth="3" class="session-message" v-if="session.firstMessage">
                {{ truncateText(session.firstMessage, 80) }}
              </n-text>
              <n-text depth="3" class="session-message session-message-empty" v-else-if="!session.gitBranch && !session.summary">
                暂未读取到会话内容
              </n-text>
            </div>
          </div>

          <!-- Right Content (上下布局) -->
          <div class="session-right">
            <!-- 上部：分支标签区域 -->
            <div class="session-tags-area">
              <n-tag v-if="session.gitBranch" size="small" type="info" :bordered="false">
                <template #icon>
                  <n-icon><GitBranchOutline /></n-icon>
                </template>
                {{ session.gitBranch }}
              </n-tag>
            </div>

            <!-- 下部：操作按钮 -->
            <div v-if="!selectionMode" class="session-actions">
              <n-space>
                <n-button size="small" @click.stop="handleSetAlias(session)">
                  <template #icon>
                    <n-icon><CreateOutline /></n-icon>
                  </template>
                  别名
                </n-button>
                <n-button
                  size="small"
                  :type="isFavorite(currentChannel, effectiveProjectName, session.sessionId) ? 'warning' : 'default'"
                  @click.stop="handleToggleFavorite(session)"
                >
                  <template #icon>
                    <n-icon>
                      <Star v-if="isFavorite(currentChannel, effectiveProjectName, session.sessionId)" />
                      <StarOutline v-else />
                    </n-icon>
                  </template>
                  {{ isFavorite(currentChannel, effectiveProjectName, session.sessionId) ? '已收藏' : '收藏' }}
                </n-button>
                <n-button v-if="supportsActions && currentChannel !== 'opencode'" size="small" @click.stop="handleFork(session.sessionId)">
                  <template #icon>
                    <n-icon><GitBranchOutline /></n-icon>
                  </template>
                  Fork
                </n-button>
                <n-button v-if="supportsActions" size="small" type="primary" @click.stop="handleLaunchTerminal(session.sessionId)">
                  <template #icon>
                    <n-icon><TerminalOutline /></n-icon>
                  </template>
                  复制续接命令
                </n-button>
              </n-space>
            </div>
          </div>
        </div>
      </template>
    </draggable>

      <!-- Empty State -->
      <n-empty
        v-else
        :description="searchQuery ? '当前项目没有匹配的标题或别名' : '没有找到会话'"
        style="margin-top: 60px;"
      >
        <template #icon>
          <n-icon><DocumentTextOutline /></n-icon>
        </template>
        <template #extra>
          <n-button v-if="searchQuery" @click="handleSearch">搜索正文或扩大范围</n-button>
          <n-button v-else @click="reload">重新扫描</n-button>
        </template>
      </n-empty>
    </div>

    <!-- Alias Dialog -->
    <n-modal v-model:show="showAliasDialog" preset="dialog" title="设置别名">
      <n-input
        v-model:value="editingAlias"
        placeholder="输入别名（留空删除）"
        @keyup.enter="confirmAlias"
      />
      <template #action>
        <n-space>
          <n-button @click="showAliasDialog = false">取消</n-button>
          <n-button type="primary" @click="confirmAlias">确定</n-button>
        </n-space>
      </template>
    </n-modal>

    <n-modal v-model:show="showForkDialog" preset="dialog" title="Fork 会话">
      <n-space vertical :size="14">
        <n-text depth="3">
          可选择保留到第几条用户消息所在轮次；会包含这条消息后 AI 的完整输出。
        </n-text>
        <n-select
          v-model:value="selectedForkPoint"
          :options="forkPointOptions"
          :loading="forkOptionsLoading"
          clearable
          placeholder="选择保留到哪一轮（默认完整会话）"
        />
        <n-input
          v-model:value="forkAlias"
          placeholder="输入新会话别名（可选）"
          maxlength="120"
        />
      </n-space>
      <template #action>
        <n-space>
          <n-button :disabled="forking" @click="closeForkDialog">取消</n-button>
          <n-button type="primary" :loading="forking" @click="confirmFork">
            确认 Fork
          </n-button>
        </n-space>
      </template>
    </n-modal>

    <ScopedSessionSearch ref="scopedSearch" :platform="currentChannel" :query="searchQuery" :project="searchProject" />

    <!-- Chat History Drawer -->
    <ChatHistoryDrawer
      ref="chatHistoryRef"
      v-if="selectedSessionId"
      v-model:show="showChatHistory"
      :project-name="effectiveProjectName"
      :session-id="selectedSessionId"
      :session-alias="selectedSessionAlias"
      :channel="currentChannel"
      @error="handleChatHistoryError"
    />

    <ProjectConfigDrawer
      v-model:show="showProjectConfig"
      :project-path="displayProjectPath"
      :platform="currentChannel"
    />


  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import {
  NButton, NIcon, NH2, NText, NInput, NSpin, NAlert, NEmpty,
  NTag, NSpace, NModal, NTooltip, NCheckbox, NSelect
} from 'naive-ui'
import {
  ArrowBackOutline, SearchOutline, DocumentTextOutline,
  ChatbubbleEllipsesOutline, GitBranchOutline, CreateOutline, TrashOutline,
  ReorderThreeOutline, TerminalOutline, StarOutline, Star,
} from '@vicons/ionicons5'
import draggable from 'vuedraggable'
import { useSessionsStore } from '../stores/sessions'
import { useFavorites } from '../composables/useFavorites'
import message, { dialog } from '../utils/message'
import { copySessionLaunchCommand, getSessionOutline } from '../api/sessions'
import { usesLegacyPlatformApi } from '../api/platforms'
import ScopedSessionSearch from '../components/workbench/ScopedSessionSearch.vue'
import { getRoutePlatform } from '../config/platformCatalog'
import ChatHistoryDrawer from '../components/ChatHistoryDrawer.vue'
import ProjectConfigDrawer from '../components/ProjectConfigDrawer.vue'

const props = defineProps({
  projectName: {
    type: String,
    required: true
  }
})

const router = useRouter()
const route = useRoute()
const store = useSessionsStore()
const { addFavorite, removeFavorite, isFavorite } = useFavorites()

// 当前渠道
const currentChannel = computed(() => getRoutePlatform(route))
const resolvedProjectName = ref(props.projectName)
const effectiveProjectName = computed(() => resolvedProjectName.value || props.projectName)

const searchQuery = ref('')
const FULL_FORK_POINT = '__full__'
const showAliasDialog = ref(false)
const editingSession = ref(null)
const editingAlias = ref('')
const scopedSearch = ref(null)
const supportsActions = computed(() => usesLegacyPlatformApi(currentChannel.value))
const orderedSessions = ref([])
const showProjectConfig = ref(false)
const contentEl = ref(null)
const selectionMode = ref(false)
const selectedSessionIds = ref([])
const batchDeleting = ref(false)
const showForkDialog = ref(false)
const editingForkSession = ref(null)
const forkAlias = ref('')
const selectedForkPoint = ref(FULL_FORK_POINT)
const forkOptionsLoading = ref(false)
const forking = ref(false)
const forkPointOptions = ref([])

// Chat history drawer state
const showChatHistory = ref(false)
const selectedSessionId = ref('')
const selectedSessionAlias = ref('')
const chatHistoryRef = ref(null)

const dragOptions = {
  // Keep sessions reorder-only inside the session list.
  group: { name: `${currentChannel.value}-sessions`, pull: false, put: false },
  forceFallback: true,
  fallbackOnBody: false,
  fallbackTolerance: 4,
  scroll: true
}

const currentProject = computed(() => store.projects.find(p => p.name === effectiveProjectName.value))
const projectDisplayName = computed(() => {
  return store.currentProjectInfo?.displayName || currentProject.value?.displayName || props.projectName
})

// Full project path (使用后端解析的路径)
const displayProjectPath = computed(() => {
  return store.currentProjectInfo?.fullPath || currentProject.value?.fullPath || ''
})
const searchProject = computed(() => ({ name: effectiveProjectName.value, displayName: projectDisplayName.value, fullPath: displayProjectPath.value }))

const selectedSessionSet = computed(() => new Set(selectedSessionIds.value))
const selectedCount = computed(() => selectedSessionIds.value.length)
const allSessionsSelected = computed(() => (
  orderedSessions.value.length > 0
  && orderedSessions.value.every(session => selectedSessionSet.value.has(session.sessionId))
))
const partiallySelected = computed(() => (
  selectedCount.value > 0 && !allSessionsSelected.value
))

async function ensureProjectNameResolved() {
  if (!store.projects.length) {
    await store.fetchProjects()
  }

  const exactMatch = store.projects.find(p => p.name === props.projectName)
  if (exactMatch) {
    resolvedProjectName.value = exactMatch.name
    return exactMatch.name
  }

  const displayMatch = store.projects.find(p =>
    p.displayName === props.projectName || p.fullPath === props.projectName
  )
  if (displayMatch) {
    resolvedProjectName.value = displayMatch.name
    if (displayMatch.name !== props.projectName) {
      await router.replace({
        name: 'cli-sessions',
        params: {
          platform: currentChannel.value,
          projectName: displayMatch.name
        }
      })
    }
    return displayMatch.name
  }

  resolvedProjectName.value = props.projectName
  return props.projectName
}

async function loadSessions(options = {}) {
  const projectName = await ensureProjectNameResolved()
  await store.fetchSessions(projectName, options)
}

// Sync with store
watch(() => store.sessionsWithAlias, (newSessions) => {
  orderedSessions.value = [...newSessions]
  const validIds = new Set(newSessions.map(session => session.sessionId))
  selectedSessionIds.value = selectedSessionIds.value.filter(sessionId => validIds.has(sessionId))
  if (selectionMode.value && newSessions.length === 0) {
    exitSelectionMode()
  }
}, { immediate: true })

const filteredSessions = computed(() => {
  if (!searchQuery.value) return orderedSessions.value

  const query = searchQuery.value.toLowerCase()
  return orderedSessions.value.filter(session => {
    return (
      session.sessionId.toLowerCase().includes(query) ||
      (session.title && session.title.toLowerCase().includes(query)) ||
      (session.summary && session.summary.toLowerCase().includes(query)) ||
      displayProjectPath.value.toLowerCase().includes(query) ||
      (session.alias && session.alias.toLowerCase().includes(query)) ||
      (session.firstMessage && session.firstMessage.toLowerCase().includes(query)) ||
      (session.gitBranch && session.gitBranch.toLowerCase().includes(query))
    )
  })
})

function goBack() {
  router.push({
    name: 'cli-projects',
    params: { platform: currentChannel.value }
  })
}

function handleSearch(event) {
  if (!event?.isComposing) scopedSearch.value.open()
}

function reload() {
  loadSessions({ force: true, fresh: true })
}

async function handleDragEnd() {
  const order = orderedSessions.value.map(s => s.sessionId)
  await store.saveSessionOrder(order)
}

function enterSelectionMode() {
  selectionMode.value = true
  searchQuery.value = ''
}

function exitSelectionMode() {
  selectionMode.value = false
  selectedSessionIds.value = []
}

function isSessionSelected(sessionId) {
  return selectedSessionSet.value.has(sessionId)
}

function toggleSessionSelection(sessionId, checked = !isSessionSelected(sessionId)) {
  const nextSelected = new Set(selectedSessionIds.value)
  if (checked) {
    nextSelected.add(sessionId)
  } else {
    nextSelected.delete(sessionId)
  }
  selectedSessionIds.value = Array.from(nextSelected)
}

function handleToggleSelectAll(checked) {
  if (checked) {
    selectedSessionIds.value = orderedSessions.value.map(session => session.sessionId)
    return
  }
  selectedSessionIds.value = []
}

function handleSessionClick(session) {
  if (selectionMode.value) {
    toggleSessionSelection(session.sessionId)
    return
  }
  if (!supportsActions.value) {
    message.warning('该平台暂不支持查看会话原文。')
    return
  }
  handleViewChatHistory(session)
}

function handleSetAlias(session) {
  editingSession.value = session
  editingAlias.value = session.alias || ''
  showAliasDialog.value = true
}

async function confirmAlias() {
  if (!editingSession.value) return

  try {
    const sessionId = editingSession.value.sessionId
    if (editingAlias.value) {
      await store.setAlias(sessionId, editingAlias.value)
      message.success('别名设置成功')
    } else {
      await store.deleteAlias(sessionId)
      message.success('别名已删除')
    }
    showAliasDialog.value = false
    editingSession.value = null
    editingAlias.value = ''
  } catch (err) {
    message.error('操作失败: ' + err.message)
  }
}

function closeForkDialog() {
  showForkDialog.value = false
  editingForkSession.value = null
  forkAlias.value = ''
  selectedForkPoint.value = FULL_FORK_POINT
  forkPointOptions.value = []
  forkOptionsLoading.value = false
  forking.value = false
}

async function handleFork(sessionId) {
  if (currentChannel.value === 'opencode') {
    message.warning('OpenCode 当前不支持该 Fork 操作')
    return
  }

  try {
    const session = orderedSessions.value.find(item => item.sessionId === sessionId)
    editingForkSession.value = session || { sessionId }
    forkAlias.value = ''
    selectedForkPoint.value = FULL_FORK_POINT
    forkPointOptions.value = [
      {
        label: '完整会话末尾（保留全部消息）',
        value: FULL_FORK_POINT
      }
    ]
    showForkDialog.value = true
    forkOptionsLoading.value = true

    const outline = await getSessionOutline(effectiveProjectName.value, sessionId, currentChannel.value)
    const items = Array.isArray(outline?.items) ? outline.items : []
    forkPointOptions.value = [
      {
        label: '完整会话末尾（保留全部消息）',
        value: FULL_FORK_POINT
      },
      ...items.map(item => ({
        label: `保留到第 ${item.userMessageNumber} 条用户消息这一轮 · ${item.preview}`,
        value: item.userMessageNumber
      }))
    ]
  } catch (err) {
    message.error('加载 Fork 位置失败: ' + err.message)
    closeForkDialog()
  } finally {
    forkOptionsLoading.value = false
  }
}

async function confirmFork() {
  if (!editingForkSession.value) return

  try {
    forking.value = true
    await store.forkSession(editingForkSession.value.sessionId, {
      afterUserMessageNumber: selectedForkPoint.value === FULL_FORK_POINT ? null : selectedForkPoint.value,
      alias: forkAlias.value?.trim() || undefined
    })
    message.success('Fork 成功!')
    closeForkDialog()
  } catch (err) {
    message.error('Fork 失败: ' + err.message)
  } finally {
    forking.value = false
  }
}

// View chat history
function handleViewChatHistory(session) {
  selectedSessionId.value = session.sessionId
  selectedSessionAlias.value = session.alias || ''
  showChatHistory.value = true
  nextTick(() => {
    chatHistoryRef.value?.open()
  })
}

// Handle chat history error
function handleChatHistoryError(errorMsg) {
  message.error(errorMsg)
}

function syncDeletedSessionState(sessionIds) {
  const deletedIds = new Set((sessionIds || []).filter(Boolean))
  if (deletedIds.size === 0) return

  selectedSessionIds.value = selectedSessionIds.value.filter(sessionId => !deletedIds.has(sessionId))

  if (selectedSessionId.value && deletedIds.has(selectedSessionId.value)) {
    showChatHistory.value = false
    selectedSessionId.value = ''
    selectedSessionAlias.value = ''
  }
}

async function handleLaunchTerminal(sessionId) {
  try {
    const { copyResult } = await copySessionLaunchCommand(effectiveProjectName.value, sessionId, currentChannel.value)
    if (copyResult?.method === 'manual') {
      message.warning('自动复制失败，已弹出手动复制框')
      return
    }
    message.success(displayProjectPath.value ? `续接命令已复制，请在 ${displayProjectPath.value} 执行` : '续接命令已复制，目录未知，请先切换到原项目位置。')
  } catch (err) {
    message.error('复制失败: ' + err.message)
  }
}

function handleBatchDelete() {
  if (selectedCount.value === 0) {
    message.warning('请先选择要删除的会话')
    return
  }

  const deletingIds = [...selectedSessionIds.value]
  dialog.warning({
    title: '永久删除会话',
    content: `确定要删除选中的 ${deletingIds.length} 个会话吗？此操作不可恢复！`,
    positiveText: '永久删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      batchDeleting.value = true
      try {
        if (deletingIds.length === 1) {
          await store.deleteSession(deletingIds[0])
          syncDeletedSessionState(deletingIds)
          message.success('会话已删除')
          exitSelectionMode()
          return
        }
        const result = await store.deleteSessions(deletingIds)
        syncDeletedSessionState(result.deletedSessionIds)

        if (result.failed.length === 0) {
          message.success(`已删除 ${result.deletedSessionIds.length} 个会话`)
          exitSelectionMode()
          return
        }

        selectedSessionIds.value = result.failed.map(item => item.sessionId)
        if (result.deletedSessionIds.length > 0) {
          message.warning(`已删除 ${result.deletedSessionIds.length} 个会话，${result.failed.length} 个删除失败`)
        } else {
          message.error(`删除失败: ${result.failed[0].error.message}`)
        }
      } catch (err) {
        message.error('删除失败: ' + err.message)
      } finally {
        batchDeleting.value = false
      }
    }
  })
}

// 切换收藏状态
async function handleToggleFavorite(session) {
  const channel = currentChannel.value
  const favorited = isFavorite(channel, effectiveProjectName.value, session.sessionId)

  try {
    if (favorited) {
      if (!await removeFavorite(channel, effectiveProjectName.value, session.sessionId)) throw new Error('取消收藏失败')
      message.success('已取消收藏')
    } else {
      const sessionData = {
        sessionId: session.sessionId,
        projectName: effectiveProjectName.value,
        projectDisplayName: projectDisplayName.value,
        projectFullPath: displayProjectPath.value,
        alias: session.alias || '',
        firstMessage: session.firstMessage || '',
        mtime: session.mtime,
        size: session.size,
        gitBranch: session.gitBranch || '',
        forkedFrom: session.forkedFrom || ''
      }
      if (!await addFavorite(channel, sessionData)) throw new Error('添加收藏失败')
      message.success('已添加到收藏')
    }
  } catch (err) {
    message.error('操作失败: ' + err.message)
  }
}

function formatTime(timestamp) {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  return date.toLocaleString('zh-CN')
}

function formatSize(bytes) {
  if (!bytes) return '0 B'
  const k = 1024
  if (bytes < k) return bytes + ' B'
  if (bytes < k * k) return (bytes / k).toFixed(1) + ' KB'
  return (bytes / k / k).toFixed(1) + ' MB'
}

// 截断文本
function truncateText(text, maxLength = 80) {
  if (!text) return ''
  if (text.length > maxLength) {
    return text.substring(0, maxLength) + '...'
  }
  return text
}

const ACTIVATION_REFRESH_COOLDOWN_MS = 30 * 1000
let lastActivationRefreshAt = 0
let activationRefreshInFlight = false

async function refreshSessionsAfterActivation() {
  if (document.visibilityState !== 'visible' || activationRefreshInFlight) return

  const now = Date.now()
  if (now - lastActivationRefreshAt < ACTIVATION_REFRESH_COOLDOWN_MS) return

  activationRefreshInFlight = true
  lastActivationRefreshAt = now
  try {
    const scrollTop = contentEl.value?.scrollTop || 0
    const projectName = await ensureProjectNameResolved()
    await store.fetchSessions(projectName, { force: true, silent: true, fresh: true })
    await nextTick()
    if (contentEl.value) {
      contentEl.value.scrollTop = scrollTop
    }
  } finally {
    activationRefreshInFlight = false
  }
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') {
    refreshSessionsAfterActivation().catch(() => {})
  }
}

function handleWindowFocus() {
  refreshSessionsAfterActivation().catch(() => {})
}

// 监听 channel 变化
watch([currentChannel, () => props.projectName], ([newChannel]) => {
  searchQuery.value = ''
  showChatHistory.value = false
  showProjectConfig.value = false
  exitSelectionMode()
  store.setChannel(newChannel)
  loadSessions()
}, { immediate: true })

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('focus', handleWindowFocus)
})

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('focus', handleWindowFocus)
})
</script>

<style scoped>
.session-list-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.header {
  flex-shrink: 0;
  padding: 24px 24px 16px 24px;
  background: var(--bg-primary);
  border-bottom: 1px solid var(--border-primary);
}

.content {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 24px 24px 24px;
}

.sessions-list {
  position: relative;
  overflow: hidden;
}

.back-button {
  flex-shrink: 0;
  margin-right: 12px;
}

.title-bar {
  display: flex;
  align-items: center;
  gap: 16px;
}

.title-section {
  flex: 1;
  min-width: 0;
}

.title-with-count {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 2px;
  flex-wrap: wrap;
}

.title-section h2 {
  margin: 0;
  font-size: 20px;
}

.session-count {
  font-size: 14px;
  color: var(--text-secondary);
}

.total-size-tag {
  margin-left: 8px;
}

.project-path {
  font-size: 13px;
  display: block;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  margin-bottom: 2px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 4px;
}

.search-input {
  width: 320px;
  flex-shrink: 0;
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

/* Session Item */
.session-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px;
  background: var(--bg-primary);
  border: 1px solid var(--border-primary);
  border-radius: 8px;
  margin-bottom: 8px;
  transition: all 0.2s;
  cursor: pointer;
}

.session-item:hover {
  border-color: #18a058;
  box-shadow: 0 2px 8px rgba(24, 160, 88, 0.1);
}

.session-item-selection-mode {
  cursor: default;
}

.session-item-selected {
  border-color: #18a058;
  box-shadow: 0 0 0 2px rgba(24, 160, 88, 0.12);
  background: rgba(24, 160, 88, 0.04);
}

.drag-handle {
  cursor: move;
  width: 24px;
  height: 24px;
  padding: 4px;
  opacity: 0.4;
  transition: all 0.2s;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.session-item:hover .drag-handle {
  opacity: 1;
  background-color: rgba(24, 160, 88, 0.1);
  border-radius: 4px;
}

.selection-checkbox {
  width: 24px;
  min-width: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* Left Content - 左侧内容区 */
.session-left {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

.session-icon {
  flex-shrink: 0;
}

.session-info {
  flex: 1;
  min-width: 0;
}

.session-header {
  display: flex;
  align-items: center;
  margin-bottom: 6px;
}

.session-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.session-title {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 1;
  min-width: 0;
}

.session-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 13px;
}

.session-message {
  display: block;
  max-width: 600px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.session-message-empty {
  font-style: italic;
  opacity: 0.5;
}

/* Right Content - 右侧内容区（上下布局） */
.session-right {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  align-items: flex-end;
  min-width: 280px;
  flex-shrink: 0;
  gap: 12px;
}

.session-tags-area {
  min-height: 24px;
  display: flex;
  align-items: flex-start;
  justify-content: flex-end;
}

.session-actions {
  display: flex;
  align-items: center;
  margin-top: auto;
}

/* Draggable states */
.ghost {
  opacity: 0.4;
}

.chosen {
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
}

.title-section, .session-title-row, .header-actions { min-width: 0; overflow-wrap: anywhere; }
.header-actions { flex-wrap: wrap; }
.session-item:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
@media (max-width: 1024px) {
  .title-bar { flex-wrap: wrap; }
  .search-input { width: 100%; }
  .session-item { flex-wrap: wrap; }
  .session-right { width: 100%; min-width: 0; }
  .session-tags-area:empty { display: none; }
  .header, .content { padding: 14px; }
}
</style>
