<template>
  <div class="layout" :class="{ compact }" @keydown.esc="mobileNav = false">
    <!-- 环境变量冲突弹窗 -->
    <EnvConflictModal
      v-model:visible="showEnvModal"
      :conflicts="envConflicts"
      @deleted="handleEnvDeleted"
      @close="showEnvModal = false"
      @ignore="handleEnvIgnore"
      @never-remind="handleEnvNeverRemind"
    />

    <n-modal
      :show="showPanelAccessAuth"
      preset="card"
      title="验证访问密码"
      :mask-closable="false"
      :close-on-esc="false"
      :closable="false"
      style="width: 460px; max-width: 92vw;"
    >
      <div class="panel-security-auth">
        <n-text depth="3" style="font-size: 13px;">
          请输入访问密码后进入面板
        </n-text>
        <n-input
          v-model:value="panelAccessPassword"
          type="password"
          placeholder="访问密码"
          show-password-on="click"
          autofocus
          @keydown.enter="handlePanelAccessVerify"
        />
        <n-text v-if="panelAccessError" depth="3" class="panel-security-error">
          {{ panelAccessError }}
        </n-text>
        <n-text depth="3" class="panel-security-hint">
          忘记密码可在终端执行 <n-text code>ctx security reset</n-text> 关闭密码
        </n-text>
        <n-space justify="end" style="margin-top: 16px;">
          <n-button type="primary" :loading="panelAccessVerifying" @click="handlePanelAccessVerify">
            验证
          </n-button>
        </n-space>
      </div>
    </n-modal>

    <button v-if="mobileNav" class="nav-backdrop" aria-label="关闭导航" @click="mobileNav = false" />
    <aside class="sidebar" :class="{ opened: mobileNav }" aria-label="主导航">
      <button class="brand" :aria-label="APP_NAME" @click="goHome">
        <div class="logo-wrapper">
          <img src="/logo.png" :alt="`${APP_NAME} logo`" class="logo-image" />
        </div>
        <div class="title-group">
          <span class="title-main">{{ APP_NAME }}</span>
          <span class="title-sub">AI 编程工作台</span>
        </div>
      </button>
      <nav @click="mobileNav = false">
        <button v-for="item in pages" :key="item.name" class="page-link"
          :aria-current="currentRoute === item.name ? 'page' : undefined"
          :aria-label="item.label" :title="item.label" @click="router.push({ name: item.name })">
          <n-icon :size="18"><component :is="item.icon" /></n-icon>
          <span class="nav-label">{{ item.label }}</span>
        </button>
        <div class="section-label">资源</div>
        <button aria-label="技能库" title="技能库" :aria-current="currentRoute === 'skills' ? 'page' : undefined" @click="router.push({ name: 'skills' })">
          <n-icon :size="18"><ExtensionPuzzleOutline /></n-icon><span class="nav-label">技能库</span>
        </button>
        <button aria-label="MCP 服务器" title="MCP 服务器" :aria-current="currentRoute === 'mcp' ? 'page' : undefined" @click="router.push({ name: 'mcp' })">
          <n-icon :size="18"><ServerOutline /></n-icon><span class="nav-label">MCP 服务器</span>
        </button>
        <button aria-label="提示词" title="提示词" :aria-current="currentRoute === 'prompts' ? 'page' : undefined" @click="router.push({ name: 'prompts' })">
          <n-icon :size="18"><ChatboxOutline /></n-icon><span class="nav-label">提示词</span>
        </button>
        <button aria-label="插件" title="插件" :aria-current="currentRoute === 'plugins' ? 'page' : undefined" @click="router.push({ name: 'plugins' })">
          <n-icon :size="18"><CubeOutline /></n-icon><span class="nav-label">插件</span>
        </button>
        <template v-if="currentRoute !== 'monitor' && currentRoute !== 'connections'">
          <div class="section-label">平台快捷入口</div>
          <button v-for="platform in platformNavigation" :key="platform.key"
            class="nav-tab" :aria-label="platform.label" :title="platform.label"
            :aria-current="currentChannel === platform.key ? 'page' : undefined"
            @click="openPlatform(platform)">
            <n-icon :size="18"><component :is="platform.icon" /></n-icon>
            <span class="nav-label">{{ platform.label }}</span>
          </button>
          <button aria-label="管理平台" title="管理平台" @click="showSettingsDrawer = true">
            <n-icon :size="18"><AddOutline /></n-icon><span class="nav-label">管理平台</span>
          </button>
        </template>
      </nav>
      <button class="collapse-nav" :aria-label="compact ? '展开导航' : '收起导航'" @click="compact = !compact">
        <n-icon :size="18"><MenuOutline /></n-icon><span class="nav-label">收起导航</span>
      </button>
    </aside>
    <header class="header">
      <button class="mobile-menu" aria-label="打开导航" :aria-expanded="mobileNav" @click="mobileNav = true">
        <n-icon :size="21"><MenuOutline /></n-icon>
      </button>
      <button v-if="canSetHome" class="set-home" @click="setHome">设为首页</button>
      <button v-if="currentRoute === 'workbench' && runningKeys.length" class="running" @click="openRunningProxy">
        {{ runningKeys.length }} 个代理运行中
      </button>
      <div class="header-actions">
        <!-- Env Conflict Warning -->
        <n-tooltip v-if="envConflicts.length > 0" trigger="hover">
          <template #trigger>
            <button class="env-warning-btn" aria-label="查看环境变量冲突" @click="showEnvModal = true">
              <n-icon :size="18" class="env-warning-icon">
                <WarningOutline />
              </n-icon>
              <span class="env-warning-count">{{ envConflicts.length }}</span>
            </button>
          </template>
          检测到 {{ envConflicts.length }} 个环境变量冲突，点击查看
        </n-tooltip>

        <!-- Theme Toggle -->
        <HeaderButton
          :icon="isDark ? SunnyOutline : MoonOutline"
          :tooltip="isDark ? '切换到亮色主题' : '切换到暗色主题'"
          @click="toggleTheme"
        />

        <div class="header-divider" />

        <!-- Favorites Button -->
        <div class="favorites-button-wrapper">
          <HeaderButton
            :icon="BookmarkOutline"
            :tooltip="`我的收藏 (${totalFavorites})`"
            @click="showFavoritesDrawer = true"
          />
          <div v-if="totalFavorites > 0" class="favorites-badge">
            {{ totalFavorites }}
          </div>
        </div>

        <HeaderButton
          :icon="SettingsOutline"
          tooltip="设置"
          @click="showSettingsDrawer = true"
        />
        <n-dropdown trigger="click" placement="bottom-end" :options="moreMenuOptions" @select="handleMoreMenuSelect">
          <div class="more-menu-trigger" aria-label="更多工具">
            <HeaderButton :icon="EllipsisHorizontal" tooltip="更多工具" />
          </div>
        </n-dropdown>
      </div>
    </header>

    <div class="main-container">
      <!-- Global Loading Overlay -->
      <div v-if="globalLoading" class="global-loading-overlay">
        <n-spin size="large">
          <template #description>
            加载配置中...
          </template>
        </n-spin>
      </div>
      <div v-if="(currentRoute === 'workbench' || currentRoute === 'connections') && hiddenRunning.length"
        class="hidden-running" role="status">
        <span>{{ hiddenRunning.join('、') }} 已隐藏，代理仍在运行。如需停止，请在「平台显示」中重新显示该平台，再到「渠道管理」停止代理。</span>
        <button type="button" @click="showSettingsDrawer = true">打开设置</button>
      </div>

      <!-- Left Content Area (Router View) -->
      <div class="left-content" :class="{ scrollable: ['skills','workspaces','config-templates','plugins','unavailable'].includes(currentRoute) }">
        <router-view v-slot="{ Component }">
          <component :is="Component" :key="routeViewKey" />
        </router-view>
      </div>
    </div>

    <!-- Favorites Drawer -->
    <FavoritesDrawer v-model:visible="showFavoritesDrawer" @view-history="handleViewHistoryFromFavorites" />

    <!-- Chat History Drawer -->
    <ChatHistoryDrawer
      ref="chatHistoryRef"
      v-if="chatHistorySession"
      v-model:show="showChatHistory"
      :project-name="chatHistorySession.projectName"
      :session-id="chatHistorySession.sessionId"
      :session-alias="chatHistorySession.alias"
      :channel="chatHistoryChannel"
    />

    <!-- Settings Drawer -->
    <SettingsDrawer v-model:visible="showSettingsDrawer" />

    <!-- Speed Test Drawer -->
    <SpeedTestDrawer v-model:visible="showSpeedTestDrawer" />

    <!-- Config Templates Drawer -->
    <ConfigTemplatesDrawer v-model:visible="showConfigTemplatesDrawer" />

    <!-- Config Export/Import Drawer -->
    <ConfigExportDrawer v-model:visible="showConfigExportDrawer" />

    <!-- OAuth Credentials Drawer -->
    <OAuthCredentialsDrawer v-model:visible="showOAuthCredentialsDrawer" />

    <!-- Skills/Commands/Agents Drawers -->
    <SkillsDrawer v-model:visible="showSkillsDrawer" :platform="skillsDrawerPlatform" :project-path="skillsDrawerProjectPath" />
    <CommandsDrawer v-model:visible="showCommandsDrawer" :platform="commandsDrawerPlatform" />
    <AgentsDrawer v-model:visible="showAgentsDrawer" :platform="agentsDrawerPlatform" />
    <PluginsDrawer v-model:visible="showPluginsDrawer" :platform="pluginsDrawerPlatform" :project-path="pluginsDrawerProjectPath" />

    <!-- Help Modal -->
    <n-modal v-model:show="showHelpModal" preset="card" :title="`${APP_NAME} 使用帮助`" style="width: 800px; max-width: 90vw;">
      <div class="help-content">
        <div class="help-section">
          <h4>先找回上次的工作</h4>
          <p>打开「历史会话」，按项目或关键词搜索。选择一条对话，复制续接命令，在对应项目目录运行。查看会话无需启动代理。</p>
          <p>首页可在「工作台」和「实时监控」之间切换。「实时监控」按平台列出请求统计和实时日志。</p>
          <p>「渠道管理」用于配置渠道、测速和启停代理。启用代理可能修改 CLI 原生配置；停止服务前先检查连接。到「配置恢复」查看可恢复的变更。</p>
          <p>使用 <code>ctx ui</code> 前台试用，按 Ctrl+C 退出。需要常驻时用 <code>ctx start</code>。</p>
        </div>

        <div class="help-section">
          <h4>[LOG] 命令行用法</h4>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[START] 服务管理</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx start</code>
              <span>后台启动工作台</span>
            </div>
            <div class="command-item">
              <code>ctx stop</code>
              <span>停止后台服务</span>
            </div>
            <div class="command-item">
              <code>ctx restart</code>
              <span>重启后台服务</span>
            </div>
            <div class="command-item">
              <code>ctx status</code>
              <span>查看服务状态</span>
            </div>
          </div>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[PROXY] 代理管理</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx claude start</code>
              <span>启动 Claude 代理</span>
            </div>
            <div class="command-item">
              <code>ctx codex start</code>
              <span>启动 Codex 代理</span>
            </div>
            <div class="command-item">
              <code>ctx gemini start</code>
              <span>启动 Gemini 代理</span>
            </div>
            <div class="command-item">
              <code>ctx claude stop</code>
              <span>停止指定代理（支持 stop/restart/status）</span>
            </div>
          </div>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[LOG] 日志管理</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx logs</code>
              <span>查看所有日志</span>
            </div>
            <div class="command-item">
              <code>ctx logs claude</code>
              <span>查看 Claude 日志（支持 ui/codex/gemini）</span>
            </div>
            <div class="command-item">
              <code>ctx logs --follow</code>
              <span>实时跟踪日志</span>
            </div>
            <div class="command-item">
              <code>ctx logs --clear</code>
              <span>清空日志</span>
            </div>
          </div>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[STATS] 其他命令</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx stats</code>
              <span>查看统计信息</span>
            </div>
            <div class="command-item">
              <code>ctx doctor</code>
              <span>系统诊断</span>
            </div>
            <div class="command-item">
              <code>ctx -h</code>
              <span>完整帮助</span>
            </div>
          </div>
        </div>

        <div class="help-section">
          <h4>[STAR] 后台启动与开机自启</h4>

          <h5 style="margin: 12px 0 8px 0; font-size: 13px; color: #18a058;">后台启动服务</h5>
          <p style="font-size: 12px; line-height: 1.8;">使用 <code style="background: var(--bg-primary); padding: 2px 6px;">ctx start</code> 命令后台启动所有服务，可以安全关闭终端窗口而不影响代理服务的运行。</p>

          <h5 style="margin: 12px 0 8px 0; font-size: 13px; color: #18a058;">配置开机自启（可选）</h5>
          <p style="font-size: 12px; color: var(--text-secondary); margin: 0 0 8px 0;">第一次启用开机自启只需三个步骤：</p>
          <div style="background: var(--bg-primary); padding: 12px; border-radius: 6px; margin: 8px 0; border-left: 3px solid #18a058; font-family: 'Courier New', monospace; font-size: 11px; line-height: 1.8; color: var(--text-secondary);">
            # 第 1 步：启用 PM2 开机自启<br/>
            <span style="color: var(--primary-color);">pm2 startup</span><br/>
            <br/>
            # 第 2 步：保存配置<br/>
            <span style="color: var(--primary-color);">pm2 save</span><br/>
            <br/>
            # 第 3 步：重启电脑，服务自动启动 [v]
          </div>

          <h5 style="margin: 12px 0 8px 0; font-size: 13px; color: #18a058;">相关命令</h5>
          <div style="font-size: 12px; color: var(--text-secondary); line-height: 1.8;">
            <code style="background: var(--bg-primary); padding: 2px 6px;">ctx start</code> 后台启动<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px;">ctx status</code> 查看状态<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px;">ctx logs</code> 查看日志<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px;">pm2 list</code> 查看所有后台进程<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px;">pm2 unstartup</code> 禁用开机自启
          </div>

          <p style="color: #18a058; font-size: 12px; margin-top: 8px;">[TIP] 提示：配置开机自启后，重启电脑时 {{ APP_NAME }} 会自动启动，无需手动运行命令。</p>
        </div>

        <div class="help-section">
          <h4>[LINK] 相关链接</h4>
          <div class="link-list">
            <a href="https://github.com/ZeaoZhang/coding-tool" target="_blank">GitHub 仓库</a>
            <a href="https://github.com/ZeaoZhang/coding-tool/issues" target="_blank">问题反馈</a>
          </div>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NTooltip, NSpin, NModal, NIcon, NText, NInput, NButton, NSpace, NDropdown } from 'naive-ui'
