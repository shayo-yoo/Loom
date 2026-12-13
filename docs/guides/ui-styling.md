# UI 样式与 HTML 组件

本文对应0.48.0。新增接口沿用 Loom UI 注册表、视图生命周期和跨扩展组件引用；最终验收结果见 [CHG-20261213-063](../engineering-governance/history/recent/CHG-20261213-063.md)。

## 节点外观

在节点顶层使用 className 和 style，避免把通用外观字段传给组件业务 props：

	nodes.text('提示', { className: 'hint', style: { color: 'var(--accent)', 'font-size': '12px' } })

手写节点使用相同字段。style 是 CSS 属性名到字符串值的对象，属性使用 kebab-case，也可以设置 --accent 等自定义变量；数值请明确单位。节点元数据可以随声明树保存。样式层只管理自己添加或覆盖的值，组件内部仍负责其自己的类和样式。仅样式变更不应触发业务组件重建。

## 应用作用域 CSS

scope.mount({css: '.hint { opacity: .75; }', ...}) 为应用实例提供样式。它复用组合组件已有的 CSSOM 和原生 @scope，每个实例有独立边界，嵌套组合/HTML组件形成新的边界。普通规则、嵌套规则、@media 和 @supports 沿用已有支持；@import、@font-face、@keyframes 等目前仍不支持。非空CSS要求浏览器支持CSSStyleSheet.replaceSync和CSSScopeRule。

CSS作用域控制选择器级联，不是脚本隔离；变量和属性继承仍可穿过边界。因此父应用可以通过组件公开的CSS变量调整外观。组件结构不同，不代表任意CSS可以无条件通用。独立共享主题/样式资源注册表不在本轮范围。

## 可复用 HTML 组件

scope.registerHtmlComponent 注册扩展命名空间内的组件，返回描述中的完整id；全局LoomUI.registerHtmlComponent(owner, definition)可指定完整id。引用方式与其他组件相同，可以跨扩展嵌入，消费者需声明提供者依赖并处理停用。

HTML是定义中的静态模板，不是每次render重新拼接的字符串。实例props用于更新已有DOM，数据通过文本或控件值绑定，不作为HTML解释。组件css随实例创建并清理。可选的单个子内容出口用于嵌入已有Loom节点。绑定及事件标记如下：

| 标记 | 要求与行为 |
|---|---|
| data-loom-text="title" | 绑定声明的string/number/boolean属性，使用textContent；目标为叶元素 |
| data-loom-value="query" | 绑定string属性，仅支持文本类input、textarea或select |
| data-loom-checked="enabled" | 绑定boolean属性，仅支持checkbox |
| data-loom-on-click="choose" | 转发已声明事件，payload为{} |
| data-loom-on-input="edit" / data-loom-on-change="edit" | 转发已声明事件，payload为{value}，checkbox为{checked} |
| data-loom-children | 可选单个空出口，普通children由视图引擎挂入；无出口不接受children |

事件处理器仍接收Loom的event envelope，不直接暴露原生事件对象。输入法组合期间抑制input，确认后通知一次；仅在声明值改变时同步控件，从而保留未提交草稿。组合期间程序更新延后，有input事件映射时以用户确认值上报优先；没有input映射时，结束组合后应用最新延后声明。绑定属性运行值必须与声明类型一致，未提供的可选属性请设置合适默认值。

静态模板不执行字符串表达式，不支持脚本、内联on事件或主动嵌入内容；它是受管理的作者模板格式，不是任意不可信HTML的安全沙箱。需要复杂原生事件或第三方组件时使用registerComponent。首版不提供HTML定义热更或模板资源export/import；声明组合的既有资源API仍适用。

例如注册带文本绑定和选择事件的卡片：

```js
const card = scope.registerHtmlComponent({
    id: 'card', name: '展示卡',
    props: { title: { type: 'string', default: '' } },
    events: ['choose'],
    html: '<article><h3 data-loom-text="title"></h3><button type="button" data-loom-on-click="choose">选择</button><div data-loom-children></div></article>',
    css: 'article { padding: 16px; border-radius: 12px; }',
});
// render中引用 {component:card.id,props:{title:'旅人'},on:{choose:handler},children:[...]}
```


完整可运行示例：[styled-template.js](../../examples/ui-authoring/styled-template.js)。它用HTML/CSS制作展示卡，内部嵌入Loom输入框和按钮，通过CSS变量切换强调色。安装方式：

	await LoomUI.installExtension('examples/ui-authoring/styled-template.js');

首版HTML标签限定为常规布局、文本、表单控件、table与details等；不接受img/a/svg/form/style/custom element及任意属性。需要图片可在子内容出口使用既有image组件。静态标签id及本地标签关联按实例处理，避免多实例重复；CSS应使用class或结构选择器，#原id不会随实例前缀自动改写。children出口必须完全空，空白文本也不能放入。

模板适合普通展示结构和受控交互。复杂编辑器、Canvas或第三方渲染器仍可通过既有registerComponent的mount/update/cleanup接入，并由组件独占自己的DOM区域。本轮不增加框架编译器或Sass运行时。
