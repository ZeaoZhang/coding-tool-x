<template>
  <div class="connections">
    <header>
      <h1>渠道管理</h1>
      <n-button v-if="platform?.key === 'opencode'" @click="convert = true">网关转换</n-button>
      <n-button v-if="platform" :loading="refreshing" :disabled="proxy.loading" @click="refresh">刷新状态</n-button>
    </header>
    <nav aria-label="选择连接平台">
      <button v-for="item in connectionPlatforms" :key="item.key" type="button"
        :style="{ '--platform': item.color }" :aria-pressed="item.key === platform?.key"
        @click="router.replace({ name: 'connections', query: { ...route.query, platform: item.key } })">
        {{ item.label }}
      </button>
    </nav>
    <p v-if="platforms.error" role="alert">平台目录加载失败，当前仅显示备用目录。<n-button @click="platforms.load({ force: true })">重试</n-button></p>
    <p v-if="!platform" role="status">{{ unavailableReason }}</p>
    <template v-else>
      <section aria-labelledby="overview-title">
        <div class="bar">
          <h2 id="overview-title">{{ platform.label }}</h2>
          <span>{{ refreshing ? '正在读取…' : `最近检查 ${checkedAt}` }}</span>
          <n-button v-if="canProxy && known && !proxy.externallyManaged" :type="proxy.running ? 'default' : 'primary'"
            :disabled="disabled" :loading="proxy.loading" @click="toggle(!proxy.running)">
            {{ proxy.running ? (omp ? '停止动态切换' : '停止本地代理') : (omp ? '预览启用动态切换' : '预览启用本地代理') }}
          </n-button>
        </div>
        <dl aria-live="polite">
          <div>
            <dt>配置来源 · 用户级</dt>
            <dd>{{ platform.key === 'dsh' ? 'DSH 原生配置' : config }}</dd>
            <small>{{ platform.key === 'dsh' ? '$DSH_HOME/cordis.patch.yml' : configScope(platform.key) }}</small>
          </div>
          <div v-if="canProxy">
            <dt>{{ omp ? '网关状态' : '服务状态' }}</dt>
            <dd>{{ runtime }}</dd>
            <small v-if="known">{{ proxy.running ? '监听端口' : '配置端口' }} {{ (proxy.running ? proxy.port : proxy.defaultPort) ?? '未知' }}</small>
          </div>
          <div v-if="canManage && canProxy">
            <dt>调度资格</dt>
            <dd>{{ eligibility }}</dd>
            <small>排队 {{ pending }}</small>
          </div>
          <div v-if="canProxy">
            <dt>{{ omp ? '最近会话用量' : '最近请求渠道' }}</dt>
            <dd>{{ latest }}</dd>
          </div>
        </dl>
        <p v-if="proxy.externallyManaged" role="alert">请在外部管理工具中核对或解除托管，CTX 不会自动覆盖。</p>
        <p v-else-if="known && proxy.configMatches === false" role="alert">原生配置与服务状态不一致。<n-button text @click="router.push({ name: 'restore' })">查看恢复记录</n-button></p>
        <p v-else-if="canProxy && !known && !refreshing" role="alert">状态读取失败，请刷新。</p>
      </section>

      <section v-if="canManage" aria-labelledby="channels-title">
        <div class="bar">
          <h2 id="channels-title">{{ platform.key === 'dsh' ? '原生连接' : '渠道调度' }}</h2>
          <n-button v-if="!proxy.externallyManaged" :disabled="proxy.loading" @click="manager = true">
            {{ platform.key === 'dsh' ? '管理连接' : channelsKnown && !rows.length ? '添加渠道' : '管理渠道与测速' }}
          </n-button>
        </div>
        <p v-if="!channelsKnown">{{ refreshing ? '正在读取渠道…' : '渠道读取失败，请刷新重试。' }}</p>
        <p v-else-if="!rows.length">尚未配置渠道。</p>
        <table v-else aria-labelledby="channels-title">
          <thead><tr><th>渠道 / 上游</th><template v-if="platform.key !== 'dsh'"><th>参与设置</th><th>健康</th><th>权重</th><th>并发 / 上限</th></template></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <th scope="row">{{ row.name }}<small>{{ row.target }}</small></th>
              <template v-if="platform.key !== 'dsh'">
                <td data-label="参与设置">{{ row.enabled ? '已启用' : '已停用' }}</td>
                <td data-label="健康"><n-text :type="row.health === '冻结' ? 'error' : 'default'">{{ row.health }}</n-text></td>
                <td data-label="权重">{{ row.weight }}</td>
                <td data-label="并发 / 上限">{{ row.concurrency }}</td>
              </template>
            </tr>
          </tbody>
        </table>
      </section>
      <n-drawer v-if="canManage && !proxy.externallyManaged" :key="platform.key" v-model:show="manager" width="min(680px, 100vw)" @after-leave="refresh">
        <n-drawer-content :title="`${platform.label} 渠道管理`" closable>
          <div class="bar">
            <template v-if="platform.key !== 'dsh'">
              <span>测速会访问所选上游，可能产生费用。</span>
              <n-button :loading="syncing" @click="syncChannels">同步当前配置</n-button>
              <n-button type="primary" @click="panel?.openAddDialog()">添加渠道</n-button>
            </template>
          </div>
          <BaseChannelPanel :key="platform.key" ref="panel" :type="platform.key" @open-website="openWebsite" />
        </n-drawer-content>
      </n-drawer>
      <GatewayConvertDrawer v-if="platform.key === 'opencode'" v-model:visible="convert" />
    </template>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NButton, NDrawer, NDrawerContent, NText } from 'naive-ui'