import {
  ServerOutline, ChatboxOutline, CubeOutline,
  AddOutline, BookmarkOutline, ChatbubblesOutline, ExtensionPuzzleOutline, FolderOpenOutline,
  HomeOutline, MenuOutline, MoonOutline, PulseOutline, SettingsOutline,
  StatsChartOutline, SunnyOutline, TimeOutline, WarningOutline, EllipsisHorizontal, GitNetworkOutline
} from '@vicons/ionicons5'
import FavoritesDrawer from './FavoritesDrawer.vue'
import ChatHistoryDrawer from './ChatHistoryDrawer.vue'
import SettingsDrawer from './SettingsDrawer.vue'
import SpeedTestDrawer from './SpeedTestDrawer.vue'
import SkillsDrawer from './SkillsDrawer.vue'
import CommandsDrawer from './CommandsDrawer.vue'
import AgentsDrawer from './AgentsDrawer.vue'
import PluginsDrawer from './PluginsDrawer.vue'
import ConfigTemplatesDrawer from './ConfigTemplatesDrawer.vue'
import ConfigExportDrawer from './ConfigExportDrawer.vue'
import OAuthCredentialsDrawer from './OAuthCredentialsDrawer.vue'
import HeaderButton from './HeaderButton.vue'
import EnvConflictModal from './EnvConflictModal.vue'
import { checkEnvConflicts } from '../api/env'
import { getSecurityStatus, verifySecurityPassword } from '../api/security'
import message from '../utils/message'
import { useTheme } from '../composables/useTheme'
import { useGlobalState } from '../composables/useGlobalState'
import { useFavorites } from '../composables/useFavorites'
import { getRoutePlatform, buildPlatformNavigation } from '../config/platformCatalog'
import { useUIConfig } from '../composables/useUIConfig'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'

