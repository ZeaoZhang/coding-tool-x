import { ref } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  checkEnvConflicts,
  getSecurityStatus,
  verifySecurityPassword,
  useEnabled,
  globalState,
  favorites
} = vi.hoisted(() => ({
  checkEnvConflicts: vi.fn(),
  getSecurityStatus: vi.fn(),
  verifySecurityPassword: vi.fn(),
  useEnabled: vi.fn(),
  globalState: {},
  favorites: { totalFavorites: { value: 0 } }
}))

vi.mock('../../composables/useUIConfig', () => ({
  useUIConfig: () => ({ uiConfig: { value: { startPage: 'workbench' } }, updateConfig: vi.fn() })
}))
vi.mock('../../api/env', () => ({ checkEnvConflicts }))
vi.mock('../../api/security', () => ({ getSecurityStatus, verifySecurityPassword }))
vi.mock('../ConfigTemplatesDrawer.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../utils/message', () => ({
  default: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))
vi.mock('../../composables/useTheme', () => ({
  useTheme: () => ({ isDark: { value: false }, toggleTheme: vi.fn() })
}))
vi.mock('../../composables/useGlobalState', () => ({ useGlobalState: () => globalState }))
vi.mock('../../composables/useFavorites', () => ({ useFavorites: () => favorites }))
vi.mock('../../composables/useEnabledCliPlatforms', () => ({ useEnabledCliPlatforms: useEnabled }))

import Layout from '../Layout.vue'

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      ...['sessions', 'workbench', 'connections', 'monitor', 'skills', 'restore', 'workspaces', 'mcp', 'prompts'].map(name => ({
        path: `/${name}`, name, component: { template: '<div />' }
      })),
      { path: '/cli/:platform', name: 'cli-projects', component: { template: '<div />' } },
      { path: '/cli/:platform/sessions/:projectName', name: 'cli-sessions', component: { template: '<div />' } },
      { path: '/unavailable/:platform', name: 'unavailable', component: { template: '<div />' } },
      { path: '/analytics', name: 'analytics', component: { template: '<div />' } }
    ]
  })
}

describe('Layout dynamic navigation', () => {
  beforeEach(() => {
    const catalog = ref([
      { key: 'alpha-cli', label: 'Alpha CLI', iconToken: 'terminal', capabilities: { proxy: true } },
      { key: 'beta-cli', label: 'Beta CLI', iconToken: 'terminal', capabilities: { proxy: true } }
    ])
    useEnabled.mockReturnValue({ catalog, enabledPlatforms: ref([...catalog.value]) })
    globalState.proxyStateByPlatform = ref({})
    checkEnvConflicts.mockResolvedValue({ success: true, conflicts: [] })
    getSecurityStatus.mockResolvedValue({ success: true, hasPassword: false })
    verifySecurityPassword.mockResolvedValue({ success: true })
  })

  it('keeps hidden services in the total and offers platform settings until they are shown again', async () => {
    const router = createTestRouter()
    await router.push('/workbench')
    const wrapper = shallowMount(Layout, { global: {
      plugins: [router],
      stubs: { SettingsDrawer: { props: ['visible'], template: '<aside v-if="visible">平台显示设置</aside>' } }
    } })
    try {
      const { enabledPlatforms, catalog } = useEnabled()
      globalState.proxyStateByPlatform.value = { 'beta-cli': { running: true } }
      await flushPromises()
      expect(wrapper.text()).not.toContain('重新显示')
      enabledPlatforms.value = [catalog.value[0]]
      await flushPromises()
      expect(wrapper.text()).toContain('1 个代理运行中')
      expect(wrapper.text()).toMatch(/Beta CLI.*隐藏/)
      expect(wrapper.find('button[aria-label="Beta CLI"]').exists()).toBe(false)
      await wrapper.findAll('button').find(button => button.text() === '打开设置').trigger('click')
      expect(wrapper.text()).toContain('平台显示设置')
      expect(router.currentRoute.value.name).toBe('workbench')
      enabledPlatforms.value = catalog.value
      await flushPromises()
      expect(wrapper.text()).not.toContain('重新显示')
      await wrapper.findAll('button').find(button => button.text().includes('1 个代理运行中')).trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.name).toBe('connections')
      expect(router.currentRoute.value.query.platform).toBe('beta-cli')
    } finally {
      wrapper.unmount()
    }
  })

  it('routes to a visible running proxy while retaining the hidden stop guidance on the connections page', async () => {
    const router = createTestRouter()
    await router.push('/workbench')
    const { enabledPlatforms, catalog } = useEnabled()
    enabledPlatforms.value = [catalog.value[1]]
    globalState.proxyStateByPlatform.value = { 'alpha-cli': { running: true }, 'beta-cli': { running: true } }
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    try {
      await wrapper.findAll('button').find(button => button.text().includes('2 个代理运行中')).trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.query.platform).toBe('beta-cli')
      expect(wrapper.text()).toContain('Alpha CLI')
      expect(wrapper.text()).toMatch(/重新显示.*停止/)
      globalState.proxyStateByPlatform.value['alpha-cli'].running = false
      await flushPromises()
      expect(wrapper.text()).not.toContain('重新显示')
    } finally {
      wrapper.unmount()
    }
  })

  it('opens search from the monitor using the keyboard', async () => {
    const router = createTestRouter()
    await router.push('/monitor')
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('sessions')
    wrapper.unmount()
  })

  it('keeps unavailable platforms out of the control panel and leaves editing shortcuts alone', async () => {
    const router = createTestRouter()
    await router.push('/unavailable/disabled')
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    expect(wrapper.findComponent({ name: 'RightPanel' }).exists()).toBe(false)
    const input = document.body.appendChild(document.createElement('input'))
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
      await flushPromises()
      expect(router.currentRoute.value.name).toBe('unavailable')
    } finally {
      wrapper.unmount()
      input.remove()
    }
  })

  it.each(['/sessions', '/cli/alpha-cli', '/cli/alpha-cli/sessions/demo'])('keeps channel tools off history route %s', async path => {
    const router = createTestRouter()
    await router.push(path)
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('#platform-tools').exists()).toBe(false)
    expect(wrapper.find('[aria-controls="platform-tools"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="渠道管理"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('connections')
    wrapper.unmount()
  })

  it('does not offer platform shortcuts while monitoring', async () => {
    const router = createTestRouter()
    await router.push('/monitor')
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    expect(wrapper.text()).not.toContain('平台快捷入口')
    expect(wrapper.find('button[aria-label="Alpha CLI"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([['技能库', 'skills'], ['MCP 服务器', 'mcp'], ['提示词', 'prompts']])('opens %s as a full page', async (label, name) => {
    const router = createTestRouter()
    await router.push('/skills')
    const wrapper = shallowMount(Layout, { global: { plugins: [router] } })
    const link = wrapper.get(`button[aria-label="${label}"]`)
    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe(name)
    expect(link.attributes('aria-current')).toBe('page')
    wrapper.unmount()
  })

  it('renders enabled platforms in order and omits hidden catalog entries', async () => {
    const router = createTestRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = shallowMount(Layout, {
      global: { plugins: [router] }
    })
    await flushPromises()

    const navTabs = wrapper.findAll('.nav-tab')
    expect(navTabs.map(tab => tab.text())).toEqual(['Alpha CLI', 'Beta CLI'])
    expect(wrapper.text()).not.toContain('Gemini')

    await wrapper.get('button[aria-label="历史会话"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('sessions')

    await navTabs[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('cli-projects')
    expect(router.currentRoute.value.params.platform).toBe('alpha-cli')
    wrapper.unmount()
  })
})
