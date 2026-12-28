<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :aria-label="`${server?.name || server?.id} 服务器详情`"
    style="width: 680px; max-width: 94vw;"
  >
    <template #header>
      <div class="server-info">
        <n-icon :size="20" class="server-icon">
          <ExtensionPuzzleOutline />
        </n-icon>
        <div class="server-details">
          <span class="server-name">{{ server?.name || server?.id }}</span>
          <div class="server-meta">
            <n-tag v-if="server?.server?.type" size="tiny" :bordered="false" type="info">
              {{ server.server.type }}
            </n-tag>
            <span
              v-if="server?.status"
              class="status-dot"
              :class="{
                online: server.status === 'online',
                error: server.status === 'error'
              }"
            ></span>
          </div>
        </div>
      </div>
    </template>

    <section class="detail-body" aria-label="工具列表" :aria-busy="loading">
      <h2>工具列表</h2>
      <n-spin :show="loading">
        <div v-if="!loading && tools.length > 0" class="tools-container">
          <div class="tools-stats">
            <span class="stats-text">共 {{ tools.length }} 个工具</span>
            <span v-if="fetchDuration" class="stats-duration">
              耗时 {{ fetchDuration }}ms
            </span>
          </div>

          <n-collapse
            arrow-placement="right"
            :default-expanded-names="[]"
          >
            <n-collapse-item
              v-for="(tool, index) in tools"
              :key="tool.name"
              :name="index"
            >
              <template #header="{ collapsed }">
                <button type="button" class="collapse-header" :aria-expanded="!collapsed">
                  <span class="tool-index">{{ index + 1 }}</span>
                  <span class="tool-title">{{ tool.name }}</span>
                </button>
              </template>

              <McpToolCard
                :tool="tool"
                @test="openTestModal(tool)"
              />
            </n-collapse-item>
          </n-collapse>
        </div>

        <div v-else-if="!loading && !error" class="empty-state">
          <n-icon :size="48" class="empty-icon">
            <ConstructOutline />
          </n-icon>
          <p class="empty-title">该服务器未提供工具</p>
          <p class="empty-desc">此 MCP 服务器没有注册任何可用工具</p>
        </div>

        <div v-if="error" class="error-state" role="alert">
          <n-alert type="error" :bordered="false">
            <template #icon>
              <n-icon><AlertCircleOutline /></n-icon>
            </template>
            {{ error }}
          </n-alert>
        </div>
      </n-spin>
    </section>
    <template #footer>
      <div class="modal-footer">
        <n-button @click="visible = false">关闭</n-button>
      </div>
    </template>
  </n-modal>

  <!-- Tool test modal -->
  <McpToolTestModal
    v-model:visible="testModalVisible"
    :server-id="server?.id"
    :tool="selectedTool"
  />
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import {
  NModal, NButton, NIcon, NTag,
  NSpin, NCollapse, NCollapseItem, NAlert
} from 'naive-ui'
import {
  ExtensionPuzzleOutline, ConstructOutline, AlertCircleOutline
} from '@vicons/ionicons5'
import { getServerTools } from '../api/mcp'
import message from '../utils/message'
import { resolveMcpErrorMessage, showMcpError } from '../utils/mcp-error'
import McpToolCard from './McpToolCard.vue'
import McpToolTestModal from './McpToolTestModal.vue'

const props = defineProps({
  visible: {
    type: Boolean,
    default: false
  },
  server: {
    type: Object,
    default: null
  }
})

const emit = defineEmits(['update:visible'])

const visible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

const loading = ref(false)
const tools = ref([])
const error = ref('')
const fetchDuration = ref(0)

// Test modal
const testModalVisible = ref(false)
const selectedTool = ref(null)

watch(() => visible.value && props.server?.id, async (id, _, onCleanup) => {
  if (!id) {
    testModalVisible.value = false
    return
  }
  // Ignore outstanding requests after closing or switching servers.
  let active = true
  onCleanup(() => { active = false })

  loading.value = true
  error.value = ''
  tools.value = []
  fetchDuration.value = 0

  try {
    const result = await getServerTools(id)
    if (!active) return

    if (result.success) {
      tools.value = result.tools || []
      fetchDuration.value = result.duration || 0
    } else {
      error.value = resolveMcpErrorMessage(result, '获取工具列表失败')
      showMcpError(message, result, '获取工具列表失败', `${props.server?.name || props.server?.id}: `)
    }
  } catch (err) {
    if (!active) return
    console.error('Failed to load tools:', err)
    error.value = resolveMcpErrorMessage(err, '连接服务器失败')
    showMcpError(message, err, '获取工具列表失败', `${props.server?.name || props.server?.id}: `)
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })

// Open test modal
function openTestModal(tool) {
  selectedTool.value = tool
  testModalVisible.value = true
}
</script>

<style scoped>
.modal-footer {
  display: flex;
  justify-content: flex-end;
}

.server-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.server-icon {
  color: #18a058;
  flex-shrink: 0;
}

.server-details {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.server-name {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.server-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-quaternary);
}

.status-dot.online {
  background: #18a058;
  box-shadow: 0 0 6px rgba(24, 160, 88, 0.5);
}

.status-dot.error {
  background: #f56c6c;
  box-shadow: 0 0 6px rgba(245, 108, 108, 0.5);
}

.detail-body {
  min-height: 140px;
  max-height: min(68vh, calc(100dvh - 170px));
  overflow: auto;
  overflow-wrap: anywhere;
}

h2 {
  font-size: 15px;
  margin: 0 0 12px;
}

.tools-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tools-stats {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--bg-secondary);
  border-radius: 8px;
  border: 1px solid var(--border-primary);
}

.stats-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.stats-duration {
  font-size: 12px;
  color: var(--text-tertiary);
  font-family: 'SF Mono', Monaco, Consolas, monospace;
}

.collapse-header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  border: 0;
  background: none;
  cursor: pointer;
  text-align: left;
  overflow-wrap: anywhere;
}

.collapse-header:focus-visible {
  outline: 2px solid var(--text-primary);
  outline-offset: 2px;
}

.tool-index {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 11px;
  font-weight: 600;
  color: #18a058;
  background: rgba(24, 160, 88, 0.1);
  border-radius: 4px;
  font-family: 'SF Mono', Monaco, Consolas, monospace;
}

[data-theme="dark"] .tool-index {
  background: rgba(24, 160, 88, 0.15);
  color: #36ad6a;
}

.tool-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  font-family: 'SF Mono', Monaco, Consolas, monospace;
}

/* Empty state */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 64px 24px;
  text-align: center;
}

.empty-icon {
  color: var(--text-quaternary);
  margin-bottom: 16px;
}

.empty-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0 0 8px 0;
}

.empty-desc {
  font-size: 13px;
  color: var(--text-tertiary);
  margin: 0;
  max-width: 300px;
}

/* Error state */
.error-state {
  margin-top: 16px;
}

/* Naive UI overrides */
:deep(.n-collapse) {
  background: transparent;
}

:deep(.n-collapse-item) {
  width: 100%;
  margin-bottom: 8px;
  border-radius: 8px;
  border: 1px solid var(--border-primary);
  background: var(--bg-secondary);
  overflow: hidden;
}

:deep(.n-collapse-item__header) {
  padding: 8px !important;
  background: transparent;
}

:deep(.n-collapse-item__content-wrapper) {
  padding: 0 16px 16px 16px;
}

:deep(.n-collapse-item__content-inner) {
  padding-top: 0;
}
</style>
