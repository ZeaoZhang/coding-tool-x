# Coding Tool X

在一个本地工作台里搜索 Claude Code、Codex、Gemini CLI、OpenCode 和 OMP 的历史对话，复制续接命令，继续上次的工作。也可以按需接入代理、共享技能、查看用量。

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.13.0-43853d?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat-square)
![Platforms](https://img.shields.io/badge/Platforms-Registry--driven-1f6feb?style=flat-square)

## 第一次使用

需要 Node.js **22.13.0 或更新版本**。建议先在项目目录里使用一次目标 CLI，以便生成历史记录。

```bash
npm install -g coding-tool-x
ctx ui
```

1. 打开终端显示的地址，默认是 [localhost:19999](http://localhost:19999)。前台运行时保留终端，用 `Ctrl+C` 退出。常驻使用 `ctx start`，用 `ctx status` 查看状态、`ctx stop` 停止。
2. 进入「历史会话」，按 `Cmd/Ctrl + K` 搜索项目或对话。例如输入「支付超时」，从搜索结果确认项目和 CLI，打开对话查看上下文。
3. 复制续接命令，在对应项目的终端中执行。复制不会启动新的 CLI。没有记录时检查扫描路径，完成一次对话后重新扫描。查历史不需要添加 API Key 或启用代理。

首次安装默认进入工作台。已有用户保留实时监控首页，可在工作台或实时监控页点击「设为首页」。设置中的「平台显示」决定哪些平台出现在功能页面和资源分发列表中。可以开启任意数量的平台，隐藏平台时保留其配置和数据。

### 切换渠道和管理技能

- **渠道管理**：独立于历史会话，在这里配置渠道、测速和启停代理。启用可能修改原生配置；关闭工作台前，先停止依赖它的代理并确认 CLI 恢复直连。渠道参与调度不代表最近请求由它处理。
- **技能库**：先查看本地来源；扫描只准备清单，确认迁移才会备份原件并建立受管链接。远端刷新需手动触发。分发前核对目标 CLI，关闭分发不删除中心库。
- **配置恢复**：核对记录和差异后再恢复。没有可用备份或文件已被外部修改时，先保留当前版本，手动核对。`ctx reset` 仅针对 Claude 的代理配置，不是全平台还原。

### 数据和卸载

配置、日志、缓存和会话索引位于 `~/.cc-tool`，可能包括对话内容。不要公开完整备份。卸载前检查并解除代理、通知和技能托管，确认原生 CLI 仍可用，再停止后台服务并执行 `npm uninstall -g coding-tool-x`。卸载 npm 包不会自动恢复配置；仍有受管链接时不要删除数据目录。

从侧栏直接进入「MCP 服务器」(`/mcp`) 或「提示词」(`/prompts`)，可单独收藏、刷新和返回。

## 适合做什么

- 统一查看已启用平台的项目和会话
- 管理多渠道代理、测速、模型探测和健康状态
- 集中托管 Prompts、Skills、Agents、Commands、MCP、Plugins 等常用配置项
- 为多项目创建工作区，必要时自动创建 Git worktree
- 统一查看请求量、Token、费用趋势与实时日志
- 导入导出整套配置，包含原生配置快照

## 功能概览

### 会话与项目

- 支持内置平台及已启用扩展平台的项目与会话列表；具体能力以平台 Manifest 为准
- 支持项目排序、项目搜索、会话排序、会话搜索
- 支持最近会话、收藏、别名、聊天记录查看
- 支持新建会话、删除会话、复制启动命令
- Claude / Codex / Gemini 会话支持格式转换
- 支持将 Claude / Codex / Gemini 请求转换为 OpenCode 网关请求

### 多渠道代理

- 具备渠道能力的平台支持独立代理端口和独立渠道配置
- 支持渠道增删改查、启用 / 停用、权重、并发限制
- 支持速度测试、模型可用性探测、健康检查与故障冻结
- 支持模型重定向和默认测速模型配置
- Web UI 与 CLI 都可查看代理状态和日志

### 配置与托管

- 集中存储在 `~/.cc-tool`
- 保留并同步各平台原生配置目录，而不是替代原生用法
- 支持 Prompts 预设管理，并同步到声明 `prompts` capability 的平台提示文件；具体平台能力以 Manifest 为准
- 支持 Skills、Agents、Commands、Plugins 的中心托管与按支持的平台启停
- OMP Commands 按 OMP 原生语义管理为 slash commands，OMP Plugins 按 packages / extensions 管理
- 支持 MCP 服务器配置、预设、连通性测试和多平台写入；OMP 写入原生 `mcp.json`
- Skill 仓库只保存 source reference；手动刷新时下载仓库中发现的每个 Skill 完整目录，不保存仓库归档或 tree
- 在「技能库」或 `/skills` 中选择统一管理后，先核对迁移清单。确认后，ctx 将选中的用户技能集中到 `~/.cc-tool/storage/shared-skills/skills`，并用软链接保留原路径。同名技能需要选择版本；原版本保存在各技能目录旁的 `.ctx-skills-backup-*` 目录中。
- Skill 页面进入、浏览器刷新和页面切换只扫描本地；只有用户点击“刷新远端”才创建异步网络任务
- 在技能卡片底部打开或关闭对应 CLI 的分发开关。关闭分发只移除该 CLI 的受管链接。中心库、其他 CLI 的链接和用户已有的完整目录都会保留。目标名称已被原生目录或外部链接占用时，对应开关会标明原生或冲突状态。
- DSH（DeepSeek Harness）支持历史会话、搜索、续接和会话用量。可管理用户级与项目级 Skills 和指令、用户级 MCP、已安装的 profile 插件包及 DeepSeek 原生连接。用户级配置位于 `$DSH_HOME`（默认 `~/.dsh`）。
- 新创建或下载的 Skill 默认关闭，缓存完整后即可手动启用。
- 所有扫描到的 Skill 默认登记为 `managed=true`；`managed` 不等于已启用
- OMP 将全局提示词写入 agent 目录的 `AGENTS.md`（默认 `~/.omp/agent/AGENTS.md`，遵循 `OMP_CONFIG_DIR` / `OMP_PROFILE` / `PI_CODING_AGENT_DIR`）；原生 prompt templates 仍位于 agent 目录的 `prompts/`。有效控制面记录 MCP 和 Skill 的启用状态，以及 MCP 的信任和凭据引用。
- 支持 Claude、Codex、Gemini、OpenCode 的 OAuth 凭证池管理与回写原生配置；OMP auth 通过原生配置导入导出保留
- 支持 ZIP / JSON 配置导入导出

### 工作区与运维

- 支持多项目工作区
- 支持为 Git 仓库创建 worktree
- 支持配置模板，将提示词、技能、命令、代理、MCP、插件组合成一套模板
- 支持 Dashboard、Analytics、日志、统计导出、环境诊断
- 支持面板访问密码
- LAN 模式默认禁止远程写操作；只有显式设置 `CC_TOOL_ALLOW_REMOTE_WRITE=true` 才允许

### 通知

- 支持 Claude、Codex、Gemini、OpenCode、OMP 的任务完成通知托管
- 支持系统通知、浏览器通知和弹窗模式
- 支持飞书机器人 Webhook 通知

## 能力矩阵

| 能力 | Claude | Codex | Gemini | OpenCode | OMP |
| --- | --- | --- | --- | --- | --- |
| 项目 / 会话查看 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 渠道 / 代理管理 | 支持 | 支持 | 支持 | 支持 | 支持，含余额显示与批量测速 |
| Prompts 预设同步 | 支持 | 支持 | 支持 | 支持 | 支持（全局 `AGENTS.md`） |
| Skills 管理 | 支持 | 支持 | 支持 | 支持 | 原生支持 |
| Commands 管理 | 支持 | 支持 | 支持 | 支持 | 映射为 OMP commands |
| Agents 管理 | 支持 | 用户级 | 支持 | 支持 | 不提供直接原生管理 |
| Plugins 管理 | 支持 | 支持 | - | 支持 | 映射为 packages / extensions |
| MCP 管理 | 支持 | 支持 | 支持 | 支持 | 写入 OMP `mcp.json` |
| OAuth 凭证托管 | 支持 | 支持 | 支持 | 支持 | 原生 auth 导入导出，不提供 OAuth 抽屉托管 |
| 通知托管 | 支持 | 支持 | 支持 | 支持 | 支持 |
| 请求 / 会话统计 | 支持 | 支持 | 支持 | 支持 | 共享统计优先，空时回退到 OMP session usage |

补充说明:

- Codex Agents 目前仅支持用户级代理
- OpenCode 会话读取使用内置 `node:sqlite`，不再依赖本机 sqlite3 可执行文件
- OMP 的原生资源轴包含 skills、commands、prompt templates、packages / extensions 和 MCP `mcp.json`；集中式 Prompts 预设写入 agent 目录的 `AGENTS.md`（默认 `~/.omp/agent/AGENTS.md`），不写入 `prompts/` 模板目录；Agents 暂不作为独立可写配置文件管理
- OMP 平台键为 `omp`，全局提示词路径为 `<agentDir>/AGENTS.md`（`omp config path` 返回的目录）。
- DSH 全局提示词路径为 `$DSH_HOME/AGENTS.md`（默认 `~/.dsh/AGENTS.md`）。
- OMP OAuth 不在 OAuth Credentials 抽屉中直接增删改；`auth.json` 仍随 Config Export / Import 的 native config 快照迁移

## 配置驱动的平台扩展

- 平台目录由 Registry 统一发布；用户 Manifest 放在 `~/.cc-tool/config/platforms.json`，修改后由服务重新加载。
- 通用 CLI 必须提供有效 Manifest，并且只能使用项目 allowlist 中的通用 capability driver；声明式配置不会自动赋予任意 CLI 完整功能。
- 非标准协议（例如特殊数据库、OAuth / keychain 或平台专有配置语义）必须由专用 capability driver 实现，不能仅靠 Manifest 拼接出等价行为。
- 用户配置禁止加载任意 Node.js 模块、执行函数值或 shell 命令；Manifest 只能引用受控路径和已登记的 driver。
- 现有 CLI/API facade、OMP managed mode、旧的 mock path 和测试 seam 会继续保留；配置驱动扩展不会替换已有平台专用实现。

## 安装

### 全局安装

```bash
npm install -g coding-tool-x
```

### 国内镜像

```bash
npm install -g coding-tool-x --registry=https://registry.npmmirror.com
```

### 从源码运行

```bash
git clone https://github.com/ZeaoZhang/coding-tool.git
cd coding-tool
npm install
npm --prefix src/web install
npm run build:web
npm link
```

- Node.js `>= 22.13.0`
- 建议至少运行过一次目标 CLI，以便生成原生配置目录
- OpenCode 会话使用内置 `node:sqlite`，不再需要系统 sqlite3

## 快速开始

### 后台常驻

```bash
ctx start
ctx status
```

启动后默认访问:

- Web UI: `http://localhost:19999`

### 前台运行

```bash
ctx ui
```

### 本地 HTTPS

```bash
ctx ui --https
```

如需后台运行 HTTPS 版本，可使用 `ctx ui start --https`。

### 开启局域网访问

```bash
ctx ui --host
```

LAN 模式说明:

- 服务会监听 `0.0.0.0`
- 默认禁止 LAN 远程写操作，保护 Skill/MCP/配置控制面
- 如需允许远程写操作，必须显式设置:

```bash
CC_TOOL_ALLOW_REMOTE_WRITE=true ctx ui --host
```

### 单独控制平台代理

```bash
ctx claude start
ctx codex start
ctx gemini start
ctx opencode start
ctx omp start
```

## 常用命令

### 服务

| 命令 | 说明 |
| --- | --- |
| `ctx start` | 后台启动整套服务 |
| `ctx stop` | 停止后台服务 |
| `ctx restart` | 重启后台服务 |
| `ctx status` | 查看后台服务状态 |
| `ctx ui` | 前台启动 Web UI |
| `ctx ui --https` | 前台启动本地 HTTPS Web UI |
| `ctx ui start` | 后台启动 Web UI |
| `ctx ui start --https` | 后台启动本地 HTTPS Web UI |
| `ctx ui stop` | 停止后台 Web UI |
| `ctx ui restart` | 重启后台 Web UI |

### 平台代理

| 命令 | 说明 |
| --- | --- |
| `ctx claude start\|stop\|restart\|status` | Claude 代理管理 |
| `ctx codex start\|stop\|restart\|status` | Codex 代理管理 |
| `ctx gemini start\|stop\|restart\|status` | Gemini 代理管理 |
| `ctx opencode start\|stop\|restart\|status` | OpenCode 代理管理 |
| `ctx omp start\|stop\|restart\|status` | OMP 动态切换与单渠道直连管理 |

### 日志与统计

| 命令 | 说明 |
| --- | --- |
| `ctx logs` | 查看所有日志 |
| `ctx logs ui` | 查看 UI 日志 |
| `ctx logs claude` | 查看 Claude 代理日志 |
| `ctx logs omp` | 查看 OMP 相关 UI/server 日志 |
| `ctx logs --follow` | 实时追踪日志 |
| `ctx logs --lines 100` | 查看最近 100 行 |
| `ctx logs --clear` | 清空日志 |
| `ctx stats` | 查看总体统计 |
| `ctx stats claude` | 查看单个平台统计 |
| `ctx stats omp` | 查看 OMP 统计（内部兼容键仍为 `omp`） |
| `ctx stats export` | 导出统计数据 |
| `ctx doctor` | 运行环境诊断 |

### 其他

| 命令 | 说明 |
| --- | --- |
| `ctx update` | 检查并更新版本 |
| `ctx port` | 修改默认端口 |
| `ctx reset` | 尝试恢复 Claude 的代理配置 |
| `ctx restore --list` | 查看可恢复的配置变更记录 |
| `ctx restore <记录ID> --preview` | 预览恢复影响 |
| `ctx restore <记录ID> --apply` | 确认执行恢复 |
| `ctx security reset` | 关闭面板访问密码 |
| `ctx plugin list` | 查看已安装插件 |
| `ctx plugin install <git-url>` | 从 Git 安装插件 |

兼容说明:

- `ctx proxy start|stop|status` 仍保留为旧入口
- 新用法更推荐 `ctx claude ...`、`ctx codex ...`、`ctx gemini ...`、`ctx opencode ...`、`ctx omp ...`

## Web UI 主要模块

### 工作台与实时监控

- 工作台聚合最近会话；选择平台可进入项目列表
- 实时监控仅列出已选且支持代理的平台，按设置顺序展示状态、端口、今日请求、Token 和费用
- 实时日志按时间合并，支持平台筛选和仅看异常。DSH 用量来自会话记录，原生连接走 DSH 自己的上游。

### 项目与会话

- 项目列表、会话列表
- 全局搜索和项目内搜索
- 聊天历史查看
- 收藏、别名、删除、复制启动命令，部分平台支持 Fork


#### 项目级配置

在项目历史会话页点击“项目配置”，可管理当前项目的项目指令、Skill 和 MCP。
项目级 Skill 页面只扫描本地 artifact/native roots；远端仓库不会因为打开页面、刷新浏览器或切换项目而拉取。

支持的项目级原生位置：

| 平台 | 项目指令 | 项目 Skills | 项目 MCP |
| --- | --- | --- | --- |
| Claude | `CLAUDE.md` | `.claude/skills/` | `.mcp.json` |
| Codex | `AGENTS.md` | `.agents/skills/`（读取兼容 `.codex/skills/`） | `.codex/config.toml` 的 `[mcp_servers]` |
| Gemini | `GEMINI.md` | `.gemini/skills/` | `.gemini/settings.json` 的 `mcpServers` |
| OpenCode | `.opencode/AGENTS.md`（以平台 Manifest 为准） | `.opencode/skills/` | `.opencode/opencode.json` |
| OMP | 无单独项目指令文件 | `.omp/skills/` | `.omp/mcp.json` |

关闭项目 Skill 只解除该项目的受管链接。已有的原生目录、用户创建的链接和中心库内容都会保留。同名项目 Skill 优先于 inherited user Skill。
平台无法安全投影的 managed project Skill 返回 `projection: unsupported`，不伪造关闭成功。
静态 MCP 环境变量、Headers 或凭据禁止写入项目 Git；项目 MCP 只允许环境变量引用或 secret reference。
### 配置管理

- Prompts
- MCP
- Skills
- Commands
- Agents
- Plugins
- OAuth Credentials
- Config Export / Import

### 工作区与模板

- Workspaces
- Config Templates
- Git worktree 组织

### Analytics

- 多平台统计汇总
- 模型 / 渠道 / 工具维度分析
- 时间范围筛选
- CSV / JSON 导出

## 默认端口

| 服务 | 默认端口 |
| --- | --- |
| Web UI / WebSocket | `19999` |
| Claude Proxy | `20088` |
| Codex Proxy | `20089` |
| Gemini Proxy | `20090` |
| OpenCode Proxy | `20091` |
| OMP Proxy | `20092` |

可通过 `ctx port` 修改。

## 数据目录

### 中央目录

默认位于:

```text
~/.cc-tool
```

常见内容:

- `config/`: 主配置、Prompts、MCP、OAuth、工作区、模板等
- `configs/`: 托管的 skills / commands / agents / plugins
- `storage/`: 渠道、缓存、统计、内部运行数据
- `logs/`: 服务与代理日志
- `plugins/`: 插件安装与插件配置

### 原生配置目录

项目会继续读写各平台原生配置:

- Claude: `~/.claude`
- Codex: `${CODEX_HOME:-~/.codex}`
- Gemini: `~/.gemini`
- OpenCode:
  - 配置: `~/.config/opencode`
  - 数据: `~/.local/share/opencode`
- OMP: `${OMP_CODING_AGENT_DIR:-~/.omp/agent}`（`OMP_PROFILE` 会落到 `~/.omp/profiles/<name>/agent`）

## 开发

### 安装依赖

```bash
npm install
npm --prefix src/web install
```

### 启动前端开发服务器

```bash
npm run dev:web
```

### 启动后端开发模式

```bash
npm run dev:server
```

### 构建前端

```bash
npm run build:web
```

### 运行测试

```bash
npm test
```

当前仓库内置了基础命令、API 一致性、Codex Agents、Skills Provider、插件市场缓存等相关回归测试。

## 已知说明

- `ctx ui --host` 开启 LAN 访问后默认禁止远程写操作；只有显式设置 `CC_TOOL_ALLOW_REMOTE_WRITE=true` 才允许
- Skill refresh 是异步网络任务；打开 Skill 面板、刷新浏览器和切换页面只扫描本地
- 远端刷新会单独保存变更的内容。仍指向旧版本的分发链接可通过重新启用切换到新版本。
- MCP/Skill 的 secret 不写入 control manifest、项目 Git、任务状态、日志或 API 响应
- 项目 native Skill/MCP 若平台无法安全表达开关，会返回 `projection: unsupported` 或 `external`，不伪造关闭成功

## 可配置 CLI 平台

平台目录由 Registry 统一提供。用户扩展写入：

```text
~/.cc-tool/config/platforms.json
```

每个平台必须通过 Manifest 校验，并只能引用内置 allowlisted driver（例如 `generic-jsonl`、`generic-filesystem` 或 `generic-openai-compatible`）。配置文件不支持任意 Node.js 模块、`require`、函数值或 shell 命令；运行时不会从用户配置动态加载可执行代码。

声明稳定文件协议的平台可以直接复用 generic driver。特殊 SQLite schema、OAuth / keychain、非标准配置或特殊 fork 语义仍需要专用 capability driver；不能仅靠配置保证任意 CLI 获得完整功能对等。

现有 `ctx claude ...`、`ctx codex ...` 等 CLI/API 路径继续保留。`GET /api/platforms` 只返回安全的公共元数据；旧 facade、`require.resolve()` + `require.cache` 测试 seam 以及 OMP managed mode 都是有意保留的兼容契约。

## 相关文档

- [CHANGELOG.md](CHANGELOG.md)
- [docs/multi-channel-load-balancing.md](docs/multi-channel-load-balancing.md)
- [src/web/README.md](src/web/README.md)

## 致谢

特别感谢 [CooperJiang/coding-tool](https://github.com/CooperJiang/coding-tool) 提供的项目基础。`coding-tool-x` 在原有能力之上持续扩展，补齐了多平台支持、配置同步、扩展管理、工作区编排与分析面板等增强能力；没有上游项目打下的基础，这个增强型分支也很难持续演进。

也感谢所有在使用、反馈、测试和持续完善这个分支过程中提供帮助的贡献者与用户。正是这些真实场景下的需求、问题和建议，让这个项目逐步从单一工具发展成更完整的 Coding CLI 工作台。

## License

[MIT](LICENSE)
