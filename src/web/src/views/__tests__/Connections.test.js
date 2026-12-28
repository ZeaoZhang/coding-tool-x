import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from '../../api/client'
import { useGlobalStore } from '../../stores/global'
import { usePlatformStore } from '../../stores/platforms'
import { useUIConfig } from '../../composables/useUIConfig'
import message, { dialog } from '../../utils/message'
import Connections from '../Connections.vue'

vi.mock('../../utils/message', () => ({
  default: { warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() }, dialog: { warning: vi.fn() }
}))
vi.mock('../../api/ui-config', () => ({ getUIConfig: async () => ({ success: false }) }))
vi.mock('naive-ui', async importOriginal => ({
  ...await importOriginal(), useMessage: () => ({}),
  NDrawer: { props: ['show'], template: '<aside v-if="show"><slot /></aside>' },
  NDrawerContent: { template: '<div><slot /></div>' }
}))
vi.mock('../../components/channel/BaseChannelPanel.vue', () => ({
  default: { props: ['type'], template: '<div>Editor: {{ type }}</div>' }
}))

const frozen = { id: 'a', name: 'North', weight: 3, enabled: true, baseUrl: 'https://secret@north.example/path?key=hidden' }
let wrapper, router, store, pinia, proxy, channels, scheduler, get, uiConfig, originalSelection

function showPlatforms(...keys) {
  uiConfig.value.enabledCliPlatforms = keys
}

beforeEach(() => {
  vi.clearAllMocks()
  pinia = createPinia()
  uiConfig = useUIConfig().uiConfig
  originalSelection = uiConfig.value.enabledCliPlatforms
  showPlatforms('claude', 'codex', 'omp', 'opencode', 'resource')
  const platforms = usePlatformStore(pinia)
  platforms.loaded = true
  platforms.platforms.push({ key: 'resource', label: 'Resources', capabilities: { skills: true } })
  store = useGlobalStore(pinia)
  vi.spyOn(store, 'startProxy').mockResolvedValue({ success: true })
  vi.spyOn(store, 'stopProxy').mockResolvedValue({ success: true })
  proxy = { running: true, port: 23456, activeChannel: { name: 'Not a hit' } }
  channels = [frozen, { id: 'b', name: 'South', enabled: false }]
  scheduler = { channels: [{ id: 'a', health: { status: 'frozen' }, inflight: 2, maxConcurrency: 4 }], pending: 5 }
  get = vi.spyOn(client, 'get').mockImplementation(async url => {
    if (url.endsWith('/proxy/status')) return { data: { proxy } }
    if (url.endsWith('/channels')) return { data: { channels } }
    if (url.includes('/channels/pool/status')) return { data: { scheduler } }
    throw new Error('unavailable')
  })
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/connections', name: 'connections', component: Connections }
  ] })
})
afterEach(() => {
  wrapper?.unmount()
  uiConfig.value.enabledCliPlatforms = originalSelection
  vi.restoreAllMocks()
})

async function open(platform) {
  await router.push({ name: 'connections', query: { platform } })
  wrapper = mount(Connections, {
    global: { plugins: [pinia, router] }
  })
  await flushPromises()
}

async function click(label) {
  await wrapper.findAll('button').find(button => button.text().includes(label)).trigger('click')
  await flushPromises()
}

it.each([
  ['codex', '已隐藏'],
  ['unknown', '未找到'],
  ['', '未找到'],
  [null, '未找到'],
  [['claude', 'codex'], '未找到'],
  ['resource', '未接入']
])('never falls back to another proxy for an unavailable explicit target %j', async (target, reason) => {
  showPlatforms('claude', 'resource')
  await open(target)
  expect(wrapper.text()).toContain(reason)
  expect(wrapper.find('[aria-pressed="true"]').exists()).toBe(false)
  expect(wrapper.text()).not.toMatch(/刷新状态|管理渠道|本地代理|North/)
  expect(get).not.toHaveBeenCalled()
  expect(store.startProxy).not.toHaveBeenCalled()
  expect(store.stopProxy).not.toHaveBeenCalled()
})

it('selects the first displayed connection only for an unqualified route and handles no candidates', async () => {
  showPlatforms('resource')
  await open()
  expect(wrapper.text()).toContain('暂无可用')
  expect(wrapper.text()).toContain('平台显示')
  expect(get).not.toHaveBeenCalled()
  showPlatforms('resource', 'codex', 'claude')
  await flushPromises()
  expect(wrapper.get('[aria-pressed="true"]').text()).toBe('Codex')
  expect(get).toHaveBeenCalledWith('/codex/channels')
  get.mockClear()
  showPlatforms('claude')
  await flushPromises()
  expect(wrapper.get('[aria-pressed="true"]').text()).toBe('Claude Code')
  expect(get).toHaveBeenCalledWith('/channels')
  expect(get).not.toHaveBeenCalledWith('/codex/channels')
})

