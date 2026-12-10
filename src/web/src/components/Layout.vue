<template>
  <div class="layout">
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

    <!-- Global Header -->
    <header class="header">
      <router-link class="logo-section" :to="{ name: 'home' }" aria-label="返回首页">
        <div class="logo-wrapper">
          <img src="/logo.png" :alt="`${APP_NAME} logo`" class="logo-image" />
        </div>
        <div class="title-group">
          <h1 class="title-main">{{ APP_NAME }}</h1>
          <span class="title-sub">AI 编程工作台</span>
        </div>
      </router-link>

      <!-- Navigation Tabs -->
      <div class="nav-tabs">
        <div
          class="nav-tab"
          :class="{ active: currentRoute === 'home' }"
          @click="router.push({ name: 'home' })"
        >
          <n-icon :size="18" class="nav-icon">
            <HomeOutline />
          </n-icon>
          <span class="nav-label">Home</span>
        </div>
        <div
          v-for="platform in platformNavigation"
          :key="platform.key"
          class="nav-tab"
          :class="{ active: currentChannel === platform.key }"
          @click="router.push({ name: 'cli-projects', params: { platform: platform.key } })"
        >
          <n-icon :size="18" class="nav-icon">
            <component :is="platform.icon" />
          </n-icon>
          <span class="nav-label">{{ platform.label }}</span>
        </div>
        <div
          class="nav-tab"
          :class="{ active: currentRoute === 'analytics' }"
          @click="router.push({ name: 'analytics' })"
        >
          <n-icon :size="18" class="nav-icon">
            <StatsChartOutline />
          </n-icon>
          <span class="nav-label">Analytics</span>
        </div>
      </div>

      <div class="header-actions">
        <HeaderButton
          v-if="useChannelDrawer && shouldShowRightPanel"
          :icon="OptionsOutline"
          :tooltip="channelDrawerTitle"
          @click="showChannelDrawer = true"
        />
        <!-- Env Conflict Warning -->
        <n-tooltip v-if="envConflicts.length > 0" trigger="hover">
          <template #trigger>
            <div class="env-warning-btn" @click="showEnvModal = true">
              <n-icon :size="18" class="env-warning-icon">
                <WarningOutline />
              </n-icon>
              <span class="env-warning-count">{{ envConflicts.length }}</span>
            </div>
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
            @click="openFavoritesDrawer"
          />
          <div v-if="totalFavorites > 0" class="favorites-badge">
            {{ totalFavorites }}
          </div>
        </div>

        <!-- Workspace Button -->
        <HeaderButton
          :icon="FolderOpenOutline"
          tooltip="工作区管理"
          @click="openWorkspaceDrawer"
        />

        <!-- Prompts Button -->
        <HeaderButton
          :icon="ChatboxOutline"
          tooltip="Prompts 管理"
          @click="openPromptsDrawer"
        />

        <!-- MCP Button -->
        <HeaderButton
          :icon="ServerOutline"
          tooltip="MCP 服务器管理"
          @click="openMcpDrawer"
        />

        <!-- Skills Library Button -->
        <HeaderButton
          :icon="ExtensionPuzzleOutline"
          tooltip="Skills 技能库管理"
          @click="openSkillLibraryDrawer"
        />

        <HeaderButton
          :icon="SettingsOutline"
          tooltip="设置"
          @click="openSettingsDrawer"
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

      <!-- Left Content Area (Router View) -->
      <div class="left-content">
        <router-view v-slot="{ Component }">
          <component :is="Component" :key="routeViewKey" />
        </router-view>
      </div>

      <!-- Right Panel (Global) - Only show if not on home page and at least one panel is enabled -->
      <!-- 首页不显示过渡动画，避免页面从窄变宽的卡顿感 -->
      <RightPanel
        v-if="shouldShowRightPanel && !useChannelDrawer"
        :show-channels="showChannels"
        :show-logs="showLogs"
        :proxy-running="effectiveProxyRunning"
        :proxy-loading="effectiveProxyLoading"
        @proxy-toggle="handleProxyToggle"
        @show-recent="openRecentDrawer"
      />
    </div>

    <n-drawer
      v-if="shouldShowRightPanel && useChannelDrawer"
      v-model:show="showChannelDrawer"
      :width="channelDrawerWidth"
    >
      <n-drawer-content :title="channelDrawerTitle" closable :body-content-style="{ padding: 0 }">
        <RightPanel
          class="in-channel-drawer"
          :show-channels="showChannels"
          :show-logs="showLogs"
          :proxy-running="effectiveProxyRunning"
          :proxy-loading="effectiveProxyLoading"
          @proxy-toggle="handleProxyToggle"
          @show-recent="openRecentDrawer"
        />
      </n-drawer-content>
    </n-drawer>

    <!-- Recent Sessions Drawer -->
    <RecentSessionsDrawer v-if="isDrawerLoaded('recent')" v-model:visible="showRecentDrawer" :channel="currentChannel" />

    <!-- Favorites Drawer -->
    <FavoritesDrawer v-if="isDrawerLoaded('favorites')" v-model:visible="showFavoritesDrawer" @view-history="handleViewHistoryFromFavorites" />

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
    <SettingsDrawer v-if="isDrawerLoaded('settings')" v-model:visible="showSettingsDrawer" />

    <!-- MCP Drawer -->
    <McpDrawer v-if="isDrawerLoaded('mcp')" v-model:visible="showMcpDrawer" />

    <!-- Skill Library Drawer -->
    <SkillLibraryDrawer v-if="isDrawerLoaded('skill-library')" v-model:visible="showSkillLibraryDrawer" :platform="currentChannel || ''" />

    <!-- Prompts Drawer -->
    <PromptsDrawer v-if="isDrawerLoaded('prompts')" v-model:visible="showPromptsDrawer" />

    <!-- CLI Request Conversion Drawer -->
    <GatewayConvertDrawer
      v-if="['opencode', 'omp'].includes(currentChannel) && isDrawerLoaded('gateway')"
      :target="currentChannel"
      v-model:visible="showGatewayConvertDrawer"
    />

    <!-- Workspace Drawer -->
    <!-- The workspaces page already renders a WorkspacePanel; a drawer there
         would mount a second instance with its own list state. -->
    <WorkspaceDrawer
      v-if="isDrawerLoaded('workspace') && currentRoute !== 'workspaces'"
      v-model:visible="showWorkspaceDrawer"
    />

    <!-- Config Templates Drawer -->
    <ConfigTemplatesDrawer v-if="isDrawerLoaded('config-templates')" v-model:visible="showConfigTemplatesDrawer" />

    <!-- Config Export/Import Drawer -->
    <ConfigExportDrawer v-if="isDrawerLoaded('config-export')" v-model:visible="showConfigExportDrawer" />


    <!-- Skills/Commands/Agents Drawers -->
    <SkillsDrawer v-if="isDrawerLoaded('skills')" v-model:visible="showSkillsDrawer" :platform="skillsDrawerPlatform" :project-path="skillsDrawerProjectPath" />
    <CommandsDrawer v-if="isDrawerLoaded('commands')" v-model:visible="showCommandsDrawer" :platform="commandsDrawerPlatform" />
    <AgentsDrawer v-if="isDrawerLoaded('agents')" v-model:visible="showAgentsDrawer" :platform="agentsDrawerPlatform" />
    <PluginsDrawer v-if="isDrawerLoaded('plugins')" v-model:visible="showPluginsDrawer" :platform="pluginsDrawerPlatform" :project-path="pluginsDrawerProjectPath" />

    <!-- Help Modal -->
    <n-modal v-model:show="showHelpModal" preset="card" :title="`${APP_NAME} 使用帮助`" style="width: 800px; max-width: 90vw;">
      <div class="help-content">
        <div class="help-section">
          <h4>[START] 快速开始</h4>
          <p>{{ APP_NAME }} 是面向 Claude Code、Codex、Gemini、OpenCode、OMP 和 DSH 的统一 AI 编程工作台，提供会话管理、动态渠道切换、全局搜索与实时监控能力。</p>

          <h5 style="margin: 12px 0 8px 0; font-size: 13px; color: #18a058;">[STAR] 最简单的启动方式：</h5>
          <div style="background: var(--bg-primary); padding: 12px; border-radius: 6px; margin: 8px 0; border-left: 3px solid #18a058;">
            <p style="margin: 0; font-family: 'Courier New', monospace; font-size: 13px; font-weight: 600; color: var(--primary-color);">ctx start</p>
            <p style="margin: 4px 0 0 0; font-size: 12px; color: var(--text-secondary);">• 后台启动所有服务<br/>• 可以关闭终端窗口<br/>• 代理服务保持运行</p>
          </div>

          <h5 style="margin: 12px 0 8px 0; font-size: 13px; color: #18a058;">[LOG] 日常工作流：</h5>
          <div style="font-size: 12px; line-height: 1.8; color: var(--text-secondary);">
            <code style="background: var(--bg-primary); padding: 2px 6px; border-radius: 3px; color: var(--primary-color);">ctx start</code> 启动服务<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px; border-radius: 3px; color: var(--primary-color);">ctx status</code> 查看状态<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px; border-radius: 3px; color: var(--primary-color);">ctx logs</code> 查看日志<br/>
            <code style="background: var(--bg-primary); padding: 2px 6px; border-radius: 3px; color: var(--primary-color);">ctx stop</code> 停止服务
          </div>
        </div>

        <div class="help-section">
          <h4>[NET] 网络访问：Host、端口与 HTTPS</h4>
          <p>服务默认只监听本机回环地址 <code>127.0.0.1</code>，Web UI 与 WebSocket 共用同一个端口，默认 <code>19999</code>：</p>
          <div style="background: var(--bg-primary); padding: 12px; border-radius: 6px; margin: 8px 0; border-left: 3px solid #18a058;">
            <p style="margin: 0; font-family: 'Courier New', monospace; font-size: 13px; font-weight: 600; color: var(--primary-color);">http://localhost:19999</p>
          </div>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[HOST] 监听地址与局域网访问</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx ui</code>
              <span>前台启动 Web UI，仅本机访问</span>
            </div>
            <div class="command-item">
              <code>ctx ui start</code>
              <span>后台启动 Web UI（PM2），仅本机访问</span>
            </div>
            <div class="command-item">
              <code>ctx ui --host</code>
              <span>前台启动，监听 0.0.0.0</span>
            </div>
            <div class="command-item">
              <code>ctx ui start --host</code>
              <span>后台启动，监听 0.0.0.0</span>
            </div>
            <div class="command-item">
              <code>ctx start --host</code>
              <span>后台启动全部服务并开放局域网</span>
            </div>
          </div>
          <p style="font-size: 12px; line-height: 1.8;"><code>--hosts</code> 是 <code>--host</code> 的别名。开启后局域网内可通过 <code>http://&lt;本机IP&gt;:19999</code> 访问（HTTPS 模式为 <code>https://&lt;本机IP&gt;:19999</code>）。</p>
          <p style="font-size: 12px; line-height: 1.8;">安全限制：LAN 模式下远程写操作默认被拒绝（返回 <code>403 LAN_REMOTE_WRITE_BLOCKED</code>），只读接口仍可访问。确需远程修改配置时显式授权：</p>
          <div style="background: var(--bg-primary); padding: 12px; border-radius: 6px; margin: 8px 0; border-left: 3px solid #d03050; font-family: 'Courier New', monospace; font-size: 12px; color: var(--primary-color);">
            CC_TOOL_ALLOW_REMOTE_WRITE=true ctx ui --host
          </div>
          <p style="font-size: 12px; line-height: 1.8;">建议同时在「设置 → 安全」启用访问密码；忘记密码可运行 <code>ctx security reset</code> 关闭密码。不要把面板直接暴露到公网。</p>
          <p style="font-size: 12px; line-height: 1.8; color: #d03050;">注意：后台（PM2）模式不会自动转发任意环境变量（仅显式透传 <code>HOME</code>、<code>PATH</code>、<code>CODEX_HOME</code>、<code>OMP_*</code> 等固定运行时变量）。如需远程写授权，请使用前台 <code>ctx ui --host</code>；后台模式建议保持远程写关闭。</p>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[LOCK] HTTPS</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx ui --https</code>
              <span>前台启动本地 HTTPS</span>
            </div>
            <div class="command-item">
              <code>ctx ui start --https</code>
              <span>后台启动本地 HTTPS</span>
            </div>
            <div class="command-item">
              <code>ctx ui --host --https</code>
              <span>HTTPS + 局域网访问</span>
            </div>
          </div>
          <ul>
            <li>首次启用自动生成自签名证书，保存在 <code>~/.cc-tool/config/https/</code>：macOS/Linux 为 <code>localhost-key.pem</code>、<code>localhost-cert.pem</code>，Windows 为 <code>localhost.pfx</code>。</li>
            <li>证书生成依赖 <code>openssl</code>（Windows 使用 PowerShell 兜底）；缺失时启动会报「无法生成 HTTPS 本地证书」。</li>
            <li>证书只签发给 <code>localhost</code>、<code>127.0.0.1</code>、<code>::1</code>；通过局域网 IP 访问会提示证书不匹配，需要手动信任或改用 HTTP。</li>
            <li>浏览器通知等安全上下文 API 仅在 <code>localhost</code> 或 HTTPS 页面可用；WebSocket 会自动跟随页面协议切换 <code>ws</code>/<code>wss</code>。</li>
          </ul>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[CONFIG] 端口配置</h5>
          <ul>
            <li>Web UI 端口默认 <code>19999</code>，范围 1024-65535。</li>
            <li>修改方式：运行 <code>ctx port</code>，或在 Web UI「设置 → 高级 → 端口配置」中修改。</li>
            <li>保存后需运行 <code>ctx restart</code> 重启服务才会生效；端口被占用时启动会提示清理或改用其他端口。</li>
          </ul>
        </div>

        <div class="help-section">
          <h4>[CFG] 环境变量</h4>
          <div class="command-list">
            <div class="command-item">
              <code>CC_TOOL_ALLOW_REMOTE_WRITE=true</code>
              <span>允许 LAN 远程写操作；默认关闭</span>
            </div>
            <div class="command-item">
              <code>CC_TOOL_LOG_REQUESTS=true</code>
              <span>记录代理请求快照到 ~/.cc-tool/&lt;platform&gt;-requests.jsonl，供网关协议转换调试</span>
            </div>
            <div class="command-item">
              <code>CC_TOOL_LOG_API_REQUESTS=true</code>
              <span>记录 Web UI REST API 请求到 ~/.cc-tool/logs/api-requests.jsonl</span>
            </div>
            <div class="command-item">
              <code>CC_TOOL_MEMORY_TRACE=1</code>
              <span>输出启动与日志轮询阶段的内存占用追踪</span>
            </div>
            <div class="command-item">
              <code>CC_TOOL_PROJECT_PATH_ALLOWLIST</code>
              <span>额外项目路径白名单，多个绝对路径用系统路径分隔符连接</span>
            </div>
            <div class="command-item">
              <code>CLAUDE_CONFIG_DIR / CODEX_HOME</code>
              <span>覆盖 Claude / Codex 原生配置目录</span>
            </div>
          </div>
          <p style="font-size: 12px; color: var(--text-secondary); margin: 8px 0 0 0; line-height: 1.8;">环境变量需在启动进程的环境中设置，修改后重启服务生效。日志类变量会把请求内容写入磁盘，排障完成后建议关闭。</p>
        </div>

        <div class="help-section">
          <h4>[AI] 支持的 AI 工具</h4>
          <ul>
            <li><strong>Claude Code</strong>：Anthropic 官方命令行工具，支持 Claude 系列模型</li>
            <li><strong>Codex</strong>：支持 OpenAI GPT 系列和 Claude 模型（通过 OpenAI 兼容格式）</li>
            <li><strong>Gemini</strong>：支持 Google Gemini 系列模型</li>
            <li><strong>OpenCode</strong>：支持 OpenCode 原生配置、渠道和会话管理</li>
            <li><strong>OMP</strong>：OMP 专用动态网关，统一管理 OMP 渠道与原生配置</li>
            <li><strong>DSH</strong>：DSH 服务、渠道和统计管理</li>
          </ul>
        </div>

        <div class="help-section">
          <h4>[LOG] 命令行用法</h4>

          <h5 style="margin: 16px 0 8px 0; font-size: 14px; color: var(--primary-color);">[START] 服务管理</h5>
          <div class="command-list">
            <div class="command-item">
              <code>ctx start</code>
              <span>后台启动所有服务（推荐）</span>
            </div>
            <div class="command-item">
              <code>ctx stop</code>
              <span>停止所有服务</span>
            </div>
            <div class="command-item">
              <code>ctx restart</code>
              <span>重启所有服务</span>
            </div>
            <div class="command-item">
              <code>ctx status</code>
              <span>查看服务状态</span>
            </div>
            <div class="command-item">
              <code>ctx ui</code>
              <span>前台启动 Web UI（仅本机）</span>
            </div>
            <div class="command-item">
              <code>ctx ui start</code>
              <span>后台启动 Web UI（支持 --host / --https）</span>
            </div>
            <div class="command-item">
              <code>ctx ui stop</code>
              <span>停止 Web UI（支持 restart/status）</span>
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
          <h4>[TARGET] Web UI 功能</h4>
          <ul>
            <li><strong>多类型支持</strong>：统一管理 Claude Code、Codex、Gemini 三种工具的项目和会话</li>
            <li><strong>项目管理</strong>：查看所有项目，支持拖拽排序、搜索过滤、删除项目</li>
            <li><strong>会话管理</strong>：查看项目会话列表，支持搜索、Fork、删除、重命名</li>
            <li><strong>快速启动</strong>：点击会话可直接复制对应 AI 工具启动命令</li>
            <li><strong>动态切换</strong>：每种工具独立的渠道管理，可在右侧面板快速切换 API 渠道</li>
            <li><strong>实时日志</strong>：查看各类型代理的实时请求日志、token 消耗和成本统计</li>
            <li><strong>全局搜索</strong>：使用 <kbd>Cmd/Ctrl</kbd> + <kbd>K</kbd> 在所有项目中搜索对话内容</li>
          </ul>
        </div>

        <div class="help-section">
          <h4>[BOLT] 代理服务与渠道管理</h4>
          <p>每种 AI 工具都有独立的代理服务和渠道配置：</p>
          <ul>
            <li><strong>Claude 代理</strong>：端口 20088，支持 Anthropic API 格式</li>
            <li><strong>Codex 代理</strong>：端口 20089，支持 OpenAI API 格式（兼容 Claude）</li>
            <li><strong>Gemini 代理</strong>：端口 20090，支持 Gemini API 格式</li>
            <li><strong>OpenCode 代理</strong>：端口 20091</li>
            <li><strong>OMP 代理</strong>：端口 20092，OMP 专用动态网关</li>
            <li><strong>DSH 代理</strong>：端口 20093</li>
          </ul>
          <p>以上端口均可在 <code>ctx port</code> 或「设置 → 高级 → 端口配置」中修改，重启后生效。</p>
          <p>在 Dashboard 或各工具详情页，可以添加多个渠道并快速切换，无需修改配置文件或重启工具。</p>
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
            <a href="https://github.com/ZeaoZhang/coding-tool-x" target="_blank">GitHub 仓库</a>
            <a href="https://github.com/ZeaoZhang/coding-tool-x/issues" target="_blank">问题反馈</a>
          </div>
        </div>
      </div>
    </n-modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch, defineAsyncComponent, reactive } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { NTooltip, NSwitch, NSpin, NModal, NIcon, NText, NInput, NButton, NSpace, NDropdown, NDrawer, NDrawerContent } from 'naive-ui'
