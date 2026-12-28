import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import { NButton } from 'naive-ui'

const { api, message, importFromClaude } = vi.hoisted(() => ({
  importFromClaude: vi.fn(),
  api: {
    getPlugins: vi.fn(),
    getMarketPlugins: vi.fn(),
    getPluginCapabilities: vi.fn(),
    installPlugin: vi.fn(),
    uninstallPlugin: vi.fn(),
    togglePlugin: vi.fn(),
    getPluginRepos: vi.fn(),
    addPluginRepo: vi.fn(),
    removePluginRepo: vi.fn(),
    togglePluginRepo: vi.fn(),
    updatePluginRepoAuth: vi.fn(),
    syncPluginRepos: vi.fn()
  },
  message: { success: vi.fn(), error: vi.fn() }
}))

vi.mock('../../api/plugins', () => api)
vi.mock('../../api/config-registry', () => ({ importFromClaude }))
vi.mock('../../utils/message', () => ({ default: message }))
vi.mock('naive-ui', async (importOriginal) => ({
  ...await importOriginal(),
  NModal: {
    props: ['show', 'title'],
    emits: ['update:show'],
    template: `<section v-if="show" role="dialog" :aria-label="title">
      <button aria-label="关闭" @click="$emit('update:show', false)"></button>
      <slot name="header-extra" /><slot />
    </section>`
  },
  useMessage: () => message
}))
vi.mock('vue-router', () => ({ useRoute: () => route }))
vi.mock('../../stores/platforms', () => ({ usePlatformStore: () => store }))
vi.mock('../../composables/useUIConfig', () => ({ useUIConfig: () => ({ uiConfig }) }))

import PluginDetailDrawer from '../PluginDetailDrawer.vue'
import PluginRepoManager from '../PluginRepoManager.vue'
import PluginsPanel from '../PluginsPanel.vue'

enableAutoUnmount(afterEach)

const route = reactive({ query: {}, params: {} })
const uiConfig = ref({})
const store = reactive({
  all: [],
  get(key) { return this.all.find(item => item.key === key) }
})
const installed = { name: 'Formatter', pluginId: 'formatter', scope: 'project' }
const market = { name: 'Inspector', pluginId: 'inspector', description: 'Review output', installSource: 'inspector@tools' }

function mountPanel(props = { platform: 'claude', projectPath: '/work/project' }) {
  return mount(PluginsPanel, {
    props,
    global: { stubs: { PluginDetailDrawer: true } }
  })
}

function action(wrapper, label) {
  return wrapper.findAllComponents(NButton).find(button =>
    button.attributes('aria-label') === label || button.text() === label)
}

async function selectPlatform(wrapper, key) {
  await wrapper.get('select[aria-label="插件平台"]').setValue(key)
  await flushPromises()
}

function timeoutError() {
  return Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })
}

const repo = { id: 'shared', provider: 'github', owner: 'tools', name: 'test', hasToken: true, enabled: true }
const capabilities = { repositories: true, market: true, install: true, uninstall: true }

beforeEach(() => {
  vi.resetAllMocks()
  route.query = {}
  route.params = {}
  store.all = [
    { key: 'claude', label: 'Claude Code', capabilities: { plugins: true } },
    { key: 'codex', label: 'Codex', resourceTypes: { plugins: true } },
    { key: 'omp', label: 'OMP', capabilities: { plugins: true } },
    { key: 'dsh', label: 'DSH', capabilities: { skills: true } },
    { key: 'disabled', label: 'Disabled', capabilities: { plugins: true }, enabled: false }
  ]
  uiConfig.value = { enabledCliPlatforms: ['claude', 'codex'] }
  api.getPluginRepos.mockResolvedValue({ success: true, repos: [repo] })
  api.getPluginCapabilities.mockResolvedValue({
    success: true,
    capabilities
  })
  api.getPlugins.mockResolvedValue({ success: true, plugins: [installed] })
  api.getMarketPlugins.mockResolvedValue({ success: true, plugins: [market] })
  api.installPlugin.mockResolvedValue({ success: true })
  api.uninstallPlugin.mockResolvedValue({ success: true })
  api.togglePlugin.mockResolvedValue({ success: true })
})

