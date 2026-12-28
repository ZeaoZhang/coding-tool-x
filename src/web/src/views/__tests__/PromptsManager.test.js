import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NDropdown } from 'naive-ui'
import PromptsManager from '../PromptsManager.vue'

const alpha = { key: 'alpha-cli', label: 'Alpha CLI', promptLabel: 'Alpha', capabilities: { prompts: true } }
const {
  getAllPresets,
  savePreset,
  activatePreset,
  deletePreset,
  importFromPlatform,
  deactivatePrompt,
  byCapability,
  message
} = vi.hoisted(() => ({
  getAllPresets: vi.fn(),
  savePreset: vi.fn(),
  activatePreset: vi.fn(),
  deletePreset: vi.fn(),
  importFromPlatform: vi.fn(),
  deactivatePrompt: vi.fn(),
  byCapability: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))

vi.mock('../../api/prompts', () => ({
  getAllPresets,
  savePreset,
  activatePreset,
  deletePreset,
  importFromPlatform,
  deactivatePrompt
}))
vi.mock('../../utils/message', () => ({ default: message, dialog: { warning: vi.fn() } }))
vi.mock('../../composables/useEnabledCliPlatforms', () => ({
  useEnabledCliPlatforms: () => ({ byCapability })
}))

describe('PromptsManager', () => {
  let wrapper
  afterEach(() => wrapper.unmount())
  beforeEach(() => {
    vi.clearAllMocks()
    byCapability.mockImplementation(capability => capability === 'prompts' ? [alpha] : [])
    getAllPresets.mockResolvedValue({
      success: true,
      presets: {
        review: {
          id: 'review',
          name: 'Review',
          content: '# review',
          apps: { 'alpha-cli': true, 'hidden-cli': true }
        }
      },
      activePresetId: null
    })
  })

  it('loads on entry and only exposes enabled prompt platforms without writing on edit or cancel', async () => {
    wrapper = mount(PromptsManager, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.text()).toContain('Review')
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).not.toContain('Hidden CLI')
    expect(wrapper.text()).not.toContain('内置模板')
    expect(wrapper.find('[aria-label="删除 Review"]').exists()).toBe(true)
    expect(importFromPlatform).not.toHaveBeenCalled()
    expect(wrapper.getComponent(NDropdown).props('options')).toEqual([
      { label: '从 Alpha 导入', key: 'alpha-cli' }
    ])

    const edit = wrapper.get('[aria-label="编辑 Review"]')
    await edit.trigger('click')
    expect(wrapper.get('form').text()).toContain('Alpha')
    expect(wrapper.get('form').text()).not.toContain('Hidden')
    await wrapper.get('textarea').setValue('draft')
    await wrapper.get('form').trigger('keydown.esc')
    expect(document.activeElement).toBe(edit.element)
    expect(wrapper.text()).toContain('# review')
    expect(wrapper.find('form').exists()).toBe(false)
    for (const action of [savePreset, activatePreset, deletePreset, importFromPlatform, deactivatePrompt]) {
      expect(action).not.toHaveBeenCalled()
    }
  })

  it('lets the user retry a failed read instead of showing a misleading empty state', async () => {
    getAllPresets.mockResolvedValueOnce({ success: false })
    wrapper = mount(PromptsManager)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('加载预设失败')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Review')
  })
})
