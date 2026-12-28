import { createRouter, createWebHistory } from 'vue-router'
import { useUIConfig } from '../composables/useUIConfig'
import { usePlatformStore } from '../stores/platforms'
import { getRoutePlatform } from '../config/platformCatalog'

const Home = () => import('../views/Home.vue')
const Workbench = () => import('../views/Workbench.vue')
const ProjectList = () => import('../views/ProjectList.vue')
const SessionList = () => import('../views/SessionList.vue')
const WorkspaceManager = () => import('../views/WorkspaceManager.vue')
const ConfigTemplates = () => import('../views/ConfigTemplates.vue')
const SkillManager = () => import('../views/SkillManager.vue')
const Analytics = () => import('../views/Analytics.vue')
const PluginManager = () => import('../views/PluginManager.vue')
const LEGACY_PLATFORM_KEYS = ['claude', 'codex', 'gemini', 'opencode', 'omp']

function createLegacyRedirectRoutes() {
  return LEGACY_PLATFORM_KEYS.flatMap((platform) => [
    {
      path: `/${platform}`,
      name: `${platform}-projects-legacy`,
      redirect: { name: 'cli-projects', params: { platform } }
    },
    {
      path: `/${platform}/sessions/:projectName`,
      name: `${platform}-sessions-legacy`,
      redirect: to => ({
        name: 'cli-sessions',
        params: { platform, projectName: to.params.projectName }
      })
    }
  ])
}

const routes = [
  { path: '/', name: 'home', redirect: () => {
    const { uiConfig } = useUIConfig()
    return { name: uiConfig.value.startPage === 'workbench' ? 'workbench' : 'monitor' }
  } },
  { path: '/workbench', name: 'workbench', component: Workbench },
  { path: '/sessions', name: 'sessions', component: Workbench, props: { sessionsOnly: true } },
  { path: '/monitor', name: 'monitor', component: Home },
  { path: '/connections', name: 'connections', component: () => import('../views/Connections.vue') },
  { path: '/mcp', name: 'mcp', component: () => import('../views/McpManager.vue') },
  { path: '/prompts', name: 'prompts', component: () => import('../views/PromptsManager.vue') },
  { path: '/restore', name: 'restore', component: () => import('../views/Restore.vue') },
  { path: '/unavailable/:platform', name: 'unavailable', component: () => import('../views/Unavailable.vue') },
  {
    path: '/cli/:platform',
    name: 'cli-projects',
    component: ProjectList,
    meta: { requiresCli: true }
  },
  {
    path: '/cli/:platform/sessions/:projectName',
    name: 'cli-sessions',
    component: SessionList,
    props: true,
    meta: { requiresCli: true }
  },
  ...createLegacyRedirectRoutes(),
  {
    path: '/workspaces',
    name: 'workspaces',
    component: WorkspaceManager
  },
  {
    path: '/config-templates',
    name: 'config-templates',
    component: ConfigTemplates
  },
  {
    path: '/skills',
    name: 'skills',
    component: SkillManager
  },
  {
    path: '/plugins',
    name: 'plugins',
    component: PluginManager
  },
  {
    path: '/analytics',
    name: 'analytics',
    component: Analytics
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]


const router = createRouter({
  history: createWebHistory(),
  routes
})

router.beforeEach(async (to) => {
  if (to.meta.requiresCli !== true) return true

  const platform = getRoutePlatform(to)
  const store = usePlatformStore()
  await store.load()
  const capability = to.name === 'cli-sessions' ? 'sessions' : 'projects'
  // Hiding a navigation shortcut must not invalidate a bookmarked project.
  if (!store.error && store.get(platform)?.enabled && store.hasCapability(platform, capability)) return true
  return { name: 'unavailable', params: { platform }, query: { from: to.fullPath } }
})
export { getRoutePlatform }
export default router
