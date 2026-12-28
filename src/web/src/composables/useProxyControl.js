import { useGlobalStore } from '../stores/global'
import { usePlatformStore } from '../stores/platforms'
import { getPlatformProxyStatus } from '../api/proxy'
import { getPlatformChannels } from '../api/channels'
import message, { dialog } from '../utils/message'

export function configScope(key) {
  return ({
    claude: 'Claude Code · ~/.claude/settings.json',
    codex: 'Codex · ~/.codex/config.toml、auth.json',
    gemini: 'Gemini · ~/.gemini/.env、settings.json',
    opencode: 'OpenCode · opencode.json / opencode.jsonc',
    omp: 'OMP · models.yml、config.yml（受管 provider）'
  })[key] || `${key} · 原生配置文件未知`
}

export function networkOrigin(value) {
  try {
    const target = new URL(value)
    if (['https:', 'http:'].includes(target.protocol)) return target.origin
  } catch { /* Some providers do not expose an endpoint. */ }
  return '目标未知'
}

export async function readProxy(key) {
  const data = await getPlatformProxyStatus(key)
  const proxy = data?.proxy || data
  if (data?.success === false || typeof proxy?.running !== 'boolean') throw new Error('无法确认服务状态')
  return {
    ...proxy,
    externallyManaged: Boolean(data.externallyManaged || proxy.externallyManaged),
    configMatches: proxy.configMatches ?? data.configMatches ?? null
  }
}

function confirmStart(key, proxy, channels, signal) {
  const omp = key === 'omp'
  const targets = [...new Set(channels.map(ch => networkOrigin(ch.baseUrl)))]
  const action = omp ? '启用动态切换' : '启用本地代理'
  let close
  return new Promise(resolve => {
    const preview = dialog.warning({
      title: `确认${action}？`,
      content: [
        `影响当前用户的 ${configScope(key)}，不限于当前项目。`,
        `将写入本机${omp ? '网关' : '代理'}配置（端口 ${proxy.defaultPort ?? proxy.port ?? '未知'}），可能改变现有登录或直连设置。`,
        omp ? '同时观察新增 OMP 会话用量。' : '',
        `上游：${targets.join('、')}。请求可能计费；请保持 CTX 运行。`,
        'CLI 是否热重载未知，必要时重启。',
        omp ? '停止动态切换后按现有规则回到单渠道直连。' : '退出前请停止本地代理并核对原生配置，必要时从备份恢复。'
      ].join(''),
      positiveText: `写入配置并${action}`,
      negativeText: '取消',
      onPositiveClick: () => resolve(true),
      onNegativeClick: () => resolve(false),
      onClose: () => resolve(false),
      onAfterLeave: () => resolve(false)
    })
    close = () => {
      resolve(false)
      preview?.destroy()
    }
    signal?.addEventListener('abort', close, { once: true })
  }).finally(() => signal?.removeEventListener('abort', close))
}

export function useProxyControl() {
  async function toggleProxy(key, enable, signal) {
    if (signal?.aborted) return
    const store = useGlobalStore()
    const platforms = usePlatformStore()
    if (platforms.get(key)?.enabled === false || !platforms.hasCapability(key, 'proxy')) return
    const state = store.getProxyState(key)
    if (!state || state.value.loading) return
    state.value.loading = true
    // Only an unsubmitted operation can release its lock on navigation.
    let submitted = false
    const cancel = () => {
      if (!submitted) state.value.loading = false
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const proxy = await readProxy(key)
      if (signal?.aborted) return
      Object.assign(state.value, proxy, { statusUnknown: false })
      if (proxy.externallyManaged) return message.warning('当前配置由外部工具托管，请先在原工具中解除托管')
      if (proxy.running === enable) return
      if (enable) {
        const data = await getPlatformChannels(key)
        if (signal?.aborted) return
        const channels = (Array.isArray(data) ? data : data.channels).filter(ch => ch.enabled !== false)
        if (!channels.length) return message.warning('请先添加并启用渠道')
        if (!await confirmStart(key, proxy, channels, signal)) return
      }
      if (signal?.aborted) return
      submitted = true
      let result
      try {
        result = enable
          ? await store.startProxy(key)
          : await store.stopProxy(key, { refreshChannelsDrawer: true })
      } catch {
        // A lost response does not mean that the service did not change.
        result = { success: false }
      }
      if (signal?.aborted) return
      const actual = await readProxy(key)
      if (signal?.aborted) return
      Object.assign(state.value, actual)
      const mode = key === 'omp'
        ? (actual.running ? '动态切换已开启' : '动态切换已停止')
        : (actual.running ? '本地代理在线' : '本地代理已停止')
      const summary = `${platforms.get(key).label} · ${mode}`
      if (result?.success === false) message.error(`操作失败或响应丢失，复查结果：${summary}`)
      else if (actual.running !== enable || actual.configMatches === false) message.warning(`${summary}，与预期不一致，请核对原生配置`)
      else if (actual.configMatches !== true) message.info(`${summary}，原生配置指向尚未核实`)
      else message.success(summary)
    } catch {
      if (signal?.aborted) return
      state.value.statusUnknown = true
      message.error('无法确认当前连接，请刷新状态并检查原生配置')
    } finally {
      signal?.removeEventListener('abort', cancel)
      if (submitted || !signal?.aborted) state.value.loading = false
    }
  }
  return { toggleProxy }
}
