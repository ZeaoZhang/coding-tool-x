<template>
  <div class="plugins-panel" :class="{ 'in-drawer': inDrawer }">
    <header class="plugin-toolbar">
      <div class="plugin-heading">
        <n-button v-if="!inDrawer && !hideBack" quaternary aria-label="返回" @click="$emit('back')">
          <template #icon><n-icon><ArrowBackOutline /></n-icon></template>
        </n-button>
        <h1 v-if="!inDrawer">插件管理</h1>
        <select v-if="!fixedContext && pluginPlatforms.length" :value="currentPlatform"
          aria-label="插件平台" class="resource-select plugin-platform-select"
          @change="selectedPlatform = $event.target.value">
          <option v-for="item in pluginPlatforms" :key="item.key" :value="item.key">{{ item.label }}</option>
        </select>
        <span v-else-if="currentPlatform" class="plugin-platform">{{ currentPlatformLabel }}</span>
      </div>
      <div v-if="supportsCurrentPlatform" class="plugin-toolbar-actions">
        <n-button v-if="canManageRepos" aria-haspopup="dialog" @click="showRepoManager = true">
          <template #icon><n-icon><GitBranchOutline /></n-icon></template>
          仓库
        </n-button>
        <n-button v-if="canImport" :loading="pendingWrites.has(importKey)" @click="handleImport">
          <template #icon><n-icon><CloudDownloadOutline /></n-icon></template>
          导入
        </n-button>
        <n-button :loading="loading || marketLoading" @click="refresh">
          <template #icon><n-icon><RefreshOutline /></n-icon></template>
          刷新
        </n-button>
      </div>
    </header>

    <div v-if="canManage" class="plugin-filters">
      <n-input
        v-model:value="searchQuery"
        placeholder="搜索插件名称或描述"
        :input-props="{ 'aria-label': '搜索插件' }"
        clearable
        class="plugin-search"
      >
        <template #prefix><n-icon><SearchOutline /></n-icon></template>
      </n-input>
      <select v-model="filterStatus" aria-label="安装状态" class="resource-select">
        <option value="all">全部状态</option>
        <option value="installed">已安装</option>
        <option value="uninstalled">未安装</option>
      </select>
    </div>

    <section class="plugin-content" aria-label="插件列表" :aria-busy="loading">
      <n-spin :show="loading">
        <p v-if="loadError" class="plugin-feedback" role="alert">{{ loadError }}</p>
        <p v-else-if="marketLoading" class="plugin-feedback" role="status">正在加载市场插件…</p>
        <p v-else-if="marketError" class="plugin-feedback" role="alert">{{ marketError }}</p>
        <ul v-if="filteredPlugins.length" class="plugin-list" aria-label="插件" role="list">
          <PluginCard
            v-for="plugin in filteredPlugins"
            :key="plugin.key"
            :plugin="plugin"
            :readonly="plugin.readonly || (!capabilities.install && !capabilities.uninstall && !plugin.toggleable)"
            :can-install="capabilities.install"
            :can-uninstall="capabilities.uninstall"
            :installing="pendingWrites.get(plugin.key) === 'install'"
            :uninstalling="pendingWrites.get(plugin.key) === 'uninstall'"
            :toggling="pendingWrites.get(plugin.key) === 'toggle'"
            @toggle="handleToggle"
            @install="handleInstall"
            @uninstall="handleUninstall"
            @click="handleCardClick"
          />
        </ul>
        <div v-else-if="showEmptyState" class="plugin-empty">
          <n-empty :description="emptyText">
            <template #icon><n-icon><ExtensionPuzzleOutline /></n-icon></template>
            <template v-if="canManage && (hasFilters || (canManageRepos && !plugins.length))" #extra>
              <n-button v-if="hasFilters" size="small" @click="clearFilters">清除筛选</n-button>
              <n-button v-else size="small" aria-haspopup="dialog" @click="showRepoManager = true">配置仓库源</n-button>
            </template>
          </n-empty>
        </div>
      </n-spin>
    </section>

    <PluginRepoManager
      v-if="canManageRepos"
      v-model:visible="showRepoManager"
      :platform="currentPlatform"
      :project-path="props.projectPath"
      :capabilities="capabilities"
      @updated="loadData"
    />
    <PluginDetailDrawer
      v-model:visible="detailDrawerVisible"
      :plugin="selectedPlugin"
      :platform="currentPlatform"
    />
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { NButton, NIcon, NInput, NSpin, NEmpty, useMessage } from 'naive-ui'
import { ArrowBackOutline, GitBranchOutline, RefreshOutline, SearchOutline, ExtensionPuzzleOutline, CloudDownloadOutline } from '@vicons/ionicons5'
import { getPlugins, getMarketPlugins, getPluginCapabilities, installPlugin, uninstallPlugin, syncPluginRepos, togglePlugin } from '../api/plugins'
import { importFromClaude } from '../api/config-registry'
import PluginCard from './PluginCard.vue'
import PluginRepoManager from './PluginRepoManager.vue'
import PluginDetailDrawer from './PluginDetailDrawer.vue'
import { getPlatformConfig } from '../config/platforms'
import { usePlatformStore } from '../stores/platforms'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'
import { getRoutePlatform } from '../config/platformCatalog'

