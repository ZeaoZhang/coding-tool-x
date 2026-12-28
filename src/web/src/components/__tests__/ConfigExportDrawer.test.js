import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ConfigExportDrawer from '../ConfigExportDrawer.vue'

const client = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../../api/client', () => ({ client }))
vi.mock('../../utils/message', () => ({ default: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))

function openDrawer() {
  return mount(ConfigExportDrawer, {
    props: { visible: true },
    global: { stubs: {
      drawer: { template: '<div><slot /></div>' },
      'drawer-content': { template: '<div><slot name="header" /><slot /></div>' }
    } }
  })
}

function button(wrapper, text) {
  return wrapper.findAll('button').find(el => el.text().includes(text))
}

async function selectJson(wrapper) {
  const picker = wrapper.get('input[type=file]')
  const file = { name: 'legacy.json', text: async () => JSON.stringify({ data: { channels: [] } }) }
  Object.defineProperty(picker.element, 'files', { configurable: true, value: [file] })
  await picker.trigger('change')
  await flushPromises()
}

const preview = (overwrite) => ({ data: { success: true, data: {
  changes: [{ type: 'nativeConfigs', platform: 'codex', path: '~/.codex/auth.json', action: overwrite ? 'modify' : 'skip', reason: overwrite ? '' : '已有配置' }],
  fingerprint: overwrite ? 'replace' : 'keep'
} } })

describe('configuration migration drawer', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    client.get.mockRejectedValue(new Error('download unavailable'))
  })

  it('binds the ZIP confirmation to the preview and discards the plan after a conflict', async () => {
    const fresh = preview(false)
    fresh.data.data.changes[0].action = 'create'
    client.post.mockResolvedValueOnce(fresh).mockRejectedValueOnce({ status: 409 })
    const wrapper = openDrawer()
    const picker = wrapper.get('input[type=file]')
    const file = new File(['legacy'], 'legacy.ZIP')
    Object.defineProperty(picker.element, 'files', { value: [file] })
    await picker.trigger('change')
    await flushPromises()
    await button(wrapper, '确认导入').trigger('click')
    await flushPromises()
    expect(client.post).toHaveBeenLastCalledWith('/config-export/import-zip?overwrite=false', file,
      expect.objectContaining({ headers: expect.objectContaining({ 'X-Import-Fingerprint': 'keep' }) }))
    expect(wrapper.text()).toContain('重新预览')
    expect(button(wrapper, '确认导入')).toBeUndefined()
    wrapper.unmount()
  })

  it('offers an ordinary download and gates each sensitive download behind a plaintext warning', async () => {
    const wrapper = openDrawer()
    expect(wrapper.text()).toContain('不含凭据')
    await button(wrapper, '普通导出').trigger('click')
    await flushPromises()
    expect(client.get).toHaveBeenCalledWith('/config-export?format=zip', expect.anything())
    await button(wrapper, '完整导出').trigger('click')
    expect(wrapper.text()).toContain('明文')
    expect(client.post).not.toHaveBeenCalled()
    await button(wrapper, '取消').trigger('click')
    expect(button(wrapper, '确认导出')).toBeUndefined()
    await button(wrapper, '完整导出').trigger('click')
    client.post.mockRejectedValueOnce(new Error('download unavailable'))
    await button(wrapper, '确认导出').trigger('click')
    await flushPromises()
    expect(client.post).toHaveBeenCalledWith('/config-export/sensitive', { format: 'zip', confirmSensitive: true }, expect.anything())
    expect(button(wrapper, '确认导出')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows skips and refreshes the plan before explicit overwrite; a new file resets consent', async () => {
    client.post.mockResolvedValueOnce(preview(false)).mockResolvedValueOnce(preview(true))
      .mockResolvedValueOnce({ data: { success: true, message: 'ok' } }).mockResolvedValueOnce(preview(false))
    const wrapper = openDrawer()
    await selectJson(wrapper)
    expect(wrapper.text()).toContain('~/.codex/auth.json')
    expect(wrapper.text()).toContain('已有配置')
    expect(button(wrapper, '确认导入').attributes('disabled')).toBeDefined()
    await wrapper.get('[role=checkbox]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('修改')
    await button(wrapper, '确认覆盖').trigger('click')
    await flushPromises()
    expect(client.post).toHaveBeenCalledWith('/config-export/import', expect.objectContaining({ overwrite: true, fingerprint: 'replace' }))
    await selectJson(wrapper)
    expect(client.post).toHaveBeenLastCalledWith('/config-export/preview', expect.objectContaining({ overwrite: false }))
    wrapper.unmount()
  })
})
