import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'

enableAutoUnmount(afterEach)

vi.mock('../../composables/useUIConfig', () => ({
  useUIConfig: () => ({ uiConfig: { value: {} } })
}))

const api = vi.hoisted(() => ({
  getSkills: vi.fn(),
  refreshSkills: vi.fn(),
  getSkillRefreshTask: vi.fn(),
  previewSkillUpdate: vi.fn(),
  setSkillDistribution: vi.fn(),
  toggleSkill: vi.fn()
}))

vi.mock('../../api/skills', () => ({
  getSkills: api.getSkills,
  refreshSkills: api.refreshSkills,
  getSkillRefreshTask: api.getSkillRefreshTask,
  previewSkillUpdate: api.previewSkillUpdate,
  setSkillDistribution: api.setSkillDistribution,
  toggleSkill: api.toggleSkill
}))

vi.mock('../../api/project-config', () => ({
  setProjectSkillEnabled: vi.fn()
}))

vi.mock('naive-ui', async () => {
  const actual = await vi.importActual('naive-ui')
  return {
    ...actual,
    useMessage: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() })
  }
})

vi.mock('vue-router', () => ({
  useRoute: () => ({ meta: { channel: 'codex' } })
}))

import SkillsPanel from '../SkillsPanel.vue'

beforeEach(() => {
  api.getSkills.mockReset()
  api.getSkills.mockResolvedValue({
    success: true,
    skills: [],
    refresh: { state: 'never_fetched', taskId: null, fetchedAt: null, error: null }
  })
})

it('loads Skills with project scope and cwd', async () => {
  mount(SkillsPanel, {
    props: {
      inDrawer: true,
      drawerVisible: true,
      platform: 'codex',
      projectPath: '/tmp/project',
      scope: 'project'
    },
    global: {
      stubs: {
        SkillRepoManager: true,
        SkillCreateModal: true,
        SkillDetailDrawer: true,
        OmpSkillSettingsModal: true
      }
    }
  })

  await vi.waitFor(() => expect(api.getSkills).toHaveBeenCalledWith('codex', {
    cwd: '/tmp/project',
    scope: 'project'
  }))
})

it('separates current project entries from inherited user skills and names overridden paths', async () => {
  api.getSkills.mockResolvedValueOnce({ success: true, skills: [
    { key: 'project', name: 'Project demo', sourceScope: 'project', shadowedSources: [{ sourcePath: '/user/demo/SKILL.md' }] },
    { key: 'user', name: 'User demo', sourceScope: 'user' }
  ] })
  const wrapper = mount(SkillsPanel, {
    props: { platform: 'codex', projectPath: '/tmp/project', scope: 'project' },
    global: { stubs: { SkillRepoManager: true, SkillCreateModal: true, SkillDetailDrawer: true, OmpSkillSettingsModal: true } }
  })
  await vi.waitFor(() => expect(wrapper.text()).toContain('Project demo'))
  expect(wrapper.text()).toContain('/user/demo/SKILL.md')
  await wrapper.get('select[aria-label="技能来源"]').setValue('project')
  expect(wrapper.text()).toContain('Project demo')
  expect(wrapper.text()).not.toContain('User demo')
})

it('reviews a project update and only changes that project after confirmation', async () => {
  api.getSkills.mockResolvedValueOnce({ success: true, skills: [
    { controlKey: 'demo', name: 'Demo', directory: 'demo', sourceScope: 'project', updateAvailable: true, enabled: true }
  ] })
  api.previewSkillUpdate.mockResolvedValue({ fingerprint: 'plan', before: 'old', after: 'new', path: '/tmp/project/.codex/skills/demo' })
  api.setSkillDistribution.mockResolvedValue({ success: true, status: 'enabled' })
  const wrapper = mount(SkillsPanel, {
    props: { platform: 'codex', projectPath: '/tmp/project', scope: 'project' },
    global: { stubs: { SkillRepoManager: true, SkillCreateModal: true, SkillDetailDrawer: true, OmpSkillSettingsModal: true } }
  })
  const button = text => wrapper.findAll('button').find(item => item.text() === text)
  await vi.waitFor(() => expect(button('预览更新')).toBeDefined())
  await button('预览更新').trigger('click')
  await vi.waitFor(() => expect(wrapper.text()).toContain('/tmp/project/.codex/skills/demo'))
  expect(api.setSkillDistribution).not.toHaveBeenCalled()
  await button('确认更新').trigger('click')
  expect(api.setSkillDistribution).toHaveBeenCalledWith('demo', 'codex', true, 'plan', { scope: 'project', cwd: '/tmp/project' })
})