const props = defineProps({
  inDrawer: { type: Boolean, default: false },
  hideBack: { type: Boolean, default: false },
  drawerVisible: { type: Boolean, default: false },
  platform: { type: String, default: '' },
  projectPath: { type: String, default: '' }
})

defineEmits(['back', 'updated'])

const route = useRoute()
const platformStore = usePlatformStore()
const message = useMessage()
const loading = ref(false)
const marketLoading = ref(false)
const loadError = ref('')
const marketError = ref('')
const plugins = ref([])
const searchQuery = ref('')
const filterStatus = ref('all')
const showRepoManager = ref(false)
const detailDrawerVisible = ref(false)
const selectedPlugin = ref(null)
const pendingWrites = ref(new Map())
const importKey = Symbol('import')
const selectedPlatform = ref('')
let loadRequestId = 0
const capabilities = ref({})
const { byCapability } = useEnabledCliPlatforms()
const pluginPlatforms = computed(() => byCapability('plugins'))
const managedPluginPlatforms = computed(() => pluginPlatforms.value.map(platform => platform.key))
const fixedContext = computed(() => Boolean(props.platform || props.projectPath))
const active = computed(() => !props.inDrawer || props.drawerVisible)
const routePlatform = computed(() => {
  const query = route.query.platform
  return String((Array.isArray(query) ? query[0] : query) || getRoutePlatform(route)).trim().toLowerCase()
})

watch(routePlatform, () => { selectedPlatform.value = '' })
watch(managedPluginPlatforms, keys => {
  if (selectedPlatform.value && !keys.includes(selectedPlatform.value)) {
    selectedPlatform.value = keys[0] || ''
  }
})

const currentPlatform = computed(() => {
  if (fixedContext.value) return (props.platform || routePlatform.value).trim().toLowerCase()
  const requested = selectedPlatform.value || routePlatform.value
  const keys = managedPluginPlatforms.value
  return keys.includes(requested) ? requested : keys[0] || ''
})
const supportsCurrentPlatform = computed(() =>
  active.value && managedPluginPlatforms.value.includes(currentPlatform.value))
const canManage = computed(() => supportsCurrentPlatform.value && capabilities.value.supportsPlugins === true)
const canManageRepos = computed(() => canManage.value && capabilities.value.repositories)
const canImport = computed(() => canManage.value && currentPlatform.value === 'claude' && capabilities.value.import)

const currentPlatformLabel = computed(() => {
  const platform = platformStore.get(currentPlatform.value) || getPlatformConfig(currentPlatform.value)
  return platform?.label || platform?.title || currentPlatform.value
})

const hasFilters = computed(() => filterStatus.value !== 'all' || !!searchQuery.value.trim())
const showEmptyState = computed(() => !loading.value && !loadError.value && (
  (!marketLoading.value && !marketError.value) || filterStatus.value === 'installed'
))

function clearFilters() {
  searchQuery.value = ''
  filterStatus.value = 'all'
}

