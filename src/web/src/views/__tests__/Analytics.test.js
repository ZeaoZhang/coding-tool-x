import { flushPromises, shallowMount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import Analytics from '../Analytics.vue'

vi.mock('naive-ui', async importOriginal => ({ ...await importOriginal(), useMessage: () => ({ error: vi.fn() }) }))
vi.mock('../../plugins/echarts', () => ({}))
vi.mock('vue-echarts', () => ({ default: { template: '<div />' } }))
vi.mock('../../api/statistics', () => ({
  getAvailableFilters: async () => ({ toolTypes: [], channels: [], models: [] }),
  getTrendStatistics: async ({ metric }) => ({
    labels: ['2026-01-20'], series: [{ name: 'Test', data: [metric === 'requests' ? 1 : 0] }]
  })
}))

it('distinguishes session observations from proxy data and avoids promising free usage on zero reported costs', async () => {
  const wrapper = shallowMount(Analytics)
  await flushPromises()
  expect(wrapper.text()).toContain('代理请求')
  expect(wrapper.text()).toContain('OMP 会话')
  expect(wrapper.text()).toContain('UTC+8')
  expect(wrapper.text()).toContain('读取时间')
  expect(wrapper.text()).toContain('价格未知')
  expect(wrapper.text()).not.toContain('$0.0000')
  wrapper.unmount()
})