it('closes a hidden editor, ignores refresh events and drops a late response even after re-showing', async () => {
  await open('codex')
  await click('管理渠道')
  expect(wrapper.text()).toContain('Editor: codex')
  const old = Promise.withResolvers()
  get.mockReturnValueOnce(old.promise)
  await click('刷新状态')
  get.mockClear()
  showPlatforms('claude')
  await flushPromises()
  window.dispatchEvent(new CustomEvent('channel-management-refresh', { detail: { channel: 'codex' } }))
  await flushPromises()
  expect(wrapper.text()).toContain('已隐藏')
  expect(wrapper.text()).not.toMatch(/Editor:|North|23456|管理渠道/)
  expect(get).not.toHaveBeenCalled()
  expect(store.stopProxy).not.toHaveBeenCalled()
  expect(store.getProxyState('codex').value.running).toBe(true)

  channels = [{ id: 'c', name: 'New channel' }]
  showPlatforms('codex')
  await flushPromises()
  old.resolve({ data: { proxy: { running: false } } })
  await flushPromises()
  expect(wrapper.text()).toContain('New channel')
  expect(wrapper.text()).toContain('代理在线')
  expect(wrapper.text()).not.toMatch(/Editor:|North/)
})

it.each(['hide', 'switch', 'leave'])('invalidates an outstanding confirmation on %s', async change => {
  proxy = { running: false }
  scheduler.channels[0].health.status = 'healthy'
  const destroy = vi.fn()
  dialog.warning.mockReturnValueOnce({ destroy })
  await open('codex')
  await click('启用本地代理')
  const confirmation = dialog.warning.mock.calls[0][0]
  if (change === 'hide') {
    showPlatforms('claude')
    await flushPromises()
    showPlatforms('codex')
  } else if (change === 'switch') {
    await router.push('/connections?platform=claude')
    await router.push('/connections?platform=codex')
  } else {
    wrapper.unmount()
    wrapper = null
  }
  await flushPromises()
  expect(destroy).toHaveBeenCalledOnce()
  expect(store.getProxyState('codex').value.loading).toBe(false)
  get.mockClear()
  confirmation.onPositiveClick()
  await flushPromises()
  expect(store.startProxy).not.toHaveBeenCalled()
  expect(store.stopProxy).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
})

it('discards a late stop preflight on switching away and back without unlocking a newer request', async () => {
  await open('codex')
  const first = Promise.withResolvers()
  get.mockReturnValueOnce(first.promise)
  await click('停止本地代理')
  await router.push('/connections?platform=claude')
  await router.push('/connections?platform=codex')
  await flushPromises()
  const second = Promise.withResolvers()
  get.mockReturnValueOnce(second.promise)
  await click('停止本地代理')
  get.mockClear()
  first.resolve({ data: { proxy } })
  await flushPromises()
  expect(store.stopProxy).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
  expect(store.getProxyState('codex').value.loading).toBe(true)
  second.resolve({ data: { proxy } })
  await flushPromises()
  expect(store.stopProxy).toHaveBeenCalledOnce()
  expect(store.stopProxy).toHaveBeenCalledWith('codex', { refreshChannelsDrawer: true })
  expect(store.getProxyState('codex').value.loading).toBe(false)
})

