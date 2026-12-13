# 用 Loom UI 编写有状态的扩展界面

本文对应 0.48.0。现有 createView、registerComponent、registerCompositeComponent 和 mountToSlot 继续可用；新作者入口复用同一个组件注册表和增量视图引擎。

## 最小例子

在扩展的同步 activate 中创建 UI scope，不需要自己轮询面板或重复传入扩展 ID：


```js
export default {
    id: 'example-greeting', name: '问候示例', version: '1.0.0',
    dependencies: ['loom-ui'], permissions: [],
    activate({ id }) {
        const { nodes } = globalThis.LoomUI;
        globalThis.LoomUI.forExtension(id).mount({
            name: 'greeting',
            state: { name: '', count: 0 },
            render(state, app) {
                return nodes.card('我的扩展', [
                    nodes.field('名称', nodes.input(app.bind('name'), { event: 'input' })),
                    nodes.text('你好，' + (state.name || 'Loom')),
                    nodes.button('计数 ' + state.count, () =>
                        app.setState(current => ({ count: current.count + 1 }))),
                ]);
            },
        });
    },
};
```

## 状态与更新

- mount 返回同步 app 句柄；app.ready 是挂载成功/失败的 Promise。默认等待 panel 槽，也可指定 slot 或 target 元素/选择器，两者不能同时设置。等待超时默认15秒，可设 timeoutMs；不存在的容器会等待，出错或停止后不会迟到挂载。
- name 是扩展内实例名称，完整视图 ID 为 extensionId.name；省略会生成唯一名称。同一个scope可挂多个面板实例，状态互相独立。
- state 为实例自己的有限 JSON 对象，读到的快照深冻结。不要直接改 app.state；app.setState({ field: value }) 浅合并，函数形式 app.setState(state => ({ count: state.count + 1 })) 也返回浅合并patch。
- 每次更新调用同步 render(state, app)，原视图按 key 增量协调，保留匹配的控件、焦点与未改动草稿。render 或组件校验失败时不提交候选状态，旧界面保留；app.error / onError 可观察错误。render 不能更新状态或启动动作。
- app.bind('name') 绑定已存在的顶层键。nodes.input/textarea/select要求字符串，toggle要求布尔值；数字输入请显式转换和校验。默认change在原生提交时更新；指定 event:'input' 实时更新。输入法组合期间保留草稿，确认后通知；不同时绑定两事件造成双写。
- UI state 不会自动写入Core或服务器。持久设置在明确保存操作中使用自己的Core client；重新激活时显式恢复。

## 常用节点

nodes.text、button、row、column、card是现有节点的简写，nodes.input、textarea、toggle、select接受binding。选项中的key放在节点上，不会传成组件属性；其余props仍由组件校验。

nodes.field(label, control, {hint,error}) 包含一个控件，使用真实label关联和可读说明/错误反馈；普通文本安全显示。nodes.feedback({pending,error,empty,message}) 依次优先显示忙碌、错误、空结果或消息。

paginate(items,{page,pageSize}) 只做本地数组切片，返回items/total/page/pages/pageSize/hasPrevious/hasNext，不调用Host或修改原数据。page为安全整数并限制到有效页；pageSize必须正安全整数；空结果为第1/1页。服务端分页仍按提供者自己的公共能力处理。

## 异步动作

在mount.actions中声明函数，render使用app.actions.load.pending/error/result，以及nodes.actionButton(app.actions.load,{label,busyLabel})。只有显式run或用户点击才执行，挂载/发现不会自动调用业务。

- run(...args) 返回结果包 {success:true,data} 或 {success:false,error:{code,message}}。同一动作在途重复run返回同一个Promise；不同动作相互独立。
- 动作context提供signal、state、setState和call。ctx.call经绑定本扩展代次的Core client调用能力，沿用权限和失败包，必须检查result.success后再使用data。
- cancel()结束当前动作，返回是否取消了在途任务的布尔值；原run() Promise立即解析为取消失败包。ctx.signal通知可取消的网络/计时器，停止后ctx.setState/call与迟到结果被拒绝。扩展停用/卸载、app.destroy或scope.dispose同样取消。
- 任意同步JavaScript或已经提交的外部写操作无法撤回。动作应在await之后通过ctx操作界面，避免捕获app直接写入来绕过取消约束；重要Host操作仍靠Core调用上下文检查。
- 错误保留在action.error供界面显示，再次run清除；取消不作为业务错误显示，可由取消按钮设置明确提示。

节点可设置顶层className/style，mount支持实例作用域css；静态HTML可注册成可复用组件并嵌入已有Loom节点，详见[样式与HTML指南](ui-styling.md)。

## 自定义与复用

scope.registerComponent({id:'widget',...}) / registerCompositeComponent自动注册为extensionId.widget，返回完整组件描述；引用时用scope.componentId('widget')或返回的id。声明式structure引用仍写完整ID，不隐式改写树。普通设置面板可以直接用nodes而不用先注册组件。

scope及它拥有的app在停用/卸载时失效；旧scope不会因同ID扩展重启而复活。每次activate创建新scope。scope.dispose释放本scope应用和所注册组件；旧全局注册API的保留/清理语义保持。app.destroy只销毁该应用，不清同scope其它实例。

跨扩展复用的组件遵循现有提供者生命周期：释放注册不会销毁其他扩展的视图，已挂载节点可保留，但再次使用已撤销定义更新或新建节点可能失败。消费者应声明依赖并处理提供者停用，不把scope清理当成跨扩展强制卸载。

## 示例与开发反馈

[三个独立示例](../../examples/ui-authoring/README.md)覆盖设置保存恢复、实时搜索分页和只读能力调用/失败/取消。它们是普通扩展，不自动加入内置索引；按说明通过URL安装或独立打包导入。

类型声明见 [loom-ui.d.ts](../../types/loom-ui.d.ts)，提供新入口、内置节点和常用旧API的编辑器提示；不要求SDK或编译工具，JavaScript可通过三斜杠reference使用。节点helpers提供控件/事件参数提示；手写联合节点的部分内联事件需要显式UIEvent类型，自定义节点在边界断言为CustomViewNode类型。声明不替代运行时组件校验，有限JSON和数值有限性仍由运行时检查。完整运行边界和证据见[本轮记录](../engineering-governance/history/recent/CHG-20261213-062.md)。
