import { computed, onScopeDispose, reactive, ref, shallowReactive, watch } from 'vue'
import { getProjects } from '../api/projects'
import { getRecentSessions, getSessions, searchSessions, searchSessionsGlobally } from '../api/sessions'
import { usesLegacyPlatformApi } from '../api/platforms'

// Only the built-in API manifests declare recent, search, messages and launch.
// A generic listSessions capability alone is not evidence for these operations.
export function supportsSessionActions(platform) {
  return (platform.key === 'dsh' || usesLegacyPlatformApi(platform.key)) && platform.capabilities.sessions === true
}

export function projectPath(row) {
  const path = row.directory || row.projectFullPath || row.projectRoot
  return typeof path === 'string' && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) ? path : ''
}

function groupKey(row) {
  const path = projectPath(row)
  // Do not infer equivalence by basename, case folding or a guessed path.
  if (path && !/(^|[\\/])\.{1,2}([\\/]|$)/.test(path) && path !== '/') return path
  return JSON.stringify([row.platform, row.projectName])
}

function sessionRow(platform, item, project, aliases) {
  const projectName = project?.name ?? item.projectName ?? item.projectHash
  const id = JSON.stringify([platform, projectName, item.sessionId])
  const time = new Date(item.updatedAt || item.mtime || 0).getTime() || 0
  return {
    ...item, id, time, platform, projectName,
    projectDisplayName: item.projectDisplayName || project?.displayName || projectName,
    projectFullPath: item.projectFullPath || item.projectRoot || project?.fullPath || project?.path,
    alias: aliases?.[item.sessionId] || item.alias
  }
}

function matches(row, term) {
  return [row.alias, row.title, row.firstMessage, row.summary, row.sessionId, row.projectName,
    row.projectDisplayName, projectPath(row), row.gitBranch].some(value => value?.toLocaleLowerCase().includes(term))
}

function lane() {
  return shallowReactive({ rows: [], pending: true, failed: false, unsupported: false, meta: {} })
}

