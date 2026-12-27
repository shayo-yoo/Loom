2026-12-26 · [Loom 0.53.0 自有状态修订与回执](history/recent/CHG-20261226-078.md)已完成。默认支持页面内条件提交，显式浏览器模式支持同一浏览器配置、源及账户下的可核验本地保存。ST 设置仅为兼容副本。Node 701/701，TypeScript strict 通过，织谱 132/132。解压联调包后 ST 1.19.1/Chrome 159 完整交互 408/408，状态 33/33，双账户 10/10。见[接入指南](../guides/versioned-state.md)、[验收与限制](reviews/evidence/VERIFY-20261226-078.md)、[任务日志](history/tasks/TASK-20261226T164119117662Z-7c848ba7/journal.md)。未提交推送。

2026-12-22 · [CHG-20261222-077](history/recent/CHG-20261222-077.md)，Loom 0.52.0：世界书管理器与角色面板从 Loom 主仓移至独立仓库，仍由统一扩展管理器安装和更新。两项扩展的 ID 与 owned state key 保持不变；扩展索引、浏览器探针和使用文档已解耦。Loom Node 668/668；世界书 31/31、角色面板 10/10；ST/Chrome 页面交互验收本轮未运行。

2026-12-22 · [TASK-20261221T142118416731Z-80e26e32](history/tasks/TASK-20261221T142118416731Z-80e26e32/journal.md) / [CHG-20261222-076](history/recent/CHG-20261222-076.md)，Loom 0.51.0：仓库内置、URL、离线包与脚本进入同一本体安装管理列表，共用状态、启停、重载和移除；包校验、账户存储和回滚由本地来源适配器保留，导入工具继续提供批量重试和 GitHub 全量检查。相关 Node 83/83；全量 Node 757/757；ST/Chrome 交互验收本轮未运行，见变更记录。

2026-12-21 · 完成 [TASK-20261221T122329012967Z-18023975](history/tasks/TASK-20261221T122329012967Z-18023975/journal.md) / [CHG-20261221-074](history/recent/CHG-20261221-074.md)，world-book-manager 0.7.1。修复条目读取包装层和折叠栏重绘循环；Node全量778/778、真实ST/Chrome回归99/99。未提交推送。

# Project State

2026-12-20 · 已完成：[世界书分组折叠空白修复](history/recent/CHG-20261220-072.md)，0.6.1。PC/手机共用滚动流；模块测试 77/77，Chrome 四种窗口布局验收通过（模拟能力客户端，未重跑完整宿主集成）。未提交推送。

2026-12-19 · 已完成：[TASK-20261219T133511599101Z-5c6d605e](history/tasks/TASK-20261219T133511599101Z-5c6d605e/journal.md) / 世界书管理器 0.6.0：书目多选和批量操作、外部 JSON 批量导入、单本原生/多本 Loom 包导出、手机端分组折叠和绿色启用状态。Node 775/775；focused ST 1.19.1/Chrome 93/93。Android 真机及非 Chromium 未测。见 [CHG-20261219-071](history/recent/CHG-20261219-071.md) 与[浏览器证据](reviews/evidence/VERIFY-20261219-071-browser.md)。

2026-12-17 · 已完成：[本体安装管理与说明浮窗](history/tasks/TASK-20261217T145221825432Z-afa66a3e/journal.md)，[CHG-20261217-070](history/recent/CHG-20261217-070.md)。0.50.0，Node773/773、隔离 ST1.19.1/Chrome61/61。安装管理由 loom-ui 拥有，旧包库不迁移，旧导入器停用偏好忽略；说明按钮/遮罩关闭和紧凑布局已验收。尚未提交推送，Android 真机未测。

2026-12-17 · [CHG-20261217-069](history/recent/CHG-20261217-069.md) / 世界书管理器 0.5.0：条目行内快速启停、角色卡/对话场景档案、角色卡 Tag 预览应用。Node 773/773；隔离 ST focused browser 87/87；功能提交 `8203e81` 已推送 Loom `origin/main`。

2026-12-16 · [CHG-20261216-068](history/recent/CHG-20261216-068.md) / Loom 0.49.0、世界书管理器 0.4.1：合入上游完整原生条目编辑、全文搜索、筛选、排序和虚拟列表，同时保留整书全局启停及场景分组。验证和推送状态见 CHG-068。

2026-12-16 · [CHG-20261216-067](history/recent/CHG-20261216-067.md) / Loom 0.49.0、世界书管理器 0.2.0：整书全局启停、场景分组及替换/合并/关闭切换完成；该版本由 CHG-068 更新为 0.4.1。原始验证记录见 CHG-067。

2026-12-16 · 已完成任务 [合并修复与紧凑导入器](history/tasks/TASK-20261215T162412622367Z-84d86c74/journal.md)：用户 ZIP 与已有 0.2.1 修复逐字节一致，保留单用户稳定包库；0.2.2 紧凑 UI 已完成。Node 690/690、ST 1.19.1 隔离 Chrome 426/426、真实后端重启20/20；PID 和 default-user.created 改变后稳定 key、包哈希与启停状态保持。隔离夹具清理、测试服务停止。详见 [CHG-20261216-066](history/recent/CHG-20261216-066.md)。原工作区改动保留，未提交推送。

2026-12-14 · [CHG-20261214-065](history/recent/CHG-20261214-065.md) local-importer 0.2.1 修复单用户 ST 重启后安装列表为空。旧库通过“查找旧安装包”逐项确认。Node 689/689，隔离 ST 真实重启通过，移动实机未测。

