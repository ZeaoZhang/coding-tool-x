<template>
  <div class="project-list-container">
      <!-- Fixed Header -->
      <div class="header">
        <div class="header-text">
          <n-h2 style="margin: 0;">{{ platformStore.get(currentChannel)?.label || currentChannel }} 项目</n-h2>
          <n-text depth="3">选择一个项目查看会话，拖拽可调整顺序</n-text>
        </div>
        <n-space>
          <n-button @click="scopedSearch.open()">搜索当前平台 · ⌘ / Ctrl K</n-button>
          <n-button type="primary" size="medium" @click="handleNewProjectCommand">
            <template #icon>
              <n-icon><CopyOutline /></n-icon>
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
        </n-space>
      </div>

      <!-- Scrollable Content -->
      <div class="content" ref="contentEl">

        <n-alert
          v-if="store.projects.length > 0 && store.projectsUsingFallback"
          type="warning"
          :title="store.projectsMeta?.error ? '项目列表刷新失败' : '项目列表可能不是最新'"
          style="margin-bottom: 16px;"
        >
          {{ store.projectsMeta?.error || '当前显示的是上一次可用结果，后台正在尝试刷新。' }}
          <span v-if="store.projectsMeta?.generatedAt">缓存更新于 {{ new Date(store.projectsMeta.generatedAt).toLocaleString('zh-CN') }}</span>
          <n-button text @click="reload">重试</n-button>
        </n-alert>
        <!-- Loading -->
        <div v-if="store.loading && store.projects.length === 0 && !store.projectsPending" class="loading-container">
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
        <n-button text @click="reload">重试</n-button>
      </n-alert>

      <!-- Projects Grid with Draggable (only when not searching) -->
      <draggable
      v-else-if="!searchQuery && orderedProjects.length > 0"
      v-model="orderedProjects"
      item-key="name"
      class="projects-grid"
      ghost-class="ghost"
      chosen-class="chosen"
      drag-class="drag"
      animation="200"
      @end="handleDragEnd"
    >
      <template #item="{ element }">
        <ProjectCard
          :project="element"
          tabindex="0"
          @keydown.enter.self="handleProjectClick(element.name)"
          @click="handleProjectClick(element.name)"
          @delete="handleDeleteProject"
        />
      </template>
    </draggable>

      <!-- Projects Grid (static when searching) -->
      <div v-else-if="searchQuery && filteredProjects.length > 0" class="projects-grid">
        <ProjectCard
          v-for="project in filteredProjects"
          :key="project.name"
          :project="project"
          tabindex="0"
          @keydown.enter.self="handleProjectClick(project.name)"
          @click="handleProjectClick(project.name)"
          @delete="handleDeleteProject"
        />
      </div>

      <!-- Empty State -->
      <n-empty
        v-if="!store.loading && !store.error && !store.projectsPending && ((!searchQuery && store.projects.length === 0) || (searchQuery && filteredProjects.length === 0))"
        :description="searchQuery ? '没有匹配的项目' : `在项目目录运行 ${getChannelBaseCommand(currentChannel)}，完成一次会话后重新扫描。`"
        style="margin-top: 60px;"
      >
        <template #icon>
          <n-icon><FolderOpenOutline /></n-icon>
        </template>
        <template #extra>
          <n-button v-if="searchQuery" @click="searchQuery = ''">清除筛选</n-button>
          <n-button v-else @click="reload">重新扫描</n-button>
        </template>
      </n-empty>
    </div>

    <ScopedSessionSearch ref="scopedSearch" :platform="currentChannel" :query="searchQuery" />
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NH2, NText, NSpin, NAlert, NEmpty, NIcon, NInput, NButton, NSpace } from 'naive-ui'
import { FolderOpenOutline, SearchOutline, CopyOutline } from '@vicons/ionicons5'
import draggable from 'vuedraggable'
import { useSessionsStore } from '../stores/sessions'
import ProjectCard from '../components/ProjectCard.vue'
import message, { dialog } from '../utils/message'
import ScopedSessionSearch from '../components/workbench/ScopedSessionSearch.vue'
import { copyTextToClipboard } from '../utils/clipboard'
import { getRoutePlatform } from '../config/platformCatalog'
import { usePlatformStore } from '../stores/platforms'

const router = useRouter()
const route = useRoute()
const store = useSessionsStore()
const platformStore = usePlatformStore()

// 当前渠道
const currentChannel = computed(() => getRoutePlatform(route))

// Search query
const searchQuery = ref('')

// Local ordered projects for draggable
const orderedProjects = ref([])

// Content element ref for scroll preservation
const contentEl = ref(null)

const scopedSearch = ref(null)
function reload() {
  store.fetchProjects({ force: true })
}

// Filtered projects based on search (only used when searching)
const filteredProjects = computed(() => {
  const query = searchQuery.value.toLowerCase()
  return orderedProjects.value.filter(project => {
    // 搜索显示名称和完整路径
    const displayName = (project.displayName || '').toLowerCase()
    const fullPath = (project.fullPath || '').toLowerCase()
    return displayName.includes(query) || fullPath.includes(query)
  })
})

// Sync with store
watch(() => store.projects, (newProjects) => {
  orderedProjects.value = [...newProjects]
}, { immediate: true })

function handleProjectClick(projectName) {
  router.push({
    name: 'cli-sessions',
    params: { platform: currentChannel.value, projectName }
  })
}

async function handleDragEnd() {
  // Save the new order
  const order = orderedProjects.value.map(p => p.name)
  await store.saveProjectOrder(order)
}

function handleDeleteProject(project) {
  // 使用解析后的完整路径
  const projectPath = project.fullPath || project.name
  const sessionCount = project.sessionCount || 0

  dialog.warning({
    title: '永久删除项目会话',
    content: `确定要删除项目 "${projectPath}" 吗？\n\n当前项目包含 ${sessionCount} 个会话，删除后所有会话数据将无法恢复！`,
    positiveText: '永久删除',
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

// 监听 channel 变化
watch(currentChannel, (newChannel) => {
  searchQuery.value = ''
  store.setChannel(newChannel)
  store.fetchProjects()
}, { immediate: true })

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
  gap: 24px;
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
  flex: 1;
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

.search-input {
  width: 320px;
  flex-shrink: 0;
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
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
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

@media (max-width: 1080px) {
  .header { flex-direction: column; padding: 16px; gap: 12px; }
  .search-input { max-width: calc(100vw - 64px); }
}
.projects-grid :focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
</style>
