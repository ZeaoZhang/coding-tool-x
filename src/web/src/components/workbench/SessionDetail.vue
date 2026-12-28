<template>
  <n-drawer :show="true" :width="drawerWidth" :auto-focus="true" @update:show="emit('close')">
    <n-drawer-content closable :title="`${platform.label} · 会话原文`" :native-scrollbar="false">
      <div class="detail">
        <strong>{{ row.alias || row.title || row.firstMessage || row.sessionId }}</strong>
        <div class="path">{{ projectPath(row) ? `执行目录：${projectPath(row)}` : '未找到项目目录，请先切换到原项目位置再执行。' }}</div>
        <n-space>
          <n-button type="primary" @click="emit('copy', row)">复制续接命令</n-button>
          <n-button @click="emit('project', row)">项目会话</n-button>
          <n-button v-if="canConvert" @click="preview">创建转换副本</n-button>
        </n-space>
        <section v-if="converting" class="convert">
          <strong>创建转换副本</strong>
          <p>在目标 CLI 的历史目录写入新会话，不修改原会话。工具调用、附件或分支信息可能丢失。</p>
          <p v-if="conversionError" role="alert">{{ conversionError }}</p>
          <p v-else-if="result" role="status">副本已创建：{{ result }}</p>
          <template v-else-if="summary">
            <p>{{ summary.cwd }} · {{ summary.messageCount }} 条消息</p>
            <n-space>
              <select v-model="target" aria-label="转换目标" :disabled="writing">
                <option v-for="item in targets" :key="item.key" :value="item.key">{{ item.label }}</option>
              </select>
              <n-button type="primary" :loading="writing" :disabled="!target" @click="convert">确认创建副本</n-button>
            </n-space>
          </template>
          <p v-else>正在检查源会话…</p>
          <n-button :disabled="writing" text @click="converting = false">{{ result ? '关闭' : '取消' }}</n-button>
        </section>
        <div v-if="row.matches?.length" class="hit-list">
          <button v-for="(match, i) in row.matches" :key="i" @click="jump(match)">
            {{ position(match) == null ? '打开会话，页内查找' : `定位第 ${position(match) + 1} 条` }} · <LiteralText :text="match.context" :term="term" />
          </button>
        </div>
        <div class="find">
          <input v-model="find" type="search" aria-label="页内查找" placeholder="页内查找" @keydown.enter="nextHit" />
          <n-button size="small" @click="nextHit">下一处 · {{ hits.length }}</n-button>
        </div>
        <div class="pages">
          <n-button size="small" :disabled="page <= 1 || loading" @click="load(page - 1)">上一页</n-button>
          <span>{{ page }} / {{ pages }}</span>
          <n-button size="small" :disabled="page >= pages || loading" @click="load(page + 1)">下一页</n-button>
        </div>
        <p v-if="loading" role="status">正在读取会话…</p>
        <p v-else-if="failed" role="alert">无法读取原文，请检查会话是否仍存在。<n-button @click="load(page)">重试</n-button></p>
        <p v-else-if="!messages.length">此页没有消息</p>
        <section v-for="(item, i) in messages" :key="i" :ref="el => elements[i] = el" :class="['message', { selected: i === active }]">
          <b>{{ item.role === 'user' ? '用户' : item.role === 'assistant' ? '助手' : item.role }} · {{ (page - 1) * pageSize + i + 1 }}</b>
          <div><LiteralText :text="item.text" :term="find" /></div>
        </section>
      </div>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'
import { NDrawer, NDrawerContent, NButton, NSpace } from 'naive-ui'
import { useResponsiveDrawer } from '../../composables/useResponsiveDrawer'
import { getSessionMessages } from '../../api/sessions'
import { client } from '../../api/client'
import { projectPath } from '../../composables/useWorkbenchSessions'
import LiteralText from './LiteralText.vue'

const props = defineProps({ row: Object, term: String, platform: Object, catalog: Array })
const emit = defineEmits(['close', 'copy', 'project'])
const { drawerWidth } = useResponsiveDrawer(680)
const pageSize = 30
const page = ref(1)
const pages = ref(1)
const find = ref(props.term)
const loading = ref(false)
const failed = ref(false)
const messages = shallowRef([])
const elements = []
const active = ref(-1)
const hits = computed(() => {
  if (!find.value) return []
  const needle = find.value.toLocaleLowerCase()
  return messages.value.flatMap(({ text }, i) => text.toLocaleLowerCase().includes(needle) ? [i] : [])
})
let requestId = 0