2026-12-14 · [本地导入器 0.2.0](history/recent/CHG-20261214-064.md) 支持 GitHub，Node 684 通过，待隔离酒馆浏览器验收。

## 已完成状态 — 2026-12-13 / 0.48.0 UI样式与HTML模板

- 已完成任务：[TASK-20261213T141246373818Z-68c69eee](history/tasks/TASK-20261213T141246373818Z-68c69eee/journal.md)，用户明确授权开始开发。
- [CHG-20261213-063](history/recent/CHG-20261213-063.md) / [Accepted设计](decisions/ADR-20261213-006.md)：节点class/style、app作用域CSS、可复用HTML模板，保留旧API和已有未提交改动。
- 0.48.0 UI样式与HTML模板已完成：Node 670/670、TypeScript 6.0.3 strict无诊断、隔离ST1.19.1 Chrome 425/425，均exit0；最终证据和失败记录见CHG063。专用5818服务已停止且无监听。不提交推送，原生成管线/实体文件存储仍OPEN；真实OS输入法、Android原生窗口和非Chromium未验收。

## 已完成状态 — 2026-12-13 / 0.47.0 UI作者体验已完成

- 已完成任务：[TASK-20261213T115422055924Z-cc311fa2](history/tasks/TASK-20261213T115422055924Z-cc311fa2/journal.md)。用户授权沿UI作者体验方向开发，验收为身份绑定、可取消挂载、实例状态增量渲染、常用交互/类型支持和三个实际示例，保留旧API与0.46.1已有改动。
- forExtension scope、实例mount/state/actions、nodes/paginate、field与输入法草稿保护、类型和三个普通示例已完成；旧API保持。最终完整Node662/662、ST1.19.1隔离Chrome408/408（23项新作者体验）、TypeScript6.0.3 strict正负例无诊断，均exit0。真实IME/安卓/非Chromium未验收。
- 入口：[作者指南](../guides/ui-authoring.md)、[独立示例](../../examples/ui-authoring/README.md)、[Accepted设计](decisions/ADR-20261213-005.md)、[本轮变更/完整证据](history/recent/CHG-20261213-062.md)。本轮无提交/推送，原0.46.1改动保留；原生成管线/实体文件存储仍OPEN。治理检查52errors/315warnings为既有分索引缺项/历史引用误判，未标绿。

## 历史状态 — 2026-12-12 / 0.46.1 本地包兼容修复

- 接续中断会话的 archive/panel 改动，完成 ZIP 动态资源 URL 与手机文件选择修复，local-importer 0.1.1；框架三处版本 0.46.1。普通扩展继续拥有业务，Core 仅同步版本元数据，Host 未改，无持久化迁移。
- new URL(path, import.meta.url) 支持变量、模板、拼接和相对文件名；按所在模块解析，字面量预检，运行时资源使用时检查。共享资源解析模块与原始字节 blob 一起释放；AST 标识符防止嵌套/Unicode 转义名称冲突，预览不执行表达式。
- ZIP 推荐一次选完整包；文件夹要求真实相对路径，缺失则拒绝并给出 ZIP 引导；根目录多选为独立模式，不能读取未选择文件或压平子目录。实际 previewFiles 会话已连接，停止后迟到预览/安装不会恢复旧操作；安装/启用/重载按实际状态提示，不再虚报运行。
- 本轮最终完整 Node 606/606，0 fail/cancel/skip、exit 0；ST 1.19.1 隔离 Chrome 385/385、exit 0，run 1f8d3ae6401e，本地导入53项、权限30项及既有回归通过。真实ZIP/目录/根文件输入和390px布局、动态资源原始字节、整页恢复、更新回退和净清理通过；目录路径丢失为真实File对象经模拟folder change，不计为真安卓OS对话框。
- 包仍仅存当前浏览器/origin/酒馆账户，不写服务器扩展目录、不跨设备同步。未获得用户原始报错ZIP，不能声称原包复验；真安卓及非Chromium仍待独立实证。计算式 import/独立 import.meta/目录URL/资源查询片段及超包路径维持不支持。
- 原生成管线/实体文件存储仍开放，不归档原请求。已有无关ZIP/建议资料保留。本轮尚未提交、未推送，0.46.0已发布的事实保持。
- [本轮记录](history/recent/CHG-20261212-061.md) · [导入指南](../guides/local-extension-import.md)。独立审阅收尾通过，自建5817隔离服务已停止。8份交付文档138个本地链接无断链，61个主记录ID唯一，扩展索引与源码一致；治理结构仍exit1（52 errors/316 warnings：5个既有分索引/配置缺项、47个历史引用重复误判），API_INDEX继续汇总各类契约，未以空文件掩盖。

以下保留0.46.0交付时的历史状态，旧版本与计数不代表本轮结果。

## 历史状态 — 2026-12-11 / 0.46.0 按扩展管理权限

