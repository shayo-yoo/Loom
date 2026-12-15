
## 2026-12-14T10:16:29.959841+00:00 — start

标题：本地安装状态与 GitHub 更新

目标/验收：接续 f796adb5，区分安装与运行、支持公开仓库确认安装及提交查更、验证旧记录和回退

<!-- memory-event {"id": "TASK-20261214T101629958202Z-bb33ae48", "status": "in_progress", "updated": "2026-12-14T10:16:29.959841+00:00", "kind": "start"} -->

## 2026-12-14T10:18:27.786358+00:00 — checkpoint

SYNC 导入器和索引，ADAPT 旧包，NO-CHANGE Core/UI。保持 v1 增加可选仓库来源。

证据：node scripts/extensions-index.mjs 生成四项。待端到端回归。

<!-- memory-event {"id": "TASK-20261214T101629958202Z-bb33ae48", "status": "in_progress", "updated": "2026-12-14T10:18:27.786358+00:00", "kind": "checkpoint"} -->

## 2026-12-14T10:20:28.075916+00:00 — close

CHG-20261214-064 已实现安装状态和 GitHub 管理。浏览器未配置 LOOM_ST_ROOT。

证据：684 Node 通过，真实 GitHub 下载验证通过

<!-- memory-event {"id": "TASK-20261214T101629958202Z-bb33ae48", "status": "done", "updated": "2026-12-14T10:20:28.075916+00:00", "kind": "close"} -->