async function runPool(items, limit, work) {
  let cursor = 0
  async function worker() {
    while (cursor < items.length) await work(items[cursor++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

export function useWorkbenchSessions({ scope, query, full, project, group, favorites }) {
  const sources = shallowReactive(new Map())
  const term = computed(() => query.value.trim())
  const expanded = computed(() => full.value || Boolean(term.value))
  const timers = new Map()
  const aliasEdits = reactive(new Map())
  const limit = ref(50)
  let disposed = false

  // Keep metadata and body independent: typing never restarts a project inventory,
  // and a slow search never blocks rendering a recent title or another source.
  async function load(platform, kind, fresh = false, attempt = 0, signal) {
    const { key } = platform
    const state = sources.get(key)
    if (!state || disposed || signal?.aborted) return
    const task = lane()
    const previous = state[kind]
    if (previous) {
      task.rows = previous.rows
      task.meta = previous.meta
      clearTimeout(timers.get(previous))
      timers.delete(previous)
    }
    state[kind] = task
    const active = () => !disposed && !signal?.aborted && sources.get(key)?.[kind] === task
    const currentProject = project.value
    const raw = term.value
    const accept = (data, info) => {
      const meta = data.meta || {}
      if (kind !== 'list' || meta.error || meta.refreshing || meta.stale) task.meta = meta
      if (meta.error) task.failed = true
      return data.sessions.map(item => sessionRow(key, item, info, data.aliases))
    }
    try {
      let rows
      if (kind === 'recent') {
        const data = await getRecentSessions(5, key, { fresh })
        rows = accept(data)
      } else if (kind === 'body') {
        const data = currentProject
          ? await searchSessions(currentProject.name, raw, 35, key, { signal })
          : await searchSessionsGlobally(raw, 35, key, { signal })
        rows = accept(data, currentProject)
      } else {
        const data = currentProject ? { projects: [currentProject] } : await getProjects(key, { fresh })
        if (!active()) return
        task.meta = data.meta || {}
        task.failed = Boolean(task.meta.error)
        rows = []
        await runPool(data.projects, 2, async info => {
          if (!active()) return
          try {
            const list = await getSessions(info.name, key)
            if (active()) {
              const batch = accept(list, info)
              for (const row of batch) rows.push(row)
              if (!task.rows.length && batch.length) task.rows = batch
            }
          } catch {
            task.failed = true
          }
        })
      }
      if (!active()) return
      if (rows.length || !task.meta.refreshing) task.rows = rows
      if (task.meta.refreshing) {
        if (attempt < 12) {
          timers.set(task, setTimeout(() => {
            timers.delete(task)
            if (active()) load(platform, kind, false, attempt + 1, signal)
          }, Math.min(1500 * (attempt + 1), 10000)))
        } else {
          task.failed = true
        }
      }
    } catch (error) {
      if (!active()) return
      task.unsupported = error.data?.error?.code === 'unsupported'
      task.failed = !task.unsupported
    } finally {
      task.pending = false
    }
  }

  function loadMetadata(platform, fresh = false) {
    const state = sources.get(platform.key)
    if (!state || disposed) return
    const tasks = []
    if (!project.value && supportsSessionActions(platform) && (fresh || !state.recent)) tasks.push(load(platform, 'recent', fresh))
    if (expanded.value && (project.value || platform.capabilities.projects) && (fresh || !state.list)) tasks.push(load(platform, 'list', fresh))
    return Promise.all(tasks)
  }

  watch([scope, project, expanded], ([platforms, current], old) => {
    if (old[1] !== current) sources.clear()
    const keys = new Set(platforms.map(p => p.key))
    for (const key of sources.keys()) if (!keys.has(key)) sources.delete(key)
    for (const p of platforms) if (!sources.has(p.key)) sources.set(p.key, shallowReactive({}))
    runPool(platforms, 3, p => sources.has(p.key) && loadMetadata(p))
  }, { immediate: true })

  let searchSignal
  watch([scope, project, term], ([platforms, , value], _, cleanup) => {
    const controller = new AbortController()
    searchSignal = controller.signal
    const searchable = []
    for (const platform of platforms) {
      const state = sources.get(platform.key)
      state.body = null
      if (value && supportsSessionActions(platform)) {
        state.body = lane()
        searchable.push(platform)
      }
    }
    const timer = searchable.length && setTimeout(() => {
      runPool(searchable, 3, p => load(p, 'body', false, 0, controller.signal))
    }, 250)
    cleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  }, { immediate: true })

  function retry(platform) {
    const state = sources.get(platform.key)
    for (const [kind, task] of Object.entries(state)) {
      if (task?.failed || task?.meta.stale && !task.meta.refreshing) load(platform, kind, true, 0, kind === 'body' ? searchSignal : undefined)
    }
  }

  function refresh() {
    return runPool(scope.value, 3, async p => {
      if (!sources.has(p.key)) return
      await loadMetadata(p, true)
      if (sources.get(p.key)?.body) await load(p, 'body', true, 0, searchSignal)
    })
  }

  const statuses = computed(() => scope.value.map(platform => {
    const state = sources.get(platform.key) || {}
    const tasks = [state.recent, expanded.value && state.list, state.body].filter(Boolean)
    const failed = tasks.some(t => t.failed || t.meta.stale && !t.meta.refreshing)
    const pending = tasks.some(t => t.pending || t.meta.refreshing && !t.failed) || (!tasks.length && supportsSessionActions(platform))
    const unsupported = !supportsSessionActions(platform) || tasks.some(t => t.unsupported)
    const generated = tasks.find(t => t.meta.stale && t.meta.generatedAt)?.meta.generatedAt
    const partial = tasks.some(t => t.rows.length)
    const label = failed ? (partial ? '部分可用' : '读取失败') : pending ? '索引中' : unsupported ? '不支持消息搜索' : '就绪'
    return { platform, pending, failed, label, generated }
  }))
  const loading = computed(() => statuses.value.some(s => s.pending))
  const rows = computed(() => {
    const result = new Map()
    const needle = term.value.toLocaleLowerCase()
    for (const state of sources.values()) {
      const hits = state.body?.rows.length ? new Set(state.body.rows.map(row => row.id)) : null
      for (const task of [state.recent, expanded.value && state.list, state.body]) {
        if (!task) continue
        for (const item of task.rows) {
          const row = aliasEdits.has(item.id) ? { ...item, alias: aliasEdits.get(item.id) } : item
          if (needle && !hits?.has(row.id) && !matches(row, needle)) continue
          if (favorites.value && !favorites.value(row)) continue
          const existing = result.get(row.id)
          if (!existing) result.set(row.id, row)
          else if (task === state.body) result.set(row.id, { ...existing, matches: row.matches, matchCount: row.matchCount })
        }
      }
    }
    return Array.from(result.values()).sort((a, b) => b.time - a.time)
  })
  watch([term, group, scope, favorites], () => { limit.value = 50 })
  const groups = computed(() => {
    const map = new Map()
    for (const row of rows.value.slice(0, expanded.value ? limit.value : 5)) {
      const key = group.value ? groupKey(row) : 'recent'
      if (!map.has(key)) map.set(key, { key, label: projectPath(row) || `${row.projectName} · ${row.platform}`, rows: [] })
      map.get(key).rows.push(row)
    }
    return Array.from(map.values())
  })
  onScopeDispose(() => {
    disposed = true
    for (const timer of timers.values()) clearTimeout(timer)
  })
  return { rows, groups, statuses, loading, term, expanded, limit, aliasEdits, retry, refresh }
}
