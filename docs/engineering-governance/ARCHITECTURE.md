## 2026-12-26 / 0.53.0 扩展自有状态修订与回执

Core 的 `stateRegistry` 继续持有业务值，`state-revisions.js` 只为选择版本化的键记录修订、当前操作、等待和失效状态。能力客户端持有生命周期，旧写入口共用提交路径。Host 用 ST 设置保存兼容快照，另由 `browser-state.js` 对显式选择的键提供浏览器本地保存证据。UI 安装包与该后端复用账户划分，各自拥有存储和锁。UI 实例状态和扩展自己的确认、撤销、派发逻辑保持独立。

见[架构决定](decisions/ADR-20261226-014.md)、[接入指南](../guides/versioned-state.md)和[验收矩阵](reviews/evidence/VERIFY-20261226-078.md)。

## 2026-12-22 / 0.52.0 独立业务扩展仓库

世界书管理器由 shayo-yoo/world-book-manager 维护，角色面板由 shayo-yoo/character-panel 维护；两者不再随 Loom 主仓打包。Loom 扩展管理器仍通过 URL 扩展来源安装、启停、重载、移除和检查更新，扩展 ID 与自身状态格式保持不变。业务模块和版本发布从 Loom 主仓解耦，Core/Host/UI 公共契约不变。详情见 CHG-20261222-077 与 ADR-20261222-013。
## 2026-12-22 / 0.51.0 统一扩展安装与管理

[ADR-20261222-012](decisions/ADR-20261222-012.md) 将仓库内置、模块 URL、离线包和脚本呈现为 Loom UI 同一扩展管理列表。列表复用状态展示和启用/停用、重新加载、移除操作；脚本编辑和本地包 GitHub 查更/更新预览作为对应行的专属操作，安装统计、批量重试与全量 GitHub 检查由同区导入工具保留。内部 installation-provider registry 只负责把来源清单和生命周期操作接入 UI，不成为扩展作者 API。

来源仍各自拥有格式与持久化：URL/bundled 记录沿用 loom-ui state 和 extensions/index.json；ZIP/目录/GitHub 包继续通过本地管理器校验字节、保存账户隔离的 IndexedDB、持有 Web Lock 并在更新失败时回滚。对本地包预览 ID 时会检查所有其它已安装来源，避免同 ID 被禁用的 URL 包或 bundled 包发生覆盖。无存储迁移；Core/Host 行为和权限契约不变，Core 仅同步版本元数据。验证记录见 [CHG-20261222-076](history/recent/CHG-20261222-076.md)。

## 2026-12-17 / 0.50.0 安装管理内置

[ADR-20261217-011](decisions/ADR-20261217-011.md) 替代早期 local-importer 普通扩展的模块归属决定。代码迁入 Loom UI/local-importer，loom-ui 在 bundled/URL/脚本加载完成后启动，组件、槽和会话由 UI owner 清理；不再从扩展索引加载，不受旧 local-importer 停用偏好影响。原账户分库/锁/状态、预览和更新回退语义不变，Core/Host 不增加安装业务。

说明由内部 help-dialog.js 管理，native dialog 关闭/遮罩/空白/Escape、焦点恢复和销毁清理；静态说明按需查看，动态错误/权限/确认留在操作区。紧凑样式限定管理 UI，作者组件维持原契约。下方旧版本段落为历史背景，模块归属以本节为准。

# Architecture

## 0.6.0 世界书管理器批量书目操作

world-book-manager 0.6.0 在书目行加入独立的多选状态，和全局启用开关、场景档案成员状态分开。批量启停先合并选择集合，再复用已有 worlds.selection.set 一次提交；批量删除逐本调用已有 worlds.remove 并逐本回显失败；导出复用 worlds.export，单本输出原生书目 JSON，多本输出可由本扩展识别的版本化 bundle；多文件导入复用 worlds.import，拒绝覆盖同名书。所有写操作继续用 host.worldinfo.manage，导出保持只读。移动端场景分组折叠、checkbox accent color 与选择操作都属于该扩展。没有 Core/Host 公共契约、权限范围或持久化 schema 变化；worldBookGroups 不变。交互验收记录于 [CHG-071](history/recent/CHG-20261219-071.md)。

## 0.5.0 世界书条目快捷启停与上下文档案

