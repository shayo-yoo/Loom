# Loom

Loom 是给 SillyTavern 用的扩展框架：它提供扩展注册、权限与同意提示、事件、状态持久化和声明式 UI，让第三方功能以"能力 + 界面"的方式接入，而不是各自直接操作酒馆内部。

## 在 SillyTavern 中安装 Loom

Loom 根目录的 [manifest.json](manifest.json) 是 **ST 扩展清单**。把本地项目路径粘贴到 ST“安装扩展”的 URL 输入框不会安装它；该入口接受 HTTP/HTTPS Git 仓库 URL。本地源码应复制或联接到**实际运行的 ST** 所使用的用户扩展目录，保持清单直接位于扩展文件夹根部，再刷新页面。

- 用户安装：`dataRoot/<用户>/extensions/Loom/`；全局安装：`<ST根>/public/scripts/extensions/third-party/Loom/`。同名用户扩展会覆盖全局副本，避免重复安装框架。
- 先核对启动脚本进入的目录、运行页版本和配置的 dataRoot；启动器所在目录可能只是在转发启动另一套 ST。只有复制源码目录不等于安装到了当前服务。
- 本机 2026-12-11 已修复：当前 [ST 页面](http://127.0.0.1:8100/) 是 ST 1.19.1，实际用户安装目录是 [Loom 联接](<D:/APP/SillyTavern-1.19.1/data/default-user/extensions/Loom>)，目标为 [本地源码](<E:/DSH/Loom>)。旧 ST 中的 Loom-main 是独立副本，不会被当前服务发现；本轮没有覆盖它。
- 联接以源码为唯一部署来源；源目录需保留。ST 的更新/分支操作也会作用于源仓库，日常开发应直接管理该仓库，不重复安装第二份 Loom。其它设备请使用各自实际服务器的目录。

刷新 ST 后，在魔杖菜单点 **Loom**，或在扩展设置中展开 **Loom** 再点“打开 Loom 面板”。若不显示，检查 [本机发现接口](http://127.0.0.1:8100/api/extensions/discover) 是否包含 third-party/Loom，再检查当前 ST 上的清单资源是否 HTTP 200；本机清单地址为 [manifest](http://127.0.0.1:8100/scripts/extensions/third-party/Loom/manifest.json)。浏览器控制台的 `LoomUI.isReady()` 为 true 且 `Loom.getRuntimeInfo().version` 为 0.53.0，表示当前框架已加载。安装修复时的历史检查见 [本机安装修复记录](docs/engineering-governance/history/recent/CHG-20261211-056.md)。

## 现在能做什么

- 0.53.0 新增[单键条件提交和保存回执](docs/guides/versioned-state.md)。扩展可拒绝过期预览。显式选择浏览器后端后，可以核验同一浏览器配置、源和账户中的一次保存。普通 ST 设置仍为异步保存。见[计数器示例](examples/versioned-state/preview.js)与[类型声明](types/loom-state.d.ts)。
- 普通扩展独立注册、发现、自调用和组合能力；显式契约版本、调用链授权与停用取消无需 Core 业务白名单。可运行的 [A/B/C 样例](examples/capability-ecosystem/README.md) 覆盖缺失、停用和不兼容更新降级。
- 以声明的能力读写宿主数据：世界书（浏览/编辑/整本导入导出改名）、角色卡字段、聊天消息（追加/编辑/删除）、扩展自有设置与持久状态。
- 世界书管理器和角色面板由独立仓库维护，均可通过 Loom 面板的扩展安装管理器安装并单独更新：[世界书管理器](https://github.com/shayo-yoo/world-book-manager)支持原生条目编辑、批量操作和场景档案；[角色面板](https://github.com/shayo-yoo/character-panel)提供消息内面板、上下文注入和 AI 回执。
- Loom 0.51.0 将仓库内置、模块 URL、离线包和脚本统一合入“安装与扩展”管理列表，共用状态及启用/停用、重新加载和移除；脚本可从列表进入编辑器。离线包保留预览、SHA-256 校验、账户隔离存储、GitHub 更新预览和失败回滚。ZIP、文件夹或根目录文件入口也在同一面板，包字节仍保存在当前浏览器/地址/酒馆账户。用法见 [本地导入指南](docs/guides/local-extension-import.md)。仓库内开发仍可放入 `extensions/<id>/` 后运行 `npm run extensions:index`。
- 小功能用**脚本**：面板里粘贴一个 ES 模块即可运行，不需要目录与清单；脚本有独立身份，刷新后自动恢复。
- 用 `LoomUI` 的内置组件搭建声明式视图；0.47.0 增加轻量作者入口 `forExtension(id).mount(...)`、实例级有限 JSON UI state、受控输入绑定、field/action/feedback 节点和本地分页，按 key 增量更新并随扩展生命周期清理。UI state 不自动持久化；显式保存请使用扩展自己的 Core state API。旧 `createView`、`mountToSlot`、组件注册及视图树 API 继续兼容。参见 [UI 作者指南](docs/guides/ui-authoring.md) 与[独立示例](examples/ui-authoring/README.md)。
- 权限按扩展折叠管理：展开后逐项授权/撤销，也可批量处理当前主列表；旧授权在停启、刷新和正常更新后保留，新增权限默认关闭。权限提醒可直接定位到对应扩展，见 [权限管理指南](docs/guides/permission-management.md)。
- 注册可检查、修改、导出和恢复的通用组合：声明结构 + 属性绑定 + 事件/本地 hooks + 每实例 CSS；热改保留未改动输入节点的草稿和焦点。
- 生命周期失败清理资源并恢复可克隆数据；依赖按候选集合有序启动，提供方失效可诊断；脚本停用编辑与失败恢复保持一致。

## 目录

```
Loom Core/      运行时：注册表、能力执行、权限、事件、状态、扩展装载
Loom Host/      SillyTavern 适配器：把酒馆数据暴露成能力
Loom UI/        面板与通用界面系统（组件、视图引擎、安装器）
extensions/     Loom 随仓库提供的示例扩展（hello-loom）；业务扩展在各自仓库维护
examples/       独立能力提供者、调用者与组合样例
scripts/        扩展索引生成（npm run extensions:index）
tests/browser/  真实浏览器端到端验证
docs/guides/    开发者指南
docs/engineering-governance/  架构、API、变更记录与项目状态
```

## 开发

```bash
npm test                 # 单元测试（无需浏览器）
npm run verify:browser   # 端到端验证（先配置下述宿主路径和用户）
node tests/browser/versioned-state.mjs  # 独立 ST 测试账户、Chrome 和 Playwright，详见状态指南
npm run extensions:index # 重新生成扩展索引
```

真实浏览器验收需要先运行 SillyTavern、初始化目标用户，并把 Loom 安装到该用户可见的扩展目录。推荐使用独立数据目录；脚本会创建并删除角色、聊天、世界书夹具，以及暂时修改权限、安装记录和设置。

PowerShell 示例（路径和用户名按本机实际情况填写）：

```powershell
$env:LOOM_ST_ROOT = 'D:/APP/SilylTavern'
$env:LOOM_ST_USER = 'default-user'
$env:LOOM_ST_DATA_ROOT = 'C:/Temp/loom-acceptance/data'
$env:LOOM_ST_URL = 'http://127.0.0.1:5817/'
npm run verify:browser
```

`LOOM_ST_ROOT` 必须是绝对路径，`LOOM_ST_USER` 必须是单段用户目录名。`LOOM_ST_DATA_ROOT` 可省略，此时读取酒馆配置中简单的顶层 `dataRoot` 标量；相对路径以酒馆根目录解析，复杂 YAML 需显式指定绝对数据目录。`LOOM_ST_URL` 默认 `http://127.0.0.1:8100/`；Chrome 默认使用 Windows 标准安装位置，可用 `LOOM_CHROME` 指定可执行文件，`LOOM_CDP_PORT` 和 `LOOM_MANIFEST_URL` 可覆盖调试端口和清单地址。

脚本会核对登录用户与运行宿主的数据目录，拒绝夹具占用和数据目录中的符号链接/联接；仅清理本轮随机夹具，并通过宿主 API 恢复原 Loom 设置、世界书选择、persona 绑定和活跃会话，最后核对落盘结果。中断或宿主错误会明确记录失败，隔离数据目录仍是推荐的验收方式。

UI 外观与静态 HTML 模板组件参见 [样式指南](docs/guides/ui-styling.md)：节点 className/style、应用作用域 CSS 与可跨扩展引用的 HTML 组件。

写扩展请从 [docs/guides/writing-an-extension.md](docs/guides/writing-an-extension.md) 开始；专注面板交互可阅读 [UI 作者指南](docs/guides/ui-authoring.md)。

### 本机浏览器验收前提

0.53.0 的实测范围和故障注入见[验收记录](docs/engineering-governance/reviews/evidence/VERIFY-20261226-078.md)。历史 0.46.1 本地导入兼容修复通过 Node 606/606、ST 1.19.1 隔离 Chrome 385/385，其中本地导入 53/53。见[历史记录](docs/engineering-governance/history/recent/CHG-20261212-061.md)和[本地导入指南](docs/guides/local-extension-import.md)。

独立 dataRoot 的用户需要先完成 SillyTavern 的首次使用引导。宿主仍会发现安装目录内的全局第三方插件；如有插件阻塞初始化，可在该验收用户中停用无关插件后复验。历史 0.46.0 完整 Node **552/552**、ST 1.19.1 隔离 Chrome **363/363**，含 30 项分组权限管理检查和 31 项本地导入回归。权限单项/批量操作、旧请求失效、停启与整页刷新保留、更新新增权限默认关闭，以及 390px 折叠/键盘/44px 操作目标均通过。见 [0.46 变更及证据](docs/engineering-governance/history/recent/CHG-20261211-059.md) 和 [权限管理指南](docs/guides/permission-management.md)。本轮权限界面、指南与验收证据按用户授权纳入 GitHub 发布范围，见 [0.46 发布记录](docs/engineering-governance/history/recent/CHG-20261212-060.md)。

历史 0.45.0 完整 Node **543/543**、ST 1.19.1 隔离 Chrome **333/333**，含 31 项本地导入检查：ZIP 与实际目录文件输入、真实 IndexedDB、刷新恢复、成功更新/失败回退及停用/移除清理。包库只保存在当前浏览器/地址/账户，不等于宿主实体文件；其它浏览器、实体系统选择窗口和真手机仍待验证。见 [0.45 变更及证据](docs/engineering-governance/history/recent/CHG-20261211-057.md)。

历史 0.44.0 在 ST 1.18.0 隔离用户中通过 302/302 项浏览器检查，完整 Node 450/450；该轮原安装依赖修复、原用户上线、真实模型生成和真手机不在验收范围。非空组合 CSS 需要支持原生 @scope 的浏览器；HTML/DOM 自定义仍使用 registerComponent，声明 JSON 不执行脚本。详见 [0.44 变更与证据](docs/engineering-governance/history/recent/CHG-20261210-054.md)。生成前请求管线、幂等提交和实体文件存储仍待独立宿主实证。此前 0.43 的 402/402、270/270 保留为历史结果，见 [历史登记](docs/engineering-governance/history/recent/CHG-20261209-053.md)。