it.each(['hide', 'leave'])('ignores a channel preflight timeout after %s', async change => {
  proxy = { running: false }
  scheduler.channels[0].health.status = 'healthy'
  await open('codex')
  const pending = Promise.withResolvers()
  get.mockResolvedValueOnce({ data: { proxy } }).mockReturnValueOnce(pending.promise)
  await click('启用本地代理')
  expect(get).toHaveBeenLastCalledWith('/codex/channels')
  if (change === 'hide') showPlatforms('claude')
  else {
    wrapper.unmount()
    wrapper = null
  }
  await flushPromises()
  get.mockClear()
  pending.reject(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
  await flushPromises()
  expect(dialog.warning).not.toHaveBeenCalled()
  expect(message.error).not.toHaveBeenCalled()
  expect(store.startProxy).not.toHaveBeenCalled()
  expect(store.getProxyState('codex').value.loading).toBe(false)
  expect(get).not.toHaveBeenCalled()
})

it('does not open a late preview when the target loses proxy capability during channel preflight', async () => {
  proxy = { running: false }
  scheduler.channels[0].health.status = 'healthy'
  await open('codex')
  const pending = Promise.withResolvers()
  get.mockResolvedValueOnce({ data: { proxy } }).mockReturnValueOnce(pending.promise)
  await click('启用本地代理')
  expect(get).toHaveBeenLastCalledWith('/codex/channels')
  usePlatformStore(pinia).get('codex').capabilities.proxy = false
  await flushPromises()
  get.mockClear()
  pending.resolve({ data: { channels } })
  await flushPromises()
  expect(wrapper.text()).toContain('管理渠道')
  expect(wrapper.text()).not.toContain('启用本地代理')
  expect(dialog.warning).not.toHaveBeenCalled()
  expect(store.startProxy).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
})

it('keeps a submitted stop locked until it settles without requesting hidden details', async () => {
  const submitted = Promise.withResolvers()
  store.stopProxy.mockReturnValueOnce(submitted.promise)
  await open('codex')
  await click('停止本地代理')
  expect(store.stopProxy).toHaveBeenCalledOnce()
  get.mockClear()
  showPlatforms('claude')
  await flushPromises()
  expect(store.getProxyState('codex').value.loading).toBe(true)
  submitted.resolve({ success: true })
  await flushPromises()
  expect(store.getProxyState('codex').value.loading).toBe(false)
  expect(get).not.toHaveBeenCalled()
  expect(store.stopProxy).toHaveBeenCalledOnce()
  expect(store.startProxy).not.toHaveBeenCalled()
})

it('keeps runtime, config uncertainty, scheduler eligibility and actual request evidence separate', async () => {
  store.logsBySource.codex = [
    { type: 'action', channel: 'Admin', message: 'secret' },
    { type: 'log', channel: 'West', time: '12:01:02', status: 'success' }
  ]
  await open('codex')
  const text = wrapper.text()
  for (const fact of ['代理在线', '23456', '指向未核实', '暂无可用渠道', '排队 5', '冻结', '2 / 4', 'West', '12:01:02', 'https://north.example']) {
    expect(text).toContain(fact)
  }
  expect(text).not.toMatch(/Admin|secret|hidden|Not a hit/)
  expect(wrapper.get('table').text()).toContain('South')
  await wrapper.findAll('button').find(b => b.text().includes('管理渠道')).trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Editor: codex')
  expect(store.startProxy).not.toHaveBeenCalled()
})

it('supports OMP and navigating to a resource-only platform without applying a change', async () => {
  proxy = { running: false, defaultPort: 20092 }
  scheduler = null
  await open('omp')
  expect(wrapper.text()).toContain('单渠道直连')
  expect(wrapper.text()).toContain('动态切换')
  expect(wrapper.text()).toContain('排队 未采集')
  expect(wrapper.text()).not.toContain('代理在线')
  get.mockClear()
  await router.push({ name: 'connections', query: { platform: 'resource' } })
  await flushPromises()
  expect(wrapper.text()).toContain('未接入')
  expect(wrapper.text()).not.toMatch(/管理渠道|启用本地代理|动态切换/)
  expect(get).not.toHaveBeenCalled()
  expect(store.startProxy).not.toHaveBeenCalled()
})

it('treats a failed status fetch as unknown, without discarding available channels', async () => {
  proxy = null
  await open('claude')
  expect(wrapper.text()).toContain('状态未知')
  expect(wrapper.text()).toContain('North')
  expect(wrapper.text()).not.toContain('已停止')
  proxy = { running: false, externallyManaged: true }
  await wrapper.findAll('button').find(b => b.text().includes('刷新')).trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('外部托管')
  expect(wrapper.text()).not.toContain('启用本地代理')
})

it('opens a preview on the page, never enabling on selection or cancel', async () => {
  proxy = { running: false, defaultPort: 20088 }
  scheduler.channels[0].health.status = 'healthy'
  await open('claude')
  expect(dialog.warning).not.toHaveBeenCalled()
  dialog.warning.mockImplementationOnce(options => options.onNegativeClick())
  await wrapper.findAll('button').find(b => b.text().includes('启用本地代理')).trigger('click')
  await flushPromises()
  expect(dialog.warning).toHaveBeenCalledOnce()
  expect(store.startProxy).not.toHaveBeenCalled()
})

it('removes stale scheduler evidence when refresh cannot confirm it', async () => {
  await open('claude')
  expect(wrapper.text()).toContain('排队 5')
  scheduler = null
  await wrapper.findAll('button').find(b => b.text().includes('刷新')).trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('排队 未采集')
  expect(wrapper.text()).not.toContain('冻结')
})

it('does not show controls or query an explicitly disabled platform', async () => {
  usePlatformStore(pinia).get('codex').enabled = false
  await open('codex')
  expect(wrapper.text()).toContain('平台已禁用')
  expect(wrapper.text()).not.toMatch(/管理渠道|启用本地代理|停止本地代理/)
  expect(get).not.toHaveBeenCalled()
})