world-book-manager 0.5.0 在原生 40 字段编辑器和全局场景组上增加条目单字段立即启停，以及角色卡头像/对话 ID 到档案的显式关联和角色卡 Tag 预览规则。分组数据仍保存在 `worldBookGroups` owned state；新增可选字段向后兼容，旧分组读取时自动采用空默认值。唯一对话关联优先于角色卡关联并在聊天切换事件后应用全局书目集合；Tag 匹配只展示差异，用户确认前不写入全局选择。档案关系不修改 SillyTavern 原生 `extensions.world` 或 `chat_metadata.world_info`，也不影响条目启用或上下文注入。Core、Host 公共接口、Host 权限和 UI 通用组件均未修改。

## 0.4.1 世界书管理器上游编辑器合并

普通 world-book-manager 0.4.1 保留 `world-book-manager` 稳定 ID 和 `worldBookGroups` owned state，在原有整书全局选择/场景分组之上合入上游 0.4.1 的 40 字段原生编辑器、搜索/筛选/排序和虚拟列表。扩展自身以 provider `world-book-manager` 注册独立的 `worlds.entry.update`，复用 `host.worldinfo.write` 权限与 Loom 公共能力运行时；Host 的 8 字段通用写入契约及 Core/Host 代码均不扩展。字段、nullable 与差量写入约束见 [API 索引](API_INDEX.md)、[字段矩阵](https://github.com/shayo-yoo/world-book-manager/blob/main/NATIVE_FIELDS.md)、[ADR-009](decisions/ADR-20261216-009.md) 和 [CHG-068](history/recent/CHG-20261216-068.md)。

## 0.49.0 世界书全局选择与场景分组

普通 world-book-manager 0.4.1 继续拥有场景分组业务、集合运算、owned state 和管理 UI；Core 仅同步框架版本元数据。Host 增加 `worlds.selection.get/set` 和 `host:worldinfo:selection:changed`，把书名集合映射到 ST 原生全局多选控件，借原生 change 更新设置；复用 manage 权限，角色/聊天/persona 与条目启用配置独立。分组由既有 Host 设置状态存储保存，不增加数据库或文件接口。失败与宿主 debounce 边界见 [设计](decisions/ADR-20261216-008.md)、[指南](../guides/world-book-manager.md) 和 [变更](history/recent/CHG-20261216-067.md)。

## Current Boundary

- `Loom Core/` owns framework runtime metadata, extension and capability registration, capability execution, and cleanup. `capabilities.js` implements generic version/data/permission/provenance/cancellation rules using the existing registry; it contains no provider business whitelist.
- `Loom Host/` is the SillyTavern adapter. It reads public `SillyTavern.getContext()` fields and exposes them as Loom capabilities. Built-in host operations stay here so Core does not depend on SillyTavern internals. Independent ordinary adapter extensions may expose additional verified host operations through the same public contracts. It also owns the caller-scoped `settings.*` capabilities and the permission-store adapter, which keeps persisted storage inside the host instead of Core.
- Storage ownership: Core owns the permission grant table and extension state but not where they live. `setPermissionStore` and `setStateStore` take adapters; the host implements both against persisted SillyTavern settings under the reserved `extensionSettings.__loom` root (`grants`, `state[extensionId]`) and flushes with `saveSettingsDebounced()`. A missing host is treated as "nothing persisted yet", never as an error. `settings.*` capabilities remain a separate, caller-scoped channel for user-facing extension settings.
- `Loom UI/` owns the SillyTavern-facing panel adapter and the generic UI system: component registry (`components.js`), built-in components (`builtin-components.js`), pure view-tree validation/mutation (`view-tree.js`), DOM view engine (`views.js`), settings-panel entry (`settings.js`) and small DOM helpers (`dom.js`). Since 0.26.0 it also owns installation: `installer.js` (pure index/install-list helpers) plus the panel's install section. Installation is UI-owned because the persisted list is the user's choice and needs no host permission; the actual loading still goes through Core's `importExtension`.
- Extension packages live in `extensions/<id>/`: `manifest.json` (identity, dependencies, permissions, `entry`) and the `entry` ES module (`default export` = hooks or a factory). `extensions/index.json` is generated from those directories by `npm run extensions:index` — the browser cannot list a directory, so discovery needs an index. Bundled packages load on every boot; user-installed module URLs are persisted in the UI extension's state and re-imported on the next boot.
- `manifest.json` at the repository root is the SillyTavern third-party extension descriptor.
- The UI depends on the public `globalThis.Loom` runtime API and exposes its own facade as `globalThis.LoomUI`. The UI does not import Core internals or own business capability execution.
- Business-specific functionality belongs in extensions/scripts, not in Core.
- Since 0.47.0, `Loom UI/authoring.js` and `authoring-helpers.js` add an extension-owned authoring facade over the existing component registry and keyed DOM view engine. Each `forExtension(id)` scope binds the Core client generation, owns its apps/local component registrations and is disposed by extension cleanup; it does not add a second renderer or persistence layer.

## UI Authoring Lifecycle (0.47.0)

An extension creates `LoomUI.forExtension(id)` during activation, then mounts one or more independent named apps. Each app holds a copied finite-JSON state object, produces a synchronous declarative tree, and sends updates through the existing keyed reconciliation engine. Local `nodes` helpers construct ordinary registered component nodes; `paginate` is a pure local-array helper. `actions` bridge explicit UI intent to the bound Core client and expose cooperative cancellation.

The UI state belongs to the app and is not persisted automatically. An extension that needs recovery must explicitly use its own Core state API; persistence remains Core/store owned. App destruction releases its view and cancels action signals; scope disposal or Core extension cleanup releases all owned apps and scope-registered components. Cancellation cannot interrupt arbitrary synchronous code or undo already submitted external effects. Existing direct `createView`, `mountToSlot` and global component registration APIs remain compatible.

## Runtime Flow

1. SillyTavern discovers the root `manifest.json` in its third-party extension folder.
2. The manifest loads `Loom UI/index.js` and `Loom UI/style.css`.
3. The UI imports the Core runtime and the `Loom Host` adapter using the encoded `Loom%20Core` / `Loom%20Host` paths; the runtime exposes its frozen API as `globalThis.Loom`.
4. Loom UI registers its extension, installs a launcher in ST's `#extensionsMenu` after the menu exists, and reads capability metadata/contracts plus a host snapshot through the public API.
5. Extension scripts and adapters register capabilities with stable extension-scoped IDs and optional input/output schemas.
6. Core validates options/lifetime, explicit capability and caller, availability, pinned contract and operation/service grants, then cycle/depth and copied JSON input/schema before invoking a handler. It copies and validates output after return; every call resolves a structured success/failure envelope.
7. Extensions subscribe to Loom events through Core; the host adapter forwards an allowlisted subset of SillyTavern events as `host:*` Loom events.
8. `unregisterExtension(id, options?)` / `unloadExtension(id, options?)` always dispose running resources (cleanup hooks, listeners, capabilities, types, pending permission requests and registration). Default unloading also deletes state and grants, including retained data for an already-unloaded id. UI disable/reload/rescan and script update/re-run use `{ preserveData: true }`: Core keeps a cloneable state snapshot and ID-scoped grants for re-registration. Stores provide cross-page recovery; function/DOM values are not retained. This separates temporary unloading from actual removal without changing the existing default.
9. Extensions build interfaces by registering components and mounting declarative view trees through `globalThis.LoomUI`; views and components are torn down by the owning extension's cleanup hook. A mounted view is an entry tree: prop updates reuse the DOM node through `update`, child-list changes reconcile by `key` (or index + component) so matched items keep their element and state, and only `setRoot` rebuilds a whole tree. Components own external listeners and post-attach work through `context.onCleanup` / `context.onMount` / `unmount`. A mounted view can be serialized to JSON (handlers stripped, keys kept) and re-mounted, which is the prerequisite for a visual editor.
10. Interactive components are controlled: `modal` and `tabs` report intent through events and change only when the caller updates their props, so the declared tree, `describe()` and the screen cannot disagree.
11. Extension identity is `author + declaredId` with a deterministic content fingerprint (`contentHash`). Install checks compare a candidate before registration; identity groups mark duplicate installs and content conflicts for display.
12. Loom exposes two entries in SillyTavern: the wand menu (`#extensionsMenu`, converted into a launcher) and an inline drawer in the extension settings panel (`#extensions_settings`). Both open the same panel; the settings drawer relies on ST's global inline-drawer handler.
13. Operation permissions are checked against every known requester on the internal context.call chain; servicePermissions only against the immediate caller. Core enforces these centrally and providers cannot lend their grants to an ungranted origin. Grants are made through the runtime API and surfaced in the panel, which lists every declared permission with a toggle per extension. The grant table is persisted by the host store (`extensionSettings.__loom`); it is an access constraint, not a sandbox.
14. The host adapter maps SillyTavern data into primitive records before returning it (never host objects), truncates long text, and gates only the reads whose content is not already visible in SillyTavern's own UI. Write capabilities are split by blast radius: entry edits (`host.worldinfo.write`), message injection (`host.chat.write`), card fields (`host.characters.write`), and lifecycle operations that create or destroy a library item — world books (`host.worldinfo.manage`), character cards (`host.characters.manage`) — which additionally require the caller to echo the item's name/avatar. Destructive operations are never inferred from a weaker permission, and character deletion keeps the conversation directory (`delete_chats: false`).
15. Whole-book writes go through `saveWorldInfo` when the host exposes it, because SillyTavern keeps an in-memory world cache that the raw `/api/worldinfo/edit` endpoint does not update; deletion has no cache-evicting function, so post-delete reads may be stale until reload. Rename refuses globally activated or embedded-copy bindings; linked cards block by default and may be explicitly migrated with migrateCards and separate host.characters.write permission. Chat/persona bindings are also migrated. The global-selection value model and failure-safe persistence remain tracked as L-015/L-016.
15. An extension that is refused a permission can call `requestPermission`; Core emits `core:permission:requested`, and Loom UI renders a consent prompt through the view engine. Requests are Core state (not UI state), so the prompt never owns the queue and disappears when it is empty.
16. `Loom Core/loader.js` sits above identity registration: a manifest declares identity, dependencies, permissions and lifecycle hooks; loading only registers identity, activation checks dependencies and requests permissions before running extension code. Failures are recorded on the extension (`failed` + structured error) instead of thrown, so one broken extension cannot stop the others. The loader reconciles lazily against the registry, so a direct `unregisterExtension` cannot leave stale state.
17. Installation has two sources. Bundled packages come from `extensions/index.json` (generated by `npm run extensions:index`, deterministic and committed); a missing index is not an error. User installs are module URLs remembered in `loom-ui`'s persisted state. Both are imported through `importExtension(entryUrl, { manifest })`: the package's `manifest.json` supplies identity/dependencies/permissions while the module supplies the hooks, and `mergeManifests` keeps the code hooks when the JSON manifest has none. A failed import is reported in the panel with its Core error, and the installed record is kept so the failure is visible on the next boot too. Boot skips packages whose id is in `disabledExtensions`; disabling is logical (unload with data retention), because an imported module cannot be evicted from the browser.
18. Character-card writes go through the host's own endpoints (`/api/characters/merge-attributes`, `/create`, `/delete`) because `getContext()` exposes no writer; the adapter refreshes `getCharacters()` after every lifecycle change and reports a card the host does not list as a failure rather than assuming success.
19. Scripts are extensions without packaging: source text is persisted in `loom-ui` state, imported through an object URL with a generated `script-<slug>` identity, and re-run on boot. They share the capability, permission, state and error paths with packages — the only difference is where the module comes from. `reloadExtension` cache-busts manual installs because the browser module map is append-only.
20. Prompt injection is the one family that changes what the model reads, so it has its own permission (`host.prompt.inject`) that no other capability declares, keys are namespaced `loom:<caller>:<key>` so callers cannot collide, writes are read back from the host map before being reported, and every key is an unregister cleanup. Position/role enums are mirrored because `getContext()` exposes the setter but not the enums.
22. Interactive blocks split along the same line as everything else: **Loom UI renders them** (`blocks.js` — register a kind, refresh a root, text-node-safe replacement, re-render and unregister cleanup), while widget content and any authoring tool are extensions. Putting the renderer behind an extension would make the interaction foundation optional, which contradicts UI's stated responsibility. Blocks are stripped from the prompt by the host adapter, so what is drawn never reaches the model.

24. Loom declares `loading_order: -500` in its manifest. SillyTavern activates extensions in that order, so a late order lets any slow or hanging third-party extension block the whole framework; infrastructure loads early, and everything Loom mounts into the host UI retries until the host's containers exist.

23. A rendered block cannot be refreshed by text: rendering replaces its marker with the widget container, so a widget that mutates its own data rebuilds through `rerenderBlocks` (live views) while `refreshBlocks` only discovers markers still present in message text. The character-panel sample depends on that distinction.

21. UI has two mount targets: a self-owned element (the panel, the manager) or a **native slot** from the `slots.js` allowlist. A slot mount wraps a normal view in `.loom-slot`, is lazy when the container does not exist yet, replaces a previous mount for the same (extension, slot), and is an unregister cleanup so an extension cannot leave UI inside a host panel.

## local-importer 0.2.2 紧凑界面

- 用户 0.2.1 修复包已与本地源码核对一致；沿用 ADR-20261214-007 的单用户稳定键、独占锁和旧库逐项预览恢复，不改变数据所有权和 schema。
- 紧凑界面仍由普通导入器拥有：默认 ZIP 快捷入口，更多导入方式/GitHub/旧包恢复按需展开，包概要与详情分开。依赖、权限、兼容与运行错误保留可见；展开状态只在面板会话内保留。桌面最小 32px，窄屏/触屏最小 44px。Core、Host 和共享 UI 接口保持。
- 本轮实现与验证见 [CHG-20261216-066](history/recent/CHG-20261216-066.md)。

## 0.46.1 本地包兼容修复

- 延续普通 local-importer 的来源管理与浏览器账户包库，无 Core/Host 业务改动或存储 schema 迁移；本体只同步修复版本，内置导入器版本 0.1.1。
- ZIP 作为推荐入口；文件夹依赖真实 webkitRelativePath，丢失相对路径时显式拒绝并指向 ZIP。另有明确的根目录多选模式，不能把多层目录压平或读取未选择的相邻文件。会话 previewFiles 实际连接此模式。
- AST 保持模块 import 图规则，允许 new URL(path, import.meta.url) 的变量/模板/拼接路径。只改构造器/基址位置并保留表达式语法与嵌套模块编辑；共享的代次资源模块按来源模块定位到包内原始字节 URL。识别已解码的 AST 标识符防止 helper 名称与嵌套/Unicode 转义声明冲突。
- 预览不执行路径表达式，字面量预检，运行时路径有兼容提示并在使用时检查。helper/blob 与原资源统一回收，不改变 JS 模块缓存或任意外部副作用边界。计算式 import/独立 import.meta、查询/片段、目录基址和超包路径仍不支持。
- 面板安装、更新、启用、重载后读取实际状态；等待依赖或错误不会标为运行成功，停用更新仍停用，停止后迟到结果不重新启用旧操作。
- [本轮变更](history/recent/CHG-20261212-061.md) · [导入指南](../guides/local-extension-import.md)。原 0.45 的资源字面量限定被本节兼容扩展；其它存储、更新与信任决定继续适用。

## 0.46.0 按扩展管理权限

- 权限管理属于所有扩展来源共用的 Loom UI 基础界面，直接在本体实施。Core/Host 的授权检查、公开 API 和持久化 schema 不变；Core 仅同步版本号。
- 每个当前注册扩展一个折叠组，主列表只合并自身清单、运行申请和已有授权；提供能力的 permissions/servicePermissions 是调用者要求，不能冒充提供者的需求。其它目录权限留在独立高级入口，不在主列表批量操作范围。
- 单项和批量动作先结束同 pair 的旧 pending，再做最终 grant/revoke，防止过期提示重新授权；不改变 Core 直接 grant 保留 pending 的既有语义。重画保留展开、焦点与滚动，生命周期/权限事件统一刷新。
- 同意提示改为按扩展的紧凑“管理权限/暂不授权”提醒，管理动作展开同一权限组；面板打开时提醒隐藏。拒绝不记永久黑名单，再次申请仍保持未授权。
- 复用 ID-scoped grants 和临时 unload preserveData：正常停启、刷新和同 ID 更新保留旧授权，新增且从未获准的权限默认关闭，真正移除仍删除。未注册的停用包不为列权限而执行。
- 手动 URL 包在重载及重新启用时共用唯一缓存参数；data/blob 地址用 fragment，避免参数污染模块正文。持久入口不改，内置包继续原路径。此适配修复重载新版后停启退回旧模块缓存的问题。
- 同页身份/公开 grant 的协作边界与宿主保存失败风险维持。方案见 [ADR-20261211-004](decisions/ADR-20261211-004.md)，用户操作见 [权限管理](../guides/permission-management.md)。

## 0.45.0 本地扩展导入

- 普通 bundled 扩展 local-importer 负责系统文件输入、ZIP/目录读取校验、预览、包存储、模块重定位和独立管理 UI。Core 仅同步版本号，不增加本地包业务；Loom UI 只新增通用 panel 槽，并修复同 ID 重载后 slot cleanup 的绑定标记。原 URL/脚本安装器及 Host 业务能力维持。
- 浏览器原生 input[type=file]/webkitdirectory 提供用户主动选择；预览用 AST 分析而不执行模块。vendored Acorn 8.16.0 MIT 识别静态/循环/字面量动态 import、@loom/core 与字面量 new URL 资源，唯一命名空间的追加 import map 将包内引用指向本次 blob；不支持的地址形式明确拒绝。
- 包保存到当前 origin/浏览器的 IndexedDB，使用真实 /api/users/me 身份。仅 ST 明确关闭账户时 default-user 使用稳定键，其他用 handle + created 隔离，Web Locks 使用相同键（ADR-20261214-007）；事务 complete 后才算持久提交。所有规范文件路径与字节计算 SHA-256，排序不依赖语言，引用和文件路径统一 NFC。它不是宿主实体文件或跨设备包仓库。
- 同步 activate 创建异步 session，等待 UI 和面板就绪后获取账户独占 Web Lock，先加载启用包再按依赖启动。local-importer 停用立即失效会话，卸载自有运行代次并保留包/业务数据；重新启用恢复。关闭等待在途数据库写完成，不等待无法中止的 import/异步 factory；迟到注册只按唯一 entry 清理，不能卸较新同 ID 代次。
- 更新校验后保存/启动候选，正常失败恢复旧字节与运行代次，保留 ID 对应的状态与授权；已提交 Host/顶层任意 JS 副作用不回滚。取消前已在途保存可能完成，下次恢复最终提交内容。删除包明确清理状态和授权；foreign/reserved ID、变更作者不能覆盖。
- 本地包不混入 URL 记录，source 管理仍各自负责。外部 URL 安装补齐本地依赖后由用户点击本地包重新载入；原有 active 降级消费者健康恢复不重跑 activate。原安装器 rescan 尊重停用，但可能重试所有允许的非 active 失败来源。
- 当前 ST 1.19.1 原有 install 是 Git clone，flat files/upload 不具备目录包事务，因此不依赖它写用户扩展目录。完整取舍、兼容限制和未验收平台见 [ADR-20261211-003](decisions/ADR-20261211-003.md) 与 [本地导入指南](../guides/local-extension-import.md)。

## 0.44.0 普通扩展能力生态

- 提供者身份与能力 ID 显式引用，contractVersion 默认 1、正安全整数、调用 pin 精确匹配；effects 与 hostCompatibility 是可见声明，不是授权或宿主版本探测。安装普通提供者即可增加环境能承载的新能力。
- createCapabilityClient(owner) 绑定注册代次，供 UI/timer 等入口使用；handler 的 context.call 通过内部闭包保留 origin/直接 caller/requestId/冻结调用链，并拒绝可见调用环及超过 32 帧的链。全局旧 caller 入口兼容保留，同页身份与公开授权仍是协作约束。
- 公共输入输出只传有限 JSON 副本；owned client/context state 方法也复制 JSON。全局 state 与本地 UI builder 保留原语义；ui.components/ui.views 在 capability 边界投影为 JSON，不能传出的默认值/props 以 defaultOmitted/omittedProps 标记。
- 健康 active/unmanaged provider 可调用，activating provider 仅自调用；停用/失败/卸载/依赖失效/撤权终止相关受控请求。旧 client 永久失效，迟到 context.call/state/返回值拒绝，context.signal 在请求关闭时结束（包括成功）。
- 直接 deactivate 保留注册资源/data/grants 并关闭入口；下一次 activate 每个 retained 能力可替换一次，其他资源须幂等。面板仍以 unload preserveData + import 完整重建，持久化 schema 不变。
- Host 异步写 handler 在 await 后、下一项副作用前重查 context.assertActive；已经提交的 Host/网络操作不可回滚。同步循环、任意同页 JS 与主动全局绕过不受取消保证。
- core:capability:completed 在已进入 handler 的请求关闭后异步发出九项元数据；无输入输出、聊天、密钥或持久诊断。预执行拒绝只由返回 envelope 表达。
- 普通独立 A/B/C 与破坏性 B v2 更新在真实安装器及 Core 集成中验收；不修改 bundled 索引。生成请求时序/处理器提交及实体文件存储仍须独立宿主实证，不用 persistent prompt/state 替代。
- 本版只替代 ADR-20261209-001 中 inactive 能力继续调用的旧语义，其他 0.43 事务与组合边界维持。见 [ADR-20261209-002](decisions/ADR-20261209-002.md)。

## 0.43.0 生命周期与组合边界（继续适用）

- Core 的同步钩子拒绝未支持异步；激活前 checkpoint 保存可克隆状态、授权和请求，未知 store 先重读，仍失败则不运行 hook。失败释放该注册代次运行资源后恢复数据；不回滚 Host/其他 owner/外部副作用，旧代次不触碰同 ID replacement。
- managed 快照公开 missingDependencies 和 dependency-changed；提供方失效不级联停用、不自动重跑 active。startExtensions({ ids }) 只启动候选，安装器 boot/rescan 先 load 再有序 start，启用脚本也可作 provider。
- 脚本管理串行，停用编辑只保存不执行，失败新版按 entry 身份释放后显式恢复旧源码；恢复也失败会报告。现有持久化 schema 不变。
- views 以 prepare/commit/rollback 保持树、DOM、事件和已登记资源一致，成功后才 retire 旧节点；reconcileRoot 增量，setRoot 全重建。跨实例组合编辑复用内部 withViewTransaction；自定义 rollback 也抛错时销毁受影响视图，外部副作用不属引擎事务。
- composite.js 同时支持原 build 与声明 structure；composite-structure.js 负责纯 JSON、bind/on/hooks、依赖与可见环；composite-styles.js 负责 CSSOM 与 per-instance 原生 @scope，作用域止于嵌套边界。定义通过独立 export/import 分享，普通 serializeView 仍只保留 id/props。
- CSS 与样式标记随 consumer/provider 生命周期回收。允许普通/nested/@media/@supports；其他 at-rule 拒绝。无 @scope 的浏览器对非空 CSS 显式报错；作用域不隔离脚本、继承或网络。
- 资源用现有 Core state 保存、恢复显式 import 并重绑 hooks；不新增 Core 业务数据库、HTML 解释器、完整编辑器或沙箱。访问约束与自报身份的需求冲突 L-003/L-004 继续开放。
- 取舍与适用边界见 [ADR-20261209-001](decisions/ADR-20261209-001.md)。

## 0.48.0 样式与HTML模板（实施中）

- 节点外观作为className/style元数据进入既有树与事务，不混入业务props；作用域CSS复用既有设施。
- html-template将固定HTML和受管理绑定封装为普通注册组件；单个content出口承接Loom子节点，不另建重复视图引擎。组件可跨扩展引用，实例独立；provider清理只释放模板监听与样式，不销毁消费者的子节点。
- Core/Host能力、授权与持久化不变；HTML/CSS不新增安全沙箱。固定模板首版无热更/export，框架编译器和独立样式市场不在范围。详见[ADR006](decisions/ADR-20261213-006.md)，验证待完成。

## Verification

- `npm test` runs the unit suites (`node --test`) against stubbed host contexts. It must stay green without a browser or a running SillyTavern.
- `npm run verify:browser` drives real headless Chrome over the DevTools protocol against a running SillyTavern. `tests/browser/config.mjs` resolves explicit `LOOM_ST_ROOT` / `LOOM_ST_USER` and optional `LOOM_ST_DATA_ROOT`; without the override it reads a simple top-level `dataRoot` from host config. `tests/browser-config.test.js` covers configuration and fixture boundaries. The harness verifies the active user and a disk marker before business probes, uses a run-owned conversation and random fixtures, preserves the original Loom/world/persona/active-conversation settings and confirms restoration on disk. It is separate from `npm test` because it needs Chrome and a running host and exercises real writes; use an isolated data root.

## Intended Dependency Direction

`Loom Host (SillyTavern adapter) -> Public Loom Core API <- Extensions and Loom UI`

SillyTavern operation APIs are accessed in explicit adapters: the built-in Loom Host or an independent ordinary provider. Business extensions consume registered contracts; Core remains host-independent. The UI retains its existing host panel/event bindings, while host data operations go through capabilities. New adapters must verify the actual API/version, permissions, cancellation checks and fallbacks; registration cannot create unavailable backend or filesystem access.
