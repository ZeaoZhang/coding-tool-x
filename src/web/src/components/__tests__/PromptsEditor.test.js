import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const alpha = { key: 'alpha-cli', label: 'Alpha CLI', promptLabel: 'Alpha', capabilities: { prompts: true } }
const { savePreset, message } = vi.hoisted(() => ({
  savePreset: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))

vi.mock('../../api/prompts', () => ({ savePreset }))
vi.mock('../../utils/message', () => ({ default: message }))
import PromptsEditor from '../PromptsEditor.vue'

describe('PromptsEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    savePreset.mockResolvedValue({ success: true })
  })

  it('creates a preset with only the selected enabled platforms after validation', async () => {
    const wrapper = mount(PromptsEditor, { props: { platforms: [alpha], existingIds: ['review'] } })
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).not.toContain('Hidden')
    await wrapper.get('#prompt-id').setValue('review')
    await wrapper.get('#prompt-name').setValue('Review')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.get('[role="alert"]').text()).toContain('该 ID 已被使用')
    expect(savePreset).not.toHaveBeenCalled()
    await wrapper.get('#prompt-id').setValue('new-review')
    await wrapper.get('textarea').setValue('# Review')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(savePreset).toHaveBeenCalledWith({
      id: 'new-review', name: 'Review', description: '', content: '# Review', apps: { 'alpha-cli': true }
    })
    expect(wrapper.emitted('saved')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps hidden platform settings and lets every preset be edited', async () => {
    const editingPreset = {
      id: 'review', name: 'Review', isBuiltin: true, apps: { 'alpha-cli': true, hidden: true }
    }
    const wrapper = mount(PromptsEditor, { props: { platforms: [alpha], editingPreset } })
    expect(wrapper.get('#prompt-id').element.disabled).toBe(false)
    await wrapper.get('[type="checkbox"]').setValue(false)
    expect(editingPreset.apps['alpha-cli']).toBe(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(savePreset).toHaveBeenCalledWith({
      id: 'review',
      name: 'Review',
      description: '',
      content: '',
      apps: { 'alpha-cli': false, hidden: true }
    })
    wrapper.unmount()
  })
})
