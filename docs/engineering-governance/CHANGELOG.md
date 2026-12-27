## [CHG-20261226-078](history/recent/CHG-20261226-078.md) — FEATURE / API / DATA / FIX / TEST / DOCS

Loom 0.53.0 为扩展自有键提供同步条件提交和可选浏览器本地保存回执。覆盖旧接口、保留重载、异常保存、跨页竞争、旧版回退和织谱联验。

## [CHG-20261221-073](history/recent/CHG-20261221-073.md) — FEATURE / FIX / EXTENSION / UI / TEST / DOCS

世界书管理器0.7.0：启停状态折叠分组、可调多条件排序、正文搜索与正则替换，并修复两个启停交互问题。

# Change Log

## [CHG-20261222-077](history/recent/CHG-20261222-077.md) — FEATURE / ARCH / EXTENSION / TEST / DOCS

Loom 0.52.0：世界书管理器与角色面板独立发布，仍使用 Loom 原生统一扩展安装管理器。

## [CHG-20261222-076](history/recent/CHG-20261222-076.md) — FEATURE / ARCH / UI / TEST / DOCS

Loom 0.51.0：仓库内置、URL 与离线包统一进入 Loom 本体扩展管理列表；共用状态和启停/重载/移除，离线包继续使用自身校验、账户存储及回滚适配器。

## [CHG-20261221-075](history/recent/CHG-20261221-075.md) — FIX / EXTENSION / TEST / DOCS

世界书管理器 0.7.2：修复条目启用/未启用分组无法折叠的问题，条目行现在位于对应折叠分组内。

## [CHG-20261221-074](history/recent/CHG-20261221-074.md) — FIX / EXTENSION / UI / TEST / DOCS

世界书管理器 0.7.1：修复宿主导出包装层导致的条目无法读取和导出内容为空；修复条目折叠栏初始化触发的重复渲染循环，避免酒馆页面卡在加载状态。

## [CHG-20261220-072](history/recent/CHG-20261220-072.md) — FIX / UI / TEST / DOCS

世界书管理器 0.6.1：电脑、手机共用分组与书目滚动区域，折叠不再预留空白，展开向下推动列表。

## [CHG-20261219-071](history/recent/CHG-20261219-071.md) — FEATURE / EXTENSION / UI / TEST / DOCS

世界书管理器 0.6.0：书目多选与批量启停/删除/导出、多个 JSON 世界书导入；移动端场景分组折叠，启用复选框改为绿色。

## [CHG-20261217-070](history/recent/CHG-20261217-070.md) — FEATURE / ARCH / UI / TEST / DOCS

Loom 0.50.0：安装管理并入 Loom UI 本体；长说明按需浮窗显示，管理按钮与留白紧凑化。

## [CHG-20261217-069](history/recent/CHG-20261217-069.md) — FEATURE / EXTENSION / TEST / DOCS

世界书管理器 0.5.0：条目行内立即启停；场景档案可绑定角色卡/对话，并支持角色卡 Tag 预览应用。

## [CHG-20261216-068](history/recent/CHG-20261216-068.md) — FEATURE / EXTENSION / TEST / DOCS

Loom 0.49.0 / 世界书管理器 0.4.1：合并上游 40 字段原生条目编辑、全文搜索、筛选、排序和虚拟列表；保留全局启停与场景分组。

## [CHG-20261216-067](history/recent/CHG-20261216-067.md) — FEATURE / API / DATA / TEST / DOCS

Loom 0.49.0 / 世界书管理器 0.2.0：全局整书快捷启停、持久化场景分组与整组切换/启用/关闭；后续由 0.4.1 更新完整条目编辑器。

## [CHG-20261216-066](history/recent/CHG-20261216-066.md) — FIX / UI / TEST / DOCS

核对并保留用户 0.2.1 重启修复；local-importer 0.2.2 收紧默认布局，更多导入/旧包恢复与详情按需展开，桌面 32px、窄屏/触屏 44px。

