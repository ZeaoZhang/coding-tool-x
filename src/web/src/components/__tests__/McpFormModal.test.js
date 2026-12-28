import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const alpha = { key: 'alpha-cli', label: 'Alpha CLI', capabilities: { mcp: true } }
const hidden = { key: 'hidden-cli', label: 'Hidden CLI', capabilities: { mcp: true } }
const { getPresets, saveServer, saveProjectMcp, byCapability, message } = vi.hoisted(() => ({
  getPresets: vi.fn(),
  saveServer: vi.fn(),
  saveProjectMcp: vi.fn(),
  byCapability: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))

vi.mock('../../api/mcp', () => ({ getPresets, saveServer }))
vi.mock('../../api/project-config', () => ({ saveProjectMcp }))
vi.mock('../../utils/message', () => ({ default: message }))
vi.mock('../../composables/useEnabledCliPlatforms', () => ({
  useEnabledCliPlatforms: () => ({ byCapability })
}))

import McpFormModal from '../McpFormModal.vue'

enableAutoUnmount(afterEach)

describe('McpFormModal', () => {
  beforeEach(() => {
    byCapability.mockReturnValue([alpha, hidden])
    getPresets.mockResolvedValue({ success: true, presets: [] })
    saveServer.mockResolvedValue({ success: true })
    saveProjectMcp.mockResolvedValue({ success: true })
  })

  it('renders only the capability platforms passed from the manager', async () => {
    mount(McpFormModal, {
      props: {
        visible: true,
        platforms: [alpha]
      }
    })
    await flushPromises()

    const form = document.querySelector('[role="dialog"][aria-label="添加 MCP 服务器"]')
    expect(form.textContent).toContain('Alpha CLI')
    expect(form.textContent).not.toContain('Hidden CLI')
    expect(form.querySelectorAll('.platform-item')).toHaveLength(1)
  })

  it('edits an existing project server without writing user-level settings', async () => {
    const server = { type: 'stdio', command: 'node', args: ['docs.js'] }
    const wrapper = mount(McpFormModal, {
      props: {
        visible: true,
        editingServer: { id: 'docs', server },
        scope: 'project',
        projectPath: '/tmp/project',
        platform: 'codex'
      }
    })
    await flushPromises()
    const form = document.querySelector('[role="dialog"][aria-label="编辑 MCP 服务器"]')
    expect(form.textContent).not.toContain('启用平台')
    Array.from(form.querySelectorAll('button')).find(button => button.textContent.trim() === '保存').click()
    await flushPromises()
    expect(saveProjectMcp).toHaveBeenCalledWith('/tmp/project', 'codex', 'docs', server)
    expect(saveServer).not.toHaveBeenCalled()
    expect(wrapper.emitted('saved')).toHaveLength(1)
    expect(wrapper.emitted('update:visible')).toEqual([[false]])
  })
})