import { ServerOutline, ExtensionPuzzleOutline, MoonOutline, SunnyOutline, SettingsOutline, HomeOutline, BookmarkOutline, ChatboxOutline, WarningOutline, FolderOpenOutline, StatsChartOutline, EllipsisHorizontal, OptionsOutline } from '@vicons/ionicons5'
import HeaderButton from './HeaderButton.vue'
import EnvConflictModal from './EnvConflictModal.vue'
import { updateNestedUIConfig } from '../api/ui-config'
import { checkEnvConflicts } from '../api/env'
import { getSecurityStatus, verifySecurityPassword } from '../api/security'
import message from '../utils/message'
import { formatErrorMessage } from '../utils/error-message'
import { useTheme } from '../composables/useTheme'
import { useGlobalState } from '../composables/useGlobalState'
import { useFavorites } from '../composables/useFavorites'
import { useDashboard } from '../composables/useDashboard'
import { getRoutePlatform } from '../config/platformCatalog'
import { buildPlatformNavigation } from '../config/platformCatalog'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'
// RightPanel is part of every CLI route's primary layout. Keeping this shell
// in the entry chunk avoids a circular lazy chunk (RightPanel -> app entry)
// that leaves the panel unmounted in production browsers.
import { openInNewTab } from '../utils/open-url'
import RightPanel from './RightPanel.vue'
import { useResponsiveDrawer } from '../composables/useResponsiveDrawer'
const RecentSessionsDrawer = defineAsyncComponent(() => import('./RecentSessionsDrawer.vue'))
const FavoritesDrawer = defineAsyncComponent(() => import('./FavoritesDrawer.vue'))
const ChatHistoryDrawer = defineAsyncComponent(() => import('./ChatHistoryDrawer.vue'))
const SettingsDrawer = defineAsyncComponent(() => import('./SettingsDrawer.vue'))
const McpDrawer = defineAsyncComponent(() => import('./McpDrawer.vue'))
const SkillLibraryDrawer = defineAsyncComponent(() => import('./SkillLibraryDrawer.vue'))
const PromptsDrawer = defineAsyncComponent(() => import('./PromptsDrawer.vue'))
const GatewayConvertDrawer = defineAsyncComponent(() => import('./GatewayConvertDrawer.vue'))
const SkillsDrawer = defineAsyncComponent(() => import('./SkillsDrawer.vue'))
const CommandsDrawer = defineAsyncComponent(() => import('./CommandsDrawer.vue'))
const AgentsDrawer = defineAsyncComponent(() => import('./AgentsDrawer.vue'))
const PluginsDrawer = defineAsyncComponent(() => import('./PluginsDrawer.vue'))
const WorkspaceDrawer = defineAsyncComponent(() => import('./WorkspaceDrawer.vue'))
const ConfigTemplatesDrawer = defineAsyncComponent(() => import('./ConfigTemplatesDrawer.vue'))
const ConfigExportDrawer = defineAsyncComponent(() => import('./ConfigExportDrawer.vue'))

