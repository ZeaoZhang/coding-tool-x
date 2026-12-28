import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { useGlobalStore } from '../../stores/global'
import { client } from '../../api/client'
import { useProxyControl } from '../useProxyControl'
import message, { dialog } from '../../utils/message'

vi.mock('../../api/ui-config', () => ({ getUIConfig: async () => ({ success: false }) }))
vi.mock('../../utils/message', () => ({
  default: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
  dialog: { warning: vi.fn() }
}))

let store, get, start
beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  store = useGlobalStore()
  start = vi.spyOn(store, 'startProxy').mockResolvedValue({ success: true })
  get = vi.spyOn(client, 'get').mockImplementation(async url => {
    if (url.endsWith('/channels')) return { data: { channels: [{ id: 'a', name: 'One', baseUrl: 'https://user:secret@example.org/path?key=secret' }] } }
    return { data: { running: false, defaultPort: 20123 } }
  })
})

it('previews the platform, file, sanitized network scope and exit before starting, and permits cancellation', async () => {
  dialog.warning.mockImplementationOnce(options => options.onNegativeClick())
  await useProxyControl().toggleProxy('codex', true)
  expect(dialog.warning).toHaveBeenCalledOnce()
  const options = dialog.warning.mock.calls[0][0]
  expect(options.content).toContain('config.toml')
  expect(options.content).toContain('20123')
  expect(options.content).toContain('example.org')
  expect(options.content).not.toContain('secret')
  expect(options.content).toContain('保持 CTX 运行')
  expect(options.content).toContain('停止')
  expect(options.positiveText).toContain('启用本地代理')
  expect(start).not.toHaveBeenCalled()
  expect(store.getProxyState('codex').value).toMatchObject({ running: false, loading: false })
})

it('rereads after a lost response rather than rolling back a running OMP gateway', async () => {
  dialog.warning.mockImplementationOnce(options => options.onPositiveClick())
  start.mockImplementationOnce(async () => {
    get.mockResolvedValue({ data: { proxy: { running: true, port: 20092 } } })
    throw new Error('response lost')
  })
  await useProxyControl().toggleProxy('omp', true)
  const preview = dialog.warning.mock.calls[0][0]
  expect(preview.content).toContain('单渠道直连')
  expect(preview.positiveText).toContain('启用动态切换')
  expect(store.getProxyState('omp').value).toMatchObject({ running: true, port: 20092, loading: false })
  expect(message.success).not.toHaveBeenCalled()
  expect(message.error).toHaveBeenCalled()
})

it('does not report successful activation on contradictory readback', async () => {
  dialog.warning.mockImplementationOnce(options => options.onPositiveClick())
  await useProxyControl().toggleProxy('codex', true)
  expect(start).toHaveBeenCalledWith('codex')
  expect(message.success).not.toHaveBeenCalled()
  expect(message.warning).toHaveBeenCalled()
})

it('does not offer takeover of externally managed configuration', async () => {
  get.mockResolvedValue({ data: { running: false, externallyManaged: true } })
  await useProxyControl().toggleProxy('codex', true)
  expect(dialog.warning).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})
