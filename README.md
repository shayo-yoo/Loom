# Loom

Loom 是给 SillyTavern 用的扩展框架：它提供扩展注册、权限与同意提示、事件、状态持久化和声明式 UI，让第三方功能以"能力 + 界面"的方式接入，而不是各自直接操作酒馆内部。

## 现在能做什么

- 普通扩展独立注册、发现、自调用和组合能力；显式契约版本、调用链授权与停用取消无需 Core 业务白名单。可运行的 [A/B/C 样例](examples/capability-ecosystem/README.md) 覆盖缺失、停用和不兼容更新降级。
- 以声明的能力读写宿主数据：世界书（浏览/编辑/整本导入导出改名）、角色卡字段、聊天消息（追加/编辑/删除）、扩展自有设置与持久状态。
- 扩展按包安装：`extensions/<id>/` 放入目录 → `npm run extensions:index` → 刷新酒馆页面即被装载；也可在面板粘贴模块地址手动安装（跨刷新保留）。面板支持启用/停用、重新加载与移除。
- 小功能用**脚本**：面板里粘贴一个 ES 模块即可运行，不需要目录与清单；脚本有独立身份，刷新后自动恢复。
- 用 `LoomUI` 的 17 个组件搭界面：声明式视图树、键控重排保焦点、受控弹层与标签页。
- 权限先请求后使用：能力声明所需权限，用户在同意提示或面板中授权，授权持久化。
- 注册可检查、修改、导出和恢复的通用组合：声明结构 + 属性绑定 + 事件/本地 hooks + 每实例 CSS；热改保留未改动输入节点的草稿和焦点。
- 生命周期失败清理资源并恢复可克隆数据；依赖按候选集合有序启动，提供方失效可诊断；脚本停用编辑与失败恢复保持一致。

## 目录

```
Loom Core/      运行时：注册表、能力执行、权限、事件、状态、扩展装载
Loom Host/      SillyTavern 适配器：把酒馆数据暴露成能力
Loom UI/        面板与通用界面系统（组件、视图引擎、安装器）
extensions/     扩展包（hello-loom 最小示例、world-book-manager 世界书管理器）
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

写扩展请从 [docs/guides/writing-an-extension.md](docs/guides/writing-an-extension.md) 开始。

### 本机浏览器验收前提

独立 dataRoot 的用户需要先完成 SillyTavern 的首次使用引导。宿主仍会发现安装目录内的全局第三方插件；如有插件阻塞初始化，可在该验收用户中停用无关插件后复验。当前 0.44.0 在 ST 1.18.0 隔离用户中通过 302/302 项浏览器检查，完整 Node 450/450；原安装依赖修复、原用户上线、真实模型生成和真手机不在本轮验收范围。非空组合 CSS 需要支持原生 @scope 的浏览器；HTML/DOM 自定义仍使用 registerComponent，声明 JSON 不执行脚本。详见 [0.44 变更与证据](docs/engineering-governance/history/recent/CHG-20261210-054.md)。生成前请求管线、幂等提交和实体文件存储仍待独立宿主实证。此前 0.43 的 402/402、270/270 保留为历史结果，见 [历史登记](docs/engineering-governance/history/recent/CHG-20261209-053.md)。