// 使用主题 composable
const { isDark, toggleTheme } = useTheme()

// 使用全局状态 composable
const { proxyStateByPlatform } = useGlobalState()
// 使用收藏功能
const { totalFavorites } = useFavorites()

const router = useRouter()
const route = useRoute()
const APP_NAME = 'Coding Tool X'
const { uiConfig, updateConfig } = useUIConfig()
const compact = ref(false)
const mobileNav = ref(false)
const pages = [
  { name: 'workbench', label: '工作台', icon: HomeOutline },
  { name: 'sessions', label: '历史会话', icon: ChatbubblesOutline },
  { name: 'connections', label: '渠道管理', icon: GitNetworkOutline },
  { name: 'workspaces', label: '工作区', icon: FolderOpenOutline },
  { name: 'monitor', label: '实时监控', icon: PulseOutline },
  { name: 'analytics', label: '用量分析', icon: StatsChartOutline },
  { name: 'restore', label: '配置恢复', icon: TimeOutline }
]
const canSetHome = computed(() => ['monitor', 'workbench'].includes(route.name) && route.name !== uiConfig.value.startPage)

async function setHome() {
  if (await updateConfig('startPage', route.name)) message.success('已设为首页')
  else message.error('无法保存首页偏好，请重试')
}

async function openSearch() {
  if (!['workbench', 'sessions'].includes(route.name)) await router.push({ name: 'sessions' })
  await nextTick()
  window.dispatchEvent(new Event('ctx:focus-search'))
}