it('filters by trimmed text and keeps details and scoped mutations independently operable', async () => {
  const wrapper = mountPanel()
  await flushPromises()

  const search = wrapper.get('input[aria-label="搜索插件"]')
  await search.setValue('  review  ')
  expect(wrapper.findAll('li').map(row => row.get('button[aria-haspopup="dialog"]').text())).toEqual(['Inspector'])
  const status = wrapper.get('select[aria-label="安装状态"]')
  await status.setValue('installed')
  expect(wrapper.text()).toContain('没有匹配的插件')
  await wrapper.findAll('button').find(button => button.text() === '清除筛选').trigger('click')

  const detailButton = wrapper.findAll('li button[aria-haspopup="dialog"]').find(button => button.text() === 'Inspector')
  await detailButton.trigger('click')
  expect(wrapper.getComponent(PluginDetailDrawer).props('plugin').pluginId).toBe('inspector')
  await wrapper.getComponent(PluginDetailDrawer).vm.$emit('update:visible', false)

  await wrapper.get('button[aria-label="安装 Inspector"]').trigger('click')
  await flushPromises()
  expect(api.installPlugin).toHaveBeenCalledWith('', null, 'claude', 'inspector', { cwd: '/work/project', scope: 'project' }, expect.objectContaining({ name: 'Inspector' }))
  expect(wrapper.getComponent(PluginDetailDrawer).props('visible')).toBe(false)
  expect(wrapper.find('button[aria-label="卸载 Inspector"]').exists()).toBe(true)

  await wrapper.get('button[aria-label="卸载 Formatter"]').trigger('click')
  await flushPromises()
  expect(api.uninstallPlugin).toHaveBeenCalledWith('formatter', 'claude', { cwd: '/work/project', scope: 'project' })
  expect(message.success).toHaveBeenLastCalledWith(expect.stringContaining('重启 Claude Code 后生效'))
})

it('shows installed plugins while the market loads and recovers from a market failure via refresh', async () => {
  let rejectMarket
  api.getMarketPlugins.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectMarket = reject }))
  const wrapper = mountPanel()
  await flushPromises()

  expect(wrapper.get('[role="status"]').text()).toContain('正在加载市场插件')
  expect(wrapper.get('li').text()).toContain('Formatter')

  rejectMarket(new Error('网络不可用'))
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('加载市场插件失败：网络不可用')
  expect(wrapper.get('li').text()).toContain('Formatter')

  await wrapper.findAll('button').find(button => button.text() === '刷新').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(wrapper.get('button[aria-label="安装 Inspector"]').exists()).toBe(true)
})

it('keeps an uninstall applied when the pending market result arrives', async () => {
  let resolveMarket
  api.getMarketPlugins.mockImplementationOnce(() => new Promise(resolve => { resolveMarket = resolve }))
  const wrapper = mountPanel()
  await flushPromises()

  await wrapper.get('button[aria-label="卸载 Formatter"]').trigger('click')
  await flushPromises()
  resolveMarket({
    success: true,
    plugins: [{ ...installed, installSource: 'formatter@tools' }]
  })
  await flushPromises()

  expect(wrapper.find('button[aria-label="卸载 Formatter"]').exists()).toBe(false)
  expect(wrapper.get('button[aria-label="安装 Formatter"]').element.disabled).toBe(false)
})