- 内置 Loom UI 按已注册扩展折叠显示权限，主列表合并清单声明、当前请求和已有授权；逐项或批量授权/撤销，保留展开、焦点与滚动。能力目录中的其它调用方权限单独收在高级入口，不参加主列表批量授权。
- 紧凑提醒按扩展提供“管理权限/暂不授权”，打开面板后由权限区承接。手工操作先结束同一扩展/权限的旧请求再设置最终授权，旧提示不能重新授予已撤销项。
- 复用既有 ID-scoped grants 和 Host 设置存储，无 schema 迁移。停启、刷新及同 ID 正常更新保留旧授权，新增且未曾授予的权限默认关闭；真正删除仍清理。未注册的停用包在启用后管理。修复手工 URL 更新后停启命中旧模块缓存，持久 entry 不变。
- 最终完整 Node 552/552，0 fail/cancel/skip，exit 0；ST 1.19.1 隔离 Chrome 363/363，exit 0，run b75abaefad78，含 30 项权限管理与 31 项本地导入回归。390px 原生折叠、键盘 Enter、44px 操作目标均通过。两次浏览器测试断言/输入派发问题的失败日志保留，未增加产品键盘绕过。
- 上一轮 0.45.0 已按授权提交并推送 GitHub（c76c93bc987a67ea8936eb23e63586037ca8b95b）；2026-12-12 用户授权将本轮 0.46.0 代码、指南与验收证据纳入 GitHub 提交及推送范围，见 [发布记录](history/recent/CHG-20261212-060.md)。开发记录中的“尚未提交”属于当时状态。隔离 5817 服务已停止，无真实模型调用；本轮未启动、停止或修改原 8100 服务及用户数据。
- 权限仍是同页协作访问约束，不能认证恶意脚本；跨页恢复依赖 Host 成功保存。无持久拒绝标记，再次申请仍保持关闭。真手机、非 Chromium、真实模型及原请求 GEN-01 至 GEN-04/实体文件存储仍开放；原请求不归档。
- [本轮记录](history/recent/CHG-20261211-059.md) · [使用指南](../guides/permission-management.md) · [ADR](decisions/ADR-20261211-004.md)。API_INDEX 继续汇总组件/API/数据/配置/事件；结构治理检查实际 exit 1（51 errors / 316 warnings：5 个既有分索引/配置缺项及 46 个正文引用重复误判），未标为通过，不以空索引掩盖。

以下保留 0.45.0 交付时的历史事实；原服务 PID、测试数量及发布状态均属于该轮记录。

## 历史状态 — 2026-12-11 / 0.45.0 本地扩展导入

- 已实现普通 bundled local-importer：系统 ZIP/文件夹选择、执行前包预览、SHA-256 全字节指纹、账户隔离的 IndexedDB 保存、刷新恢复、更新回退、停用/重载/移除。最小本体接点是 panel 槽和同 ID 清理修复；Core/Host 业务与原 URL/脚本记录维持，版本同步 0.45.0。
- 独立 Node 全量 543/543、0 fail/cancel/skip、exit 0；真实 ST 1.19.1 隔离 Chrome 333/333、exit 0，run 58a175cf660a，其中 31 项本地导入检查包含实际 ZIP 与目录文件输入、追加 import map/循环 ESM/资源、真实 IndexedDB、整页刷新依赖恢复、成功更新与失败回退、停用/移除净清理。首次 306/307 的遮挡由未回应的已知测试权限提示造成，按正常拒绝流程后复验通过，失败证据保留；未隐藏遮罩或跳过坐标命中。OS 原生窗口外观、真手机及非 Chromium 不计为已验证。
- 包仅存当前浏览器/origin/真实酒馆账户，不写宿主实体文件，不同步跨设备。外部 URL 补齐本地依赖后点重新载入；关闭会话等待已启动写事务，无法中止的模块工厂迟到按唯一 entry 清理，已提交外部副作用不回滚。
- 原 8100 ST 进程 PID17176 保留，本轮 5817 隔离服务已停止；业务夹具只在独立 dataRoot 中验收，无真实模型费用。既有部署修复与无关未跟踪文件保留，不归档尚有 GEN-01 至 GEN-04/实体文件存储开放项的新功能请求；已按用户授权纳入 0.45.0 GitHub 发布范围，见 [发布记录](history/recent/CHG-20261211-058.md)。
- [本轮记录](history/recent/CHG-20261211-057.md) · [操作与包格式](../guides/local-extension-import.md) · [ADR](decisions/ADR-20261211-003.md)；API_INDEX 继续汇总组件/API/数据/配置/事件，既有治理结构欠账另行记录，不造空索引。

以下保留安装修复时的历史事实；当时版本及内置数量不代表 0.45.0 的当前运行结果。

## 历史状态 — 2026-12-11 / 本机 ST 安装识别修复

- 已定位并修复当前设备识别不到 Loom：旧目录内的启动器实际运行 D:/APP/SillyTavern-1.19.1（8100），而用户安装的 Loom-main 位于旧 D:/APP/SilylTavern 的数据目录；真实 discovery 没有 Loom，旧清单 URL 404，故未执行框架代码。
- 已在实际 default-user/extensions/Loom 新建目录联接至 E:/DSH/Loom。旧副本、启动器、ST 配置与现有扩展没有覆盖；源码/Core/Host/UI 和版本 0.44.0 没有修改。原用户设置已在安装前作逐字节备份；启动后的 Loom 自有状态及权限请求由原生框架正常建立，未授予权限，未写聊天/角色/世界书。
- 实际 ST 1.19.1 当前用户通过原生加载器识别 third-party/Loom；清单/UI/Core/Host/CSS/index 六项 HTTP 200。运行时与 UI 存在、isReady true，3 个内置扩展 active、0 failed、持久状态与权限存储已连接。
- 真实坐标点击魔杖和设置两入口、关闭和单实例检查 6/6；整页刷新后的自动发现/31 个资源请求/坐标打开关闭回归 13/13（Node 验证脚本 exit 0），无相关启动错误。没有以手动 import 注入代替 ST 原生加载；没有重启当前 ST 服务或运行会创建业务夹具的全量浏览器测试。本轮不重跑历史 450 项 Node 测试，因为没有运行代码改动。
- 部署索引与安装说明已补；记录 [CHG-20261211-056](history/recent/CHG-20261211-056.md)。联接要求保留 E:/DSH/Loom，ST 的更新/分支操作会作用于源码；其它设备或后续 ST 根目录切换须重新确认安装位置。实体手机、完整新宿主业务兼容和生成管线仍未验收。

