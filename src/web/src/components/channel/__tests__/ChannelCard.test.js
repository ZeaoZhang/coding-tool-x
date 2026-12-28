import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { dialog } from '../../../utils/message'
import ChannelCard from '../ChannelCard.vue'

vi.mock('../../../utils/message', () => ({ dialog: { warning: vi.fn() } }))

it('reveals the origin and billing risk before a speed test, not the credential or query', async () => {
  const testFn = vi.fn().mockResolvedValue({ success: true })
  const wrapper = mount(ChannelCard, { props: {
    channel: { id: 'a', name: 'Edge', baseUrl: 'https://user:password@host.example/api?token=secret' }, testFn
  } })
  await wrapper.findAll('button').find(button => button.text().includes('测速')).trigger('click')
  expect(testFn).not.toHaveBeenCalled()
  const preview = dialog.warning.mock.calls[0][0]
  expect(preview.content).toContain('https://host.example')
  expect(preview.content).toContain('费用')
  expect(preview.content).not.toMatch(/password|secret/)
  await preview.onPositiveClick()
  await flushPromises()
  expect(testFn).toHaveBeenCalledWith('a', 20000)
  expect(wrapper.text()).toContain('测试成功')
  wrapper.unmount()
})