it('uses only visible plugin platforms in settings order and drops hidden selections and dialogs', async () => {
  route.query.platform = ['missing']
  uiConfig.value.enabledCliPlatforms = ['disabled', 'dsh', 'codex', 'omp', 'claude']
  const wrapper = mountPanel({})
  await flushPromises()
  const selector = 'select[aria-label="插件平台"]'
  expect(wrapper.findAll(`${selector} option`).map(el => el.element.value)).toEqual(['codex', 'omp', 'claude'])
  expect(wrapper.get(selector).element.value).toBe('codex')
  await selectPlatform(wrapper, 'claude')
  await wrapper.get('li button[aria-haspopup="dialog"]').trigger('click')
  await action(wrapper, '仓库').trigger('click')
  await flushPromises()
  expect(wrapper.getComponent(PluginDetailDrawer).props('visible')).toBe(true)
  expect(wrapper.get('[role="dialog"]').text()).toContain('tools/test')

  uiConfig.value.enabledCliPlatforms = ['dsh', 'omp', 'codex']
  await flushPromises()
  expect(wrapper.get(selector).element.value).toBe('omp')
  expect(wrapper.getComponent(PluginDetailDrawer).props('visible')).toBe(false)
  expect(wrapper.getComponent(PluginDetailDrawer).props('plugin')).toBeNull()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(api.getPluginRepos).toHaveBeenCalledTimes(1)
  uiConfig.value.enabledCliPlatforms = ['dsh']
  await flushPromises()
  expect(wrapper.find(selector).exists()).toBe(false)
  expect(wrapper.find('li').exists()).toBe(false)
  expect(wrapper.text()).toContain('暂无可用的插件平台')
  expect(wrapper.text()).not.toContain('Claude Code')
  expect(action(wrapper, '仓库')).toBeUndefined()
  expect(action(wrapper, '刷新')).toBeUndefined()
  expect(api.getPluginCapabilities.mock.calls.map(([key]) => key)).toEqual(['codex', 'claude', 'omp'])

  uiConfig.value.enabledCliPlatforms = ['codex']
  await flushPromises()
  expect(wrapper.get(selector).element.value).toBe('codex')
  expect(api.getPlugins).toHaveBeenLastCalledWith('codex', {})
})

it('honors a valid link and re-evaluates changed links even after manual selection', async () => {
  route.query.platform = [' CODEX ']
  const wrapper = mountPanel({})
  await flushPromises()
  expect(api.getPlugins).toHaveBeenLastCalledWith('codex', {})
  await selectPlatform(wrapper, 'claude')
  route.query = {}
  route.params.platform = 'codex'
  await selectPlatform(wrapper, 'codex')
  route.query.platform = 'omp'
  await flushPromises()
  expect(wrapper.get('select[aria-label="插件平台"]').element.value).toBe('claude')
  expect(api.getPlugins.mock.calls.map(([key]) => key)).toEqual(['codex', 'claude', 'codex', 'claude'])
})

it.each([
  [{ platform: 'claude' }, 'codex'],
  [{ platform: 'claude', projectPath: '/one' }, 'codex'],
  [{ projectPath: '/one' }, 'claude']
])('never redirects a fixed target %j while hidden, then recovers in place', async (props, link) => {
  uiConfig.value.enabledCliPlatforms = ['codex']
  route.query.platform = link
  const wrapper = mountPanel(props)
  await flushPromises()
  expect(api.getPluginCapabilities).not.toHaveBeenCalled()
  expect(wrapper.find('select').exists()).toBe(false)
  expect(wrapper.text()).toContain('Claude Code')
  expect(action(wrapper, '刷新')).toBeUndefined()
  uiConfig.value.enabledCliPlatforms = ['codex', 'claude']
  await flushPromises()
  expect(api.getPlugins).toHaveBeenCalledWith('claude', props.projectPath ? { cwd: '/one' } : {})
  uiConfig.value.enabledCliPlatforms = ['codex']
  await flushPromises()
  expect(wrapper.find('li').exists()).toBe(false)
  expect(api.getPlugins).toHaveBeenCalledTimes(1)
})

it('does not infer a project platform from the first visible item', async () => {
  const wrapper = mountPanel({ projectPath: '/one' })
  await flushPromises()
  expect(api.getPluginCapabilities).not.toHaveBeenCalled()
  expect(wrapper.find('li').exists()).toBe(false)
  expect(action(wrapper, '仓库')).toBeUndefined()
})

it('does not retain previous permissions during discovery or expose writes on a denied platform', async () => {
  const next = Promise.withResolvers()
  const wrapper = mountPanel({})
  await flushPromises()
  api.getPluginCapabilities.mockReturnValueOnce(next.promise)
  await selectPlatform(wrapper, 'codex')
  expect(action(wrapper, '仓库')).toBeUndefined()
  expect(wrapper.find('li').exists()).toBe(false)
  next.resolve({ success: true, capabilities: { ...capabilities, supportsPlugins: false, disabledReason: '平台不可用' } })
  await flushPromises()
  expect(wrapper.text()).toContain('平台不可用')
  expect(action(wrapper, '仓库')).toBeUndefined()
  expect(action(wrapper, '配置仓库源')).toBeUndefined()
  expect(api.getPlugins).toHaveBeenCalledTimes(1)
})