// 使用主题 composable
const { isDark, toggleTheme } = useTheme()

// 使用全局状态 composable
const {
  getProxyState,
  startProxy,
  stopProxy
} = useGlobalState()
// 使用收藏功能
const { totalFavorites } = useFavorites()

// 使用 dashboard 聚合数据
const { dashboardData, isLoading: dashboardLoading, loadDashboard } = useDashboard()

const router = useRouter()
const route = useRoute()
const APP_NAME = 'coding-tool-x'

// 导航状态
const currentRoute = computed(() => route.name)
const currentChannel = computed(() => getRoutePlatform(route) || null)
const moreMenuOptions = computed(() => {
  const options = [
    { label: '配置模板', key: 'config-templates' },
    { label: '配置导入/导出', key: 'config-export' },
    { type: 'divider', key: 'divider-1' },
    { label: '使用帮助', key: 'help' },
    { label: 'GitHub 仓库', key: 'github' }
  ]
  if (['opencode', 'omp'].includes(currentChannel.value)) {
    options.unshift({ label: 'CLI 请求转换', key: 'gateway-convert' })
  }
  return options
})
const { enabledPlatforms } = useEnabledCliPlatforms()
const currentPlatform = computed(() => enabledPlatforms.value.find(platform => platform.key === currentChannel.value) || null)
const supportsNativeLogs = computed(() => currentPlatform.value?.capabilities?.nativeLogs === true)
const platformNavigation = computed(() => buildPlatformNavigation(enabledPlatforms.value))
const routeViewKey = computed(() => route.path)
const showChannels = ref(true)
const showLogs = ref(true)


