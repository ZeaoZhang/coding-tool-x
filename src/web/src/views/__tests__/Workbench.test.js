import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { client } from '../../api/client'
import { useUIConfig } from '../../composables/useUIConfig'
import Workbench from '../Workbench.vue'

const push = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => ({ query: {} }) }))
vi.mock('../../utils/message', () => ({ default: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
const platform = key => ({ key, label: key, capabilities: { sessions: true, projects: true } })
const row = (id, time = 1, path = '/a/app') => ({ sessionId: id, projectName: 'raw/id', projectDisplayName: 'app', projectFullPath: path, mtime: time, firstMessage: `Title ${id}` })
let wrapper, visible, found, recent, discovery, post, projects, sessions

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  visible = ['gemini', 'codex', 'custom', 'dsh']
  found = ['gemini']
  discovery = () => ['gemini', 'codex'].map(key => ({ key, commandFound: key === 'codex', history: found.includes(key) ? 'found' : 'empty' }))
  recent = () => ({ sessions: [row('one')] })
  projects = () => ({ projects: [] })
  sessions = () => ({ sessions: [] })
  vi.spyOn(client, 'get').mockImplementation(async (url, config) => {
    const [, key] = url.split('/')
    if (url === '/platforms') return { data: { platforms: [platform('gemini'), { ...platform('codex'), command: 'codex-cli' }, platform('custom'), { key: 'dsh', label: 'DSH', capabilities: {}, resourceTypes: { skills: true } }] } }
    if (url === '/discovery') return { data: { platforms: discovery() } }
    if (url === '/ui-config') return { data: { success: true, config: { enabledCliPlatforms: visible } } }
    if (url === '/favorites') return { data: { success: true, favorites: {} } }
    if (url === '/convert/formats') return { data: { conversions: [{ from: 'gemini', to: 'codex' }] } }
    if (url.includes('/recent/list')) return { data: await recent(key) }
    if (url.endsWith('/projects')) return { data: projects(key) }
    if (url.endsWith('/messages')) return { data: { messages: [{ role: 'user', content: '原文 [x]' }], pagination: { page: config.params.page, total: 31 } } }
    if (url.includes('/sessions/')) return { data: sessions(key) }
    throw new Error('Unexpected API')
  })
  post = vi.spyOn(client, 'post').mockResolvedValue({ data: { sessions: [] } })
})

afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
  push.mockClear()
})

async function open(props = {}) {
  await useUIConfig().loadUIConfig({ force: true })
  wrapper = mount(Workbench, { attachTo: document.body, props, global: { plugins: [createPinia()], stubs: { teleport: true } } })
  await flushPromises()
}
function button(text) {
  return wrapper.findAll('button').find(b => b.text().includes(text))
}

it('distinguishes skill-only platforms from session search and keeps channel controls out of history', async () => {
  await open({ sessionsOnly: true })
  expect(button('全部会话平台')).toBeTruthy()
  expect(button('DSH')).toBeUndefined()
  expect(wrapper.text()).not.toContain('配置渠道')
  expect(client.get.mock.calls.some(([url]) => url.includes('/dsh/'))).toBe(false)
})

it('prefers discovered history even without a command, merges latest five incrementally and does not fetch messages', async () => {
  found.push('codex')
  let resolve
  recent = key => key === 'codex' ? new Promise(done => { resolve = done }) : { sessions: [1, 2, 3, 4, 5].map(n => row(String(n), n)) }
  await open()
  expect(wrapper.text()).toContain('Title 5')
  expect(wrapper.text()).not.toContain('暂无会话')
  resolve({ sessions: [row('six', 6)] })
  await flushPromises()
  expect(wrapper.findAll('article').map(a => a.get('button').text())).toEqual(['Title six', 'Title 5', 'Title 4', 'Title 3', 'Title 2'])
  expect(client.get.mock.calls.map(([url]) => url).filter(url => url.includes('/sessions/')).sort()).toEqual(['/codex/sessions/recent/list?limit=5', '/gemini/sessions/recent/list?limit=5'])
  window.dispatchEvent(new Event('ctx:focus-search'))
  await nextTick()
  expect(document.activeElement).toBe(wrapper.get('input[type="search"]').element)
})