function requestContext(plugin = null) {
  return {
    ...(props.projectPath ? { cwd: props.projectPath } : {}),
    ...(plugin?.scope
      ? { scope: plugin.scope }
      : { scope: props.projectPath ? 'project' : 'user' })
  }
}

const filteredPlugins = computed(() => {
  let result = plugins.value
  if (filterStatus.value === 'installed') result = result.filter(p => p.installed)
  else if (filterStatus.value === 'uninstalled') result = result.filter(p => !p.installed)
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    result = result.filter(p => p.name?.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q))
  }
  return [...result].sort((a, b) => (a.installed === b.installed ? 0 : a.installed ? -1 : 1))
})

const emptyText = computed(() => {
  if (!supportsCurrentPlatform.value) {
    if (!fixedContext.value) return '暂无可用的插件平台，请在设置中显示支持插件的平台'
    return currentPlatform.value ? `${currentPlatformLabel.value} 当前不可用或不支持插件管理` : '未指定项目插件平台'
  }
  if (capabilities.value.supportsPlugins === false) return capabilities.value.disabledReason || `${currentPlatformLabel.value} 暂未提供插件管理能力`
  if (searchQuery.value.trim()) return '没有匹配的插件'
  if (filterStatus.value === 'installed') return '暂无已安装的插件'
  if (filterStatus.value === 'uninstalled') return '暂无未安装的插件'
  return '暂无可用插件'
})

async function loadCapabilities(platform, requestId) {
  try {
    const res = await getPluginCapabilities(platform)
    if (requestId !== loadRequestId) return false
    if (res.success && res.capabilities) {
      capabilities.value = {
        supportsPlugins: true,
        repositories: false,
        market: false,
        install: false,
        uninstall: false,
        import: false,
        syncRepos: false,
        ...res.capabilities
      }
      return true
    }
  } catch {
    if (requestId !== loadRequestId) return false
    // 旧服务端降级：保留 Claude/OpenCode 可用，Codex 不再前端硬编码只读
  }
  if (requestId !== loadRequestId) return false
  capabilities.value = {
    supportsPlugins: managedPluginPlatforms.value.includes(platform),
    repositories: managedPluginPlatforms.value.includes(platform),
    market: managedPluginPlatforms.value.includes(platform),
    install: managedPluginPlatforms.value.includes(platform),
    uninstall: managedPluginPlatforms.value.includes(platform),
    import: platform === 'claude',
    syncRepos: platform === 'claude'
  }
  return true
}

function refresh() {
  if (!loading.value && !marketLoading.value) loadData(true)
}