function handleSearchKey(event) {
  if (event.defaultPrevented || route.meta.requiresCli || showPanelAccessAuth.value) return
  if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, textarea, select'))) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    openSearch()
  }
}

const moreMenuOptions = computed(() => [
  ...resourceActions.value,
  { label: '配置模板', key: 'config-templates' },
  { label: '配置导入/导出', key: 'config-export' },
  { label: 'OAuth 凭证', key: 'oauth' },
  { label: '渠道速度测试', key: 'speed-test' },
  { type: 'divider', key: 'divider-1' },
  { label: '使用帮助', key: 'help' },
  { label: 'GitHub 仓库', key: 'github' }
])

// 导航状态
const currentRoute = computed(() => route.name)
const currentChannel = computed(() => route.name === 'unavailable' ? null : getRoutePlatform(route) || null)
const { enabledPlatforms, catalog } = useEnabledCliPlatforms()
const runningKeys = computed(() => Object.entries(proxyStateByPlatform.value)
  .filter(([, state]) => state.running)
  .map(([key]) => key))
const hiddenRunning = computed(() => runningKeys.value
  .filter(key => !enabledPlatforms.value.some(item => item.key === key))
  .map(key => catalog.value.find(item => item.key === key)?.label || key))

function openRunningProxy() {
  const target = enabledPlatforms.value.find(item => runningKeys.value.includes(item.key))
  if (!target) {
    showSettingsDrawer.value = true
    return
  }
  router.push({ name: 'connections', query: { platform: target.key } })
}