it('keeps independent sources visible while retrying only the failed source', async () => {
  found.push('codex')
  let failed = true
  recent = key => {
    if (failed && key === 'codex') throw new Error('timeout')
    return { sessions: [row(key)] }
  }
  await open()
  expect(wrapper.text()).toContain('Title gemini')
  failed = false
  await button('重试').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Title codex')
  expect(client.get.mock.calls.filter(([url]) => url.startsWith('/gemini/sessions/recent'))).toHaveLength(1)
})

it('matches metadata immediately, cancels outdated queries, treats snippets as text, and never pushes the query into the URL', async () => {
  recent = () => ({ sessions: [{ ...row('one'), alias: '超时 [x]' }] })
  await open()
  const input = wrapper.get('input[type="search"]')
  await input.setValue('超时')
  await vi.advanceTimersByTimeAsync(249)
  expect(wrapper.get('article').text()).toContain('超时')
  expect(post).not.toHaveBeenCalled()
  let resolve
  post.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await vi.advanceTimersByTimeAsync(1)
  await input.setValue('[x]')
  expect(post.mock.calls[0][2].signal.aborted).toBe(true)
  post.mockResolvedValue({ data: { sessions: [{ ...row('two'), matches: [{ context: '<img src=x> [x]', ordinal: 30 }] }] } })
  await vi.advanceTimersByTimeAsync(250)
  resolve({ data: { sessions: [row('old')] } })
  await flushPromises()
  expect(wrapper.text()).not.toContain('Title old')
  expect(wrapper.text()).toContain('<img src=x> [x]')
  expect(wrapper.find('article img').exists()).toBe(false)
  await input.trigger('keydown.enter')
  expect(push).toHaveBeenCalledWith({ name: 'sessions' })
})

it('uses raw identity across tools and groups only matching paths, including older project sessions beyond recent windows', async () => {
  found.push('codex')
  recent = () => ({ sessions: [row('same')] })
  projects = key => ({ projects: key === 'platforms' ? [] : [{ name: 'raw/id', fullPath: '/a/app' }, { name: 'other', fullPath: '/b/app' }] })
  sessions = () => ({ sessions: [{ sessionId: 'same', firstMessage: 'older session' }] })
  await open({ sessionsOnly: true })
  await button('按项目').trigger('click')
  expect(wrapper.findAll('article')).toHaveLength(4)
  expect(wrapper.findAll('h3').map(el => el.text()).filter(t => t.includes('/app')).sort()).toEqual(['/a/app', '/b/app'])
})

it('opens an indexed hit on its actual page and resumes in the source project', async () => {
  post.mockResolvedValue({ data: { sessions: [{ ...row('two'), matches: [{ context: '命中 [x]', ordinal: 30 }] }] } })
  await open()
  await wrapper.get('input[type="search"]').setValue('[x]')
  await vi.advanceTimersByTimeAsync(250)
  await button('Title two').trigger('click')
  await flushPromises()
  expect(client.get).toHaveBeenCalledWith('/gemini/sessions/raw%2Fid/two/messages', { params: { page: 2, limit: 30, order: 'asc' } })
  post.mockResolvedValue({ data: { copyCommand: 'gemini --resume two' } })
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('')
  await button('复制续接命令').trigger('click')
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/gemini/sessions/raw%2Fid/two/launch')
  expect(prompt).toHaveBeenCalledWith(expect.any(String), 'gemini --resume two')
})

