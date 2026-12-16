## 2026-12-16T13:02:42.5229617+00:00 — start

标题：内置世界书管理器跟进上游 0.4.1

目标/验收：将 GitHub shayo-yoo/loom-world-book-manager 当前 0.4.1 的完整原生条目编辑能力合入 Loom 内置 world-book-manager，同时保留本地整书全局启停和场景分组；保持 Loom Core 0.49.0、扩展稳定 ID 和已有分组状态兼容；完成单元、浏览器交互和变更记录，通过后推送 origin。

## 实施前计划

- 基线：已阅读 Loom 项目需求、API_INDEX、ARCHITECTURE、PROJECT_STATE、世界书指南和上游 AGENTS.md。上游 0.4.1 是独立扩展，包含 40 个原生条目字段、差量写入、完整编辑器/搜索排序；其 world-book-manager-portable ID 不适用于 Loom 内置扩展。当前 Loom 已发布的全局选择与场景分组须原样保留。
- 修改范围：仅 extensions/world-book-manager/、相关 browser 验收脚本、扩展索引与世界书/API/治理文档。复用 Loom Host 的书目、导出、选择接口和扩展自身更新能力，不修改 Core/Host。
- 兼容约束：保留扩展 ID world-book-manager、author loom、owned state 键 worldBookGroups 与其 schema；扩展版本更新至 0.4.1，框架版本保持 0.49.0；40 字段通过扩展自注册 worlds.entry.update 实现，写入只提交变化字段并保留未知数据、nullable 值及生命周期取消。
- 验证：运行项目 Node 测试；使用隔离 SillyTavern 和 Chromium 实测分组/全局开关、40 字段编辑与保存、搜索排序、窄屏交互、权限失败及草稿保护；检查扩展索引和 diff。
- 风险/限制：完整条目编辑依赖宿主公开 loadWorldInfo/saveWorldInfo 行为；框架 Host 的通用写入白名单仍为 8 字段。分组及全局选择和条目 enabled 是不同设置。并发编辑沿用宿主最后写入者行为。

<!-- memory-event {"id":"TASK-20261216T130242522961Z-8ec7c111","status":"in_progress","updated":"2026-12-16T13:02:42.5229617+00:00","kind":"start"} -->

## 2026-12-16T22:23:39.0964044+08:00 — close

- 合并上游 world-book-manager 0.4.1 的完整原生编辑器、搜索/筛选/排序与差量字段更新；保留整书全局启停、场景分组、稳定扩展 ID 和 worldBookGroups owned state。
- 最终验证：npm test 771/771；隔离 SillyTavern 1.19.1 + Chromium 465/465；扩展索引生成、语法检查及 git diff --check 均通过。验收细节记录在 CHG-20261216-068 和 VERIFY-20261216-068。
- 提交 be6b1b2 已于 2026-12-16T22:23:39.0964044+08:00 推送到 origin/main。Core 与 Host 源码未改。
- 尚未解决事项及兼容限制已记录在 CHG-20261216-068：超大世界书的内存成本、并发最后写入者覆盖，以及 UI 仅在 ST 1.19.1 + Chromium 实测。

<!-- memory-event {"id":"TASK-20261216T130242522961Z-8ec7c111","status":"done","updated":"2026-12-16T22:23:39.0964044+08:00","kind":"close"} -->