- 收尾检查：运行源码差异为空、git diff --check 通过、86 个文档本地链接有效，自建浏览器已清理、原服务保留。结构治理检查仍 exit 1（49 errors / 312 warnings：既有独立索引/配置缺项及历史引用重复误判），详见本轮记录，不影响原生安装识别；未将其标为通过。

以下保留 2026-12-10 发布时的状态原文；其中“未部署原酒馆用户”等属于当时结论，本机安装状态以本节为准。

## 当前状态 — 2026-12-10 / 0.44.0

- 完成新需求的主要能力生态验收：普通 A/B/C 分别安装、B 自调用、A→B、A→C→B，缺失/停用/不兼容有明确降级；新增能力无需 Core 业务白名单。
- Core 公开版本/副作用/宿主声明和 inspect/代次绑定 client；context.call 保留内部来源与权限链，操作权限沿链、服务权限仅直接 caller。公共 IO 和受控 state 复制 JSON，环/深度/取消/撤权/旧代次均回归。
- 停用不再允许调用 inactive 能力，旧 client 永久失效；直接 deactivate 保留资源和数据、再次激活每个 retained 能力可替换一次，监听/类型/组件须幂等。面板仍以 unload preserveData + import 完整重建。
- Host 等待后及下一项副作用前复查请求有效性，已提交外部写入不回滚。UI 同步两类权限/契约目录，ui.components/ui.views 投影 JSON，本地 builder 保持。
- 实测完整 Node 450/450、ST 1.18.0 隔离 Chrome 302/302，均 exit 0，run 8694353e2a2c；包含 31 项新生态检查和原 Host/UI/组合回归。随机夹具清理、隔离用户设置/world/persona/活跃会话恢复及磁盘核对通过，未调用真实模型。
- 生成前请求管线、两个处理器及求值/幂等提交、独立实体文件仍 OPEN；persistent prompt/state 不计为完成。L-003/L-004 同页信任、L-015/L-016 Host 值模型/保存失败、L-017/L-018 完整交互/元数据、真手机/多宿主/原用户部署与迁移继续开放。
- 持久化 schema、0.43 组合 JSON/CSS 和视图事务维持，非空 CSS 仍需原生 @scope；无市场或安全沙箱。全局旧 caller 入口为兼容协作声明，不能认证同页恶意脚本。
- 保留并整合已有 0.43 成果，源码、样例、指南与验收证据一并纳入 0.44.0 发布范围，按用户授权提交并推送 origin/main；发布范围及需求状态见 [发布记录](history/recent/CHG-20261210-055.md)。未部署原酒馆用户。0.43 缺失的独立变更正文仅补事实性定位说明，不伪造原日志。
- [本轮变更](history/recent/CHG-20261210-054.md) · [复验与剩余项](reviews/REVIEW-20261210-004.md) · [ADR](decisions/ADR-20261209-002.md) · [独立样例](../../examples/capability-ecosystem/README.md)。治理索引继续汇总于 API_INDEX；结构检查实际 exit 1（49 errors / 308 warnings：5 个分索引/配置缺项、44 个历史引用误判）。主记录 54 个无重复，13 份文档的 105 个本地链接有效；结构欠账另行维护。

以下保留既有快照；旧计数和 inactive 可调用等旧语义，以本节及 0.44 API/ADR 为准。

## 历史状态快照 — 2026-12-09 / 0.43.0

- 本轮完成同步生命周期契约、失败资源回滚、依赖降级/选择有序启动、脚本失败恢复/并发保护、视图事务一致性，以及可保存的声明组合与实例 CSS。
- 实测完整 Node 402/402、ST 1.18.0 隔离用户 Chrome 270/270，均 exit 0。真实 run 0f732af6119f 验证 CSS 作用域/嵌套边界、热改保草稿焦点、JSON 导出保存导入、hooks 重绑、provider 卸载与净清理；未调用真实模型生成。
- 新闭环 L-005 至 L-014、L-019、L-020、L-023；L-021/L-022 已校正文档语义，仍待集中示例复验；L-024 当前事实与历史快照分离。逐项状态见本轮复验，不改写旧快照。
- L-003/L-004 信任与归属、L-015/L-016 Host 选项模型/持久化失败、L-017 布局交互、L-018 完整元数据，以及真手机/更多宿主版本/真实生成仍开放。
- Core/Host/UI 分界和持久化 schema 保持；组合资源使用已有 setState/getState；非空 CSS 要求原生 @scope。未新增 HTML 模板解释器、完整编辑器、市场或安全沙箱。
- 使用独立 dataRoot 与临时依赖，未部署原用户；0.42.1 基线 bfec397 已成功推送 GitHub。
- [本轮变更](history/recent/CHG-20261209-053.md) · [复验](reviews/REVIEW-20261209-003.md) · [架构决定](decisions/ADR-20261209-001.md)。
- 治理沿用 API_INDEX 汇总组件/数据/事件/配置；未另造五份空索引，检查器的既有缺失索引及历史 CHANGE-ID 误判留待独立整治。