async function loadData(force = false) {
  if (!supportsCurrentPlatform.value) return
  const requestId = ++loadRequestId
  const platform = currentPlatform.value
  loadError.value = ''
  marketError.value = ''
  marketLoading.value = false
  loading.value = true
  try {
    if (!await loadCapabilities(platform, requestId)) return
    if (requestId !== loadRequestId) return

    if (capabilities.value.supportsPlugins === false) {
      plugins.value = []
      return
    }

    if (force && capabilities.value.syncRepos) {
      await syncPluginRepos(platform, requestContext()).catch(() => {})
      if (requestId !== loadRequestId) return
    }

    const installedRes = await getPlugins(platform, {
      ...(props.projectPath ? { cwd: props.projectPath } : {})
    })
    if (requestId !== loadRequestId) return

    if (!installedRes.success) throw new Error(installedRes.message || installedRes.error || '请刷新重试')
    const installedList = installedRes.plugins
    const installedKey = p => p.key || `installed-${p.pluginId || p.id || p.name}-${p.scope || 'user'}`

    const mergePluginLists = (installed, market) => {
      const marketById = {}
      for (const mp of market) {
        marketById[mp.pluginId || mp.id || mp.name] = mp
      }

      const installedPlugins = installed.map(p => {
        const identity = p.pluginId || p.id || p.name
        const marketInfo = marketById[identity] || {}
        return {
          ...marketInfo,
          ...p,
          installed: true,
          key: installedKey(p),
          description: p.description || marketInfo.description || '',
          repoProvider: p.repoProvider || marketInfo.repoProvider || '',
          repoHost: p.repoHost || marketInfo.repoHost || '',
          repoOwner: p.repoOwner || marketInfo.repoOwner || '',
          repoName: p.repoName || marketInfo.repoName || '',
          repoBranch: p.repoBranch || marketInfo.repoBranch || 'main',
          repoProjectPath: p.repoProjectPath || marketInfo.repoProjectPath || '',
          repoLocalPath: p.repoLocalPath || marketInfo.repoLocalPath || '',
          repoId: p.repoId || marketInfo.repoId || '',
          repoUrl: p.repoUrl || marketInfo.repoUrl || '',
          marketplace: p.marketplace || marketInfo.marketplace || '',
          installSource: p.installSource || marketInfo.installSource || '',
          readmeUrl: p.readmeUrl || marketInfo.readmeUrl || '',
          containsSkills: Boolean(p.containsSkills || marketInfo.containsSkills),
          skillPaths: Array.isArray(p.skillPaths) ? p.skillPaths : (Array.isArray(marketInfo.skillPaths) ? marketInfo.skillPaths : []),
          pluginKind: p.pluginKind || marketInfo.pluginKind || ((p.containsSkills || marketInfo.containsSkills) ? 'skill-bundle' : 'plugin'),
          strict: Object.prototype.hasOwnProperty.call(p, 'strict') ? p.strict : marketInfo.strict,
          directory: p.directory || marketInfo.directory || p.installPath || ''
        }
      })

      const installedIds = new Set(installed.map(p => p.pluginId || p.id || p.name))
      const uninstalledPlugins = market
        .filter(p => !installedIds.has(p.pluginId || p.id || p.name))
        .map(p => ({
          ...p,
          installed: false,
          key: p.key || `market-${p.pluginId || p.id || p.name}`
        }))

      return [...installedPlugins, ...uninstalledPlugins]
    }

    plugins.value = mergePluginLists(installedList, [])

    if (capabilities.value.market) {
      marketLoading.value = true
      getMarketPlugins(platform, force, {
        ...(props.projectPath ? { cwd: props.projectPath } : {})
      })
        .then((marketRes) => {
          if (requestId !== loadRequestId) return
          if (!marketRes.success) throw new Error(marketRes.message || marketRes.error || '请刷新重试')
          const installedKeys = new Set(plugins.value.filter(plugin => plugin.installed).map(plugin => plugin.key))
          plugins.value = mergePluginLists(installedList.filter(plugin => installedKeys.has(installedKey(plugin))), marketRes.plugins)
        })
        .catch((err) => {
          if (requestId !== loadRequestId) return
          marketError.value = `加载市场插件失败：${err.message}`
        })
        .finally(() => {
          if (requestId === loadRequestId) marketLoading.value = false
        })
    }
  } catch (err) {
    if (requestId === loadRequestId) {
      plugins.value = []
      loadError.value = `加载插件失败：${err.message}`
    }
  } finally {
    if (requestId === loadRequestId) {
      loading.value = false
    }
  }
}

// Each context owns a separate set of locks, including when returning to the same platform.
async function runWrite(key, operation, request, onSuccess, failure) {
  const writes = pendingWrites.value
  if (!canManage.value || writes.has(key)) return
  writes.set(key, operation)
  try {
    const result = await request()
    if (writes !== pendingWrites.value || !canManage.value) return
    if (!result.success) {
      message.error(result.message || result.error || failure)
      return
    }
    await onSuccess(result)
  } catch (err) {
    if (writes === pendingWrites.value && canManage.value) message.error(`${failure}: ${err.message}`)
  } finally {
    writes.delete(key)
  }
}

function handleImport() {
  if (!canImport.value) return
  return runWrite(importKey, 'import', () => importFromClaude('plugins'), result => {
    message.success(`成功导入 ${result.imported} 个插件`)
    return loadData(true)
  }, '导入失败')
}

function handleToggle(plugin) {
  if (plugin.readonly || !plugin.toggleable) return
  return runWrite(plugin.key, 'toggle',
    () => togglePlugin(plugin.pluginId, !plugin.enabled, currentPlatform.value, requestContext(plugin)),
    () => loadData(), '操作失败')
}

