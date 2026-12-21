
## 2026-12-21T11:47:14.314125+00:00 — start

标题：世界书状态分组、排序与正文批量编辑

目标/验收：增加书和条目启停折叠、可自定义排序、正文搜索替换正则，并修复条目启停保存与返回书目勾选问题

<!-- memory-event {"id": "TASK-20261221T114714312505Z-1fb79324", "status": "in_progress", "updated": "2026-12-21T11:47:14.314125+00:00", "kind": "start"} -->

## 2026-12-21T12:10:15.519270+00:00 — checkpoint

实现0.7.0启停折叠分组、可调多条件排序、正文正则替换；修复启停基线、返回列表checkbox及worlds.export data读取。npm test 778/778；浏览器脚本语法通过。真实SillyTavern集成未跑。

证据：npm test; node --check extensions/world-book-manager/index.js; node --check tests/browser/world-book-manager.mjs

<!-- memory-event {"id": "TASK-20261221T114714312505Z-1fb79324", "status": "in_progress", "updated": "2026-12-21T12:10:15.519270+00:00", "kind": "checkpoint"} -->

## 2026-12-21T12:11:36.918015+00:00 — close

完成0.7.0新功能与两个状态Bug修复；Node778/778、模块79/79、静态检查及索引生成通过；真实ST集成浏览器未运行，未提交推送。

证据：npm test; node --check; npm run extensions:index; git diff --check

<!-- memory-event {"id": "TASK-20261221T114714312505Z-1fb79324", "status": "done", "updated": "2026-12-21T12:11:36.918015+00:00", "kind": "close"} -->