const resourceActions = computed(() => {
  const platform = catalog?.value.find(p => p.key === currentChannel.value)
  if (!platform) return []
  return [
    { key: 'skills', label: '技能' },
    { key: 'commands', label: '命令' },
    { key: 'agents', label: 'Agents' },
    { key: 'plugins', label: '插件' }
  ].filter(({ key }) => platform.resourceTypes?.[key] || platform.capabilities?.[key])
    .map(({ key, label }) => ({ key, label: `${platform.label} · ${label}` }))
})
const platformNavigation = computed(() => buildPlatformNavigation(enabledPlatforms.value))

function openPlatform(platform) {
  if (!platform.capabilities.projects && enabledPlatforms.value.find(item => item.key === platform.key)?.resourceTypes?.skills) {
    return router.push({ name: 'skills', query: { platform: platform.key } })
  }
  return router.push({ name: 'cli-projects', params: { platform: platform.key } })
}
const routeViewKey = computed(() => route.path)
const showFavoritesDrawer = ref(false)
const showSettingsDrawer = ref(false)
const showSpeedTestDrawer = ref(false)
const showHelpModal = ref(false)
const showConfigTemplatesDrawer = ref(false)
const showConfigExportDrawer = ref(false)
const showOAuthCredentialsDrawer = ref(false)
const showSkillsDrawer = ref(false)
const skillsDrawerPlatform = ref('')
const skillsDrawerProjectPath = ref('')
const showCommandsDrawer = ref(false)
const commandsDrawerPlatform = ref('')
const showAgentsDrawer = ref(false)
const agentsDrawerPlatform = ref('')
const showPluginsDrawer = ref(false)
const pluginsDrawerPlatform = ref('')
const pluginsDrawerProjectPath = ref('')
const showChatHistory = ref(false)
const chatHistorySession = ref(null)
const chatHistoryChannel = ref(null)
const chatHistoryRef = ref(null)

