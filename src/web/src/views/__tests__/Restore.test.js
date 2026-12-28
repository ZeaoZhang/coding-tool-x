import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '../../api/client'
import Restore from '../Restore.vue'

vi.mock('../../api/client', () => ({ client: { get: vi.fn(), post: vi.fn() } }))

const record = { id: 'record-id', operation: 'notification', platforms: ['claude'], createdAt: '2026-12-01T12:12:00Z', source: 'web', status: 'succeeded', backupAvailable: true }
const preview = { ...record, fingerprint: 'a'.repeat(64), canApply: true, changes: [{ platform: 'claude', path: '/tmp/settings.json', action: 'modify', diff: '600 · a → 600 · b' }] }
async function click(wrapper, text) {
  await wrapper.findAll('button').find(button => button.text().includes(text)).trigger('click')
  await flushPromises()
}

beforeEach(() => vi.resetAllMocks())

describe('恢复中心', () => {
  it('requires explicit preview and submits only the reviewed fingerprint', async () => {
    client.get.mockResolvedValueOnce({ data: { records: [record], canWrite: true } })
      .mockResolvedValueOnce({ data: preview })
      .mockResolvedValueOnce({ data: { records: [{ ...record, status: 'restored' }], canWrite: true } })
    client.post.mockResolvedValue({ data: { status: 'restored' } })
    const view = mount(Restore)
    await flushPromises()
    expect(view.text()).toContain('通知')
    expect(view.text()).not.toContain('确认恢复')
    await click(view, '预览')
    expect(view.text()).toContain('/tmp/settings.json')
    expect(client.post).not.toHaveBeenCalled()
    await click(view, '确认恢复')
    expect(client.post).toHaveBeenCalledWith('/restore/record-id/apply', { fingerprint: preview.fingerprint })
    expect(view.text()).toContain('已恢复')
  })

  it('keeps conflicts and remote read-only sessions informational', async () => {
    client.get.mockResolvedValueOnce({ data: { records: [record], canWrite: false } })
      .mockResolvedValueOnce({ data: { ...preview, canApply: false, reason: '外部变更' } })
    const view = mount(Restore)
    await flushPromises()
    await click(view, '预览')
    expect(view.text()).toContain('只读')
    expect(view.text()).toContain('外部变更')
    expect(view.text()).not.toContain('确认恢复')
  })

  it('offers a retry on failure and explains empty history', async () => {
    client.get.mockRejectedValueOnce(new Error('获取失败')).mockResolvedValueOnce({ data: { records: [], canWrite: true } })
    const view = mount(Restore)
    await flushPromises()
    expect(view.text()).toContain('获取失败')
    await click(view, '刷新')
    expect(view.text()).toContain('暂无')
  })
})

it('identifies Claude reset and does not offer automatic recovery for a damaged backup', async () => {
  client.get.mockResolvedValueOnce({ data: {
    records: [{ ...record, operation: 'reset', source: 'cli', backupAvailable: false }], canWrite: true
  } })
  const view = mount(Restore)
  await flushPromises()
  expect(view.text()).toContain('Claude 重置')
  expect(view.text()).toContain('备份不可用')
  expect(view.text()).not.toContain('预览')
})