以下旧版本计数、迁移判断与实现/风险条目保留为历史记录；与本节及当前 API_INDEX 冲突时以最新复验为准，原始历史不删除。

## 历史状态快照 — 2026-12-08 / 0.42.1

- 已完成本轮首增量：停用/重载保留数据、pending 授权快照修复、本机验收参数化与夹具安全恢复。
- 本轮闭环 L-001/L-002；其他差距及迁移边界见 [复验登记](reviews/REVIEW-20261208-002.md)，原 24 项 OPEN 评估保留为历史快照。
- 实测：Node 328/328、ST 1.18.0 隔离环境 Chrome 246/246，均 exit 0。新增保留断言覆盖无关授权保存、整页刷新后启用和重载。
- 当前项目版本 0.42.1；验收使用临时依赖及独立 dataRoot，未部署到原酒馆用户，未改其数据或配置。
- [本轮变更 CHG-20261208-052](history/recent/CHG-20261208-052.md)；[浏览器完整证据](reviews/evidence/VERIFY-20261208-052-browser.log)。

以下保留此前状态与累积记录；与本节冲突的版本、测试计数和问题状态，以本节及复验登记为准。


## Latest Review / Migration Context (2026-12-08)

- The user confirmed this project was developed on another device and moved here by copying and pasting its project folder. Current workspace: E:/DSH/Loom. That does not establish that the host installation, user data, tools, directory junction or services were migrated too; their current locations and state remain to be confirmed.
- The [review and migration issue register](<reviews/REVIEW-20261208-001.md>) tracks 24 OPEN implementation/contract/documentation issues, five migration checks and four verification gaps. Recording them does not fix them or approve a new architecture.
- Current review evidence: 306/306 unit tests passed and targeted in-memory probes reproduced several issues. The expected 8100 endpoint returned connect ECONNREFUSED 127.0.0.1:8100; this is an unavailable verification address, not proof that host features are unimplemented or that no host exists on this device.
- The old ST directory/version and the 220-check browser result below are historical environment records, not a current-machine acceptance result. The browser harness also has hard-coded old data paths; changing only its URL/Chrome environment variables is insufficient for disk checks and cleanup.
- The accumulated implementation/risk bullets below contain stale or conflicting statements (tracked as L-024). Consult the dated review for current evidence boundaries; original history is retained pending a separate reconciliation.
- This is a DOCS-only increment: runtime code, host configuration, user data, test scripts and runtime version 0.42.0 are unchanged. See the [change record](<history/recent/CHG-20261208-051.md>).

## Historical Baseline (recorded before this migration review)

- Loom is a framework project intended to run as an extension in SillyTavern.
- The workspace initially contained only the total requirements, Core requirements, UI requirements, shared interface agreement, and `AGENTS.md`.
- SillyTavern checkout: `D:\1\APP\SillyTavern`, version 1.19.0.
- SillyTavern's existing third-party extension loader discovers manifests under `public/scripts/extensions/third-party`.
- ST `config.yaml` declares port 8100, but no process was listening on 8100 during the first implementation attempt. A previous `.st-run.log` recorded an invocation on port 8000.
- The ST checkout had pre-existing user changes in `Start.bat`, `.st-run.log`, and `酒馆.bat`; these were not modified.

## Current Objective

Deliver an initial Loom runtime and UI extension that can be discovered and enabled through SillyTavern, then iterate toward the framework requirements without embedding business-specific behavior in Core.

## Increment Report Convention

Every completed increment ends with a short status overview for the user, in this shape (keep it factual, no promises):

1. **Current position**  - what Loom is right now, in one or two sentences (framework vs. usable product).
2. **What an extension author can already do**  - concrete capabilities, permissions, and a plausible extension idea they enable.
3. **What is still missing before real use**  - ordered gaps (P0 blocks use, P1 blocks real workflows, P2 polish) with a rough size.
4. **Verification evidence**  - unit test count, browser check count, and what the browser harness actually touched.
5. **Known limits / incidents**  - anything the user must know (data touched, unverified paths, environment limits).

The summary is delivered in the conversation; the change record stays a technical document. If a session resumes without this history, reconstruct the summary from `PROJECT_STATE.md`, `API_INDEX.md` and the latest `CHG-*` files rather than guessing.

## Historical Implementation Notes（累积历史，不是当前能力限制）

