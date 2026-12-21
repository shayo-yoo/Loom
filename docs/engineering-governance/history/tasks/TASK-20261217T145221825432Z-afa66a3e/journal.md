
## 2026-12-17T14:52:21.827204+00:00 — start

标题：本地扩展安装管理并入本体与紧凑说明浮窗

目标/验收：将 local-importer 转为 Loom UI 自有安装模块；已有包不迁移不丢失；说明按需弹窗、空白关闭、紧凑桌面和可触摸窄屏；Node 与浏览器验证

<!-- memory-event {"id": "TASK-20261217T145221825432Z-afa66a3e", "status": "in_progress", "updated": "2026-12-17T14:52:21.827204+00:00", "kind": "start"} -->

## 2026-12-17T15:10:30.197963+00:00 — checkpoint

实现：安装管理迁入 Loom UI/local-importer，由 loom-ui 启动，扩展索引移除旧 ID；存储 schema/分库与锁保持。ADR-20261217-011 已记录。说明改为 native dialog，支持空白/Escape/焦点恢复；桌面管理样式收紧。Node773/773通过；隔离 ST5822 浏览器首轮受全局插件欢迎弹窗阻塞，停用隔离账户无关插件后60/61，尺寸动画问题修复后复验中。

证据：reviews/evidence/VERIFY-20261217-070-node.txt; reviews/evidence/VERIFY-20261217-070-browser-final.txt

<!-- memory-event {"id": "TASK-20261217T145221825432Z-afa66a3e", "status": "in_progress", "updated": "2026-12-17T15:10:30.197963+00:00", "kind": "checkpoint"} -->

## 2026-12-17T15:12:40.050949+00:00 — close

Loom0.50.0安装管理并入UI本体，旧包库无迁移；说明浮窗/遮罩与Escape/焦点恢复，桌面紧凑窄屏44px。CHG-20261217-070/ADR-20261217-011；Node773/773、隔离Chrome61/61。5822专用服务已停止，真安卓未测，未提交推送。

证据：docs/engineering-governance/reviews/evidence/VERIFY-20261217-070-browser-verified.txt

<!-- memory-event {"id": "TASK-20261217T145221825432Z-afa66a3e", "status": "done", "updated": "2026-12-17T15:12:40.050949+00:00", "kind": "close"} -->
