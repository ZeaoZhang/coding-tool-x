<template>
  <div class="workbench" :class="{ embedded: initialPlatform }">
    <div class="workspace">
      <header v-if="!initialPlatform">
        <h1>{{ sessionsOnly ? '历史会话' : '工作台' }}</h1>
        <n-space align="center" :size="8">
          <template v-if="!sessionsOnly">
            <n-button size="small" @click="router.push({ name: 'skills' })">技能库</n-button>
            <n-button size="small" @click="router.push({ name: 'connections' })">渠道管理</n-button>
          </template>
          <n-button size="small" :loading="scanning" @click="rescan">
            <template #icon><n-icon :component="RefreshOutline" /></template>重新扫描
          </n-button>
        </n-space>
      </header>
      <div class="search">
        <n-icon size="21" :component="SearchOutline" />
        <input ref="input" v-model="query" type="search" maxlength="2048" autocomplete="off" spellcheck="false"
          aria-label="搜索项目、会话或用户消息" placeholder="搜索项目、会话或用户消息" @keydown.enter="enter" />
        <kbd>⌘ / Ctrl K</kbd>
      </div>
      <div v-if="candidates.length" class="scope" role="group" aria-label="搜索范围">
        <span>范围</span>
        <template v-if="project">
          <template v-if="selected.length">
            <strong>{{ getPlatform(initialPlatform)?.label }} · {{ project.displayName || project.name }}</strong>
            <button @click="project = null">扩大到当前平台</button>
          </template>
          <button @click="allPlatforms">扩大到全部会话平台</button>
        </template>
        <template v-else>
          <button :aria-pressed="allSelected" @click="allPlatforms">全部会话平台</button>
          <button v-for="p in candidates" :key="p.key" :aria-pressed="selected.includes(p.key)" @click="toggle(p.key)">
            <span class="platform-dot" aria-hidden="true" :style="{ background: p.color }"></span>
            <span>{{ p.label }}</span>
          </button>
        </template>
      </div>
      <div v-if="discoveryFailed || store.error" role="alert" class="notice">
        {{ store.error ? '平台列表加载失败，仅显示可用平台。' : '未能检查命令和历史目录，仍可尝试浏览会话。' }}
        <n-button text @click="discover">重试检测</n-button>
      </div>
      <div v-for="p in denied" :key="p.key" role="alert" class="notice">
        {{ p.label }} 历史目录不可读 · <code>{{ checks[p.key]?.path }}</code> · 请在系统中检查该目录的读取权限。
        <n-button text @click="discover">重试</n-button>
      </div>
      <div class="columns" :class="{ single: sessionsOnly || term }">
        <main>
          <div class="toolbar">
            <h2>
              {{ term ? '搜索结果' : sessionsOnly ? '会话' : '继续工作' }}
              <small v-if="expanded && rows.length">{{ rows.length }}</small>
            </h2>
            <n-space align="center">
              <button v-if="expanded" class="link" :aria-pressed="onlyFavorites" @click="onlyFavorites = !onlyFavorites">{{ onlyFavorites ? '显示全部' : '只看收藏' }}</button>
              <button v-if="expanded" class="link" @click="group = !group">{{ group ? '按时间' : '按项目' }}</button>
              <button v-if="!sessionsOnly" class="link" @click="showAll">{{ term ? '完整结果' : '全部会话' }} →</button>
            </n-space>
          </div>
          <div v-if="statuses.length" role="status" class="statuses">
            <template v-for="entry in statuses" :key="entry.platform.key">
              <span v-if="expanded || entry.label !== '就绪'">{{ entry.platform.label }} · {{ entry.label }}
                <template v-if="entry.generated"> · 缓存更新于 {{ date(entry.generated) }}</template>
                <button v-if="entry.failed" class="link" @click="retry(entry.platform)">重试</button>
              </span>
            </template>
          </div>
          <div v-if="rows.length" class="list">
            <template v-for="section in groups" :key="section.key">
              <h3 v-if="group && expanded">{{ section.label }}</h3>
              <article v-for="row in section.rows" :key="row.id">
                <div class="summary">
                  <button class="title" @click="open(row, $event)">
                    <LiteralText :text="title(row)" :term="term" />
                  </button>
                  <div class="meta">
                    <span class="source">
                      <span class="platform-dot" aria-hidden="true" :style="{ background: getPlatform(row.platform)?.color }"></span>
                      {{ getPlatform(row.platform)?.label }}
                    </span>
                    <button class="project" @click="toProject(row)">{{ row.projectDisplayName }}</button>
                    <time :title="date(row.time)">{{ elapsed(row.time) }}</time>
                  </div>
                  <div class="directory" :title="projectPath(row)"><LiteralText :text="projectPath(row) || '目录未知，请先切换到原项目位置'" :term="term" /></div>
                  <div v-if="row.matches?.length" class="snippet">
                    <LiteralText :text="row.matches[0].context" :term="term" />
                    <span> · {{ row.matchCount || row.matches.length }} 处命中</span>
                  </div>
                </div>
                <div class="actions">
                  <button v-if="canFavorite(row)" class="favorite" :aria-label="favorited(row) ? '取消收藏' : '收藏'" :aria-pressed="favorited(row)" @click="toggleFavorite(row)">
                    <n-icon size="18" :component="favorited(row) ? Star : StarOutline" />
                  </button>
                  <button class="link" @click="editAlias(row)">别名</button>
                  <n-button v-if="canOpen(row)" type="primary" secondary size="small" :loading="copying === row.id" @click="copy(row)">复制续接命令</n-button>
                  <n-button v-else size="small" @click="toProject(row)">查看项目</n-button>
                </div>
              </article>
            </template>
            <n-button v-if="expanded && rows.length > limit" block @click="limit += 50">显示更多</n-button>
          </div>
          <div v-else-if="!ready || loading" class="empty" role="status"><n-spin size="small" />正在读取本地历史…</div>
          <div v-else-if="statuses.some(s => s.failed)" class="empty">部分历史未能读取，请重试上方失败的平台。</div>
          <div v-else-if="!selected.length" class="empty" role="status">
            <strong>当前范围内没有可用的会话平台</strong>
            <span v-if="candidates.length">所选平台已隐藏或不可用，请在上方重新选择搜索范围。</span>
            <span v-else>请在设置的「平台显示」中开启支持会话的平台。</span>
          </div>
          <div v-else-if="scope.length && (term || onlyFavorites)" class="empty">
            {{ onlyFavorites ? '当前范围内没有匹配的收藏' : '没有匹配的会话' }}
            <n-button size="small" @click="query = ''; onlyFavorites = false">清除筛选</n-button>
          </div>
          <div v-else class="empty">
            <n-icon size="30" :component="TerminalOutline" />
            <strong>{{ scope.length ? '还没有可显示的会话' : '请检查历史目录的读取权限' }}</strong>
            <template v-if="starter">
              <span>在项目目录运行 <code>{{ starter.command }}</code>，完成一次会话后重新扫描。</span>
              <n-button type="primary" secondary @click="copyStart">复制启动命令</n-button>
            </template>
            <span v-else-if="scope.length">请检查历史目录，或在项目中完成一次会话后重新扫描。浏览已有历史无需安装 CLI。</span>
            <n-button size="small" :loading="scanning" @click="rescan">重新扫描</n-button>
          </div>
        </main>
        <aside v-if="!sessionsOnly && !term">
          <div class="toolbar"><h2>平台概况</h2><button class="link" @click="router.push({ name: 'monitor' })">监控 →</button></div>
          <div class="overview">
            <section v-for="p in overview" :key="p.key">
              <strong>
                <n-icon :component="toRaw(p.icon)" :color="p.color" size="18" />
                <span>{{ p.label }}</span>
              </strong>
              <div v-if="checks[p.key]">
                {{ checks[p.key].commandFound ? '找到命令' : '未找到命令' }}
                <template v-if="selected.includes(p.key)"> · {{ historyLabels[checks[p.key].history] }}</template>
              </div>
              <div v-else>未采集</div>
              <div v-if="p.capabilities.proxy">{{ proxyLabel(p.key) }}</div>
              <details v-if="selected.includes(p.key) && checks[p.key]?.path"><summary>查看历史路径</summary><code>{{ checks[p.key].path }}</code></details>
              <div class="links">
                <button v-if="p.capabilities.projects" class="link" @click="router.push({ name: 'cli-projects', params: { platform: p.key } })">查看项目</button>
                <button v-if="p.resourceTypes?.skills && !p.capabilities.sessions" class="link" @click="router.push({ name: 'skills', query: { platform: p.key } })">查看技能</button>
                <button v-if="p.capabilities.channels || p.capabilities.proxy" class="link" @click="router.push({ name: 'connections', query: { platform: p.key } })">渠道管理</button>
              </div>
            </section>
          </div>
        </aside>
      </div>
    </div>
    <SessionDetail v-if="detail" :key="detail.id" :row="detail" :term="term" :catalog="candidates" :platform="getPlatform(detail.platform)" @close="close" @copy="copy" @project="toProject" />
    <n-modal v-model:show="showAlias" preset="dialog" title="设置会话别名" positive-text="保存" negative-text="取消" @positive-click="saveAlias">
      <n-input v-model:value="alias" maxlength="120" placeholder="留空可移除别名" />
    </n-modal>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, toRaw, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NIcon, NInput, NModal, NSpace, NSpin } from 'naive-ui'