const mutations = [
  ['installPlugin', '安装 Inspector', '卸载 Inspector'],
  ['uninstallPlugin', '卸载 Formatter', '安装 Formatter'],
  ['togglePlugin', '停用', '启用']
]

for (const [method, label, after] of mutations) {
  for (const back of [false, true]) {
    it.each(['success', 'rejection', 'timeout'])(`${method} ignores old %s on A→B${back ? '→A' : ''} without unlocking the next write`, async outcome => {
      const old = Promise.withResolvers()
      const current = Promise.withResolvers()
      api[method].mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
      const formatter = { ...installed, toggleable: method === 'togglePlugin', enabled: true }
      api.getPlugins.mockResolvedValue({ success: true, plugins: [formatter] })
      const wrapper = mountPanel({})
      await flushPromises()
      const first = action(wrapper, label)
      await Promise.all([first.trigger('click'), first.trigger('click')])
      expect(api[method]).toHaveBeenCalledTimes(1)
      await selectPlatform(wrapper, 'codex')
      if (back) await selectPlatform(wrapper, 'claude')
      expect(action(wrapper, label).props('loading')).toBe(false)
      await action(wrapper, label).trigger('click')
      expect(api[method]).toHaveBeenCalledTimes(2)
      const platform = back ? 'claude' : 'codex'
      if (method === 'togglePlugin') {
        expect(api.togglePlugin).toHaveBeenLastCalledWith('formatter', false, platform, { scope: 'project' })
      } else if (method === 'installPlugin') {
        expect(api.installPlugin).toHaveBeenLastCalledWith('', null, platform, 'inspector', { scope: 'user' }, expect.anything())
      } else {
        expect(api.uninstallPlugin).toHaveBeenLastCalledWith('formatter', platform, { scope: 'project' })
      }

      if (outcome === 'success') old.resolve({ success: true })
      else old.reject(outcome === 'timeout' ? timeoutError() : new Error('offline'))
      await flushPromises()
      expect(action(wrapper, label).props('loading')).toBe(true)
      expect(action(wrapper, after)).toBeUndefined()
      expect(message.success).not.toHaveBeenCalled()
      expect(message.error).not.toHaveBeenCalled()
      expect(api.getPluginCapabilities).toHaveBeenCalledTimes(back ? 3 : 2)
      api.getPlugins.mockResolvedValue({ success: true, plugins: [{ ...formatter, enabled: false }] })
      current.resolve({ success: true })
      await flushPromises()
      expect(action(wrapper, after).props('loading')).toBe(false)
      if (method !== 'togglePlugin') {
        expect(message.success).toHaveBeenCalledWith(expect.stringContaining(back ? 'Claude Code' : 'Codex'))
      }
    })
  }

  it(`${method} releases only the failed action for retry`, async () => {
    api[method].mockRejectedValueOnce(timeoutError()).mockResolvedValueOnce({ success: false, message: '写入被拒绝' })
    api.getPlugins.mockResolvedValue({ success: true, plugins: [{ ...installed, toggleable: method === 'togglePlugin', enabled: true }] })
    const wrapper = mountPanel()
    await flushPromises()
    for (const error of ['timeout', '写入被拒绝']) {
      await action(wrapper, label).trigger('click')
      await flushPromises()
      expect(message.error).toHaveBeenLastCalledWith(expect.stringContaining(error))
      expect(action(wrapper, label).props('loading')).toBe(false)
    }
    await action(wrapper, label).trigger('click')
    await flushPromises()
    expect(api[method]).toHaveBeenCalledTimes(3)
  })
}

