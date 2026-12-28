import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const alpha = { key: 'alpha-cli', label: 'Alpha CLI', capabilities: { mcp: true } }
const {
  getAllServers,
  toggleServerApp,
  deleteServer,
  importFromPlatform,
  saveServer,
  testServer,
  updateServerOrder,
  exportServers,
  getPresets,
  getServerTools,
  message,
  byCapability
} = vi.hoisted(() => ({
  getAllServers: vi.fn(),
  toggleServerApp: vi.fn(),
  deleteServer: vi.fn(),
  importFromPlatform: vi.fn(),
  saveServer: vi.fn(),
  testServer: vi.fn(),
  updateServerOrder: vi.fn(),
  exportServers: vi.fn(),
  getPresets: vi.fn(),
  getServerTools: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  byCapability: vi.fn()
}))

vi.mock('../../api/mcp', () => ({
  getAllServers,
  toggleServerApp,
  deleteServer,
  importFromPlatform,
  saveServer,
  testServer,
  updateServerOrder,
  exportServers,
  getPresets,
  getServerTools
}))
vi.mock('../../api/client', () => ({
  isLegacyPlatformKey: key => ['claude', 'codex', 'gemini', 'opencode', 'omp'].includes(key)
}))
vi.mock('../../utils/message', () => ({ default: message, dialog: { warning: vi.fn() } }))
vi.mock('../../utils/mcp-error', () => ({ showMcpError: vi.fn() }))
vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }))
vi.mock('../../api/project-config', () => ({ saveProjectMcp: vi.fn() }))
vi.mock('../../composables/useEnabledCliPlatforms', () => ({
  useEnabledCliPlatforms: () => ({ byCapability })
}))

import McpManager from '../McpManager.vue'

enableAutoUnmount(afterEach)

describe('McpManager', () => {
  beforeEach(() => {
    byCapability.mockImplementation(capability => capability === 'mcp' ? [alpha] : [])
    getAllServers.mockResolvedValue({ success: true, servers: {} })
    getPresets.mockResolvedValue({ success: true, presets: [] })
  })

  it('loads on entry and offers only enabled MCP platforms on the page and in the add dialog', async () => {
    const wrapper = mount(McpManager)
    await flushPromises()

    expect(wrapper.get('h1').text()).toBe('MCP 服务器管理')
    expect(wrapper.text()).toContain('暂无 MCP 服务器')
    expect(wrapper.text()).toContain('Alpha CLI')
    expect(wrapper.text()).not.toContain('Hidden CLI')

    await wrapper.findAll('button').find(button => button.text() === '添加').trigger('click')
    await flushPromises()
    const form = document.querySelector('[role="dialog"][aria-label="添加 MCP 服务器"]')
    expect(form.textContent).toContain('Alpha CLI')
    expect(form.textContent).not.toContain('Hidden CLI')
  })

  it('opens the selected server tools from a keyboard-accessible button', async () => {
    getAllServers.mockResolvedValueOnce({
      success: true,
      servers: { docs: { id: 'docs', name: 'Docs', server: { type: 'stdio' } } }
    })
    getServerTools.mockResolvedValueOnce({ success: true, tools: [{ name: 'search_docs' }] })
    const wrapper = mount(McpManager)
    await flushPromises()

    await wrapper.get('button[aria-label="查看 Docs 详情"]').trigger('click')
    await flushPromises()
    const detail = document.querySelector('[role="dialog"][aria-label="Docs 服务器详情"]')
    expect(getServerTools).toHaveBeenCalledWith('docs')
    expect(detail.textContent).toContain('search_docs')
    detail.querySelector('button[aria-expanded="false"]').click()
    await flushPromises()
    expect(detail.textContent).toContain('测试工具')
  })
})