// 是否显示右侧面板（首页不显示）
const shouldShowRightPanel = computed(() => {
  return currentChannel.value && (showChannels.value || (showLogs.value && supportsNativeLogs.value))
})
const { drawerWidth: channelDrawerWidth, windowWidth } = useResponsiveDrawer(480)
const useChannelDrawer = computed(() => windowWidth.value <= 1024)
const showChannelDrawer = ref(false)
const channelDrawerTitle = computed(() => showChannels.value ? '渠道与日志' : '实时日志')

watch([currentChannel, useChannelDrawer, shouldShowRightPanel], () => {
  showChannelDrawer.value = false
})

const showRecentDrawer = ref(false)
const showFavoritesDrawer = ref(false)
const showSettingsDrawer = ref(false)
const showMcpDrawer = ref(false)
const showSkillLibraryDrawer = ref(false)
const showPromptsDrawer = ref(false)
const showGatewayConvertDrawer = ref(false)
const showHelpModal = ref(false)
const showWorkspaceDrawer = ref(false)
const showConfigTemplatesDrawer = ref(false)
const showConfigExportDrawer = ref(false)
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
const loadedDrawers = reactive(new Set())

function isDrawerLoaded(name) {
  return loadedDrawers.has(name)
}

function markDrawerLoaded(name) {
  loadedDrawers.add(name)
}
watch(
  [chatHistoryRef, chatHistorySession, chatHistoryChannel, showChatHistory],
  ([drawer, session, , visible]) => {
    if (drawer && session && visible) {
      drawer.open()
    }
  },
  { flush: 'post' }
)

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

