import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getSkillLibrary: vi.fn(),
  setSkillDistribution: vi.fn(),
  previewSkillMigration: vi.fn(),
  applySkillMigration: vi.fn(),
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
    { key: 'gemini', label: 'Gemini' }, { key: 'omp', label: 'OMP' },
    { key: 'dsh', label: 'DSH' }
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
    const footer = wrapper.get('.library-targets')
    expect(footer.text()).toBe('ClaudeCodex')
    expect(footer.findAll('.n-switch').map(item => item.attributes('data-value'))).toEqual(['true', 'false'])
  })

  test('exposes DSH after four enabled targets and hides disabled CLI skills', async () => {
    const data = library()
    data.platforms.push(
      { key: 'gemini', label: 'Gemini' }, { key: 'omp', label: 'OMP' },
      { key: 'dsh', label: 'DSH' }, { key: 'opencode', label: 'OpenCode' }
    )
    const [skill] = data.skills
    skill.targets = Object.fromEntries(data.platforms.map(({ key }) => [
      key, { enabled: key === 'opencode', status: key === 'opencode' ? 'enabled' : 'disabled' }
    ]))
    data.skills.push({ ...skill, name: 'Hidden skill', platform: 'opencode', controlKey: 'hidden' })
    api.getSkillLibrary.mockResolvedValue(data)
    const wrapper = await createWrapper()
    await flushPromises()

    expect(wrapper.text()).not.toContain('Hidden skill')
    expect(wrapper.text()).not.toContain('OpenCode')
    expect(wrapper.get('.skill-library-card').classes()).not.toContain('is-enabled')
    await wrapper.get('.library-targets [aria-label$="分发到 DSH"]').trigger('click')
    await flushPromises()
    expect(api.setSkillDistribution).toHaveBeenCalledWith(skill.controlKey, 'dsh', true)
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

  test('requires confirmation and a selected version before migrating same-name Skills', async () => {
    api.getSkillLibrary.mockResolvedValueOnce(library({ management: { enabled: false } }))
    api.previewSkillMigration.mockResolvedValue({
      fingerprint: 'plan-1', conflicts: [
        { id: 'demo', name: 'Demo', candidates: [
          { id: 'c1', platform: 'claude', label: 'Claude', path: '/claude/demo' },
          { id: 'c2', platform: 'codex', label: 'Codex', path: '/codex/demo' }
        ] },
        { id: 'other', name: 'Other', candidates: [
          { id: 'o1', platform: 'claude', label: 'Claude', path: '/claude/other' },
          { id: 'o2', platform: 'omp', label: 'OMP', path: '/omp/other' }
        ] }
      ]
    })
    api.applySkillMigration.mockResolvedValue({ success: true, backupPaths: ['/backups'] })
    const wrapper = await createWrapper()
    await flushPromises()
    expect(api.previewSkillMigration).not.toHaveBeenCalled()
    const button = text => wrapper.findAll('button').find(item => item.text() === text)
    await button('检查并统一管理').trigger('click')
    await flushPromises()
    expect(button('确认迁移').attributes('disabled')).toBeDefined()
    expect(api.applySkillMigration).not.toHaveBeenCalled()
    await button('优先 Codex').trigger('click')
    const radios = wrapper.findAll('input[type="radio"]')
    expect(radios[1].element.checked).toBe(true)
    expect(button('确认迁移').attributes('disabled')).toBeDefined()
    await radios[2].setValue(true)
    await button('确认迁移').trigger('click')
    await flushPromises()
    expect(api.applySkillMigration).toHaveBeenCalledWith('plan-1', { demo: 'c2', other: 'o1' })
    expect(wrapper.text()).toContain('扫描新安装的技能')
  })
})
