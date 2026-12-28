import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getSkillLibrary: vi.fn(),
  setSkillDistribution: vi.fn(),
  previewSkillMigration: vi.fn(),
  applySkillMigration: vi.fn(),
  getSkillMigrations: vi.fn(),
  restoreSkillMigration: vi.fn(),
  previewSkillUpdate: vi.fn(),
  getSharedSkillDetail: vi.fn(),
  refreshSkills: vi.fn(),
  getSkillRefreshTask: vi.fn(),
  getOmpSkillSettings: vi.fn(),
  updateOmpSkillSettings: vi.fn(),
  getSkillRepos: vi.fn(),
  addSkillRepo: vi.fn(),
  removeSkillRepo: vi.fn(),
  toggleSkillRepo: vi.fn(),
  updateSkillRepoAuth: vi.fn(),
  createCustomSkill: vi.fn(),
  createSkillWithFiles: vi.fn(),
  getSkillDetail: vi.fn(),
  toggleSkill: vi.fn()
}))

const messages = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))

vi.mock('../../api/skills', () => api)
vi.mock('../../api/config-registry', () => ({ importFromClaude: vi.fn() }))
vi.mock('../../composables/useEnabledCliPlatforms', () => ({
  useEnabledCliPlatforms: () => ({ byCapability: () => [
    { key: 'claude', label: 'Claude' }, { key: 'codex', label: 'Codex' },
    ...['gemini', 'omp', 'dsh'].map(key => ({ key, label: key }))
  ] })
}))
vi.mock('../../utils/message', () => ({
  default: { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
}))

import SkillLibraryPanel from '../SkillLibraryPanel.vue'
vi.mock('naive-ui', async () => {
  const actual = await vi.importActual('naive-ui')
  return {
    ...actual,
    useMessage: () => messages,
    NModal: { props: ['show'], template: '<section v-if="show"><slot /><slot name="footer" /></section>' },
    NSwitch: {
      props: ['value', 'loading', 'disabled'],
      emits: ['update:value'],
      template: '<button class="n-switch" :data-value="String(value)" :disabled="disabled" @click="$emit(\'update:value\', !value)"></button>'
    }
  }
})

function library(overrides = {}) {
  return {
    success: true,
    management: { enabled: true },
    platforms: [
      { key: 'claude', label: 'Claude' },
      { key: 'codex', label: 'Codex' }
    ],
    skills: [{
      controlKey: 'skill:claude:user:user:demo',
      name: 'Demo',
      directory: 'demo',
      description: 'Demo skill',
      platform: 'claude',
      targets: {
        claude: { enabled: true, status: 'native' },
        codex: { enabled: false, status: 'disabled' }
      }
    }],
    ...overrides
  }
}

async function createWrapper() {
  return mount(SkillLibraryPanel, {
    props: { inDrawer: false },
    global: {
      stubs: {
        SkillRepoManager: true,
        SkillCreateModal: true,
        SkillDetailDrawer: true,
        OmpSkillSettingsModal: true
      }
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getSkillLibrary.mockResolvedValue(library())
  api.setSkillDistribution.mockResolvedValue({ success: true, status: 'enabled' })
  api.refreshSkills.mockResolvedValue({ task: { id: 'task-1', status: 'succeeded' } })
  api.getSkillRefreshTask.mockResolvedValue({ task: { id: 'task-1', status: 'succeeded' } })
})

describe('SkillLibraryPanel unified distribution', () => {
  test('loads the unified library once without triggering a remote refresh', async () => {
    const wrapper = await createWrapper()
    await flushPromises()

    expect(api.getSkillLibrary).toHaveBeenCalledTimes(1)
    expect(api.refreshSkills).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Demo')
    const targets = wrapper.get('[role="group"][aria-label="Demo 的 CLI 分发开关"]')
    expect(targets.text()).toContain('Codex')
    expect(targets.text()).not.toContain('未分发')
    expect(targets.findAll('.n-switch').map(item => item.attributes('data-value'))).toEqual(['true', 'false'])
  })

  test('renders native targets as immutable and non-native targets as toggles', async () => {
    const wrapper = await createWrapper()
    await flushPromises()

    const switches = wrapper.findAll('.n-switch')
    expect(switches[0].attributes('disabled')).toBeDefined()
    expect(switches[1].attributes('disabled')).toBeUndefined()
    expect(switches[0].attributes('aria-label')).toContain('原生')
  })

  test('PUTs the source controlKey and destination platform when a distribution changes', async () => {
    const wrapper = await createWrapper()
    await flushPromises()

    await wrapper.findAll('.n-switch')[1].trigger('click')
    await flushPromises()

    expect(api.setSkillDistribution).toHaveBeenCalledWith('skill:claude:user:user:demo', 'codex', true)
    expect(messages.success).toHaveBeenCalled()
    // Any PUT is followed by a fresh library read so filesystem truth wins.
    expect(api.getSkillLibrary).toHaveBeenCalledTimes(2)
  })

  test.each([
    ['conflict', 'warning'],
    ['unsupported', 'error'],
    ['projection_failed', 'error']
  ])('never reports success for a refused status %s', async (status, level) => {
    api.setSkillDistribution.mockResolvedValue({ success: false, status, message: '拒绝原因' })
    const wrapper = await createWrapper()
    await flushPromises()

    await wrapper.findAll('.n-switch')[1].trigger('click')
    await flushPromises()

    expect(messages.success).not.toHaveBeenCalled()
    expect(messages[level]).toHaveBeenCalled()
    expect(api.getSkillLibrary).toHaveBeenCalledTimes(2)
  })

  test('reports an error instead of success when the request rejects', async () => {
    api.setSkillDistribution.mockRejectedValue(new Error('network down'))
    const wrapper = await createWrapper()
    await flushPromises()

    await wrapper.findAll('.n-switch')[1].trigger('click')
    await flushPromises()

    expect(messages.success).not.toHaveBeenCalled()
    expect(messages.error).toHaveBeenCalledWith(expect.stringContaining('network down'))
  })

  test('shows all five visible destinations and hides a configured destination with display turned off', async () => {
    const snapshot = library()
    for (const key of ['gemini', 'omp', 'dsh', 'custom']) {
      snapshot.platforms.push({ key, label: key })
      snapshot.skills[0].targets[key] = { enabled: false, status: key === 'custom' ? 'unsupported' : 'disabled' }
    }
    snapshot.skills.push({ ...snapshot.skills[0], name: 'Central', shared: true, controlKey: 'shared-skill:demo' })
    snapshot.skills[0].targetPaths = { claude: ['/private/skills/demo'] }
    api.getSkillLibrary.mockResolvedValue(snapshot)
    const wrapper = await createWrapper()
    await flushPromises()
    expect(wrapper.text()).not.toContain('/private/skills/demo')
    await wrapper.get('select[aria-label="技能来源"]').setValue('shared')
    expect(wrapper.findAll('.skill-detail-trigger').map(item => item.text())).toEqual(['Central'])
    await wrapper.get('select[aria-label="技能来源"]').setValue('claude')
    expect(wrapper.findAll('.skill-detail-trigger').map(item => item.text())).toEqual(['Demo'])
    expect(wrapper.findAll('.n-switch')).toHaveLength(5)
    await wrapper.findAll('.n-switch')[4].trigger('click')
    expect(api.setSkillDistribution).toHaveBeenCalledWith(snapshot.skills[0].controlKey, 'dsh', true)
  })

  test('search and distribution filters compose and can be cleared from no results', async () => {
    const wrapper = await createWrapper()
    await flushPromises()

    const search = wrapper.get('input[aria-label="搜索技能"]')
    const status = wrapper.get('select[aria-label="分发状态"]')
    await search.setValue('  demo  ')
    expect(wrapper.get('.skill-detail-trigger').text()).toBe('Demo')
    await status.setValue('distributed')
    expect(wrapper.find('.skill-detail-trigger').exists()).toBe(false)
    await wrapper.findAll('button').find(button => button.text() === '清除筛选').trigger('click')
    expect(search.element.value).toBe('')
    expect(status.element.value).toBe('all')
    expect(wrapper.get('.skill-detail-trigger').text()).toBe('Demo')
  })

  test('no-change scans stop, conflict-free scans still require confirmation and can skip groups', async () => {
    api.previewSkillMigration.mockResolvedValueOnce({ fingerprint: 'nothing', conflicts: [], groups: [] })
      .mockResolvedValueOnce({
        fingerprint: 'new', conflicts: [],
        groups: ['one', 'two'].map(id => ({ id, name: id, status: 'added', backupPaths: ['/cli/.ctx-skills-backup-*'] }))
      })
    api.applySkillMigration.mockResolvedValue({ success: true, backupPaths: ['/cli/.ctx-skills-backup-1'] })
    const wrapper = await createWrapper()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await flushPromises()
    await button('扫描新安装的技能').trigger('click')
    await flushPromises()
    expect(button('确认迁移')).toBeUndefined()
    await button('扫描新安装的技能').trigger('click')
    await flushPromises()
    expect(api.applySkillMigration).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('/cli/.ctx-skills-backup-*')
    await wrapper.findAll('input[type="checkbox"]')[1].setValue(false)
    await button('确认迁移').trigger('click')
    await flushPromises()
    expect(api.applySkillMigration).toHaveBeenCalledWith('new', {}, ['one'])
    expect(wrapper.text()).toContain('/cli/.ctx-skills-backup-1')
  })

  test('only updates a stale destination after showing and confirming its specific diff', async () => {
    const snapshot = library()
    snapshot.skills[0].targets.codex = { enabled: true, status: 'stale' }
    api.getSkillLibrary.mockResolvedValue(snapshot)
    api.previewSkillUpdate.mockResolvedValue({ fingerprint: 'checked', path: '/codex/demo', before: 'original', after: 'revised' })
    const wrapper = await createWrapper()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await flushPromises()
    await button('仓库与更新').trigger('click')
    expect(wrapper.get('[role="group"][aria-label="Demo 的 CLI 分发开关"]').text()).toContain('更新')
    await button('更新').trigger('click')
    await flushPromises()
    expect(api.setSkillDistribution).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('/codex/demo')
    expect(wrapper.text()).toContain('revised')
    await button('确认更新').trigger('click')
    expect(api.setSkillDistribution).toHaveBeenCalledWith(snapshot.skills[0].controlKey, 'codex', true, 'checked')
  })

  test('history is on demand; a conflict preserves the record and explains why restore stopped', async () => {
    api.getSkillMigrations.mockResolvedValue({ records: [
      { id: 'migration', status: 'applied', backupPaths: ['/backups/demo'], groups: [{ name: 'Demo', paths: ['/cli/demo'] }] }
    ] })
    api.restoreSkillMigration.mockRejectedValue(new Error('链接已变化'))
    const wrapper = await createWrapper()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await flushPromises()
    expect(api.getSkillMigrations).not.toHaveBeenCalled()
    await button('迁移记录').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('/backups/demo')
    await button('恢复原件').trigger('click')
    expect(api.restoreSkillMigration).not.toHaveBeenCalled()
    await button('确认恢复').trigger('click')
    await flushPromises()
    expect(api.restoreSkillMigration).toHaveBeenCalledWith('migration')
    expect(wrapper.text()).toContain('链接已变化')
  })

  test('the repository page refreshes only on demand and retries one failed source', async () => {
    api.refreshSkills.mockResolvedValueOnce({ task: {
      status: 'partial', failedRepos: [{ repoId: 'bad-repo', error: 'permission denied' }]
    } })
    const wrapper = await createWrapper()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await flushPromises()
    await button('仓库与更新').trigger('click')
    expect(api.refreshSkills).not.toHaveBeenCalled()
    const refreshMenu = wrapper.findAllComponents({ name: 'Dropdown' }).find(
      menu => menu.findAll('button').some(item => item.text() === '刷新远端')
    )
    refreshMenu.vm.$emit('select', 'codex')
    await flushPromises()
    expect(wrapper.text()).toContain('bad-repo')
    expect(wrapper.text()).toContain('permission denied')
    await button('仅重试此源').trigger('click')
    expect(api.refreshSkills).toHaveBeenNthCalledWith(1, 'codex', {})
    expect(api.refreshSkills).toHaveBeenLastCalledWith('codex', { repoId: 'bad-repo' })
  })

  test('no changes leave no active migration controls and report protected paths', async () => {
    api.previewSkillMigration.mockResolvedValueOnce({
      fingerprint: 'skipped', conflicts: [], groups: [],
      skipped: [{ path: '/external/link', reason: '外部链接' }]
    })
    const wrapper = await createWrapper()
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === '扫描新安装的技能').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('/external/link')
    expect(wrapper.text()).not.toContain('确认迁移')
    expect(api.applySkillMigration).not.toHaveBeenCalled()
  })

  test('a changed migration plan discards previous choices and requires another confirmation', async () => {
    api.previewSkillMigration.mockResolvedValueOnce({
      fingerprint: 'first', groups: [{ id: 'one', name: 'One', status: 'added' }]
    }).mockResolvedValueOnce({
      fingerprint: 'next', groups: [{ id: 'two', name: 'Two', status: 'conflict', candidates: [
        { id: 'codex', label: 'Codex', path: '/codex/two', content: 'second version' }
      ] }]
    })
    api.applySkillMigration.mockRejectedValueOnce({ response: { data: { status: 'plan_changed', message: '目录已变化' } } })
    const wrapper = await createWrapper()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await flushPromises()
    await button('扫描新安装的技能').trigger('click')
    await flushPromises()
    await button('确认迁移').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('目录已变化')
    expect(wrapper.text()).toContain('second version')
    expect(button('确认迁移').attributes('disabled')).toBeDefined()
    expect(api.applySkillMigration).toHaveBeenCalledTimes(1)
  })

  test('a project-independent error status cannot be announced as a successful distribution', async () => {
    api.setSkillDistribution.mockResolvedValue({ success: true, status: 'error', message: 'read failed' })
    const wrapper = await createWrapper()
    await flushPromises()
    await wrapper.findAll('.n-switch')[1].trigger('click')
    await flushPromises()
    expect(messages.success).not.toHaveBeenCalled()
    expect(messages.error).toHaveBeenCalled()
  })

  test('requires confirmation and a selected version before migrating same-name Skills', async () => {
    api.getSkillLibrary.mockResolvedValueOnce(library({ management: { enabled: false } }))
    api.previewSkillMigration.mockResolvedValue({
      fingerprint: 'plan-1', conflicts: [{ id: 'demo', name: 'Demo', candidates: [
        { id: 'c1', label: 'Claude', path: '/claude/demo' },
        { id: 'c2', label: 'Codex', path: '/codex/demo' }
      ] }]
    })
    api.applySkillMigration.mockResolvedValue({ success: true, backupPaths: ['/backups'] })
    const wrapper = await createWrapper()
    await flushPromises()
    expect(api.previewSkillMigration).not.toHaveBeenCalled()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    expect(button('确认迁移')).toBeUndefined()
    await button('扫描新安装的技能').trigger('click')
    await flushPromises()
    expect(button('确认迁移').attributes('disabled')).toBeDefined()
    expect(api.applySkillMigration).not.toHaveBeenCalled()
    await wrapper.findAll('input[type="radio"]')[1].setValue(true)
    await button('确认迁移').trigger('click')
    await flushPromises()
    expect(api.applySkillMigration).toHaveBeenCalledWith('plan-1', { demo: 'c2' }, ['demo'])
    expect(wrapper.text()).toContain('扫描新安装的技能')
  })
})