function handleInstall(plugin) {
  if (!canManage.value || !capabilities.value.install || plugin.readonly || plugin.installed) return
  if (!plugin.installSource && !plugin.repoOwner && !plugin.repoProjectPath && !plugin.repoLocalPath) {
    return message.error('缺少可安装来源')
  }
  const repo = plugin.installSource ? null : {
    id: plugin.repoId,
    provider: plugin.repoProvider,
    host: plugin.repoHost,
    owner: plugin.repoOwner,
    name: plugin.repoName,
    branch: plugin.repoBranch || 'main',
    projectPath: plugin.repoProjectPath,
    localPath: plugin.repoLocalPath,
    repoUrl: plugin.repoUrl,
    marketplace: plugin.marketplace
  }
  return runWrite(plugin.key, 'install', () => installPlugin(
    repo ? plugin.directory : '', repo, currentPlatform.value,
    repo ? '' : plugin.pluginId || plugin.installSource, requestContext(plugin), plugin
  ), () => {
    message.success(`插件「${plugin.name}」安装成功。重启 ${currentPlatformLabel.value} 后生效。`)
    const entry = plugins.value.find(p => p.key === plugin.key)
    if (entry) entry.installed = true
  }, '安装失败')
}

function handleUninstall(plugin) {
  if (!capabilities.value.uninstall || plugin.readonly || !plugin.installed) return
  return runWrite(plugin.key, 'uninstall', () => uninstallPlugin(
    plugin.pluginId || plugin.id || plugin.name, currentPlatform.value, requestContext(plugin)
  ), () => {
    message.success(`插件「${plugin.name}」已卸载。重启 ${currentPlatformLabel.value} 后生效。`)
    const entry = plugins.value.find(p => p.key === plugin.key)
    if (entry) entry.installed = false
  }, '卸载失败')
}

function handleCardClick(plugin) {
  selectedPlugin.value = plugin
  detailDrawerVisible.value = true
}

watch([currentPlatform, supportsCurrentPlatform, () => props.projectPath, fixedContext], (_, previous, onCleanup) => {
  onCleanup(() => {
    ++loadRequestId
    pendingWrites.value = new Map()
  })
  showRepoManager.value = false
  detailDrawerVisible.value = false
  selectedPlugin.value = null
  plugins.value = []
  capabilities.value = {}
  loading.value = false
  marketLoading.value = false
  loadError.value = ''
  marketError.value = ''
  if (supportsCurrentPlatform.value) loadData()
}, { immediate: true })
</script>

<style scoped src="../styles/resource-select.css"></style>
<style scoped>
.plugins-panel {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  gap: 16px;
  color: var(--text-primary);
  container-type: inline-size;
}

.plugins-panel.in-drawer {
  flex: 1;
  padding: 14px 16px 0;
}

.plugin-toolbar,
.plugin-heading,
.plugin-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.plugin-toolbar {
  justify-content: space-between;
  gap: 12px;
}

.plugin-heading {
  gap: 10px;
}

.plugin-heading h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
}

.plugin-platform {
  color: var(--text-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.plugin-platform-select { inline-size: clamp(9rem, 20cqi, 12rem); }

.plugin-filters {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(7rem, 9rem);
  gap: 8px;
}

.plugin-search { min-width: 0; }

@container (max-width: 520px) {
  .plugin-toolbar-actions { flex-basis: 100%; }
  .plugin-filters { grid-template-columns: minmax(0, 1fr); }
}

@media (pointer: coarse) {
  .plugin-toolbar-actions :deep(.n-button), .plugin-search { min-height: 44px; }
}

.plugin-content {
  min-width: 0;
  min-height: 0;
}

.in-drawer .plugin-content {
  flex: 1;
  overflow: auto;
}

.plugin-content :deep(.n-spin-container),
.plugin-empty {
  min-height: 160px;
}

.plugin-empty {
  display: grid;
  place-items: center;
  border-top: 1px solid var(--border-primary);
}

.plugin-feedback {
  margin: 0;
  padding: 12px 4px;
  color: var(--text-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.plugin-list {
  margin: 0;
  padding: 0;
  border-block: 1px solid var(--border-primary);
  list-style: none;
}

.plugin-list > li + li {
  border-top: 1px solid var(--border-primary);
}
</style>