- Core exposes a small in-memory extension/capability registry, JSON Schema subset validation for declared inputs/outputs, structured execution results, an extension-scoped event bus, per-extension state storage (optionally persisted), disposal hooks, and extension-scoped cleanup (runtime 0.27.0).
- Core implements extension identity: `author + declaredId`, deterministic `contentHash` (FNV-1a 64), install pre-checks (`new` / `duplicate` / `conflict`), and identity-group conflict reporting.
- Core implements capability permissions: capabilities declare the permissions their caller must hold, `executeCapability` takes an explicit `caller`, and Core enforces the grants centrally before the handler runs (`PERMISSION_DENIED` with `details.missing`). Grant/revoke/list/check are public API; grants are per extension and dropped on unregister.
- Core exposes `setPermissionStore({ load, save })` so a host can persist the grant table. `Loom Host` installs one backed by SillyTavern settings (`extensionSettings.__loom.grants`), so consent survives a reload; pending grants apply when their extension registers, making boot order irrelevant.
- Core implements a permission consent flow: `requestPermission` opens a prompt (emitting `core:permission:requested`), `resolvePermissionRequest` grants or denies it, and `listPermissionRequests` exposes the queue. Requests de-duplicate per extension+permission and are dropped when the extension unregisters.
- `Loom UI` renders that consent prompt in `#loom_consent` through its own view engine (`LoomUI.createView`), which makes the UI system a consumer of the framework instead of hand-written markup everywhere.
- Since 0.14.0 `Loom Core/loader.js` adds manifest-driven loading, and since 0.17.0 `startExtensions()` boots every loaded extension in dependency order and `importExtension(url)` loads a module's manifest. `loom-host` and `loom-ui` remain `unmanaged` (they register directly during bootstrap); an `unmanaged` extension satisfies a dependency because its setup already ran.
- `Loom Host` is an independent SillyTavern adapter registering read capabilities (`context.snapshot`, `characters.list`, `characters.get`, `worlds.list`, `worlds.entries`, `worlds.export`, `chat.messages`, `viewport.get`), write capabilities (`settings.get`/`keys`/`set`/`remove`, `worlds.create`/`remove`/`import`/`rename`, `worlds.entry.update`/`create`/`remove`, `characters.update`/`create`/`remove`, `chat.append`/`input.set`/`send`/`edit`/`delete`, `prompt.set`/`clear`/`list`) and three registration origins (`managed`, `external`, `direct`) and bridging 7 allowlisted host events as `host:*` Loom events. Writes require `host.settings.write` / `host.worldinfo.write` / `host.worldinfo.manage` / `host.characters.write` / `host.characters.manage` / `host.chat.write` / `host.chat.send` / `host.prompt.inject`; reading chat content requires `host.chat.read`.
- Since 0.26.0 Loom installs extensions: bundled packages under `extensions/<id>/` are indexed by `npm run extensions:index` into `extensions/index.json` and loaded at boot, while user-installed module URLs are remembered in the UI's persisted state (`LoomUI.installExtension`/`uninstallExtension`). The panel has an install section listing every package with its state and errors. `extensions/hello-loom` is the minimal reference package (`hello.greet`); the standalone world-book-manager repository is the user-visible product extension (browse books, edit entries and manage scene profiles). `docs/guides/writing-an-extension.md` is the developer guide.
- `Loom UI` provides a generic interface system: an extension-owned component registry with 17 built-in components (`text`, `button`, `input`, `textarea`, `toggle`, `select`, `card`, `row`, `column`, `grid`, `divider`, `list`, `badge`, `image`, `tabs`, `modal`, `menu`), a pure view-tree validator/mutator with serialization, and a DOM view engine that supports create, update (in place via component `update`), append, remove, describe, serialize and destroy, preserving focus/selection/scroll across structural rebuilds. Exposed as `globalThis.LoomUI` and as `ui.components` / `ui.views` capabilities.
- Core has a manifest-driven extension loader (`Loom Core/loader.js`): `loadExtension` registers identity only, `activateExtension` checks dependencies, requests declared permissions and runs the activation hook, `deactivateExtension`/`unloadExtension` close the lifecycle, failures are recorded as extension state instead of thrown, and the panel lists every extension's state (including `unmanaged` bootstrap registrations). `startExtensions()` boots every loaded extension in dependency order; `importExtension(url)` loads a module's manifest and activates it, reporting import/manifest problems as structured failures.
- Consent prompts show, per requested permission, the declaring capability and a one-line input → output contract summary (`describeContract`), so a grant decision is informed rather than blind.
- Loom has two SillyTavern entries: the wand menu launcher and an inline drawer in the extension settings panel (`#loom_settings_entry`), both opening the same panel.
- UI loads Core and the host adapter, registers itself, shows runtime counts, live host snapshot, viewport size, event listeners, capability contracts, declared permissions with grant toggles, UI component/view summary and identity conflicts, and auto-refreshes on host events.
- The Loom repository root contains the ST extension manifest. ST is intended to reference the workspace through a directory junction so there is one source of truth.

## Open Work / Risks