it('isolates project reads, writes and drawer lifetimes even when the plugin id is reused', async () => {
  const oldMarket = Promise.withResolvers()
  const oldWrite = Promise.withResolvers()
  const lateList = Promise.withResolvers()
  const wrapper = mountPanel({ inDrawer: true, platform: 'claude', projectPath: '/one' })
  expect(api.getPluginCapabilities).not.toHaveBeenCalled()
  api.getMarketPlugins.mockReturnValueOnce(oldMarket.promise)
  api.uninstallPlugin.mockReturnValueOnce(oldWrite.promise)
  await wrapper.setProps({ drawerVisible: true })
  await flushPromises()
  await action(wrapper, '卸载 Formatter').trigger('click')
  expect(api.uninstallPlugin).toHaveBeenCalledWith('formatter', 'claude', { cwd: '/one', scope: 'project' })
  await wrapper.setProps({ projectPath: '/two' })
  await flushPromises()
  expect(api.getMarketPlugins).toHaveBeenLastCalledWith('claude', false, { cwd: '/two' })
  expect(action(wrapper, '卸载 Formatter').props('loading')).toBe(false)
  oldMarket.reject(timeoutError())
  oldWrite.resolve({ success: true })
  await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(action(wrapper, '卸载 Formatter')).toBeDefined()
  expect(message.success).not.toHaveBeenCalled()

  const pending = Promise.withResolvers()
  api.installPlugin.mockReturnValueOnce(pending.promise)
  await action(wrapper, '安装 Inspector').trigger('click')
  api.getPlugins.mockReturnValueOnce(lateList.promise)
  await action(wrapper, '刷新').trigger('click')
  await flushPromises()
  await wrapper.setProps({ drawerVisible: false })
  await wrapper.setProps({ projectPath: '/three' })
  await wrapper.setProps({ projectPath: '/two' })
  expect(api.getPlugins).toHaveBeenCalledTimes(3)
  await wrapper.setProps({ drawerVisible: true })
  await flushPromises()
  lateList.resolve({ success: true, plugins: [{ name: 'stale' }] })
  pending.reject(timeoutError())
  await flushPromises()
  expect(wrapper.text()).not.toContain('stale')
  expect(action(wrapper, '安装 Inspector').props('loading')).toBe(false)
  expect(message.error).not.toHaveBeenCalled()
  expect(api.getPlugins).toHaveBeenCalledTimes(4)
})

it.each(['success', 'timeout'])('isolates import %s across a round trip and retries current failures', async outcome => {
  const old = Promise.withResolvers()
  const current = Promise.withResolvers()
  api.getPluginCapabilities.mockImplementation(async platform => ({
    success: true, capabilities: { ...capabilities, import: platform === 'claude', syncRepos: true }
  }))
  api.syncPluginRepos.mockResolvedValue({ success: true })
  importFromClaude.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    .mockResolvedValueOnce({ success: true, imported: 2 })
  const wrapper = mountPanel({})
  await flushPromises()
  const first = action(wrapper, '导入')
  await Promise.all([first.trigger('click'), first.trigger('click')])
  expect(importFromClaude).toHaveBeenCalledTimes(1)
  await selectPlatform(wrapper, 'codex')
  expect(action(wrapper, '导入')).toBeUndefined()
  await selectPlatform(wrapper, 'claude')
  await action(wrapper, '导入').trigger('click')
  if (outcome === 'success') old.resolve({ success: true, imported: 8 })
  else old.reject(timeoutError())
  await flushPromises()
  expect(action(wrapper, '导入').props('loading')).toBe(true)
  expect(api.syncPluginRepos).not.toHaveBeenCalled()
  expect(message.success).not.toHaveBeenCalled()
  expect(message.error).not.toHaveBeenCalled()
  current.reject(timeoutError())
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith(expect.stringContaining('timeout'))
  await action(wrapper, '导入').trigger('click')
  await flushPromises()
  expect(message.success).toHaveBeenCalledWith('成功导入 2 个插件')
  expect(api.syncPluginRepos).toHaveBeenCalledTimes(1)
  expect(api.getMarketPlugins).toHaveBeenLastCalledWith('claude', true, {})
})