it('distinguishes denied paths from empty history and offers an independent resource entry', async () => {
  discovery = () => [{ key: 'gemini', history: 'denied', path: '/private/session', commandFound: true }, { key: 'codex', history: 'empty', commandFound: true }]
  recent = () => ({ sessions: [] })
  await open()
  expect(wrapper.text()).toContain('/private/session')
  expect(wrapper.text()).toContain('复制启动命令')
  expect(wrapper.find('main a').exists()).toBe(false)
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('')
  await button('复制启动命令').trigger('click')
  await flushPromises()
  expect(prompt).toHaveBeenCalledWith(expect.any(String), 'codex-cli')
  expect(client.get.mock.calls.some(([url]) => url.startsWith('/gemini/sessions/'))).toBe(false)
  await button('技能库').trigger('click')
  expect(push).toHaveBeenCalledWith({ name: 'skills' })
})

it('keeps user-message search scoped until the user explicitly expands it', async () => {
  await open({ sessionsOnly: true, initialPlatform: 'codex', initialProject: { name: 'a/b', displayName: '订单' } })
  await wrapper.get('input[type="search"]').setValue('订单')
  await vi.advanceTimersByTimeAsync(250)
  expect(post).toHaveBeenCalledWith('/codex/sessions/a%2Fb/search', expect.anything(), expect.anything())
  expect(wrapper.find('input[aria-label="检索正文"]').exists()).toBe(false)
  await button('扩大到全部会话平台').trigger('click')
  await vi.advanceTimersByTimeAsync(300)
  expect(post).toHaveBeenCalledWith('/codex/sessions/search/global', expect.anything(), expect.anything())
  expect(wrapper.text()).toContain('不支持消息搜索')
  expect(client.get.mock.calls.map(([url]) => url)).not.toContain('/platforms/custom/sessions/recent/list?limit=5')
})

it('keeps cached results visible and labels them during indexing', async () => {
  recent = () => ({ sessions: [row('cached')], meta: { refreshing: true, stale: true, generatedAt: 100000 } })
  await open()
  expect(wrapper.text()).toContain('Title cached')
  expect(wrapper.text()).toContain('缓存更新于')
  recent = () => ({ sessions: [row('fresh')] })
  await vi.advanceTimersByTimeAsync(1500)
  expect(wrapper.text()).toContain('Title fresh')
  expect(wrapper.text()).not.toContain('Title cached')
})

it('does not write a conversion without a supported destination and confirmation', async () => {
  await open()
  await button('Title one').trigger('click')
  await flushPromises()
  expect(post).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('创建转换副本')
  post.mockResolvedValueOnce({ data: { success: true, preview: { cwd: '/a/app', messageCount: 3 } } })
  const inDrawer = text => Array.from(document.body.querySelectorAll('button')).find(b => b.textContent.includes(text))
  inDrawer('创建转换副本').click()
  await flushPromises()
  expect(document.body.textContent).toContain('工具调用')
  expect(post.mock.calls.map(([url]) => url)).toEqual(['/convert/preview'])
  expect(Array.from(document.body.querySelectorAll('select option'), option => option.value)).toEqual(['codex'])
  post.mockResolvedValueOnce({ data: { success: true, targetPath: '/copied' } })
  inDrawer('确认创建副本').click()
  await flushPromises()
  expect(post).toHaveBeenCalledWith('/convert', { sourceType: 'gemini', sessionId: 'one', targetType: 'codex' })
  expect(document.body.textContent).toContain('/copied')
})

