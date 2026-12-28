import { expect, it, vi } from 'vitest'
import { client } from '../client'
import { searchSessions, searchSessionsGlobally, getSessionMessages, copySessionLaunchCommand } from '../sessions'

it('sends literals in POST bodies only, supports abort and preserves raw project identifiers', async () => {
  const post = vi.spyOn(client, 'post').mockResolvedValue({ data: { sessions: [] } })
  const signal = new AbortController().signal
  const keyword = '用户 [<x>]'
  await searchSessions('目录/app?', keyword, 35, 'codex', { signal })
  await searchSessionsGlobally(keyword, 35, 'claude', { signal })
  expect(post.mock.calls).toEqual([
    ['/codex/sessions/%E7%9B%AE%E5%BD%95%2Fapp%3F/search', { keyword, context: 35 }, { signal }],
    ['/sessions/search/global', { keyword, context: 35 }, { signal }]
  ])
  post.mockRestore()
})

it('uses the same escaped identity for details and resume, showing selectable text if clipboard is unavailable', async () => {
  const get = vi.spyOn(client, 'get').mockResolvedValue({ data: { messages: [] } })
  const post = vi.spyOn(client, 'post').mockResolvedValue({ data: { copyCommand: 'codex resume abc' } })
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('')
  await getSessionMessages('a/b', 'abc', 3, 30, 'asc', 'codex')
  await copySessionLaunchCommand('a/b', 'abc', 'codex')
  expect(get).toHaveBeenCalledWith('/codex/sessions/a%2Fb/abc/messages', { params: { page: 3, limit: 30, order: 'asc' } })
  expect(post).toHaveBeenCalledWith('/codex/sessions/a%2Fb/abc/launch')
  expect(prompt).toHaveBeenCalledWith(expect.any(String), 'codex resume abc')
  vi.restoreAllMocks()
})