import { RefreshOutline, SearchOutline, Star, StarOutline, TerminalOutline } from '@vicons/ionicons5'
import { client } from '../api/client'
import { copySessionLaunchCommand, setAlias, deleteAlias } from '../api/sessions'
import { getPlatformProxyStatus } from '../api/proxy'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'
import { usePlatformStore } from '../stores/platforms'
import { useFavorites } from '../composables/useFavorites'
import { projectPath, supportsSessionActions, useWorkbenchSessions } from '../composables/useWorkbenchSessions'
import { copyTextToClipboard } from '../utils/clipboard'
import message from '../utils/message'
import SessionDetail from '../components/workbench/SessionDetail.vue'
import LiteralText from '../components/workbench/LiteralText.vue'
import { pendingSearch } from '../composables/workbenchNavigation'

const props = defineProps({ sessionsOnly: Boolean, initialPlatform: String, initialProject: Object, initialQuery: String })
const router = useRouter()
const route = useRoute()
const store = usePlatformStore()
const { byCapability, enabledPlatforms, getPlatform } = useEnabledCliPlatforms()
const { isFavorite, addFavorite, removeFavorite } = useFavorites()
const query = ref(props.initialQuery || '')
const project = ref(props.initialProject)
const input = ref(null)
const group = ref(false)
const onlyFavorites = ref(false)
const showAlias = ref(false)
const alias = ref('')
const editing = shallowRef(null)
const copying = ref('')
const detail = shallowRef(null)
const checks = shallowRef({})
const proxies = ref({})
const ready = ref(false)
const scanning = ref(false)
const discoveryFailed = ref(false)
const historyLabels = { found: '存在历史', empty: '暂无历史', denied: '目录不可读', unsupported: '不支持历史检测' }
const candidates = computed(() => byCapability('sessions'))
const explicit = ref(props.initialPlatform ? [props.initialPlatform] : route.query?.platform ? [route.query.platform] : null)
const selectedPlatforms = computed(() => {
  if (explicit.value) return candidates.value.filter(p => explicit.value.includes(p.key))
  if (props.sessionsOnly) return candidates.value
  const found = candidates.value.filter(p => checks.value[p.key]?.history === 'found')
  return found.length ? found : candidates.value
})
const selected = computed(() => selectedPlatforms.value.map(p => p.key))
const allSelected = computed(() => selected.value.length === candidates.value.length && !project.value)
const scope = computed(() => ready.value ? selectedPlatforms.value.filter(p => checks.value[p.key]?.history !== 'denied') : [])
const overview = enabledPlatforms
const denied = computed(() => selectedPlatforms.value.filter(p => checks.value[p.key]?.history === 'denied'))
const starter = computed(() => scope.value.find(p => p.command && checks.value[p.key]?.commandFound))
const favorited = row => isFavorite(row.platform, row.projectName, row.sessionId)
const canFavorite = row => ['claude', 'codex', 'gemini'].includes(row.platform)
const canOpen = row => supportsSessionActions(getPlatform(row.platform))
const { groups, rows, loading, statuses, limit, term, expanded, retry, refresh, aliasEdits } = useWorkbenchSessions({
  scope, query, full: computed(() => props.sessionsOnly), project, group,
  favorites: computed(() => onlyFavorites.value ? favorited : null)
})
watch(expanded, visible => {
  if (!visible) onlyFavorites.value = false
})