// 环境变量冲突检测
const envConflicts = ref([])
const showEnvModal = ref(false)
const panelAccessRequired = ref(false)
const panelAccessVerified = ref(false)
const panelAccessPassword = ref('')
const panelAccessError = ref('')
const panelAccessVerifying = ref(false)
const showPanelAccessAuth = computed(() => panelAccessRequired.value && !panelAccessVerified.value)

function resetPanelAccessForm() {
  panelAccessPassword.value = ''
  panelAccessError.value = ''
  panelAccessVerifying.value = false
}

async function loadPanelAccessStatus() {
  globalLoading.value = true
  try {
    const response = await getSecurityStatus()
    panelAccessRequired.value = Boolean(response?.success && response.hasPassword)
    panelAccessVerified.value = !panelAccessRequired.value
    if (!panelAccessRequired.value) {
      resetPanelAccessForm()
    }
  } catch (err) {
    console.error('Failed to load security status:', err)
    panelAccessRequired.value = false
    panelAccessVerified.value = true
    resetPanelAccessForm()
  } finally {
    globalLoading.value = false
  }
}

async function handlePanelAccessVerify() {
  if (!panelAccessPassword.value) {
    panelAccessError.value = '请输入密码'
    return
  }

  panelAccessVerifying.value = true
  panelAccessError.value = ''
  try {
    const response = await verifySecurityPassword(panelAccessPassword.value)
    if (response.success) {
      panelAccessVerified.value = true
      resetPanelAccessForm()
    } else {
      panelAccessError.value = response.error || '密码错误'
    }
  } catch (error) {
    panelAccessError.value = error.response?.data?.error || '密码错误'
  } finally {
    panelAccessVerifying.value = false
  }
}

// 检测环境变量冲突
async function checkEnvConflictsOnLoad() {
  try {
    const result = await checkEnvConflicts()
    if (result.success && result.conflicts?.length > 0) {
      envConflicts.value = result.conflicts

      // 检查是否用户选择了"不再提醒"，如果没有则自动弹出
      const neverRemind = localStorage.getItem('envConflictNeverRemind')
      if (neverRemind !== 'true') {
        showEnvModal.value = true
      }
    }
  } catch (err) {
    console.error('Check env conflicts failed:', err)
  }
}

// 处理删除后
async function handleEnvDeleted() {
  try {
    const result = await checkEnvConflicts()
    if (result.success) {
      envConflicts.value = result.conflicts || []
      if (envConflicts.value.length === 0) {
        showEnvModal.value = false
      }
    }
  } catch (err) {
    console.error('Recheck env conflicts failed:', err)
  }
}

// 暂时忽略
function handleEnvIgnore() {
  showEnvModal.value = false
}

// 不再提醒（只是不自动弹出，顶部图标还在）
function handleEnvNeverRemind() {
  showEnvModal.value = false
  localStorage.setItem('envConflictNeverRemind', 'true')
}
const globalLoading = ref(false) // 全局 loading 状态

function goHome() {
  mobileNav.value = false
  router.push({ name: 'home' })
}

function openGithub() {
  window.open('https://github.com/ZeaoZhang/coding-tool', '_blank')
}

