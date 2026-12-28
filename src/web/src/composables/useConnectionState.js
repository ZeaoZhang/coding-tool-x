import { computed, onUnmounted, ref, watch } from 'vue'
import { useGlobalStore } from '../stores/global'
import { getPlatformChannels } from '../api/channels'
import { client, getPlatformApiPrefix, isLegacyPlatformKey } from '../api/client'
import { networkOrigin, readProxy, useProxyControl } from './useProxyControl'

function describeRow(channel, live, unsupported) {
  const health = live?.health?.status ?? channel.health?.status ?? channel.extra?.health?.status
  const enabled = channel.enabled !== false
  const blocked = unsupported || health === 'frozen'
  const known = health === 'healthy' || health === 'checking'
  const inflight = live?.inflight ?? '—'
  const limit = live?.maxConcurrency ?? channel.maxConcurrency
  return {
    id: channel.id,
    name: channel.name,
    enabled,
    target: networkOrigin(channel.baseUrl),
    health: unsupported ? '网关不支持' : ({ healthy: '健康', checking: '检测中', frozen: '冻结' })[health] || '未知',
    candidate: enabled && !blocked,
    eligible: enabled && !blocked && known,
    weight: live?.weight ?? channel.weight ?? 1,
    inflight,
    concurrency: `${inflight} / ${limit || '不限'}`
  }
}

// Both views read the same keyed state. An empty default in Pinia is not a successful sample.
export function useConnectionState(platform) {
  const store = useGlobalStore()
  const { toggleProxy } = useProxyControl()
  const key = computed(() => platform.value?.key)
  const proxy = computed(() => store.getProxyState(key.value)?.value || {})
  const channelsKnown = ref(false)
  const runtimeKnown = ref(false)
  const refreshing = ref(false)
  const checkedAt = ref('')
  let revision = 0
  let signal

  async function refresh() {
    if (signal.aborted) return
    const source = key.value
    const capabilities = platform.value?.capabilities
    const version = ++revision
    if (!source || platform.value.enabled === false || (!capabilities?.channels && !capabilities?.proxy)) return
    refreshing.value = true
    const pool = capabilities.channels && isLegacyPlatformKey(source)
    const previousScheduler = store.getSchedulerState(source)
    const [runtime, list, sample] = await Promise.allSettled([
      capabilities.proxy ? readProxy(source) : null,
      capabilities.channels ? getPlatformChannels(source) : null,
      pool ? client.get(`${getPlatformApiPrefix(source)}/channels/pool/status`, { params: { source } }) : null
    ])
    if (version !== revision) return
    const data = list.value
    const channels = Array.isArray(data) ? data : data?.channels
    channelsKnown.value = Array.isArray(channels) && data.success !== false
    runtimeKnown.value = Boolean(runtime.value)
    if (runtimeKnown.value) Object.assign(proxy.value, runtime.value, { statusUnknown: false })
    if (channelsKnown.value) store.setChannelsForSource(source, channels)
    const scheduler = sample.value?.data?.scheduler
    // A newer WebSocket sample takes precedence over a pending HTTP refresh.
    if (pool && previousScheduler === store.getSchedulerState(source)) {
      store.schedulerStateByPlatform[source] = scheduler || { channels: [], pending: null }
    }
    checkedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    refreshing.value = false
  }

  // A selection has its own lifetime, even if the user returns to the same key.
  watch([platform, () => platform.value?.capabilities?.proxy, () => platform.value?.capabilities?.channels], (_, __, onCleanup) => {
    const controller = new AbortController()
    signal = controller.signal
    onCleanup(() => {
      revision++
      controller.abort()
    })
    runtimeKnown.value = false
    channelsKnown.value = false
    refreshing.value = false
    checkedAt.value = ''
    refresh()
  }, { immediate: true, flush: 'sync' })
  function onChannelChange(event) {
    if (event.detail?.channel === key.value && !proxy.value.loading) refresh()
  }
  window.addEventListener('channel-management-refresh', onChannelChange)
  onUnmounted(() => {
    window.removeEventListener('channel-management-refresh', onChannelChange)
  })

  const scheduler = computed(() => store.getSchedulerState(key.value))
  const pending = computed(() => scheduler.value?.pending ?? '未采集')
  const rows = computed(() => {
    if (!channelsKnown.value) return []
    const live = new Map(scheduler.value?.channels?.map(ch => [ch.id, ch]))
    const unsupported = new Set(proxy.value.unsupportedChannels?.map(ch => ch.id))
    return store.getChannels(key.value).value.map(ch => describeRow(ch, live.get(ch.id), unsupported.has(ch.id)))
  })
  const eligibility = computed(() => {
    if (!channelsKnown.value) return '渠道状态未知'
    if (!rows.value.length) return '暂无配置渠道'
    const candidates = rows.value.filter(row => row.candidate)
    if (!candidates.length) return '暂无可用渠道'
    const count = candidates.filter(row => row.eligible).length
    const unknown = candidates.length - count
    return [count && `${count} 个可参与调度`, unknown && `${unknown} 个健康未知`].filter(Boolean).join(' · ')
  })
  const latest = computed(() => {
    const log = store.logsBySource[key.value]?.find(entry => entry.type !== 'action' && !entry.action)
    if (!log) return '未采集'
    const channel = log.channel && log.channel !== 'Unknown' ? log.channel : '渠道未知'
    return `${channel} · ${log.time || '时间未知'}${log.status === 'error' ? ' · 失败' : ''}`
  })
  const known = computed(() => runtimeKnown.value && !proxy.value.statusUnknown)
  const runtime = computed(() => {
    if (!known.value) return refreshing.value ? '读取中…' : '状态未知'
    if (key.value === 'omp') return proxy.value.running ? '动态切换 · 网关在线' : '动态切换已停止 · 单渠道直连待核实'
    return proxy.value.running ? '本地代理在线' : '本地代理已停止'
  })
  const config = computed(() => {
    if (proxy.value.externallyManaged) return '外部托管'
    if (!known.value || proxy.value.configMatches == null) return '原生配置 · 指向未核实'
    if (!proxy.value.configMatches) return '原生配置与服务状态不一致'
    if (!proxy.value.running) return key.value === 'omp' ? '单渠道直连' : '原生配置'
    return key.value === 'omp' ? '受管网关' : '指向本地代理'
  })
  const disabled = computed(() => refreshing.value || proxy.value.loading || !known.value || proxy.value.externallyManaged ||
    (!proxy.value.running && !rows.value.some(row => row.candidate)))
  async function toggle(value) {
    if (disabled.value) return
    const selection = signal
    await toggleProxy(key.value, value, selection)
    if (!selection.aborted) await refresh()
  }
  return { proxy, runtime, config, eligibility, latest, rows, pending, channelsKnown, known, disabled, refreshing, checkedAt, refresh, toggle }
}