## [CHG-20261214-065](history/recent/CHG-20261214-065.md) — FIX / DATA / TEST / DOCS

local-importer 0.2.1 修复单用户 ST 重启后安装列表为空。旧库通过“查找旧安装包”逐项确认。Node 689/689，隔离 ST 真实重启通过，移动实机未测。

## CHG-20261214-064 — local-importer 0.2.0

安装和运行状态分列、重试、公开 GitHub 仓库安装及查更。[记录](history/recent/CHG-20261214-064.md)

## CHG-20261213-063 — 0.48.0 UI样式与HTML模板

新增节点className/style、应用作用域CSS与可注册HTML模板，沿用既有组件复用和生命周期；补齐嵌套children、受控绑定、输入法草稿保护、事务回滚和生命周期清理。Node 670/670、隔离ST1.19.1 Chrome 425/425、TypeScript 6.0.3 strict检查均通过；真实OS输入法、Android原生窗口和非Chromium未验收。[指南](../guides/ui-styling.md) · [变更](history/recent/CHG-20261213-063.md) · [设计](decisions/ADR-20261213-006.md)。

## CHG-20261213-062 — 0.47.0 UI 作者体验入口

新增 LoomUI.forExtension scope、实例 mount/state/actions、节点辅助器与本地 paginate；以扩展代次管理 app/component 生命周期，保留 createView、mountToSlot 和全局组件注册旧 API。UI state 是有限 JSON 且不自动持久化；动作取消为合作式，无法撤回任意同步代码或已提交副作用。示例与作者指南已补；最终Node662/662、隔离ST1.19.1 Chrome408/408及TypeScript6.0.3 strict检查通过；真实OS输入法/安卓及非Chromium未验收。[指南](../guides/ui-authoring.md) · [完整变更](history/recent/CHG-20261213-062.md) · [ADR-20261213-005](decisions/ADR-20261213-005.md)。

## CHG-20261212-061 — 0.46.1 本地包资源与手机导入兼容修复

支持变量/模板/拼接的包内资源 URL，补齐根目录多文件会话、目录路径缺失引导及真实运行状态提示。Node 606/606、隔离 ST1.19.1 Chrome 385/385（本地导入53项）通过；真安卓窗口与用户原ZIP未验收。[完整记录](history/recent/CHG-20261212-061.md) · [使用指南](../guides/local-extension-import.md)。

## CHG-20261212-060 — 发布 0.46.0 分组权限管理

按用户授权将已验收的权限管理、URL 更新停启修复、指南及完整证据提交并推送 GitHub；保留开发与失败记录，不纳入无关资料。[发布记录](history/recent/CHG-20261212-060.md)。

## CHG-20261211-059 — 0.46.0 按扩展分组的持久权限管理

内置权限界面按扩展折叠，逐项/主列表批量授权与撤销，紧凑提醒定位；旧授权保留、新权限默认关闭，修复手工 URL 更新后停启的旧模块缓存。Node 552/552、隔离 ST 1.19.1 Chrome 363/363；本轮尚未提交推送。[完整记录](history/recent/CHG-20261211-059.md) · [操作指南](../guides/permission-management.md)。

## CHG-20261211-058 — 发布 0.45.0 本地导入更新

按用户授权提交并推送已验收的本地 ZIP/文件夹导入、验收证据和既有安装识别文档；新权限界面另行实施。[发布记录](history/recent/CHG-20261211-058.md)。

## CHG-20261211-057 — 0.45.0 本地 ZIP / 文件夹导入

由普通 local-importer 扩展提供原生文件选择、预览、浏览器账户包库、刷新恢复、更新回退和来源管理；本体只补通用面板槽及清理修复。Node 543/543、隔离 ST 1.19.1 Chrome 333/333；真实平台边界见 [完整记录](history/recent/CHG-20261211-057.md) · [使用指南](../guides/local-extension-import.md)。

