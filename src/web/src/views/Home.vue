<template>
  <main class="monitor">
    <header class="monitor-header">
      <h1>实时监控</h1>
      <span class="stream-state" :class="{ online: wsConnected }" role="status">
        {{ wsConnected ? '实时连接正常' : '实时连接断开，正在重连' }}
      </span>
      <n-button size="small" :loading="isLoading" @click="refresh">刷新统计</n-button>
    </header>
    <p v-if="failed || platforms.error" role="alert">部分监控数据加载失败，已保留最近一次结果。请重试刷新。</p>
    <p v-if="!sources.length" class="placeholder">请在设置中选择支持代理的平台。</p>
    <template v-else>
      <section aria-labelledby="proxy-heading">
        <div class="table-toolbar">
          <h2 id="proxy-heading">代理请求</h2>
          <span>运行中 {{ running }} / {{ sources.length }}</span>
        </div>
        <div class="table-scroll" tabindex="0" aria-label="代理请求统计">
          <table aria-label="代理请求">
            <thead><tr>
              <th scope="col">平台</th><th scope="col">状态</th><th scope="col">端口</th>
              <th scope="col" class="number">今日请求</th><th scope="col" class="number">Tokens</th>
              <th scope="col" class="number">费用 / USD</th>
            </tr></thead>
            <tbody>
              <tr v-for="row in rows" :key="row.key">
                <th scope="row">
                  <span class="platform-name">
                    <n-icon v-if="row.icon" :component="toRaw(row.icon)" :color="row.color" :size="17" />
                    {{ row.label }}
                  </span>
                </th>
                <td><span class="stream-state" :class="{ online: row.running }">{{ row.state }}</span></td>
                <td>{{ row.port ?? '—' }}</td>
                <td class="number">{{ row.stats ? count(row.stats.requests) : row.reason }}</td>
                <td class="number">{{ count(row.stats?.tokens) }}</td>
                <td class="number">{{ cost(row.stats?.cost) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="sources.some(p => p.key === 'omp')" class="caption">OMP 为会话用量观察，记录数不代表代理命中次数。</p>
      </section>
      <RealtimeLogsPanel v-if="uiConfig.panelVisibility?.showLogs !== false" :platforms="sources" />
    </template>
  </main>
</template>

<script setup>
import { computed, ref, toRaw, watch } from 'vue'
import { NButton, NIcon } from 'naive-ui'
import { useUIConfig } from '../composables/useUIConfig'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'
import { usePlatformStore } from '../stores/platforms'
import { useDashboard } from '../composables/useDashboard'
import { useGlobalState } from '../composables/useGlobalState'
import RealtimeLogsPanel from '../components/dashboard/RealtimeLogsPanel.vue'
import { count, cost } from '../components/dashboard/monitorFormat'

const platforms = usePlatformStore()
const { uiConfig } = useUIConfig()
const { byCapability } = useEnabledCliPlatforms()
const { dashboardData, loadDashboard, isLoading } = useDashboard()
const { proxyStateByPlatform, statsInterval, wsConnected } = useGlobalState()
const sources = computed(() => byCapability('proxy'))
const failed = ref(false)
const rows = computed(() => sources.value.map(platform => {
  const { key, label, icon, color } = platform
  const snapshot = dashboardData.value
  const status = snapshot.proxyStatus[key]
  const proxy = proxyStateByPlatform.value[key]
  const unknown = proxy?.statusUnknown || typeof status?.running !== 'boolean'
  const running = !unknown && proxy?.running
  const state = unknown ? (isLoading.value ? '读取中' : '状态未知') : (running ? '运行中' : '已停止')
  const sample = snapshot.meta?.parts?.todayStats?.items?.[key]
  const pending = sample?.refreshing && !sample.generatedAt
  const available = platform.capabilities.statistics && !sample?.error && !pending
  return {
    key, label, icon, color, running, state,
    port: proxy?.port ?? proxy?.defaultPort,
    stats: available ? snapshot.todayStats[key] : null,
    reason: pending || (!sample && isLoading.value) ? '读取中' : '未采集'
  }
}))
const running = computed(() => rows.value.filter(row => row.running).length)

async function refresh() {
  try {
    if (platforms.error) await platforms.load({ force: true })
    await loadDashboard(true, { fresh: true })
    failed.value = false
  } catch {
    failed.value = true
  }
}

// One refresh cycle per monitor, not one per platform. Logs arrive via the global socket.
watch([() => sources.value.map(p => p.key).join(','), statsInterval], ([keys, interval], _, cleanup) => {
  if (!keys) return
  refresh()
  const timer = setInterval(refresh, Math.max(10, interval || 30) * 1000)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
</script>

<style scoped>
.monitor {
  height: 100%; overflow: auto; box-sizing: border-box; padding: 24px clamp(16px, 3vw, 40px) 36px;
  color: var(--text-primary); background: var(--bg-primary); container-type: inline-size;
}
.monitor-header, .stream-state, .platform-name { display: flex; align-items: center; gap: 8px; }
.monitor-header { flex-wrap: wrap; gap: 12px; }
h1 { margin: 0 auto 0 0; font-size: 22px; font-weight: 650; }
.monitor-header .stream-state, .caption, .placeholder { font-size: 13px; color: var(--text-secondary); }
.stream-state { white-space: nowrap; }
.stream-state::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--text-quaternary); }
.stream-state.online::before { background: var(--primary-color); }
.platform-name .n-icon { flex: none; }
.caption { margin: 8px 0 0; }
.placeholder { text-align: center; padding: 60px 0; }
@media (max-width: 600px) {
  .monitor { padding: 16px 12px 28px; }
  .monitor-header { gap: 8px; }
  h1 { font-size: 18px; }
}
</style>
<style scoped src="../components/dashboard/monitor.css"></style>