import { usePlatformStore } from '../stores/platforms'
import { useConnectionState } from '../composables/useConnectionState'
import { configScope } from '../composables/useProxyControl'
import BaseChannelPanel from '../components/channel/BaseChannelPanel.vue'
import GatewayConvertDrawer from '../components/GatewayConvertDrawer.vue'

const router = useRouter()
const route = useRoute()
const platforms = usePlatformStore()
platforms.load()
function isConnectionPlatform(platform) {
  return platform.enabled !== false && (platform.capabilities?.proxy === true || platform.capabilities?.channels === true)
}

const connectionPlatforms = computed(() => platforms.enabled.filter(isConnectionPlatform))
const requested = computed(() => typeof route.query.platform === 'string' ? platforms.get(route.query.platform) : null)
const platform = computed(() => {
  if (!platforms.loaded || route.name !== 'connections') return null
  if (route.query.platform === undefined) return connectionPlatforms.value[0]
  return connectionPlatforms.value.find(item => item.key === requested.value?.key)
})
const unavailableReason = computed(() => {
  if (!platforms.loaded) return '正在读取平台目录…'
  if (route.query.platform === undefined) return '暂无可用的连接平台。请在设置的「平台显示」中选择支持渠道或代理的平台。'
  const target = requested.value
  if (!target) return '未找到该平台，请重新选择。'
  if (target.enabled === false) return `${target.label} 平台已禁用。请选择其他平台。`
  if (!isConnectionPlatform(target)) return `${target.label} 未接入连接管理。`
  return `${target.label} 已隐藏。请在设置的「平台显示」中重新显示，或选择其他平台。`
})
const canProxy = computed(() => platform.value?.capabilities?.proxy === true)
const canManage = computed(() => platform.value?.capabilities?.channels === true)
const omp = computed(() => platform.value?.key === 'omp')
const { proxy, runtime, config, eligibility, latest, rows, pending, channelsKnown, known, disabled, refreshing, checkedAt, refresh, toggle } = useConnectionState(platform)
const manager = ref(false)
const panel = ref(null)
const convert = ref(false)
const syncing = ref(false)
let syncRevision = 0
watch([platform, canManage], () => {
  manager.value = false
  convert.value = false
  syncRevision++
  syncing.value = false
}, { flush: 'sync' })
async function syncChannels() {
  const editor = panel.value
  if (!editor || syncing.value) return
  const revision = ++syncRevision
  syncing.value = true
  try {
    await editor.syncCurrentChannels()
    if (revision === syncRevision && editor === panel.value) await refresh()
  } finally {
    if (revision === syncRevision) syncing.value = false
  }
}
function openWebsite(url) {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
}
</script>

<style scoped>
.connections {
  box-sizing: border-box;
  height: 100%;
  overflow: auto;
  padding: 20px;
  color: var(--text-primary);
  background: var(--bg-primary);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  container-type: inline-size;
}
header, nav, .bar { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
h1, h2, dd { margin: 0; font-weight: 600; }
h1 { font-size: 19px; }
h2, dd { font-size: 15px; }
header span, .bar span, dt, p, small { font-size: 13px; font-weight: 400; color: var(--text-secondary); }
header span, .bar span { flex: 1 1 190px; }
nav { gap: 4px; margin: 18px 0; border-bottom: 1px solid var(--border-primary); }
nav button { background: transparent; border: 0; border-bottom: 3px solid transparent; color: var(--text-secondary); cursor: pointer; padding: 10px 14px; font: inherit; }
nav button:hover, nav button[aria-pressed=true] { color: var(--text-primary); background: var(--bg-secondary); }
nav button[aria-pressed=true] { font-weight: 600; border-color: var(--platform, currentColor); }
button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
section { margin-bottom: 22px; border: 1px solid var(--border-primary); border-radius: 10px; overflow: hidden; }
.bar { padding: 14px 16px; }
dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px; background: var(--border-primary); margin: 0; }
dl div { padding: 16px; background: var(--bg-secondary); }
dd { margin-top: 6px; }
small { display: block; margin-top: 4px; }
p { margin: 0; padding: 12px 16px; }
table { width: 100%; border-collapse: collapse; text-align: left; table-layout: fixed; }
th, td { padding: 12px 16px; border-bottom: 1px solid var(--border-primary); }
thead th { background: var(--bg-secondary); font-weight: 500; }
th:first-child { width: 32%; }
@container (max-width: 890px) {
  dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 650px) {
  dl { grid-template-columns: 1fr; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tr, th, td { display: block; }
  th:first-child { width: auto; background: var(--bg-secondary); }
  td { display: flex; justify-content: space-between; padding: 7px 16px; }
  td::before { content: attr(data-label); color: var(--text-secondary); }
}
@media (max-width: 600px) {
  .connections { padding: 12px; }
  nav button { padding: 10px 8px; }
}
</style>