## CHG-20261211-056 — 修复当前电脑的 ST 安装目录错配

确认旧启动器转发到 ST 1.19.1，而 Loom 安装在旧 ST 数据目录。已把源码联接到当前用户扩展目录，真实 ST 原生发现/资源/双入口及整页刷新通过；源码和版本不变，补安装与部署索引。[完整记录](history/recent/CHG-20261211-056.md)。

## CHG-20261210-055 — 0.44.0 发布范围与请求状态

按用户授权整理 GitHub 提交与推送范围，更新主要能力生态完成状态；生成管线和实体文件存储未完成，请求暂不归档。补纳既有 0.43 浏览器证据，保留原始历史与开放项。[发布记录](history/recent/CHG-20261210-055.md)。

## CHG-20261210-054 — 0.44.0 普通扩展能力生态

复用注册表完善契约发现/版本、内部调用链权限、代次绑定与取消、JSON 数据边界；Host/UI 适配和四个独立 A/B/C/B-v2 模块实际验收。Node 450/450、隔离 ST 1.18.0 Chrome 302/302；生成管线及实体文件仍开放。[完整变更](history/recent/CHG-20261210-054.md) · [复验](reviews/REVIEW-20261210-004.md)。

## CHG-20261209-053 — 0.43.0 历史索引缺口补记

原正文缺失，2026-12-10 补可定位说明，引用既存复验和 ADR；历史 402/402、270/270 来自原记录，未重新运行或伪造当轮日志。[缺口说明](history/recent/CHG-20261209-053.md)。

## CHG-20261208-052 — 0.42.1 数据保留修复与本机验收

修复停用/重载清除状态和授权、pending 授权快照覆盖；UI 临时卸载接入可选保留模式，真正删除维持默认删除。浏览器配置与随机夹具清理适配本机 ST 1.18.0，并修正角色选择类型与清理时序。Node 328/328、实际 Chrome 246/246 通过。[完整变更](history/recent/CHG-20261208-052.md) · [评估复验](reviews/REVIEW-20261208-002.md)。


- [CHG-20261208-051](history/recent/CHG-20261208-051.md): 归档 0.42.0 需求差距、证据等级与跨设备文件夹迁移背景；区分代码问题、旧环境验收和本机待验证事项（DOCS，无运行修复）。

