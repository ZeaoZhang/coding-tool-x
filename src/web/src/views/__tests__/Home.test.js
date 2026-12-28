import { createPinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { client } from '../../api/client'
import { useGlobalStore } from '../../stores/global'
import { usePlatformStore } from '../../stores/platforms'
import { useUIConfig } from '../../composables/useUIConfig'
import Home from '../Home.vue'

let pinia, wrapper, store, config, snapshot
const keys = ['codex', 'claude', 'opencode', 'gemini', 'omp']

beforeEach(async () => {
  pinia = createPinia()
  const platforms = usePlatformStore(pinia)
  platforms.loaded = true
  platforms.platforms = [
    ...keys.map(key => ({ key, label: key, capabilities: { proxy: true, statistics: true } })),
    { key: 'dsh', label: 'DSH', capabilities: {}, resourceTypes: { skills: true } }
  ]
  config = { enabledCliPlatforms: [...keys, 'dsh'], panelVisibility: { showLogs: true } }
  snapshot = {
    todayStats: { codex: { requests: 17, tokens: 351, cost: 0.125 } },
    proxyStatus: { codex: { running: true, port: 20089 }, claude: { running: false, defaultPort: 20088 } }
  }
  vi.spyOn(client, 'get').mockImplementation(async url => {
    if (url === '/ui-config') return { data: { success: true, config } }
    if (url === '/dashboard/init') return { data: { success: true, data: snapshot } }
    throw new Error(`Unexpected request ${url}`)
  })
  await useUIConfig().loadUIConfig({ force: true })
  store = useGlobalStore(pinia)
})

afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
})

async function open() {
  wrapper = mount(Home, { global: { plugins: [pinia] } })
  await flushPromises()
}

it('understands driver-wrapped proxy status and never shows unavailable data as stopped', async () => {
  snapshot.proxyStatus = {
    codex: { status: 'ok', data: { running: true, port: 20843 } },
    claude: { status: 'failed', error: 'private message' }
  }
  await open()
  const rows = wrapper.findAll('table[aria-label="代理请求"] tbody tr')
  expect(rows[0].text()).toContain('运行中')
  expect(rows[0].text()).toContain('20843')
  expect(rows[1].text()).toContain('状态未知')
  expect(rows[1].text()).not.toMatch(/private message|已停止/)
})

it('lists proxy-capable platforms in display order without project, channel or session controls', async () => {
  await open()
  const table = wrapper.get('table[aria-label="代理请求"]')
  expect(table.findAll('tbody th').map(item => item.text())).toEqual(keys)
  const first = table.get('tbody tr').text()
  for (const value of ['运行中', '20089', '17', '351', '0.125']) expect(first).toContain(value)
  expect(table.text()).not.toContain('DSH')
  expect(wrapper.text()).not.toMatch(/快速访问|最新对话|查看项目|管理渠道|查看连接/)
  expect(wrapper.find('[role="switch"]').exists()).toBe(false)
})

it('merges live request logs by timestamp, respecting source, error status, missing usage and privacy', async () => {
  const now = Date.now()
  store.logsBySource.claude = [
    { id: '1', timestamp: now, channel: 'North', status: 'success', model: 'c1', tokens: { total: 153 } },
    { id: '2', timestamp: now, channel: 'Internal', type: 'action', message: 'secret' }
  ]
  store.logsBySource.codex = [
    { id: '1', timestamp: now + 1, channel: 'South', status: 'error', statusCode: 503, error: 'sensitive payload', usageMissing: true }
  ]
  store.logsBySource.dsh = [{ id: '1', timestamp: now, channel: 'Invalid' }]
  await open()
  const logs = wrapper.get('table[aria-label="实时日志"]')
  expect(logs.text()).not.toMatch(/Internal|Invalid|sensitive|secret/)
  expect(logs.findAll('tbody tr')[0].text()).toContain('South')
  expect(logs.text()).toContain('503')
  expect(logs.text()).toContain('153')
  await wrapper.get('input[aria-label="仅看异常"]').setValue(true)
  expect(logs.text()).not.toContain('North')
  expect(logs.text()).toContain('South')
  await wrapper.get('select[aria-label="日志平台"]').setValue('claude')
  expect(logs.text()).toContain('暂无异常日志')
  store.logsBySource.claude.unshift({ id: '3', timestamp: now + 2, channel: 'East', statusCode: 429 })
  await flushPromises()
  expect(logs.text()).toContain('East')
  expect(logs.text()).not.toContain('South')
})

it('does not treat a failed platform sample as zero usage and honors hidden logs', async () => {
  snapshot.meta = { parts: { todayStats: { items: { codex: { error: 'unavailable' } } } } }
  config.panelVisibility.showLogs = false
  await open()
  expect(wrapper.get('tbody tr').text()).not.toContain('351')
  expect(wrapper.text()).toContain('未采集')
  expect(wrapper.find('table[aria-label="实时日志"]').exists()).toBe(false)
})

it('explains the empty state even when the only visible platform is skill-only', async () => {
  useUIConfig().uiConfig.value.enabledCliPlatforms = ['dsh']
  await open()
  expect(wrapper.text()).toContain('支持代理')
  expect(wrapper.find('table').exists()).toBe(false)
})