it('does not reload or notify after the panel is unmounted', async () => {
  const write = Promise.withResolvers()
  api.getPlugins.mockResolvedValue({ success: true, plugins: [{ ...installed, toggleable: true, enabled: false }] })
  api.togglePlugin.mockReturnValueOnce(write.promise)
  const wrapper = mountPanel()
  await flushPromises()
  await action(wrapper, '启用').trigger('click')
  wrapper.unmount()
  write.resolve({ success: true })
  await flushPromises()
  expect(api.getPluginCapabilities).toHaveBeenCalledTimes(1)
  expect(message.error).not.toHaveBeenCalled()
})

async function openRepos(wrapper) {
  await action(wrapper, '仓库').trigger('click')
  await flushPromises()
}

const repoInput = 'input[placeholder*="GitHub/GitLab"]'
const tokenInput = 'input[placeholder="输入此仓库专属 Token"]'

it('discards stale repository lists, validation errors and auth drafts on project change or drawer close', async () => {
  const old = Promise.withResolvers()
  const wrapper = mountPanel({ platform: 'claude', projectPath: '/one', inDrawer: true, drawerVisible: true })
  await flushPromises()
  api.getPluginRepos.mockReturnValueOnce(old.promise)
  await openRepos(wrapper)
  await wrapper.setProps({ projectPath: '/two' })
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  await openRepos(wrapper)
  expect(api.getPluginRepos).toHaveBeenLastCalledWith('claude', { cwd: '/two' })
  old.resolve({ success: true, repos: [{ ...repo, name: 'old' }] })
  await flushPromises()
  expect(wrapper.text()).toContain('tools/test')
  expect(wrapper.text()).not.toContain('tools/old')
  await wrapper.get(repoInput).setValue('team/old')
  await action(wrapper, '认证').trigger('click')
  await wrapper.get(tokenInput).setValue('old-draft')
  await wrapper.setProps({ drawerVisible: false })
  await wrapper.setProps({ drawerVisible: true })
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  await openRepos(wrapper)
  expect(wrapper.get(repoInput).element.value).toBe('')
  expect(wrapper.find(tokenInput).exists()).toBe(false)
  await action(wrapper, '认证').trigger('click')
  expect(wrapper.get(tokenInput).element.value).toBe('')
})

it.each(['保存 Token', '清除 Token'])('isolates %s from cancelled authentication and platform changes', async label => {
  const old = Promise.withResolvers()
  const current = Promise.withResolvers()
  api.updatePluginRepoAuth.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const wrapper = mountPanel({})
  await flushPromises()
  await openRepos(wrapper)
  await action(wrapper, '认证').trigger('click')
  await wrapper.get(tokenInput).setValue(' first ')
  await action(wrapper, label).trigger('click')
  expect(api.updatePluginRepoAuth).toHaveBeenCalledWith(expect.objectContaining({ id: 'shared' }),
    label === '保存 Token' ? { token: 'first' } : { clearToken: true }, 'claude')
  await wrapper.get(tokenInput).trigger('keyup', { key: 'Enter' })
  expect(api.updatePluginRepoAuth).toHaveBeenCalledTimes(1)
  await action(wrapper, '取消').trigger('click')
  await action(wrapper, '认证').trigger('click')
  await wrapper.get(tokenInput).setValue('second')
  await action(wrapper, label).trigger('click')
  expect(api.updatePluginRepoAuth).toHaveBeenCalledTimes(2)
  old.resolve({ success: true, repos: [] })
  await flushPromises()
  expect(action(wrapper, label).props('loading')).toBe(true)
  expect(wrapper.get(tokenInput).element.value).toBe('second')
  expect(wrapper.text()).toContain('tools/test')
  expect(api.getPlugins).toHaveBeenCalledTimes(1)
  expect(message.success).not.toHaveBeenCalled()
  await selectPlatform(wrapper, 'codex')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  await openRepos(wrapper)
  current.reject(timeoutError())
  await flushPromises()
  expect(message.error).not.toHaveBeenCalled()
  expect(api.getPlugins).toHaveBeenCalledTimes(2)
  expect(wrapper.find(tokenInput).exists()).toBe(false)
})