function allPlatforms() {
  project.value = null
  explicit.value = candidates.value.map(p => p.key)
}
function toggle(key) {
  const current = selected.value
  if (allSelected.value) explicit.value = [key]
  else if (current.includes(key)) explicit.value = current.length === 1 ? current : current.filter(k => k !== key)
  else explicit.value = [...current, key]
}
function focus() {
  detail.value = null
  nextTick(() => input.value?.focus())
}
function enter(event) {
  if (!event.isComposing && !props.sessionsOnly) showAll()
}
async function showAll() {
  pendingSearch.value = { query: query.value, selected: term.value || explicit.value ? selected.value : null, group: group.value }
  try {
    await router.push({ name: 'sessions' })
    await nextTick()
  } finally {
    pendingSearch.value = null
  }
}
watch(() => props.sessionsOnly, full => {
  const handoff = pendingSearch.value
  if (full && !props.initialPlatform && handoff) {
    query.value = handoff.query
    explicit.value = handoff.selected
    group.value = handoff.group
  }
}, { immediate: true })

async function discover() {
  if (scanning.value) return
  scanning.value = true
  discoveryFailed.value = false
  try {
    const [result] = await Promise.allSettled([client.get('/discovery'), store.load({ force: Boolean(store.error) })])
    if (result.status !== 'fulfilled') throw new Error()
    checks.value = Object.fromEntries(result.value.data.platforms.map(p => [p.key, p]))
  } catch {
    discoveryFailed.value = true
  } finally {
    ready.value = true
    scanning.value = false
  }
  if (!props.sessionsOnly) {
    for (const p of overview.value) {
      if (!p.capabilities.proxy) continue
      getPlatformProxyStatus(p.key).then(status => { proxies.value[p.key] = status }).catch(() => { proxies.value[p.key] = null })
    }
  }
}
async function rescan() {
  if (scanning.value) return
  await discover()
  scanning.value = true
  try { await refresh() } finally { scanning.value = false }
}
function proxyLabel(key) {
  const status = proxies.value[key]
  if (typeof status?.running !== 'boolean') return '本地代理 · 未采集'
  return status.running ? '本地代理 · 运行中' : '本地代理 · 未运行'
}
function title(row) { return row.alias || row.title || row.firstMessage || row.summary || row.sessionId }
function date(time) { return time ? new Date(time).toLocaleString('zh-CN') : '时间未知' }
function elapsed(time) {
  if (!time) return '时间未知'
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`
  return new Date(time).toLocaleDateString('zh-CN')
}
let trigger
function open(row, event) {
  if (!canOpen(row)) return toProject(row)
  trigger = event.currentTarget
  detail.value = row
}
function close() {
  detail.value = null
  nextTick(() => trigger?.focus({ preventScroll: true }))
}
function toProject(row) {
  router.push({ name: 'cli-sessions', params: { platform: row.platform, projectName: row.projectName } })
}
function copied(result, text) {
  if (result.method === 'manual') message.warning('无法自动复制，请在弹窗中选择命令手动复制。')
  else message.success(text)
}
async function copy(row) {
  if (copying.value) return
  copying.value = row.id
  try {
    const { copyResult } = await copySessionLaunchCommand(row.projectName, row.sessionId, row.platform)
    const path = projectPath(row)
    copied(copyResult, path ? `续接命令已复制，请在 ${path} 执行` : '续接命令已复制，请先切换到原项目目录再执行。')
  } catch { message.error('无法获取续接命令，请检查会话后重试。') }
  finally { copying.value = '' }
}
async function copyStart() {
  try { copied(await copyTextToClipboard(starter.value.command), '启动命令已复制') }
  catch { message.error('复制失败，请手动复制启动命令。') }
}
async function toggleFavorite(row) {
  const { platform, sessionId, projectName, projectDisplayName, firstMessage, alias, mtime } = row
  const removed = favorited(row)
  const ok = removed ? await removeFavorite(platform, projectName, sessionId) : await addFavorite(platform, {
    sessionId, projectName, projectDisplayName, projectFullPath: projectPath(row), firstMessage, alias, mtime
  })
  if (!ok) message.error('收藏更新失败，请重试。')
}
function editAlias(row) {
  editing.value = row
  alias.value = row.alias || ''
  showAlias.value = true
}
async function saveAlias() {
  const { id, sessionId } = editing.value
  const value = alias.value.trim()
  try {
    if (value) await setAlias(sessionId, value)
    else await deleteAlias(sessionId)
    aliasEdits.set(id, value)
    return true
  } catch {
    message.error('保存别名失败，请重试。')
    return false
  }
}
onMounted(() => {
  window.addEventListener('ctx:focus-search', focus)
  if (props.initialPlatform) focus()
  discover()
})
onUnmounted(() => window.removeEventListener('ctx:focus-search', focus))
</script>

<style scoped>
.workbench { height: 100%; overflow: auto; color: var(--text-primary); background: var(--bg-secondary); container-type: inline-size; }
.workspace { max-width: 1250px; padding: 26px clamp(16px, 3vw, 40px) 64px; margin: auto; }
.embedded { max-height: 75vh; height: auto; background: transparent; }
.embedded .workspace { padding: 4px 2px 20px; }
header, .toolbar, .scope, .meta, .statuses, .links { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.search, .source, .actions, .overview strong, h2 { display: flex; align-items: center; gap: 8px; }
header, .toolbar { justify-content: space-between; }
h1, h2, h3 { margin: 0; font-weight: 650; }
h1 { font-size: 24px; }
h2 { font-size: 18px; }
h3 { padding: 11px 18px; font: 13px var(--font-mono); background: var(--bg-tertiary); overflow-wrap: anywhere; }
header { margin-bottom: 20px; }
small { font: 13px/1 var(--font-mono); color: var(--text-secondary); }
button:not(.n-button) { font: inherit; border: none; background: transparent; color: inherit; cursor: pointer; padding: 0; text-align: left; }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 3px; }
.search, .list, .overview, .empty { background: var(--bg-primary); border: 1px solid var(--border-primary); border-radius: 14px; }
.search { gap: 12px; padding: 0 18px; min-height: 54px; color: var(--text-secondary); box-shadow: var(--shadow-sm); }
.search > .n-icon, .overview strong > .n-icon { flex: none; }
.search:focus-within { border-color: var(--primary-color); box-shadow: 0 0 0 3px var(--primary-color-soft); }
.search input[type="search"] { color: var(--text-primary); border: 0; outline: 0; background: transparent; font: inherit; font-size: 16px; height: 48px; flex: 1; min-width: 0; }
.search input::placeholder { color: var(--text-secondary); }
kbd { font: 12px var(--font-mono); border: 1px solid var(--border-primary); border-radius: 5px; padding: 3px 6px; }
.scope { font-size: 13px; color: var(--text-secondary); margin: 14px 0 24px; gap: 6px; }
.scope strong { overflow-wrap: anywhere; }
.scope button:not(.n-button) { padding: 6px 10px; display: inline-flex; max-width: 100%; align-items: center; gap: 6px; border-radius: 8px; line-height: 20px; overflow-wrap: anywhere; }
.scope button[aria-pressed="true"] { color: var(--text-primary); background: var(--primary-color-soft); box-shadow: inset 0 0 0 1px var(--primary-color); }
.scope button:hover { background: var(--hover-bg); }
/* Naive UI icons also render as <i>; only the decorative dots are 7px. */
.platform-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; }
.columns { display: grid; gap: 26px; grid-template-columns: minmax(0, 1fr) minmax(255px, 28%); }
.columns.single { grid-template-columns: minmax(0, 1fr); }
.toolbar { min-height: 36px; margin-bottom: 8px; }
.statuses, .meta, .directory, .overview { color: var(--text-secondary); font-size: 13px; }
.statuses { gap: 6px 14px; }
.statuses:not(:empty) { margin-bottom: 10px; }
.statuses .link { margin-left: 6px; }
.notice { background: var(--bg-primary); border-left: 3px solid #bd7413; padding: 10px 15px; margin-bottom: 12px; overflow-wrap: anywhere; }
.list { overflow: hidden; }
article { display: flex; gap: 16px; padding: 17px 20px; align-items: center; }
article + article, section + section { border-top: 1px solid var(--border-primary); }
article:hover, article:focus-within { background: var(--hover-bg); }
.summary { min-width: 0; flex: 1; }
button.title:not(.n-button), .directory, .project { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
button.title:not(.n-button) { font-weight: 600; font-size: 15px; line-height: 1.6; }
.meta { margin: 4px 0; gap: 4px 9px; line-height: 20px; }
.source { gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.meta time { white-space: nowrap; }
button.project:not(.n-button), .meta time {
  border-left: 1px solid var(--border-secondary);
  padding-left: 9px;
  line-height: 16px;
}
.directory { font: 12px/1.6 var(--font-mono); }
.snippet { margin-top: 6px; font-size: 13px; overflow-wrap: anywhere; }
.snippet span { color: var(--text-secondary); }
.actions { flex: none; gap: 10px; }
button.link:not(.n-button) { font-size: 13px; color: color-mix(in srgb, var(--brand-title-color) 75%, var(--text-primary)); line-height: 20px; }
button.link:not(.n-button), button.favorite:not(.n-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  white-space: nowrap;
}
.actions button.link:not(.n-button) { min-width: 32px; }
.link:hover, .title:hover, .project:hover, summary:hover { text-decoration: underline; }
button.favorite:not(.n-button) { width: 32px; border-radius: 50%; color: var(--text-secondary); }
button.favorite:not(.n-button):hover { background: var(--hover-bg); }
button.favorite[aria-pressed="true"]:not(.n-button) { color: #b77a04; }
.empty { display: flex; flex-direction: column; align-items: center; text-align: center; justify-content: center; gap: 14px; min-height: 180px; padding: 30px; overflow-wrap: anywhere; }
.overview section { padding: 14px 18px; line-height: 1.8; overflow-wrap: anywhere; }
.overview strong { font-size: 15px; color: var(--text-primary); margin-bottom: 4px; }
summary { cursor: pointer; }
.links { margin-top: 4px; }
@container (max-width: 920px) {
  .columns { grid-template-columns: minmax(0, 1fr); }
  .overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); }
}
@container (max-width: 640px) {
  .workspace { padding: 16px 12px 36px; }
  article { flex-direction: column; align-items: stretch; gap: 6px; padding: 14px; }
  .actions { justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
  .actions button:not(.n-button) { min-height: 40px; min-width: 40px; }
  .scope button:not(.n-button) { min-height: 36px; }
  .search { gap: 5px; padding: 0 9px; }
  .search input[type="search"] { font-size: 14px; }
  kbd { display: none; }
  .directory { white-space: normal; overflow-wrap: anywhere; }
  .overview { grid-template-columns: minmax(0, 1fr); }
}
</style>