- [CHG-20261124-050](history/recent/CHG-20261124-050.md): chat.input.set and chat.send — fill the composer and speak as the user, so quick replies and panel choices can reach the model (0.42.0).
- [CHG-20261124-049](history/recent/CHG-20261124-049.md): Loom loads at order -500 so a stalled third-party extension cannot block it; rescan re-imports inactive packages; the harness waits for SillyTavern init after every reload (0.41.0).
- [CHG-20261124-048](history/recent/CHG-20261124-048.md): Fixes why the panel never appeared — explicit insertion with a menu entry, no teardown of rendered blocks, cache-busted imports; harness rewritten to avoid chat writes (0.40.0).
- [CHG-20261123-047](history/recent/CHG-20261123-047.md): Character-panel demo (block UI + natural-language injection + AI receipts), `rerenderBlocks`, a signed-schema fix, and an AI-facing authoring guide (0.39.0).
- [CHG-20261123-046](history/recent/CHG-20261123-046.md): Interactive block rendering — Loom UI renders blocks in messages (the interaction foundation stays in UI; only authoring tools are extensions) (0.38.0).
- [CHG-20261123-045](history/recent/CHG-20261123-045.md): Prompt visibility foundation — Loom block syntax plus a prompt filter that keeps blocks out of the model's context, instead of a second regex engine (0.37.0).
- [CHG-20261123-044](history/recent/CHG-20261123-044.md): External extensions — third-party self-registration with a persisted user confirmation, plus an `origin` on every registration (0.36.0).
- [CHG-20261123-043](history/recent/CHG-20261123-043.md): Chat paging and search — `chat.messages` returns a page object and can walk the whole log (0.36.0).
- [CHG-20261122-042](history/recent/CHG-20261122-042.md): Native panel slots — `LoomUI.mountToSlot` renders into SillyTavern's own panels with cleanup (0.35.0).
- [CHG-20261122-041](history/recent/CHG-20261122-041.md): Prompt injection — `prompt.set`/`clear`/`list` behind `host.prompt.inject`, caller-namespaced and removed on unregister (0.35.0).
- [CHG-20261122-040](history/recent/CHG-20261122-040.md): Composite components — a named view tree registered as a reusable component (0.34.0).
- [CHG-20261122-039](history/recent/CHG-20261122-039.md): Identity and contract gaps — package `author`, content hash over real package content, capability `errors`/`compatibility`, and a data-type registry (0.34.0).
- [CHG-20261122-038](history/recent/CHG-20261122-038.md): Collapsible panel sections, package rescan, and in-place script editing (0.33.0).
- [CHG-20261122-037](history/recent/CHG-20261122-037.md): 停用 was wired to 启用 (inverted `data-enabled`), causing "Extension is already loaded"; toggle fixed and driven by real clicks in the harness (0.32.1).
- [CHG-20261122-036](history/recent/CHG-20261122-036.md): Script enable/disable, with boot skipping disabled scripts (0.32.0).
- [CHG-20261122-035](history/recent/CHG-20261122-035.md): Phone panel never rendered — SillyTavern's transformed zero-height root collapsed fixed overlays; viewport-unit height and top anchoring fix it (0.32.0).
- [CHG-20261122-034](history/recent/CHG-20261122-034.md): Extension management v2 (enable/disable, reload, metadata rows), lightweight scripts, and a 390px mobile check (0.31.0).
- [CHG-20261122-033](history/recent/CHG-20261122-033.md): `worlds.entries` pagination and search (breaking page object), manager paging/search, save status fix (0.30.0).
- [CHG-20261122-032](history/recent/CHG-20261122-032.md): `worlds.rename` can migrate character-card links when asked (`migrateCards`) and separately authorised; embedded books still block (0.29.0).
- [CHG-20261122-031](history/recent/CHG-20261122-031.md): Character card lifecycle — `characters.create`/`characters.remove` behind `host.characters.manage`, name-echo deletion, open-character refusal (0.28.0).
- [CHG-20261122-030](history/recent/CHG-20261122-030.md): Loom buttons collapsed to `min-content` by SillyTavern's global `.menu_button` rule — intrinsic width restored, layout pinned by the browser harness (0.28.0).
- [CHG-20261121-029](history/recent/CHG-20261121-029.md): Developer guide, `textarea`/`select` improvements, and the user-visible `world-book-manager` extension (0.27.0).
- [CHG-20261121-028](history/recent/CHG-20261121-028.md): Extension discovery and installation — package convention, generated index, persisted installs, panel install section, example `hello-loom` (0.26.0).
- [CHG-20261121-027](history/recent/CHG-20261121-027.md): `chat.append` allowlist fix — default type had no host template; real append verified on a scratch chat (0.25.0).
- [CHG-20261121-026](history/recent/CHG-20261121-026.md): Message edit/delete — `chat.edit`/`chat.delete` with `expect` echo, undo token, and host-side cascade (0.24.0).
- [CHG-20261121-025](history/recent/CHG-20261121-025.md): Character card write — `characters.update` through the host's `merge-attributes`, field-scoped writes (0.23.0).
- [CHG-20261121-024](history/recent/CHG-20261121-024.md): World-book data movement — `worlds.export`/`import`/`rename`, binding migration, and the host-cache write fix (0.22.0).
- [CHG-20261121-023](history/recent/CHG-20261121-023.md): Whole world-book lifecycle — `worlds.create`/`worlds.remove` behind `host.worldinfo.manage` with a name-echo confirmation (0.21.0).
- [CHG-20261121-022](history/recent/CHG-20261121-022.md): Host message write — `chat.append` system messages gated by `host.chat.write`, with mandatory rollback (0.20.0).
- [CHG-20261121-021](history/recent/CHG-20261121-021.md): Optional extension-state persistence — `setStateStore`, host store under `__loom.state`, cloneable-only snapshots (0.19.0).
- [CHG-20261121-020](history/recent/CHG-20261121-020.md): `tabs` becomes a controlled component; declared state and rendered state can no longer diverge (0.18.0).
- [CHG-20261121-019](history/recent/CHG-20261121-019.md): Consent prompt shows capability contracts; `startExtensions` dependency-ordered boot and `importExtension` module loading (0.17.0).
- [CHG-20261121-018](history/recent/CHG-20261121-018.md): Keyed reconciliation — entry-tree renderer, `key` prop, incremental `setChildren`/`appendChild`/`remove`, handler rebinding (0.16.0).
- [CHG-20261121-017](history/recent/CHG-20261121-017.md): UI engine lifecycle — `onCleanup`/`onMount`/`unmount`, document-level modal Escape with focus trap and restore, CSS selector fixes (0.15.0).
- [CHG-20261121-016](history/recent/CHG-20261121-016.md): UI deepening — in-place prop updates, view serialization, `image`/`tabs`/`modal`/`menu` components (0.14.0, parallel stream).
- [CHG-20261121-015](history/recent/CHG-20261121-015.md): Extension loader — manifests, activation lifecycle, dependency gating, permission declarations, load-failure isolation (0.14.0, parallel stream).
- [CHG-20261121-014](history/recent/CHG-20261121-014.md): World entry create/remove with host-mirrored uid allocation; real write round-trip in the browser harness (0.13.0).
- [CHG-20261121-013](history/recent/CHG-20261121-013.md): Permission request flow — `requestPermission` / consent prompt rendered through the view engine (0.12.0).
- [CHG-20261121-012](history/recent/CHG-20261121-012.md): Browser verification harness (`npm run verify:browser`, 38 checks); fixed omitted-input rejection and missing-world error code (0.11.1).
- [CHG-20261121-011](history/recent/CHG-20261121-011.md): World-book write contract — `worlds.entry.update` entry patch, gated by `host.worldinfo.write` (0.11.0).
- [CHG-20261121-010](history/recent/CHG-20261121-010.md): Host read coverage — `chat.messages` (gated by `host.chat.read`), `worlds.entries`, `characters.get` (0.10.0).
- [CHG-20261121-009](history/recent/CHG-20261121-009.md): Persistent permission grants via `setPermissionStore`, host store under `extensionSettings.__loom` (0.9.0).
- [CHG-20261120-008](history/recent/CHG-20261120-008.md): Capability permissions enforced in Core, caller-scoped host settings capabilities, panel permission toggles (0.8.0).
- [CHG-20261120-007](history/recent/CHG-20261120-007.md): Settings-panel second entry, `viewport.get` capability, and mobile-safe layout groundwork.
- [CHG-20261119-006](history/recent/CHG-20261119-006.md): Extension identity, content fingerprints, and duplicate/conflict detection.
- [CHG-20261119-005](history/recent/CHG-20261119-005.md): Loom UI component registry, declarative view engine, and `LoomUI` facade.
- [CHG-20261119-004](history/recent/CHG-20261119-004.md): Extension-scoped event bus, disposal hooks, and SillyTavern host event bridge.
- [CHG-20261118-003](history/recent/CHG-20261118-003.md): SillyTavern Host Adapter with read-only host capabilities.
- [CHG-20261118-002](history/recent/CHG-20261118-002.md): Capability schemas and structured execution results (verified in ST).
- [CHG-20261118-001](history/recent/CHG-20261118-001.md): Initial ST-visible Loom extension and in-memory Core capability registry.
