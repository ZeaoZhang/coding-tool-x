import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const { getPlatforms, getUIConfig } = vi.hoisted(() => ({
  getPlatforms: vi.fn(),
  getUIConfig: vi.fn()
}))

vi.mock('../../api/platforms', () => ({ getPlatforms }))
vi.mock('../../api/ui-config', () => ({
  getUIConfig,
  saveUIConfig: vi.fn(),
  updateUIConfigKey: vi.fn(),
  updateNestedUIConfig: vi.fn()
}))

import router from '../index'

describe('CLI route guard', () => {
  beforeEach(async () => {
    setActivePinia(createPinia())
    getPlatforms.mockReset()
    getUIConfig.mockReset()
    getPlatforms.mockResolvedValue([
      { key: 'alpha-cli', label: 'Alpha CLI', capabilities: { projects: true, sessions: true } },
      { key: 'skill-only', label: 'Skills', capabilities: { skills: true } },
      { key: 'disabled', enabled: false, capabilities: { projects: true } },
      { key: 'beta-cli', label: 'Beta CLI', capabilities: { projects: true, sessions: true } }
    ])
    getUIConfig.mockResolvedValue({
      success: true,
      config: { enabledCliPlatforms: ['beta-cli'] }
    })
    await router.push('/analytics')
  })

  it('allows a registered platform', async () => {
    await router.push('/cli/beta-cli')

    expect(router.currentRoute.value.name).toBe('cli-projects')
    expect(router.currentRoute.value.params.platform).toBe('beta-cli')
    expect(getPlatforms).toHaveBeenCalledTimes(1)
  })

  it('opens a hidden platform via a saved link without changing the navigation preference', async () => {
    await router.push('/cli/alpha-cli')
    expect(router.currentRoute.value.name).toBe('cli-projects')
    expect(router.currentRoute.value.params.platform).toBe('alpha-cli')
  })

  it.each(['disabled', 'skill-only', 'missing-cli'])('explains unavailable project links for %s', async key => {
    await router.push(`/cli/${key}`)
    expect(router.currentRoute.value.name).toBe('unavailable')
    expect(router.currentRoute.value.params.platform).toBe(key)
  })

  it('keeps the monitor as the landing page for existing settings without a preference', async () => {
    await router.push('/')
    expect(router.currentRoute.value.name).toBe('monitor')
  })
})