it('preserves current auth input on failure and refreshes once after a successful retry', async () => {
  api.updatePluginRepoAuth.mockRejectedValueOnce(timeoutError())
    .mockResolvedValueOnce({ success: true, repos: [{ ...repo, tokenPreview: '***123' }] })
  const wrapper = mountPanel()
  await flushPromises()
  await openRepos(wrapper)
  await action(wrapper, '认证').trigger('click')
  await wrapper.get(tokenInput).setValue('draft')
  await action(wrapper, '保存 Token').trigger('click')
  await flushPromises()
  expect(message.error).toHaveBeenCalledWith(expect.stringContaining('timeout'))
  expect(wrapper.get(tokenInput).element.value).toBe('draft')
  await action(wrapper, '保存 Token').trigger('click')
  await flushPromises()
  expect(wrapper.find(tokenInput).exists()).toBe(false)
  expect(wrapper.text()).toContain('***123')
  expect(api.getPlugins).toHaveBeenCalledTimes(2)
})

it.each([
  ['同步', 'syncPluginRepos'],
  ['添加', 'addPluginRepo'],
  ['推荐', 'addPluginRepo'],
  ['删除', 'removePluginRepo'],
  ['切换', 'togglePluginRepo']
])('ignores stale repository %s results after closing and reopening', async (label, method) => {
  const old = Promise.withResolvers()
  const current = Promise.withResolvers()
  api[method].mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const wrapper = mountPanel()
  await flushPromises()
  async function submit() {
    await openRepos(wrapper)
    if (label === '添加') await wrapper.get(repoInput).setValue('team/new')
    const control = label === '切换' ? wrapper.get('[role="switch"]')
      : label === '推荐' ? wrapper.get('.recommended-item') : action(wrapper, label)
    await Promise.all([control.trigger('click'), control.trigger('click')])
  }
  await submit()
  expect(api[method]).toHaveBeenCalledTimes(1)
  if (method === 'addPluginRepo') {
    expect(api.addPluginRepo).toHaveBeenCalledWith(expect.anything(), 'claude', { cwd: '/work/project' })
  }
  await wrapper.get('button[aria-label="关闭"]').trigger('click')
  await submit()
  expect(api[method]).toHaveBeenCalledTimes(2)
  old.resolve({ success: true, repos: [{ ...repo, name: 'stale' }] })
  await flushPromises()
  expect(wrapper.text()).not.toContain('tools/stale')
  expect(message.success).not.toHaveBeenCalled()
  expect(api.getPlugins).toHaveBeenCalledTimes(1)
  if (label === '添加') {
    expect(wrapper.get(repoInput).element.value).toBe('team/new')
    expect(action(wrapper, '添加').props('loading')).toBe(true)
  }
  current.resolve({ success: true, repos: [{ ...repo, name: 'current' }] })
  await flushPromises()
  expect(wrapper.text()).toContain('tools/current')
  expect(api.getPlugins).toHaveBeenCalledTimes(2)
})

it('keeps the latest repository list after a sync and drops late failures when the dialog closes', async () => {
  const list = Promise.withResolvers()
  const stale = Promise.withResolvers()
  api.getPluginRepos.mockReturnValueOnce(list.promise)
  api.syncPluginRepos.mockResolvedValueOnce({ success: true, repos: [{ ...repo, name: 'latest' }] })
    .mockReturnValueOnce(stale.promise)
  const wrapper = mount(PluginRepoManager, {
    props: { visible: true, platform: 'claude' }
  })
  await action(wrapper, '同步').trigger('click')
  await flushPromises()
  list.resolve({ success: true, repos: [] })
  await flushPromises()
  expect(wrapper.text()).toContain('tools/latest')
  await action(wrapper, '同步').trigger('click')
  await wrapper.setProps({ visible: false })
  await wrapper.setProps({ visible: true, projectPath: '/new' })
  await flushPromises()
  stale.reject(timeoutError())
  await flushPromises()
  expect(api.getPluginRepos).toHaveBeenLastCalledWith('claude', { cwd: '/new' })
  expect(wrapper.text()).toContain('tools/test')
  expect(message.error).not.toHaveBeenCalled()
  expect(wrapper.emitted('updated')).toHaveLength(1)
})