- Historical browser verification record (not rerun on the current device): Runtime 0.42.0 is verified in a real browser: `npm run verify:browser` drives headless Chrome over the DevTools protocol against SillyTavern on port 8100 and passes 220 checks. Unit tests: 306 passing. Coverage includes the bundled index, `hello-loom` activation, a user install persisted across a real page reload, disabling a package and boot skipping it (persisted across a reload), reloading a package, a pasted script that registers a capability, survives a reload, can be disabled/enabled and is deleted, the world-book manager paging/searching a twelve-entry book and saving through its own DOM, Loom button layout (no `min-content` collapse), a 390px phone pass that asserts the panel is full-height and hit-testable, character card creation/deletion on disk (including the retained chat directory), a rename that rewrites a bound card's `extensions.world` on request, extension state surviving a reload, dependency-ordered startup, consent prompts with contract summaries (scoped per request), keyed reconciliation keeping elements and focus, controlled `tabs`/`modal`, `chat.append`/`edit`/`delete` on a scratch character's chat (including the `.jsonl` on disk), `characters.update` (including the PNG's V2 `data` block), the whole world-book lifecycle including export/import round-trips, `chat.send` writing a user turn with macros expanded on a scratch chat, and `chat.input.set` filling and appending to the composer. A human visual review of layout still only exists for 0.7.0; the mobile pass is synthetic (CDP emulation), not a real device.
- Manifests are discovered only by the host: there is no on-disk scan, and `importExtension` trusts the module's declared id. Dynamically imported module code cannot be unloaded from the browser module registry, so disabling is logical and a page reload is the only physical reset.
- Scripts are module source stored in SillyTavern settings and re-run on boot when enabled; they share the extension trust boundary and are not sandboxed. A disabled script stays in the list, and a very large script bloats the settings payload.
- Third-party code can register itself through `LoomUI.registerExternal`, which shows a prompt and persists the user's decision (`external` origin). This is a cooperative gate, not a sandbox: bypassing it and calling the global runtime directly is not prevented — consistent with the project's "local loader, not hostile-code boundary" scope.
- `chat.messages` pages by absolute index and can search the text, but there is no revision token: a message inserted between two pages shifts the window.
- Loom loads with `loading_order: -500`: a late order let a hanging third-party extension block Loom entirely, which looked exactly like Loom being broken.
- The browser harness waits for SillyTavern's init overlay to clear after every navigation. Under that overlay the page is inert (clicks hit the dialog, settings saves are deferred), so probes that ran there failed for reasons unrelated to Loom.
- A block only shows if a marker is written into a message, and writing is a visible side effect: `character-panel` adds its panel through `panel.show` plus a wand-menu entry, never on activation. Activation only draws a marker that already exists.
- Interaction with a rendered widget requires `rerenderBlocks`: the marker is gone after the first render, so a text-based refresh finds nothing.
- Imported packages are cache-busted with their content hash; without it an edited extension kept running the previously cached module and looked "unchanged".
- the standalone character-panel repository is the validation sample for the whole loop: a block panel in the message, a natural-language state injection with receipt rules, and `[[item:…]]` receipts that change the panel. It needs `host.prompt.inject` and `host.chat.read` approved, and it seeds the existing messages as processed at activation so a reload cannot replay history.
- Interactive block rendering belongs to Loom UI (CHG-046): `registerBlock` defines a widget kind, `refreshBlocks` renders blocks found in message text. Only the visual creator and concrete widget sets are extensions. There is no viewport-based lazy mounting yet, and clicking inside a message still competes with SillyTavern's own handlers.
- Display-only blocks (the marker form loom:kind wrapped in U+27E6/U+27E7) are stripped from the prompt by the host adapter on both prompt families, so a UI can be rendered in a message without the model reading it. Nothing renders blocks yet, and the markers persist in the chat file (visible in exports) — the price of surviving re-renders.
- Loom does not ship a regex engine: arbitrary text hiding stays with SillyTavern regex extension, whose markdownOnly and promptOnly flags already mean "display only" and "prompt only". That rule is user-written and user-visible, and SillyTavern does not expose getRegexedString through getContext(), so calling it would mean importing host internals.
- Prompt injection is supported (`prompt.set`/`clear`/`list`) but generation-time mutation is not: SillyTavern's `GENERATION_AFTER_COMMANDS` options object is undocumented internals, so wrapping it would be a fragile contract. Injected text becomes part of the user's prompt and no UI shows the user what an extension injected (`prompt.list` is caller-scoped by design).
- Views can be mounted into four SillyTavern containers (`#extensions_settings`, `#extensions_settings2`, `#extensionsMenu`, `#left-nav-panel`) through `LoomUI.mountToSlot`. The list is an allowlist bound to host 1.19 markup; a rename degrades to "nothing renders" rather than throwing.
- Mobile: the phone panel previously collapsed to zero height because SillyTavern's transformed, zero-height root broke `position: fixed; inset: 0`; Loom now states `100vh/100dvh` and the manager anchors from the top. The harness asserts panel height, top, hit-testability and manager bounds at 390×844. Real devices, soft-keyboard viewport changes, touch gestures and long-list virtualisation remain untested; the page's own baseline overflow at that width comes from other SillyTavern extensions and is outside Loom's control.
- The consent prompt has no memory: a denial is not recorded, so an extension that re-requests will prompt again. There is also no per-extension "always allow" option beyond the panel toggle.
- Extension discovery is index-based: `extensions/index.json` is generated and committed, so a package added without running `npm run extensions:index` stays invisible. There is no watcher or pre-commit hook; enabling/disabling and reloading are supported from the panel.
- Manually installed extensions are fetched from arbitrary module URLs on every boot (code execution at the user's request) with no integrity check; the identity fingerprint detects duplicate/conflict, not maliciousness. A failed import keeps its record so the error stays visible, and recovery is manual.
- Host coverage is still partial: no chat pagination cursor, no bulk operations, and world-entry writes are last-write-wins without revision tokens. `worlds.entries` pages and searches (200-entry page limit, linear in-memory scan) but there is no cursor or indexed search. `worlds.rename` can move bound card links on request but an embedded `character_book` copy still blocks. `chat.append` writes system messages only; `chat.send` writes a user turn (it does not apply the host user-input regex, because `getRegexedString` is not exposed), and `chat.input.set` fills the composer without sending. Character messages remain writable only through `chat.edit`/`chat.delete`. Character cards can be created, edited field-by-field and deleted (chats kept), but there is no avatar upload or import.
- SillyTavern's in-memory world cache cannot be evicted for a deleted book (no delete function is exposed), so reads immediately after `worlds.remove` may return cached data until reload. Writes go through `saveWorldInfo` to keep the cache correct for create/import/rename.
- `worlds.rename` refuses when a character card points at the book or it is globally activated (`WORLD_IN_USE`) rather than renaming and breaking the reference; with `migrateCards: true` (and the separate `host.characters.write` grant) it rewrites bound `extensions.world` links before deleting the old book, while embedded `character_book` copies still block. Chat and persona bindings are migrated.
- World books can be exported (raw host data, detached) and imported into a new name; import never overwrites, and validates entry shape/size before writing.
- `worlds.remove` is irreversible: protection is the separate `host.worldinfo.manage` permission, the consent prompt and the `confirm` echo — there is no soft delete, backup or undo, and no dedicated UI confirmation dialog (recorded as an open product question).
- World-book creation and deletion call SillyTavern's `/api/worldinfo/{edit,delete}` endpoints because `getContext()` exposes no equivalent; a host release that moves those endpoints would break those two capabilities (reads are unaffected).
- `chat.append`'s type allowlist follows the host's **templates**, not its type enum: `generic` (default) and `assistant_note`. SillyTavern 1.19 has no template for `narrator`/`comment`, so those types are rejected before any host call. The real `chat.send` generation path is unit-tested with a stubbed host only: exercising it in the browser would call a real model API, and `getContext()` returns a fresh object per call so the harness cannot stub it. The real append path is verified on a scratch character's chat; the harness never writes into the user's open chat.
- `chat.edit`/`chat.delete` are verified for real by the browser harness on a scratch character's chat (edit → file contains the text → delete → file no longer does), so the destructive path does not depend on the persona-less append hazard above.
- The character card write goes through `/api/characters/merge-attributes`, which writes the V2 `data` block only: tools that read legacy V1 fields without `data` see stale text until the host normalises the card. `characters.update` also cannot create or delete a card, and the in-memory copy is refreshed through `getCharacters()` (a card that still shows old text fails with `CHARACTER_UPDATE_FAILED`).
- The world entry defaults mirror SillyTavern 1.19.0's `newWorldInfoEntryTemplate`; a host upgrade that changes the entry model must update `WORLD_ENTRY_DEFAULTS` in `Loom Host/index.js` or new entries will be missing fields.
- Identity fingerprints are non-cryptographic (`fnv1a64`), and for packaged extensions they now cover the manifest plus the entry source (generated by `npm run extensions:index`); scripts hash their source. A package that loads extra files at runtime is not fully represented, and authors are self-declared identifiers, not verified accounts. No online trust/registry or migration flow yet.
- Data types are registered by identity (`extensionId:typeId`) but schemas are advisory names, not structural contracts; composite components re-create their nested view on update, so focus/scroll inside a large composite resets on prop changes.
- Permissions are an access constraint, not a sandbox: all scripts share the page realm, so a hostile script can grant itself permissions or bypass Loom entirely via `SillyTavern.getContext()`. There is no consent prompt yet — a user must open the panel and toggle a grant — and the caller identity is self-declared.
- Core state is per-extension and persisted when a store is attached (`setStateStore`); the host stores snapshots under `extensionSettings.__loom.state[extensionId]`, so state survives a reload. Only `structuredClone`-able values are persisted; live values stay in memory and are skipped. Events remain page-scoped by design. State sharing still requires exposing a capability.
- No cross-extension version/compatibility negotiation yet.
- UI system: `setProps` updates in place, `setChildren` reconciles children by `key` (or index + component) so matched items keep their element, listeners and state, and only `setRoot` rebuilds a whole tree. Serialization round-trips (handlers stripped, keys kept). `modal` and `tabs` are controlled components: interaction reports intent, the declared props decide the visible state. Remaining gaps: no virtualisation, no handler-closure rebinding beyond the node's current `on`, and moved items lose element-level scroll positions.
- Manifests are JavaScript objects passed in code; there is no file discovery, no dependency version constraints, and loader state is in memory (every reload starts at `loaded`).
- Mobile support is currently "mobile-safe, not mobile-optimized": layouts are fluid, tap targets are ≥44px, safe-area insets are respected, grids collapse at ≤768px, and `viewport.get` exposes width/isMobile. Not yet covered: touch gestures (swipe/drag/long-press), on-screen keyboard viewport changes, virtualized long lists, and dedicated phone layouts for dense panels.
- The world-book manager is an ordinary extension with paged/searchable entry editing plus a searchable whole-book list. Whole-book toggles affect only SillyTavern's global selection; character/chat/persona bindings and entry `enabled` flags remain independent. Scenario groups use owned extension state, with replace/merge/remove operations. The panel remains fixed-position DOM owned by the extension, so a second extension must not reuse its IDs or launcher corner.
- Do not express breakpoints through CSS custom properties inside media queries (browsers ignore them); use literal values and keep them documented.
- Host events carry only `{ source, event }` and never host payloads. Chat message contents and user settings are not exposed.
- `characters.list` and `worlds.list` return complete lists with no pagination; large libraries render slowly in UI-driven consumers.
- In-page extension unload does not exist in SillyTavern, so cleanup runs on explicit unregister or page reload.
- SillyTavern has existing user modifications; avoid modifying or reverting them.