// 根据当前平台 key 读取代理状态，不为未知 key 回退到 Claude。
const effectiveProxyRunning = computed(() => Boolean(
  getProxyState(currentChannel.value)?.value?.running
))
const effectiveProxyLoading = computed(() => Boolean(
  getProxyState(currentChannel.value)?.value?.loading
))

function getCurrentProxyState(channelType = currentChannel.value) {
  return getProxyState(channelType)
}

// Load panel visibility from server using dashboard API
async function loadPanelSettings() {
  try {
    const data = await loadDashboard()
    if (data && data.uiConfig) {
      showChannels.value = data.uiConfig.panelVisibility?.showChannels !== false
      showLogs.value = data.uiConfig.panelVisibility?.showLogs !== false
    }
  } catch (err) {
    console.error('Failed to load dashboard data:', err)
  }
}

// Save panel visibility to server
async function savePanelSettings() {
  try {
    await updateNestedUIConfig('panelVisibility', 'showChannels', showChannels.value)
    await updateNestedUIConfig('panelVisibility', 'showLogs', showLogs.value)
  } catch (err) {
    console.error('Failed to save panel settings:', err)
  }
}

// Toggle handlers
function toggleChannels() {
  showChannels.value = !showChannels.value
  savePanelSettings()
}

function toggleLogs() {
  showLogs.value = !showLogs.value
  savePanelSettings()
}