function nextHit() {
  const index = hits.value.find(i => i > active.value) ?? hits.value[0]
  if (index !== undefined) focusHit(index)
}
function focusHit(index) {
  active.value = index
  nextTick(() => elements[index]?.scrollIntoView?.({ block: 'center' }))
}
function position(match) {
  const index = match?.ordinal ?? match?.messageIndex
  return Number.isInteger(index) && index >= 0 ? index : null
}
function jump(match) {
  const index = position(match)
  find.value = props.term
  load(index == null ? 1 : Math.floor(index / pageSize) + 1, index == null ? -1 : index % pageSize)
}
async function load(number, targetIndex = -1) {
  const id = ++requestId
  page.value = number
  loading.value = true
  failed.value = false
  active.value = -1
  messages.value = []
  try {
    const { projectName, sessionId, platform } = props.row
    const data = await getSessionMessages(projectName, sessionId, number, pageSize, 'asc', platform)
    if (id !== requestId) return
    pages.value = Math.max(1, Math.ceil(data.pagination.total / pageSize))
    messages.value = data.messages.map(item => ({
      role: item.role || item.type,
      text: Array.isArray(item.content) ? item.content.map(part => part.text || part.type).join('\n') : String(item.content || '')
    }))
    if (targetIndex >= 0 && messages.value[targetIndex]) focusHit(targetIndex)
    else if (hits.value.length) nextHit()
  } catch {
    if (id === requestId) failed.value = true
  } finally {
    if (id === requestId) loading.value = false
  }
}
onMounted(() => jump(props.row.matches?.[0]))

const formats = ['claude', 'codex', 'gemini']
const canConvert = computed(() => formats.includes(props.row.platform) && props.catalog.some(p => p.key !== props.row.platform && formats.includes(p.key)))
const converting = ref(false)
const writing = ref(false)
const targets = shallowRef([])
const target = ref('')
const conversionError = ref('')
const result = ref('')
const summary = ref(null)
const source = { sourceType: props.row.platform, sessionId: props.row.sessionId }
async function preview() {
  if (converting.value) return
  converting.value = true
  conversionError.value = ''
  summary.value = null
  result.value = ''
  try {
    const { data } = await client.get('/convert/formats')
    targets.value = props.catalog.filter(p => data.conversions.some(pair => pair.from === source.sourceType && pair.to === p.key))
    if (!targets.value.length) throw new Error()
    target.value = targets.value[0].key
    const { data: check } = await client.post('/convert/preview', source)
    if (!check.success || !check.preview || !projectPath(props.row) || check.preview.cwd !== projectPath(props.row)) throw new Error()
    summary.value = check.preview
  } catch {
    conversionError.value = '无法确认源项目位置或支持的转换目标，未创建副本。'
  }
}
async function convert() {
  if (writing.value || !summary.value || !targets.value.some(p => p.key === target.value)) return
  writing.value = true
  try {
    const { data } = await client.post('/convert', { ...source, targetType: target.value })
    if (!data.success || !data.targetPath) throw new Error()
    result.value = data.targetPath
  } catch {
    conversionError.value = '未能确认副本已创建，请检查目标 CLI 的历史目录。'
  } finally {
    writing.value = false
  }
}
</script>

<style scoped>
.detail { color: var(--text-primary); overflow-wrap: anywhere; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.path, .pages { font: 13px var(--font-mono); color: var(--text-secondary); }
.find, .pages { display: flex; align-items: center; gap: 10px; }
input, select { font: inherit; min-width: 0; flex: 1; padding: 8px; color: inherit; border: 1px solid var(--border-secondary); background: var(--bg-primary); border-radius: 8px; }
.hit-list button { display: block; text-align: left; background: none; border: 0; cursor: pointer; color: var(--text-secondary); padding: 5px 0; font: inherit; overflow-wrap: anywhere; }
.hit-list button:hover { color: var(--brand-title-color); }
.message { border-top: 1px solid var(--border-primary); padding: 12px; white-space: pre-wrap; }
.message b { display: block; color: var(--text-secondary); margin-bottom: 8px; font-size: 12px; }
.selected, .convert { background: var(--hover-bg); border-radius: 8px; padding: 12px; }
</style>