function handleMoreMenuSelect(key) {
  const resource = { skills: openSkillsDrawer, commands: openCommandsDrawer, agents: openAgentsDrawer, plugins: openPluginsDrawer }[key]
  if (resource) return resource({ detail: { platform: currentChannel.value } })
  if (key === 'config-templates') {
    showConfigTemplatesDrawer.value = true
    return
  }
  if (key === 'config-export') {
    showConfigExportDrawer.value = true
    return
  }
  if (key === 'oauth') {
    showOAuthCredentialsDrawer.value = true
    return
  }
  if (key === 'speed-test') {
    showSpeedTestDrawer.value = true
    return
  }
  if (key === 'help') {
    showHelpModal.value = true
    return
  }
  if (key === 'github') {
    openGithub()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleSearchKey)
  loadPanelAccessStatus()

  window.addEventListener('open-skills-drawer', openSkillsDrawer)
  window.addEventListener('open-commands-drawer', openCommandsDrawer)
  window.addEventListener('open-agents-drawer', openAgentsDrawer)
  window.addEventListener('open-plugins-drawer', openPluginsDrawer)
  window.addEventListener('open-oauth-credentials-drawer', openOAuthCredentialsDrawer)

  // 检测环境变量冲突
  checkEnvConflictsOnLoad()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleSearchKey)
  // 移除事件监听
  window.removeEventListener('open-skills-drawer', openSkillsDrawer)
  window.removeEventListener('open-commands-drawer', openCommandsDrawer)
  window.removeEventListener('open-agents-drawer', openAgentsDrawer)
  window.removeEventListener('open-plugins-drawer', openPluginsDrawer)
  window.removeEventListener('open-oauth-credentials-drawer', openOAuthCredentialsDrawer)
})

function openSkillsDrawer(event) {
  skillsDrawerPlatform.value = event?.detail?.platform || ''
  skillsDrawerProjectPath.value = event?.detail?.cwd || event?.detail?.projectPath || ''
  showSkillsDrawer.value = true
}

function openOAuthCredentialsDrawer(event) {
  showOAuthCredentialsDrawer.value = true
}

function openCommandsDrawer(event) {
  commandsDrawerPlatform.value = event?.detail?.platform || ''
  showCommandsDrawer.value = true
}

function openAgentsDrawer(event) {
  agentsDrawerPlatform.value = event?.detail?.platform || ''
  showAgentsDrawer.value = true
}

function openPluginsDrawer(event) {
  pluginsDrawerPlatform.value = event?.detail?.platform || ''
  pluginsDrawerProjectPath.value = event?.detail?.cwd || event?.detail?.projectPath || ''
  showPluginsDrawer.value = true
}

// Handle view history from favorites
function handleViewHistoryFromFavorites({ session, channel }) {
  chatHistorySession.value = session
  chatHistoryChannel.value = channel
  showChatHistory.value = true
  nextTick(() => {
    chatHistoryRef.value?.open()
  })
}
</script>

<style scoped>
/* ========== 基础布局 ========== */
.layout {
  display: grid;
  grid-template-columns: 196px minmax(0, 1fr);
  grid-template-rows: 58px minmax(0, 1fr);
  height: 100vh;
  height: 100dvh;
  color: var(--text-primary);
  background: var(--bg-primary);
}
.sidebar {
  grid-row: 1 / -1;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-primary);
  background: var(--bg-primary);
  padding: 0 10px 12px;
  min-height: 0;
}
.sidebar nav { overflow: auto; flex: 1; padding: 12px 0; }
.sidebar button, .header button {
  font: inherit;
  color: var(--text-secondary);
  background: none;
  border: 0;
  border-radius: 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  padding: 9px 12px;
}
.sidebar button { width: 100%; margin-bottom: 3px; min-height: 40px; }
.sidebar button:hover, .header button:hover { background: var(--hover-bg); color: var(--text-primary); }
.sidebar button[aria-current] { background: var(--active-bg); color: var(--brand-title-color); font-weight: 650; }
.sidebar button:focus-visible, .header button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: -2px; }
.sidebar .brand { height: 58px; padding: 0 8px; text-align: left; }
.title-group { display: grid; }
.title-main { font-weight: 700; font-size: 15px; color: var(--text-primary); }
.title-sub, .section-label { font-size: 11px; color: var(--text-tertiary); }
.section-label { border-top: 1px solid var(--border-primary); padding: 16px 12px 8px; margin-top: 14px; }
.logo-image { display: block; width: 26px; height: 26px; }
.nav-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.header, .header-actions { display: flex; align-items: center; gap: 8px; }
.header { padding: 0 18px; border-bottom: 1px solid var(--border-primary); }
.header-actions { margin-left: auto; }
.header .running { font-size: 12px; color: var(--brand-title-color); }
.header .set-home { font-size: 12px; }
.header .mobile-menu, .nav-backdrop { display: none; }
.header-divider { width: 1px; height: 20px; background: var(--border-primary); }
.more-menu-trigger { display: flex; }
/* 环境变量警告 */
.env-warning-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  background: rgba(245, 158, 11, 0.1);
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.2s;
}