function openGithub() {
  if (!openInNewTab('https://github.com/ZeaoZhang/coding-tool-x')) {
    message.warning('无法打开链接，请检查浏览器弹窗拦截')
  }
}
function openDrawer(name, visibleRef) {
  markDrawerLoaded(name)
  visibleRef.value = true
}

function openRecentDrawer() {
  openDrawer('recent', showRecentDrawer)
}

function openFavoritesDrawer() {
  openDrawer('favorites', showFavoritesDrawer)
}

function openSettingsDrawer() {
  openDrawer('settings', showSettingsDrawer)
}

function openMcpDrawer() {
  openDrawer('mcp', showMcpDrawer)
}

function openSkillLibraryDrawer() {
  openDrawer('skill-library', showSkillLibraryDrawer)
}

function openPromptsDrawer() {
  openDrawer('prompts', showPromptsDrawer)
}

function openWorkspaceDrawer() {
  // On the workspaces route the panel is already on screen.
  if (currentRoute.value === 'workspaces') return
  openDrawer('workspace', showWorkspaceDrawer)
}

function openConfigTemplatesDrawer() {
  openDrawer('config-templates', showConfigTemplatesDrawer)
}

function openConfigExportDrawer() {
  openDrawer('config-export', showConfigExportDrawer)
}