it('keeps permission guidance alongside empty readable history without directing users to Codex', async () => {
  visible = ['codex', 'gemini']
  discovery = () => [{ key: 'codex', history: 'denied', path: '/x' }, { key: 'gemini', history: 'empty', commandFound: false }]
  recent = () => ({ sessions: [] })
  await open()
  expect(wrapper.text()).toContain('/x')
  expect(wrapper.text()).toContain('还没有可显示的会话')
  expect(wrapper.find('a[href*="codex"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('安装说明')
  expect(button('复制启动命令')).toBeUndefined()
  expect(button('重新扫描')).toBeTruthy()
  expect(wrapper.text()).toContain('检查该目录')
  expect(client.get.mock.calls.some(([url]) => url.startsWith('/codex/sessions/'))).toBe(false)
})

it('offers a rescan rather than another CLI’s command or installation link for Gemini alone', async () => {
  visible = ['gemini']
  found = []
  recent = () => ({ sessions: [] })
  await open()
  expect(wrapper.text()).toContain('还没有可显示的会话')
  expect(wrapper.text()).not.toMatch(/codex/i)
  expect(wrapper.find('main a').exists()).toBe(false)
  expect(button('复制启动命令')).toBeUndefined()
  found.push('gemini')
  recent = () => ({ sessions: [row('recovered')] })
  const rescan = wrapper.get('main').findAll('button').find(b => b.text() === '重新扫描')
  await rescan.trigger('click')
  await flushPromises()
  expect(wrapper.get('article').text()).toContain('Title recovered')
  expect(client.get.mock.calls.some(([url]) => url.startsWith('/codex/'))).toBe(false)
})

it.each([
  { keys: [], initialQuery: '' },
  { keys: ['dsh'], initialQuery: '订单' }
])('explains platform visibility when only $keys are shown', async ({ keys, initialQuery }) => {
  visible = keys
  discovery = () => [{ key: 'gemini', history: 'denied', path: '/hidden' }, { key: 'codex', history: 'empty', commandFound: true }]
  await open({ initialQuery })
  await vi.advanceTimersByTimeAsync(250)
  expect(wrapper.text()).toContain('没有可用的会话平台')
  expect(wrapper.text()).toContain('平台显示')
  expect(wrapper.text()).not.toMatch(/没有匹配|还没有可显示|安装说明|\/hidden/)
  expect(button('复制启动命令')).toBeUndefined()
  expect(button('清除筛选')).toBeUndefined()
  expect(client.get.mock.calls.some(([url]) => url.includes('/sessions/') || url.endsWith('/projects'))).toBe(false)
  expect(post).not.toHaveBeenCalled()
})

it('limits permission notices to the selected platforms and does not switch when the selection is hidden', async () => {
  visible = ['gemini', 'codex']
  discovery = () => [{ key: 'gemini', history: 'empty' }, { key: 'codex', history: 'denied', path: '/outside' }]
  recent = () => ({ sessions: [] })
  await open()
  expect(wrapper.get('[role="alert"]').text()).toContain('/outside')
  await button('gemini').trigger('click')
  expect(wrapper.text()).not.toContain('/outside')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('还没有可显示的会话')
  visible = ['codex']
  await useUIConfig().loadUIConfig({ force: true })
  await flushPromises()
  expect(wrapper.text()).toContain('已隐藏或不可用')
  expect(wrapper.text()).not.toMatch(/还没有可显示|\/outside/)
  expect(button('codex').attributes('aria-pressed')).toBe('false')
  await button('codex').trigger('click')
  expect(wrapper.get('[role="alert"]').text()).toContain('/outside')
  expect(wrapper.text()).toContain('请检查历史目录')
  expect(client.get.mock.calls.some(([url]) => url.startsWith('/codex/'))).toBe(false)
})

it('does not search a hidden embedded project or substitute another platform without explicit expansion', async () => {
  visible = ['gemini']
  discovery = () => [{ key: 'codex', history: 'denied', path: '/hidden' }, { key: 'gemini', history: 'empty', commandFound: true }]
  await open({ sessionsOnly: true, initialPlatform: 'codex', initialProject: { name: 'a/b' }, initialQuery: '订单' })
  await vi.advanceTimersByTimeAsync(250)
  expect(wrapper.text()).toContain('已隐藏或不可用')
  expect(wrapper.text()).not.toMatch(/\/hidden|没有匹配|复制启动命令|还没有可显示/)
  expect(button('清除筛选')).toBeUndefined()
  expect(client.get.mock.calls.some(([url]) => url.includes('/sessions/') || url.endsWith('/projects'))).toBe(false)
  expect(post).not.toHaveBeenCalled()
  await button('扩大到全部会话平台').trigger('click')
  await vi.advanceTimersByTimeAsync(250)
  expect(post.mock.calls.map(([url]) => url)).toEqual(['/gemini/sessions/search/global'])
  expect(wrapper.text()).toContain('没有匹配的会话')
  await button('清除筛选').trigger('click')
  expect(wrapper.get('input[type="search"]').element.value).toBe('')
  expect(wrapper.text()).toContain('Title one')
})

it('clears an empty favourites filter without expanding the selected scope', async () => {
  recent = key => ({ sessions: [row(key)] })
  await open({ sessionsOnly: true })
  await button('gemini').trigger('click')
  await button('只看收藏').trigger('click')
  expect(wrapper.text()).toContain('当前范围内没有匹配的收藏')
  expect(wrapper.text()).not.toContain('还没有可显示的会话')
  expect(button('复制启动命令')).toBeUndefined()
  await button('清除筛选').trigger('click')
  expect(wrapper.get('article').text()).toContain('Title gemini')
  expect(wrapper.text()).not.toContain('Title codex')
})

it('keeps the favourite filter reachable after clearing a search and can restore recent results', async () => {
  await open()
  await wrapper.get('input[type="search"]').setValue('Title')
  await button('只看收藏').trigger('click')
  await wrapper.get('input[type="search"]').setValue('')
  await flushPromises()
  expect(wrapper.text()).toContain('Title one')
})

it('retries a failed body search without re-requesting available metadata or other bodies', async () => {
  found.push('codex')
  await open()
  post.mockImplementation(async url => {
    if (url.startsWith('/codex/')) throw new Error('timeout')
    return { data: { sessions: [row('gemini-match')] } }
  })
  await wrapper.get('input[type="search"]').setValue('match')
  await vi.advanceTimersByTimeAsync(250)
  expect(wrapper.text()).toContain('Title gemini-match')
  const reads = client.get.mock.calls.length
  post.mockResolvedValue({ data: { sessions: [row('codex-match')] } })
  await button('重试').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Title codex-match')
  expect(client.get.mock.calls).toHaveLength(reads)
  expect(post.mock.calls.filter(([url]) => url.startsWith('/gemini/'))).toHaveLength(1)
})

it('retains the project execution path for body-only hits with no path in the search payload', async () => {
  post.mockResolvedValue({ data: { sessions: [{ sessionId: 'one', projectName: 'raw/id', matches: [{ context: 'only-body' }] }] } })
  await open()
  await wrapper.get('input[type="search"]').setValue('only-body')
  await vi.advanceTimersByTimeAsync(250)
  expect(wrapper.get('article').text()).toContain('/a/app')
  expect(wrapper.get('article').text()).toContain('Title one')
  expect(wrapper.get('article').text()).toContain('only-body')
})

it.each(['', '订单'])('prioritizes denied embedded history over an empty result for query "%s"', async initialQuery => {
  discovery = () => [{ key: 'codex', commandFound: true, history: 'denied', path: '/restricted' }]
  await open({ sessionsOnly: true, initialPlatform: 'codex', initialQuery })
  await vi.advanceTimersByTimeAsync(250)
  expect(wrapper.text()).toContain('/restricted')
  expect(wrapper.text()).not.toContain('安装说明')
  expect(wrapper.text()).not.toContain('还没有可显示的会话')
  expect(wrapper.text()).toContain('请检查历史目录')
  expect(wrapper.text()).not.toContain('没有匹配')
  expect(button('清除筛选')).toBeUndefined()
  expect(button('复制启动命令')).toBeUndefined()
  expect(button('重新扫描')).toBeTruthy()
  expect(post).not.toHaveBeenCalled()
  expect(client.get.mock.calls.some(([url]) => url.startsWith('/codex/sessions/'))).toBe(false)
})
