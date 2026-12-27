# Loom 工程记录与验证

## 索引裁剪

沿用项目现有的 [API_INDEX.md](API_INDEX.md) 汇总方式。组件、数据、配置和事件与调用方共享契约，按下面的入口一起维护。独立分册有实际维护需求时再拆分。

| 合并的目录 | 当前维护位置与原因 |
|---|---|
| COMPONENT_INDEX.md | API Index 的 Loom UI API 和 [UI 指南](../guides/ui-authoring.md) 共同描述注册、参数及生命周期。 |
| DATA_INDEX.md | Public Runtime API、[自有状态](../guides/versioned-state.md)和[本地包](../guides/local-extension-import.md)分别记录命名空间、存储、恢复和清理。 |
| CONFIG_INDEX.md | [README](../../README.md) 与 API Index 的 Host installation、Extension Packages 共同说明安装、清单和验收环境变量。 |
| EVENT_INDEX.md | API Index 的运行时订阅和 Built-in Host Events 共同列出生产者、负载边界与释放语义。 |

按任务从 [TOPICS.md](TOPICS.md) 检索，模块方向见 [ARCHITECTURE.md](ARCHITECTURE.md)。[CHANGELOG.md](CHANGELOG.md) 导航到实际工程变更，设计取舍在 decisions 中记录。现有任务预算由 MEMORY_POLICY.json 管理，保留历史原文。

## 验证入口

运行时使用 ES 模块，根清单由 ST 加载。Node 20 及以上可用 `npm test`。仓库没有统一的编译或 lint 命令。类型接口使用 `tsc -p types/tsconfig.json`。扩展清单索引由 `npm run extensions:index` 生成。

按影响范围选用隔离宿主 `npm run verify:browser` 和 [状态专项](../guides/versioned-state.md)。浏览器环境、真实与模拟后端、失败和未验证范围写入对应的变更或验收记录。结构检查与运行结果分别记录。
