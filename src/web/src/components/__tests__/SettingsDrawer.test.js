import { reactive, ref } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MINIMAL_PLATFORM_FALLBACK } from '../../config/platforms'
import message from '../../utils/message'

const {
  getUIConfig,
  saveUIConfig,
  updateNestedUIConfig,
  getSecurityStatus,
  setSecurityPassword,
  getAutoStartStatus,
  enableAutoStart,
  disableAutoStart,
  client
} = vi.hoisted(() => ({
  getUIConfig: vi.fn(),
  saveUIConfig: vi.fn(),
  updateNestedUIConfig: vi.fn(),
  getSecurityStatus: vi.fn(),
  setSecurityPassword: vi.fn(),
  getAutoStartStatus: vi.fn(),
  enableAutoStart: vi.fn(),
  disableAutoStart: vi.fn(),
  client: { get: vi.fn(), post: vi.fn(), delete: vi.fn() }
}))

const platformStore = reactive({ all: [] })
const uiConfig = ref({})

vi.mock('../../api/ui-config', () => ({ getUIConfig, saveUIConfig, updateNestedUIConfig }))
vi.mock('../../api/security', () => ({ getSecurityStatus, setSecurityPassword }))
vi.mock('../../api/pm2', () => ({ getAutoStartStatus, enableAutoStart, disableAutoStart }))
vi.mock('../../api/client', () => ({ client }))
vi.mock('../../stores/platforms', () => ({ usePlatformStore: () => platformStore }))
vi.mock('../../composables/useUIConfig', () => ({ useUIConfig: () => ({ uiConfig }) }))
vi.mock('../../composables/useTheme', () => ({
  useTheme: () => ({ isDark: { value: false }, toggleTheme: vi.fn() })
}))
vi.mock('../../composables/useResponsiveDrawer', () => ({
  useResponsiveDrawer: () => ({ drawerWidth: 720, isMobile: false })
}))
vi.mock('../../utils/message', () => ({
  default: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))

import SettingsDrawer from '../SettingsDrawer.vue'

describe('SettingsDrawer platform catalog', () => {
  let persisted

  beforeEach(() => {
    vi.clearAllMocks()
    platformStore.all = [{ key: 'demo-cli', label: 'Demo CLI', title: 'Demo CLI', capabilities: {} }]
    persisted = ['demo-cli']
    uiConfig.value = { enabledCliPlatforms: [...persisted] }
    getUIConfig.mockImplementation(async () => ({
      success: true,
      config: { enabledCliPlatforms: [...persisted] }
    }))
    saveUIConfig.mockImplementation(async ({ enabledCliPlatforms }) => {
      persisted = [...enabledCliPlatforms]
      return { success: true, config: { enabledCliPlatforms: [...persisted] } }
    })
    updateNestedUIConfig.mockResolvedValue({ success: true })
    getSecurityStatus.mockResolvedValue({ success: true, hasPassword: false })
    setSecurityPassword.mockResolvedValue({ success: true })
    getAutoStartStatus.mockResolvedValue({ success: true, data: { enabled: false } })
    enableAutoStart.mockResolvedValue({ success: true })
    disableAutoStart.mockResolvedValue({ success: true })
    client.get.mockResolvedValue({ data: { models: {}, overrides: {}, builtinModelIds: [] } })
  })

  describe('平台显示', () => {
    let wrapper

    beforeEach(() => {
      platformStore.all = MINIMAL_PLATFORM_FALLBACK.map(({ key, label }) => ({ key, label }))
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    })

    afterEach(() => {
      wrapper?.unmount()
      vi.unstubAllGlobals()
    })

    async function openSettings(keys) {
      persisted = [...keys]
      uiConfig.value = { theme: 'dark', enabledCliPlatforms: [...keys] }
      wrapper = shallowMount(SettingsDrawer, {
        props: { visible: true },
        global: { stubs: {
          drawer: { props: ['show'], template: '<div v-if="show"><slot /></div>' },
          'drawer-content': { template: '<div><slot /></div>' },
          checkbox: {
            props: ['checked', 'disabled'],
            template: `<label><input type="checkbox" :checked="checked" :disabled="disabled"
              @change="$emit('update:checked', $event.target.checked)"><slot /></label>`
          },
          button: {
            props: ['disabled', 'loading'],
            template: '<button :disabled="disabled || loading"><slot /></button>'
          }
        } }
      })
      await flushPromises()
    }

    async function reopen() {
      await wrapper.setProps({ visible: false })
      await wrapper.setProps({ visible: true })
      await flushPromises()
    }

    const rows = () => wrapper.findAll('.platform-catalog-item')
    const labels = () => rows().map(row => row.get('label').text())
    const rowFor = label => rows().find(row => row.get('label').text() === label)
    const checked = () => rows().filter(row => row.get('input').element.checked).map(row => row.get('label').text())
    const move = name => wrapper.get(`.platform-order-actions button[aria-label="${name}"]`)
    const action = name => wrapper.findAll('.home-cli-actions button').find(button => button.text() === name)
    const save = () => action('保存平台显示')

    it('shows all six platforms in draft order and moves the boundary controls with their rows', async () => {
      const initial = ['dsh', 'omp', 'codex', 'gemini', 'opencode', 'claude']
      await openSettings(initial)
      expect(labels()).toEqual(['DSH', 'OMP', 'Codex', 'Gemini', 'OpenCode', 'Claude Code'])
      expect(checked()).toEqual(labels())
      expect(save().element.disabled).toBe(true)
      expect(move('上移 DSH').element.disabled).toBe(true)
      expect(move('下移 DSH').element.disabled).toBe(false)
      expect(move('上移 Claude Code').element.disabled).toBe(false)
      expect(move('下移 Claude Code').element.disabled).toBe(true)

      await move('下移 DSH').trigger('click')
      expect(labels()).toEqual(['OMP', 'DSH', 'Codex', 'Gemini', 'OpenCode', 'Claude Code'])
      expect(move('上移 OMP').element.disabled).toBe(true)
      expect(move('上移 DSH').element.disabled).toBe(false)
      await move('上移 Claude Code').trigger('click')
      expect(labels()).toEqual(['OMP', 'DSH', 'Codex', 'Gemini', 'Claude Code', 'OpenCode'])
      expect(move('下移 OpenCode').element.disabled).toBe(true)
      expect(move('下移 Claude Code').element.disabled).toBe(false)
      expect(save().element.disabled).toBe(false)
      expect(saveUIConfig).not.toHaveBeenCalled()
      expect(uiConfig.value.enabledCliPlatforms).toEqual(initial)
      expect(platformStore.all.map(item => item.key)).toEqual(['claude', 'codex', 'gemini', 'opencode', 'omp', 'dsh'])

      await save().trigger('click')
      await flushPromises()
      const order = ['omp', 'dsh', 'codex', 'gemini', 'claude', 'opencode']
      expect(saveUIConfig).toHaveBeenCalledWith({ enabledCliPlatforms: order })
      expect(uiConfig.value).toEqual({ theme: 'dark', enabledCliPlatforms: order })
      expect(save().element.disabled).toBe(true)
      await move('上移 DSH').trigger('click')
      await reopen()
      expect(labels()).toEqual(['OMP', 'DSH', 'Codex', 'Gemini', 'Claude Code', 'OpenCode'])
      expect(save().element.disabled).toBe(true)
    })

    it('keeps unchecked platforms in catalog order and appends DSH when re-enabled', async () => {
      await openSettings(['dsh', 'codex', 'omp'])
      await rowFor('DSH').get('input').setValue(false)
      expect(checked()).toEqual(['Codex', 'OMP'])
      expect(labels()).toEqual(['Codex', 'OMP', 'Claude Code', 'Gemini', 'OpenCode', 'DSH'])
      expect(rowFor('DSH').find('button').exists()).toBe(false)
      expect(move('下移 OMP').element.disabled).toBe(true)
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['dsh', 'codex', 'omp'])
      await save().trigger('click')
      await flushPromises()
      expect(saveUIConfig).toHaveBeenCalledWith({ enabledCliPlatforms: ['codex', 'omp'] })
      await reopen()
      expect(rowFor('DSH').get('input').element.checked).toBe(false)
      await rowFor('DSH').get('input').setValue(true)
      expect(labels()).toEqual(['Codex', 'OMP', 'DSH', 'Claude Code', 'Gemini', 'OpenCode'])
      expect(checked()).toEqual(['Codex', 'OMP', 'DSH'])
      expect(move('下移 DSH').element.disabled).toBe(true)
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['codex', 'omp'])
      await save().trigger('click')
      await flushPromises()
      expect(saveUIConfig).toHaveBeenLastCalledWith({ enabledCliPlatforms: ['codex', 'omp', 'dsh'] })
      await reopen()
      expect(checked()).toEqual(['Codex', 'OMP', 'DSH'])
    })

    it('allows an empty selection and restores defaults only on explicit save', async () => {
      await openSettings(['dsh'])
      expect(move('上移 DSH').element.disabled).toBe(true)
      expect(move('下移 DSH').element.disabled).toBe(true)
      await rowFor('DSH').get('input').setValue(false)
      expect(checked()).toEqual([])
      expect(wrapper.find('.platform-order-actions').exists()).toBe(false)
      await save().trigger('click')
      await flushPromises()
      expect(saveUIConfig).toHaveBeenCalledWith({ enabledCliPlatforms: [] })
      await reopen()
      expect(checked()).toEqual([])
      expect(labels()).toEqual(['Claude Code', 'Codex', 'Gemini', 'OpenCode', 'OMP', 'DSH'])
      await action('恢复默认显示').trigger('click')
      expect(labels()).toEqual(['Claude Code', 'Codex', 'OpenCode', 'OMP', 'Gemini', 'DSH'])
      expect(checked()).toEqual(['Claude Code', 'Codex', 'OpenCode', 'OMP'])
      expect(uiConfig.value.enabledCliPlatforms).toEqual([])
      expect(saveUIConfig).toHaveBeenCalledTimes(1)
      await save().trigger('click')
      await flushPromises()
      expect(saveUIConfig).toHaveBeenLastCalledWith({ enabledCliPlatforms: ['claude', 'codex', 'opencode', 'omp'] })
      await reopen()
      expect(checked()).toEqual(['Claude Code', 'Codex', 'OpenCode', 'OMP'])
      expect(save().element.disabled).toBe(true)
    })

    it.each(['保存被拒绝', '网络错误', 'timeout of 30000ms exceeded'])('keeps the draft for retry after %s', async reason => {
      await openSettings(['dsh', 'omp'])
      await move('下移 DSH').trigger('click')
      const pending = Promise.withResolvers()
      saveUIConfig.mockReturnValueOnce(pending.promise)
      await save().trigger('click')
      expect(save().element.disabled).toBe(true)
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['dsh', 'omp'])
      if (reason === '保存被拒绝') pending.resolve({ success: false, message: reason })
      else pending.reject(new Error(reason))
      await flushPromises()
      expect(message.error).toHaveBeenCalledWith(expect.stringContaining(reason))
      expect(message.success).not.toHaveBeenCalled()
      expect(checked()).toEqual(['OMP', 'DSH'])
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['dsh', 'omp'])
      expect(save().element.disabled).toBe(false)
      await save().trigger('click')
      await flushPromises()
      expect(saveUIConfig.mock.calls).toEqual([
        [{ enabledCliPlatforms: ['omp', 'dsh'] }],
        [{ enabledCliPlatforms: ['omp', 'dsh'] }]
      ])
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['omp', 'dsh'])
      expect(message.success).toHaveBeenCalledWith('平台显示已保存')
      expect(save().element.disabled).toBe(true)
    })

    it('updates row boundaries when the catalog changes without dropping temporarily unavailable choices', async () => {
      await openSettings(['dsh', 'omp', 'codex'])
      const dsh = platformStore.all.pop()
      await wrapper.vm.$nextTick()
      expect(labels()).toEqual(['OMP', 'Codex', 'Claude Code', 'Gemini', 'OpenCode'])
      expect(move('上移 OMP').element.disabled).toBe(true)
      await move('下移 OMP').trigger('click')
      expect(checked()).toEqual(['Codex', 'OMP'])
      platformStore.all.unshift(dsh)
      await wrapper.vm.$nextTick()
      expect(checked()).toEqual(['DSH', 'Codex', 'OMP'])
      expect(uiConfig.value.enabledCliPlatforms).toEqual(['dsh', 'omp', 'codex'])
    })
  })

  it('previews only changed platforms and lets the user cancel before saving hooks', async () => {
    const post = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ fingerprint: 'reviewed', changes: [{ path: '/tmp/settings.json', action: 'create' }] })
    })
    vi.stubGlobal('fetch', post)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      const wrapper = shallowMount(SettingsDrawer, {
        props: { visible: true },
        global: { stubs: {
          drawer: { template: '<div><slot /></div>' },
          'drawer-content': { template: '<div><slot /></div>' },
          space: { template: '<div><slot /></div>' },
          button: { template: '<button><slot /></button>' },
          switch: { template: `<input type="checkbox" @change="$emit('update:value', true)">` }
        } }
      })
      await flushPromises()
      const panel = wrapper.findAll('.settings-panel').find(el => el.text().includes('通知设置'))
      await panel.find('.notification-options input').setValue(true)
      await panel.findAll('button').find(el => el.text().includes('保存设置')).trigger('click')
      await flushPromises()
      expect(post.mock.calls.map(([url]) => url)).toEqual(['/api/hooks/preview'])
      expect(Object.keys(JSON.parse(post.mock.calls[0][1].body).platforms)).toEqual(['claude'])
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('/tmp/settings.json'))
      wrapper.unmount()
    } finally {
      confirm.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('lists manifest platforms and exposes no custom CLI metadata inputs', async () => {
    const wrapper = shallowMount(SettingsDrawer, {
      props: { visible: true },
      global: {
        stubs: {
          drawer: { template: '<div><slot /></div>' },
          'drawer-content': { template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' },
          checkbox: { template: '<label><slot /></label>' }
        }
      }
    })
    await flushPromises()
    const bodyText = wrapper.text()
    expect(bodyText).toContain('Demo CLI')
    expect(bodyText).not.toContain('自定义 CLI')
    expect(bodyText).not.toContain('平台 key')
    expect(bodyText).not.toContain('配置目录')
    expect(bodyText).not.toContain('图标 token')
    expect(wrapper.findAll('.platform-catalog-item')).toHaveLength(1)
  })
})
