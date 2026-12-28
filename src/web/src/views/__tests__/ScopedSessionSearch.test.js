import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { client } from '../../api/client'
import ProjectList from '../ProjectList.vue'
import SessionList from '../SessionList.vue'

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { platform: 'codex' } }), useRouter: () => ({ push: vi.fn() }) }))
let wrapper

afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
})

it.each([[ProjectList, '搜索当前平台'], [SessionList, '搜索当前项目']])('preserves editing shortcuts and opens the correct local scope %#', async (component, label) => {
  vi.spyOn(client, 'get').mockImplementation(async url => {
    if (url === '/platforms' || url === '/discovery') return { data: { platforms: [{ key: 'codex', label: 'Codex', history: 'found', capabilities: { projects: true, sessions: true } }] } }
    if (url.endsWith('/projects')) return { data: { projects: [{ name: 'abc', displayName: '项目名', fullPath: '/abc' }] } }
    if (url === '/favorites') return { data: { success: true, favorites: {} } }
    return { data: { sessions: [] } }
  })
  wrapper = mount(component, {
    attachTo: document.body,
    props: component === SessionList ? { projectName: 'abc' } : {},
    global: { plugins: [createPinia()], stubs: { ProjectConfigDrawer: true, ChatHistoryDrawer: true, teleport: true } }
  })
  await flushPromises()
  const shortcut = () => new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true, bubbles: true })
  expect(wrapper.get('input').element.dispatchEvent(shortcut())).toBe(true)
  expect(document.dispatchEvent(shortcut())).toBe(false)
  await flushPromises()
  expect(document.body.textContent).toContain(label)
  expect(document.body.textContent).toContain('Codex')
  if (component === ProjectList) {
    expect(wrapper.text()).toContain('复制启动命令')
    expect(wrapper.text()).not.toContain('新建项目')
  } else {
    expect(document.body.textContent).toContain('扩大到全部会话平台')
  }
})