function handleMoreMenuSelect(key) {
  if (key === 'gateway-convert') {
    openGatewayConvertDrawer()
    return
  }
  if (key === 'config-templates') {
    openConfigTemplatesDrawer()
    return
  }
  if (key === 'config-export') {
    openConfigExportDrawer()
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

// 统一的代理切换处理器（根据当前 channel 路由到正确的代理）
async function handleProxyToggle(newValue) {
  const channelType = currentChannel.value
  if (!channelType) return
  const proxyState = getCurrentProxyState(channelType)
  proxyState.value.loading = true

  try {
    let result
    if (newValue) {
      result = await startProxy(channelType)
    } else {
      result = await stopProxy(channelType, { refreshChannelsDrawer: true })
    }

    // 处理结果
    if (result.success !== false) {
      if (channelType === 'omp') {
        message.success(newValue ? 'OMP 动态切换已启用' : 'OMP 已切换为多渠道直连模式')
      } else {
        message.success(newValue ? '代理已启动' : '代理已停止')
      }
      // 自动展示/隐藏日志面板
      if (newValue) {
        showLogs.value = true
      }
      savePanelSettings()
    } else {
      message.error(formatErrorMessage(result.error))
    }
  } catch (error) {
    message.error(formatErrorMessage(error.response?.data?.error || error))
  } finally {
    proxyState.value.loading = false
  }
}

// 监听来自 SettingsDrawer 的面板可见性变化
function handlePanelVisibilityChange(event) {
  const { showChannels: newShowChannels, showLogs: newShowLogs } = event.detail
  showChannels.value = newShowChannels
  showLogs.value = newShowLogs
}

onMounted(() => {
  loadPanelAccessStatus()

  // 加载面板可见性设置
  loadPanelSettings()

  // 监听面板可见性变化事件
  window.addEventListener('panel-visibility-change', handlePanelVisibilityChange)

  window.addEventListener('open-skills-drawer', openSkillsDrawer)
  window.addEventListener('open-commands-drawer', openCommandsDrawer)
  window.addEventListener('open-agents-drawer', openAgentsDrawer)
  window.addEventListener('open-plugins-drawer', openPluginsDrawer)
  window.addEventListener('open-gateway-convert-drawer', openGatewayConvertDrawer)

  // 检测环境变量冲突
  checkEnvConflictsOnLoad()
})

onUnmounted(() => {
  // 移除事件监听
  window.removeEventListener('panel-visibility-change', handlePanelVisibilityChange)
  window.removeEventListener('open-skills-drawer', openSkillsDrawer)
  window.removeEventListener('open-commands-drawer', openCommandsDrawer)
  window.removeEventListener('open-agents-drawer', openAgentsDrawer)
  window.removeEventListener('open-plugins-drawer', openPluginsDrawer)
  window.removeEventListener('open-gateway-convert-drawer', openGatewayConvertDrawer)
})

function openSkillsDrawer(event) {
  skillsDrawerPlatform.value = event?.detail?.platform || ''
  skillsDrawerProjectPath.value = event?.detail?.cwd || event?.detail?.projectPath || ''
  openDrawer('skills', showSkillsDrawer)
}


function openCommandsDrawer(event) {
  commandsDrawerPlatform.value = event?.detail?.platform || ''
  openDrawer('commands', showCommandsDrawer)
}

function openAgentsDrawer(event) {
  agentsDrawerPlatform.value = event?.detail?.platform || ''
  openDrawer('agents', showAgentsDrawer)
}

function openPluginsDrawer(event) {
  pluginsDrawerPlatform.value = event?.detail?.platform || ''
  pluginsDrawerProjectPath.value = event?.detail?.cwd || event?.detail?.projectPath || ''
  openDrawer('plugins', showPluginsDrawer)
}

function openGatewayConvertDrawer() {
  if (!['opencode', 'omp'].includes(currentChannel.value)) {
    return
  }
  openDrawer('gateway', showGatewayConvertDrawer)
}

watch(() => currentChannel.value, (channel) => {
  if (!['opencode', 'omp'].includes(channel) && showGatewayConvertDrawer.value) {
    showGatewayConvertDrawer.value = false
  }
})

// Handle view history from favorites
function handleViewHistoryFromFavorites({ session, channel }) {
  chatHistorySession.value = session
  chatHistoryChannel.value = channel
  showChatHistory.value = true
}
</script>

<style scoped>
/* ========== 基础布局 ========== */
.layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--bg-primary);
}

