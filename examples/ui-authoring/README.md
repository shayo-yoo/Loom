# Loom UI 作者入口示例

以下普通 ES 模块可分别安装，也可同时出现在 Loom 面板中。每个模块导出 manifest 和带身份字段的 default hooks；不需要构建链，也不加入 bundled 索引。要求运行时已提供 globalThis.LoomUI.forExtension、nodes 和 paginate。

| 模块 | 扩展 ID / 视图 ID | 展示内容 |
| --- | --- | --- |
| [settings-form.js](<settings-form.js>) | ui-example-settings / ui-example-settings.settings | 名称必填、开关、下拉选择、显式保存与恢复 |
| [search-list.js](<search-list.js>) | ui-example-search / ui-example-search.search | 固定 24 项本地数据、实时搜索、每页 6 项、空结果 |
| [async-panel.js](<async-panel.js>) | ui-example-async / ui-example-async.async | 只读宿主快照、预期失败、可取消的本地等待 |

在已有 Loom 的酒馆页面，通过 Loom 的 URL 安装入口分别输入下面地址；也可在该页面控制台执行：

```js
await LoomUI.installExtension('examples/ui-authoring/settings-form.js');
await LoomUI.installExtension('examples/ui-authoring/search-list.js');
await LoomUI.installExtension('examples/ui-authoring/async-panel.js');
```

安装前确认上述 ID 没有已有同名扩展。打开 Loom 面板，依次找到“Loom UI 示例：设置”“Loom UI 示例：列表”“Loom UI 示例：异步”。示例未把 app 放到 globalThis；需要观察时可使用公开 LoomUI.getView('ui-example-search.search').element，表单控件由 field 提供真实标签。

## 样式与HTML示例（0.48.0新增）

[styled-template.js](styled-template.js) 展示固定HTML结构、组件作用域CSS、CSS变量切色以及嵌入的Loom输入/按钮。使用 `await LoomUI.installExtension('examples/ui-authoring/styled-template.js')` 安装，扩展ID为ui-example-styled。详细约定见[样式指南](../../docs/guides/ui-styling.md)。新增示例验收结果见[CHG063](../../docs/engineering-governance/history/recent/CHG-20261213-063.md)；下面0.47.0结果保留为历史证据。

## 状态与动作

forExtension(id) 在同步 activate 中调用；mount 返回 app 和 ready Promise，负责等待 panel 槽并在扩展停用后清理。每次重新激活创建新 scope。示例使用相互独立的 app state，不要求作者自己创建容器、轮询或清理 DOM。

render(state, app) 只构造节点，事件回调和异步动作调用 setState 更新。setState 浅合并，updater 也返回 patch；state 只放有限 JSON。稳定 key 保留字段和列表节点身份。input 默认按 change 提交，实时名称和搜索明确使用 { event: 'input' }。搜索绑定在写入 query 时同时把 page 设回 1，render 内不修正状态。

actions 的 pending/error/result 由框架维护；actionButton 展示忙碌状态，feedback 展示错误。直接重复 run 会复用同一在途 Promise；run 总是解析为 { success: true, data } 或 { success: false, error }，调用方应检查 success。取消按钮调用 cancel，并单独显示取消消息；当前 cancel 的失败 envelope 不要求写入 action.error。动作使用 ctx.signal 清理本地计时器，ctx.setState 拒绝已取消动作的迟到更新。

## 手动观察

1. 设置：名称留空点击“保存设置”，应显示必填错误；填入名称、修改开关和显示模式后保存。再次编辑后点击“恢复已保存设置”，应恢复保存值。只有保存动作写本扩展的 Core state，激活和恢复动作显式 getState；草稿不会自动保存。跨页面保留取决于已连接的 Core state store，删除扩展会删除该扩展状态。示例不调用 Host settings，也不申请 Host 权限。
2. 列表：初始 24 项、4 页，上一页禁用；下一页显示后续 6 项。输入“界面”应实时得到 8 项，输入“不存在”显示空结果且翻页按钮均禁用；清空搜索回第一页。反复安装或刷新数据顺序相同。
3. 异步：“读取宿主快照”通过 ctx.call('loom-host', 'context.snapshot', null, { contractVersion: 1 }) 读取 chatId、hasChat、characterName 及三个计数；先检查 Core envelope.success，再更新 UI。此能力 effects 为 read、输入为 null、无需权限。宿主不可用时显示返回错误，不伪造成功数据。点击“演示失败”，约 400ms 后显示 EXAMPLE_FAILURE 对应消息；点击“开始本地等待”后立即取消，应显示取消且 3 秒后不出现完成。重新开始并等待可正常完成。

异步示例不发起真实模型请求、不写聊天或角色等业务数据；失败与等待都是本地计时器。取消不会撤销任意外部副作用。

## 本轮验证范围

0.47.0最终验收：完整Node662/662、隔离ST1.19.1 Chrome408/408（其中23项UI authoring）通过，类型声明以TypeScript6.0.3 strict检查通过。三个示例真实URL安装、校验、label焦点、键盘输入、保存后扩展重载恢复、搜索分页/空结果/焦点、只读能力调用、异步失败/取消后3100ms无迟到、390px点击区域与净清理通过。组合输入为浏览器合成CompositionEvent/InputEvent，不代表真OS中文输入法或安卓已验收；非Chromium未测试。完整证据见[变更记录](../../docs/engineering-governance/history/recent/CHG-20261213-062.md)。以下语法检查亦可单独运行。

```powershell
node --check examples/ui-authoring/settings-form.js
node --check examples/ui-authoring/search-list.js
node --check examples/ui-authoring/async-panel.js
```

清理可在 Loom 的扩展管理中移除三个示例；移除设置示例会同时删除其 Core state。身份与 hooks 合并遵循当前加载器：default 导出携带 ...manifest，因为只有 default hooks 和单独 named manifest 时，URL 导入不会自动把二者合并。
