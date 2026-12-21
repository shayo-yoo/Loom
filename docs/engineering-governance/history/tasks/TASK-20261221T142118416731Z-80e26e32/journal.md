
## 2026-12-21T14:21:18.418413+00:00 — start

标题：统一本体扩展安装与离线包管理

目标/验收：将原生 URL/脚本扩展安装与离线包安装的重叠管理能力统一到 Loom 本体扩展管理器，保留离线包的预览、校验、持久化及回滚特性；同步接口和使用文档，完成相关验证。

<!-- memory-event {"id": "TASK-20261221T142118416731Z-80e26e32", "status": "in_progress", "updated": "2026-12-21T14:21:18.418413+00:00", "kind": "start"} -->

## 2026-12-21T14:26:45.383634+00:00 — checkpoint

已确认当前结构：Loom UI/index.js 的原生安装器用 installedExtensions/disabledExtensions 管理内置与 URL；local-importer 由 UI 启动但拥有独立 IndexedDB 包列表、启停/重载/移除和 GitHub UI。目标实现单一原生扩展清单与生命周期操作面，安装来源仍各自拥有存储/校验适配；本地 ZIP 预览、SHA、账号隔离、更新回退、旧包恢复保留。工作区已有 dist、验收证据/压缩包等未跟踪项，保留不碰。下一步审查测试/接口引用后实施。

证据：读取总/Core/UI需求、共同接口、ADR-003/011、CHG-070、local-importer 源码及安装器引用；当前核心分离点为 index.js:680-821 与 local-importer/panel.js:220-285。

<!-- memory-event {"id": "TASK-20261221T142118416731Z-80e26e32", "status": "in_progress", "updated": "2026-12-21T14:26:45.383634+00:00", "kind": "checkpoint"} -->

## 2026-12-22 — unified management implementation and validation

Loom UI now combines bundled, URL, offline package, and saved script rows in the native “安装与扩展” manager. Shared enable/disable, reload, and remove actions route through an internal source provider registry; script editing and offline package GitHub checks/update previews remain row-level source operations. The package manager checks the merged native install inventory for ID conflicts. No package store migration was made.

Docs, ADR-012, and CHG-20261222-076 record the current ownership and compatibility rules. Version is 0.51.0. Targeted tests passed 83/83 and full Node tests 757/757; syntax and diff checks passed. The browser probe was extended to assert shared-list placement and common controls, but this turn could not run it: automatic review blocked the isolated SillyTavern service launch command with “blocked by policy”. Actual ST/Chrome interaction remains unverified.

<!-- memory-event {"id": "TASK-20261221T142118416731Z-80e26e32", "status": "in_progress", "updated": "2026-12-21T14:26:45.383634+00:00", "kind": "checkpoint"} -->

## 2026-12-21T16:31:27.247085+00:00 — close

Loom 0.51.0 now presents bundled, URL, offline-package and saved-script extensions in one native manager, with shared lifecycle actions and source-specific import, edit and GitHub tools retained.

证据：Targeted 83/83 and full npm test 757/757 passed; JavaScript syntax and git diff checks passed. ST/Chrome browser interaction was not run because the isolated ST launch command was blocked by automatic review.

<!-- memory-event {"id": "TASK-20261221T142118416731Z-80e26e32", "status": "done", "updated": "2026-12-21T16:31:27.247085+00:00", "kind": "close"} -->