/* ========== 顶部导航栏 ========== */
.header {
  height: 74px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 22px;
  background: var(--gradient-header);
  border-bottom: 1px solid var(--border-primary);
  flex-shrink: 0;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.34) inset;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-primary) 82%, transparent);
  border: 1px solid var(--border-primary);
  box-shadow: 0 14px 34px rgba(15, 23, 29, 0.08);
}

.more-menu-trigger {
  display: flex;
}

.header-divider {
  width: 1px;
  height: 24px;
  background: rgba(149, 167, 175, 0.35);
  margin: 0 2px;
}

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

/* ========== Logo 区域 ========== */
.logo-section {
  display: flex;
  align-items: center;
  gap: 14px;
  cursor: pointer;
  color: inherit;
  text-decoration: none;
  padding: 8px 14px;
  border-radius: 18px;
  margin-left: -8px;
  transition: background 0.2s;
}

.logo-section:hover {
  background: var(--hover-bg);
}

.logo-wrapper {
  width: 40px;
  height: 40px;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(24, 160, 88, 0.18), rgba(24, 160, 88, 0.05));
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 10px 24px rgba(15, 23, 29, 0.08);
}

.logo-image {
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.title-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.title-main {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--brand-title-color);
  line-height: 1.2;
}

.title-sub {
  font-size: 11px;
  color: var(--text-tertiary);
}

/* ========== 导航标签 ========== */
.nav-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 28px;
  padding: 6px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-primary) 86%, transparent);
  border: 1px solid var(--border-primary);
  box-shadow: 0 14px 36px rgba(15, 23, 29, 0.08);
}

.nav-tab {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.2s;
  position: relative;
}

.nav-tab:hover {
  background: var(--hover-bg);
}

.nav-tab.active {
  background: var(--primary-color-soft);
}

.nav-tab.active::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  border: 1px solid rgba(24, 160, 88, 0.22);
  background: transparent;
}

.nav-icon {
  color: var(--text-tertiary);
}

.nav-tab:hover .nav-icon,
.nav-tab.active .nav-icon {
  color: var(--primary-color, #18a058);
}

.nav-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.nav-tab:hover .nav-label,
.nav-tab.active .nav-label {
  color: var(--primary-color, #18a058);
}

.nav-tab.active .nav-label {
  font-weight: 600;
}

/* ========== 主容器 ========== */
.main-container {
  display: flex;
  flex: 1;
  height: calc(100vh - 74px);
  min-height: 0;
  overflow: hidden;
}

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
  height: 100%;
  overflow: hidden;
}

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

/* ========== 响应式样式 ========== */
.header-actions,
.nav-tabs {
  backdrop-filter: blur(14px);
}

[data-theme="dark"] .header {
  border-bottom-color: rgba(43, 66, 74, 0.92);
  box-shadow: inset 0 -1px 0 rgba(255, 255, 255, 0.03);
}

[data-theme="dark"] .header-actions,
[data-theme="dark"] .nav-tabs {
  background: rgba(12, 21, 27, 0.86);
  border-color: rgba(54, 76, 86, 0.9);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.26);
}

[data-theme="dark"] .logo-section:hover {
  background: rgba(255, 255, 255, 0.05);
}

@media (max-width: 1024px) {
  .header { height: 68px; padding: 10px 16px; }
  .main-container { height: calc(100vh - 68px); }
  .nav-tabs { margin-left: 8px; padding: 5px 6px; min-width: 0; overflow-x: auto; }
  .nav-tab { flex-shrink: 0; }
  .header-actions { gap: 2px; flex-shrink: 0; }
  .title-group { display: none; }
}

@media (max-width: 768px) {
  .header { height: 60px; padding: 8px 12px; }
  .main-container { height: calc(100vh - 60px); }
  .logo-wrapper { width: 28px; height: 28px; }
  .logo-image { width: 18px; height: 18px; }
  .title-main { font-size: 14px; }
  .title-sub { display: none; }
  .nav-tabs { margin-left: 10px; gap: 2px; padding: 4px 5px; }
  .nav-tab { padding: 6px 10px; gap: 4px; }
  .nav-label { font-size: 12px; }
  .header-actions { gap: 2px; }
}

@media (max-width: 640px) {
  .header { height: auto; padding: 6px 8px; display: grid; grid-template-columns: auto minmax(0, 1fr); row-gap: 4px; }
  .header-actions { grid-column: 1 / -1; justify-self: center; max-width: 100%; box-sizing: border-box; overflow-x: auto; }
  .main-container { flex: 1; min-height: 0; }
  .title-group { display: none; }
  .nav-tabs { margin-left: 8px; min-width: 0; overflow-x: auto; justify-content: flex-start; }
  .nav-tab { padding: 4px 6px; flex-direction: column; gap: 2px; }
  .nav-label { font-size: 10px; }
}
</style>
