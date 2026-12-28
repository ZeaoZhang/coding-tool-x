import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn()
}))

vi.mock('../client', () => ({
  client: mocks
}))

import { applySkillMigration, getSkillLibrary, restoreSkillMigration, setSkillDistribution } from '../skills'

beforeEach(() => {
  mocks.get.mockReset()
  mocks.put.mockReset()
  mocks.get.mockResolvedValue({
    data: {
      success: true,
      platforms: [{ key: 'claude', label: 'Claude' }],
      skills: []
    }
  })
  mocks.put.mockResolvedValue({ data: { success: true, status: 'enabled' } })
})

it('loads the user-scope unified skill library', async () => {
  const result = await getSkillLibrary()

  expect(mocks.get).toHaveBeenCalledWith('/skills/library', {
    params: { scope: 'user' }
  })
  expect(result).toEqual({
    success: true,
    platforms: [{ key: 'claude', label: 'Claude' }],
    skills: []
  })
})

it('sends the source controlKey and destination platform to the distribution endpoint', async () => {
  const result = await setSkillDistribution('skill:claude:user:user:demo', 'codex', true)

  expect(mocks.put).toHaveBeenCalledWith('/skills/distribution', {
    controlKey: 'skill:claude:user:user:demo',
    platform: 'codex',
    enabled: true
  })
  expect(result).toEqual({ success: true, status: 'enabled' })
})

it('does not drop an explicit empty group selection or accept client restore paths', async () => {
  await applySkillMigration('plan', {}, [])
  expect(mocks.put).toHaveBeenCalledWith('/skills/library/migration', {
    fingerprint: 'plan', selections: {}, selectedGroupIds: []
  })
  await restoreSkillMigration('record')
  expect(mocks.put).toHaveBeenLastCalledWith('/skills/library/migrations/record/restore')
})

it('keeps confirmation scoped to the reviewed project and target', async () => {
  await setSkillDistribution('project-only', 'codex', true, 'reviewed', { scope: 'project', cwd: '/tmp/project' })
  expect(mocks.put).toHaveBeenCalledWith('/skills/distribution', {
    controlKey: 'project-only', platform: 'codex', enabled: true, fingerprint: 'reviewed',
    scope: 'project', cwd: '/tmp/project'
  })
})
