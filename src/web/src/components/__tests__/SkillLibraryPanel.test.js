import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  getSkillLibrary: vi.fn(),
  setSkillDistribution: vi.fn(),
  setSkillTrust: vi.fn(),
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
vi.mock('../../utils/message', () => ({
  default: { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
}))

import SkillLibraryPanel from '../SkillLibraryPanel.vue'
vi.mock('naive-ui', async () => {
  const actual = await vi.importActual('naive-ui')
  return {
    ...actual,
    useMessage: () => messages,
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
      trust: 'approved',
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
  api.setSkillTrust.mockResolvedValue({ success: true, trust: 'approved' })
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
    expect(wrapper.text()).toContain('Claude')
    expect(wrapper.text()).toContain('Codex')
    expect(wrapper.findAll('.n-switch')).toHaveLength(2)
  })

  test('renders native targets as immutable and non-native targets as toggles', async () => {
    const wrapper = await createWrapper()
    await flushPromises()

    const switches = wrapper.findAll('.n-switch')
    expect(switches[0].attributes('disabled')).toBeDefined()
    expect(switches[1].attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('原生')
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
    ['needs_approval', 'warning'],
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

  test('approves pending trust rows through the platform-scoped trust endpoint', async () => {
    api.getSkillLibrary.mockResolvedValue(library({
      skills: [{
        controlKey: 'skill:claude:user:user:demo',
        name: 'Demo',
        directory: 'demo',
        description: 'Demo skill',
        platform: 'claude',
        trust: 'pending',
        targets: {
          claude: { enabled: false, status: 'needs_approval' },
          codex: { enabled: false, status: 'disabled' }
        }
      }]
    }))
    const wrapper = await createWrapper()
    await flushPromises()

    await wrapper.findAll('button').find(button => button.text() === '审批').trigger('click')
    await flushPromises()

    expect(api.setSkillTrust).toHaveBeenCalledWith('skill:claude:user:user:demo', 'approved', 'claude', {})
    expect(messages.success).toHaveBeenCalled()
  })
})
