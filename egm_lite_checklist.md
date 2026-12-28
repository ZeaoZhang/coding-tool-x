# CTX 当前改动：代码与 UI 审核、修复清单

审核范围为执行前工作区相对 HEAD 的全部变更。初查的六项风险不是已复现结论。按下列公开行为逐项先写回归用例，再做最小修复；保留 Vue、Pinia、Naive UI 和平台驱动架构。

## 基线和独立审核

起点 `e5ca3654cf2b81ab9361465df8fa57d330179af3`。外部快照 `/var/folders/g1/rh67f1j10jg578t7q2lqx7q00000gn/T/tmp.xBmhThQDMV/`：`status`（186 行）、`new`（62 个含本清单）、`base.patch`、`base/`（src、tests、dist、package.json）。Node 24.11.1、SQLite 3.50.4，支持 iterate 和 Zstandard。

- [x] 执行 `git rev-parse HEAD`、`git status --short`、`git diff HEAD --binary`、`git ls-files --others --exclude-standard`。首次实现编辑前在本清单记录起点、已有变更清单和仓库外快照位置。保存重叠目标原文（含未跟踪和忽略文件），区分原始改动与本轮补丁；不暂存、不提交。
- [x] 将完整变更按前端交互与视觉、服务端与 CLI、平台驱动与恢复、测试覆盖分配给独立只读子代理。逐文件核对覆盖，含新增、删除、锁文件和文档；检查异步状态、失败路径、遗留入口和重复逻辑。缺失材料标明未覆盖，不判通过。
- [x] 对照[平台显示与恢复约定](README.md#L22-L32)核查 DSH 原生连接、凭据保留、通知、MCP、插件、历史和备份恢复；确认隐藏不等于停用或删除。记录新增发现的复现步骤、严重度和目标；超出下面文件的修复先暂停扩围，不顺手改写无关代码。

## 修复目标与测试边界

### P1 插件异步串扰 / P2 选择失效

- [x] [PluginsPanel.test.js](src/web/src/components/__tests__/PluginsPanel.test.js#L21-L83)：用两个平台的同标识插件和可控 Promise 覆盖安装、卸载、启停；切换 A→B、A→B→A 后让旧请求成功、拒绝或超时，断言列表、提示、忙碌状态和新请求互不污染。覆盖隐藏当前平台、失效链接、零候选、固定项目上下文。
- [x] [PluginsPanel.vue](src/web/src/components/PluginsPanel.vue#L153-L180)：独立页仅选[可见且支持插件的平台](src/web/src/composables/useEnabledCliPlatforms.js#L27-L32)，失效时按顺序回退，零候选显示空态；固定上下文不可用时不跨平台操作。切换时清理旧详情与仓库操作；[异步写入](src/web/src/components/PluginsPanel.vue#L411-L467)绑定发起时的上下文和请求身份，防重复提交，失败后可重试。

### P1 渠道深链绕过平台显示

- [x] [Connections.test.js](src/web/src/views/__tests__/Connections.test.js#L78-L136)：区分已隐藏、已禁用、未知、仅资源平台；覆盖直接打开、运行中隐藏、延迟响应、无候选。断言不请求隐藏平台、不展示旧数据、不误操作其他代理。
- [x] [Connections.vue](src/web/src/views/Connections.vue#L110-L133)：显式目标必须在[已显示平台](src/web/src/stores/platforms.js#L19-L28)中且具备渠道或代理能力；无效显式目标不自动改投其他平台，保留禁用及不支持提示。无参数才默认按顺序选择。隐藏时关闭关联操作界面。
- [x] [useConnectionState.js](src/web/src/composables/useConnectionState.js#L1)：核查平台失效时轮询、请求和旧响应清理；仅在现有守卫不足且用例暴露问题时修改，不主动停止实际代理。

### P1 中文搜索重复扫描风险

- [x] [session-history-index.test.js](tests/unit/services/session-history-index.test.js#L877-L990)：通过公开搜索接口验证前 500 行无命中、后续命中、超过 500 条匹配、同时间排序、跨项目隔离、中英文大小写、无命中及助手和工具消息排除。详情仍能读取完整对话。
- [x] [session-history-index.js](src/server/services/session-history-index.js#L1069-L1110)：用有序单次迭代替代非 ASCII 重复 OFFSET 查询，提前达到 500 个匹配即停止，确保提前退出释放迭代器。保留用户消息范围、既有匹配语义、排序及上限；不建立正文全文索引，不把一次扫描描述为非阻塞。

### P2 设置排序与空状态

- [x] [SettingsDrawer.test.js](src/web/src/components/__tests__/SettingsDrawer.test.js#L1)：通过显示设置操作验证六平台、首尾按钮、移动后立即重排、取消勾选再开启、保存失败可重试、重开后顺序和恢复默认。
- [x] [SettingsDrawer.vue](src/web/src/components/SettingsDrawer.vue#L103-L136)：按[编辑中的顺序](src/web/src/components/SettingsDrawer.vue#L2095-L2124)展示已选平台，未选项保持目录顺序且仍可开启；按钮可辨识所属平台，保存前不影响其他页面。
- [x] [Workbench.test.js](src/web/src/views/__tests__/Workbench.test.js#L144-L168)：覆盖仅非 Codex、混合范围、无可用候选、目录拒绝访问、筛选无结果与已有启动命令，断言提示和可执行操作匹配。
- [x] [Workbench.vue](src/web/src/views/Workbench.vue#L100-L118)：移除无关的固定 Codex 引导；区分未选可用平台、没有历史、权限不足和没有匹配，保留重新扫描、复制启动命令及清除筛选。

## 验证与交付

- [x] `npm --prefix src/web run test:unit -- PluginsPanel SettingsDrawer Connections Workbench ScopedSessionSearch useEnabledCliPlatforms SkillLibraryPanel McpManager PromptsManager`：核对相关页面和调用方回归，不放宽原断言。
- [x] 在隔离临时用户目录中运行 `npm run test:unit -- session-history-index session-history-worker dsh-history restore-service notification-hooks`，显式隔离各 CLI 路径，不触碰真实凭据或代理。
- [x] `npm run build:web` 后运行 `node tests/smoke/workbench.smoke.js`，使用其[隔离数据与随机端口](tests/smoke/workbench.smoke.js#L20-L62)。通过 Kettu 浏览器打开实际应用；不将构建通过等同于页面验收。
- [x] 浏览器逐页检查工作台、历史会话、渠道、监控、技能库、插件、MCP、提示词与设置。1280×800、768×1024、390×844，明暗主题；核对图标文字居中、操作栏对齐、换行、键盘焦点、无页面横溢或遮挡。留存截图或尺寸证据，记录控制台错误。
- [x] 实测保存六平台顺序、隐藏再开启 DSH、旧链接访问、切换插件、搜索用户消息和打开详情。确认技能底部分发开关无路径、无全局操作平台选择，监控仅列代理请求与日志，无快捷卡片，MCP 和提示词是独立页。异常、加载和空态分别验收。
- [x] 按基线逐文件区分本轮补丁与既有改动，记录实际通过、失败和未覆盖项；只勾选已完成任务。执行结束后等待独立差异审查命令。

## 延后实测、风险与排除项

- [x] 延后至执行阶段：用相同临时数据在基线和修复版本分别测 2,000 与 10,000 条用户消息的中文无命中、尾部命中和高命中查询；预热后各测 5 次，比较中位耗时、结果一致性与事件循环延迟。结果不一致或耗时回退时不得判定优化通过。
- [x] DSH 0.2.2-rc.1 在隔离 DSH_HOME 中通过 headless --dump-config 读取生成的连接地址。未使用真实密钥或发起上游请求；临时目录没有 tui profile。
- 已同意的审查排除项：无。已接受的 CONTEST：无。已接受的 ACK：无。

## 已批准的审查修订（优先于原条目）

- [x] 1. [代理操作](src/web/src/composables/useProxyControl.js#L62)及渠道测试：预检或确认中隐藏、切换、退出后，未提交的旧操作失效。
- [x] 2. [导航](src/web/src/components/Layout.vue#L102)及其测试：保留全局探测与停止能力，提示重新显示隐藏运行项；限制仅指页面请求。
- [x] 3. [插件仓库](src/web/src/components/PluginRepoManager.vue#L373)和插件面板测试覆盖导入、认证、仓库迟到结果、项目变化、抽屉重开。
- [x] 4. [工作台测试](src/web/src/views/__tests__/Workbench.test.js#L203)以相关操作和无错误链接替换旧链接断言，保留权限断言。
- [x] 5. 搜索测试观测真实候选查询次数及提前释放；上限 500 条匹配消息，保留计数与预览。
- [x] 6. [DSH 连接](src/platforms/drivers/dsh/channels.js#L117)、[DSH 测试](tests/unit/api/dsh-history.test.js#L71)：隔离验证既有凭据、空密钥、仅改模型删除、通知/MCP 共存、备份字节权限和外部变更拒绝；区分非托管操作。
- [x] 7. 保存构建目录，基准使用编辑前工作区而非 HEAD。
- [x] 8. 仅检查当前范围，区分隐藏、全部拒绝、过滤无结果；覆盖嵌入搜索。
- [x] 9. 可变平台夹具与超时拒绝；追加 platforms、global-store-requests、cliGuard、Layout.nav、Home 测试。
- [x] 10. 限时等待烟测输出地址，验收后停止并检查端口及清理。
- [x] 11. 临时基准固定数据和运行环境，独立计时探针，比较结果与分场景中位数。
- [x] 12. 记录 Node、SQLite、Zstandard 能力与跳过数，不将跳过计为通过。

## 验证结果与边界

- 前端 179/179，后端 204/204，均无跳过。Web 构建通过。隔离烟测已关闭，端口释放。布局测量见外部快照 layout.json，54 个组合没有测到页面横溢、可见控件越过右边界或带文字的小按钮图标中心偏差大于 3px；非逐像素验收。异常和延迟通过组件测试覆盖，不是每个页面都做了浏览器故障注入。
- 10,000 条合成用户消息，五次中位数（毫秒），无命中 90.92→1.17，尾部 90.29→1.19，高命中 3.31→2.94；结果一致。纯汉字 SQL 过滤，混合 Unicode 单次迭代；仍为同步查询。
- 原始变更静态审查发现下列扩围候选，未实测或修改：配置导出来源限制、覆盖导入提示词备份、插件注册与偏好导出；DSH MCP 写入与删除、渠道启停、通知平台和项目会话能力。需独立复现和授权后处理。

---

### 🔍 Assumption Lifecycle Legend:

- `[⚠️ UNVERIFIED]`: Siloed external contract. Requires indisputable evidence to verify.
- `[⏳ ACK]`: Acknowledged assumption. Factual evidence unavailable; risk accepted and opaque-box empirical test strictly scheduled.