.env-warning-btn:hover {
  background: rgba(245, 158, 11, 0.18);
}

.env-warning-icon {
  color: #f59e0b;
}

.env-warning-count {
  font-size: 11px;
  font-weight: 600;
  color: #f59e0b;
}

/* ========== 主容器 ========== */
.main-container {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.hidden-running {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 16px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-primary);
  font-size: 13px;
  overflow-wrap: anywhere;
  max-height: 30%;
  overflow: auto;
}
.hidden-running button {
  padding: 6px 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-primary);
  border-radius: 6px;
  color: var(--brand-title-color);
  font: inherit;
  cursor: pointer;
}
.hidden-running button:hover { background: var(--hover-bg); }
.hidden-running button:focus-visible { outline: 2px solid currentColor; }

.global-loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  background: var(--bg-overlay);
  z-index: 1000;
}

.left-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.left-content.scrollable { overflow: auto; }

/* ========== 收藏按钮 ========== */
.favorites-button-wrapper {
  position: relative;
}

.favorites-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #ff4d4f;
  color: white;
  font-size: 9px;
  font-weight: 600;
  border-radius: 7px;
  pointer-events: none;
}

/* ========== 帮助弹窗 ========== */
.help-content {
  max-height: 70vh;
  overflow-y: auto;
}

.help-section {
  margin-bottom: 20px;
  padding: 16px;
  background: var(--bg-secondary);
  border-radius: 8px;
  border: 1px solid var(--border-primary);
}

.help-section:last-child {
  margin-bottom: 0;
}

.help-section h4 {
  margin: 0 0 12px 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-primary);
}

.help-section p {
  margin: 0 0 10px 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.help-section ul {
  margin: 8px 0 0 0;
  padding-left: 20px;
}

.help-section li {
  font-size: 13px;
  line-height: 1.8;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.help-section li strong {
  color: var(--primary-color, #18a058);
}

.command-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.command-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  background: var(--bg-primary);
  border: 1px solid var(--border-primary);
  border-radius: 6px;
}

.command-item code {
  min-width: 140px;
  font-family: monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--primary-color, #18a058);
  background: rgba(24, 160, 88, 0.1);
  padding: 4px 10px;
  border-radius: 4px;
}

.command-item span {
  font-size: 13px;
  color: var(--text-secondary);
}

.help-section kbd {
  display: inline-block;
  padding: 2px 6px;
  font-family: monospace;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-primary);
  border-radius: 3px;
  margin: 0 2px;
}

.link-list {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.link-list a {
  font-size: 13px;
  color: var(--primary-color, #18a058);
  text-decoration: none;
  padding: 6px 10px;
  border-radius: 4px;
  background: rgba(24, 160, 88, 0.08);
}

.link-list a:hover {
  background: rgba(24, 160, 88, 0.15);
}

.panel-security-auth {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.panel-security-error {
  font-size: 12px;
  color: #d03050;
}

.panel-security-hint {
  font-size: 12px;
  line-height: 1.6;
}

@media (min-width: 769px) {
  .compact { grid-template-columns: 64px minmax(0, 1fr); }
  .compact .nav-label, .compact .title-group, .compact .section-label { display: none; }
  .compact .sidebar button { justify-content: center; }
}
@media (min-width: 769px) and (max-width: 1100px) {
  .layout:not(.compact) { grid-template-columns: 156px minmax(0, 1fr); }
  .title-main { font-size: 12px; }
}
@media (max-width: 768px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .sidebar { display: none; }
  .sidebar.opened { display: flex; position: fixed; inset: 0 auto 0 0; width: 216px; z-index: 1002; }
  .nav-backdrop { display: block; position: fixed; inset: 0; background: #0005; z-index: 1001; border: none; }
  .header .mobile-menu { display: flex; }
  .header { padding: 0 6px; gap: 2px; }
  .header-actions { gap: 0; }
  .header button { padding: 8px 6px; gap: 4px; }
  .header-divider, .sidebar .collapse-nav { display: none; }
  .header .running { display: none; }
}
</style>
