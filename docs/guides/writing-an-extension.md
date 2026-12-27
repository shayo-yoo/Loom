# 写一个 Loom 扩展

这份指南面向第一次给 Loom 写扩展的人。读完后你应当能：新建一个扩展包、让它被 Loom 自动装载、声明权限、注册和组合公开能力、调用宿主能力、用 LoomUI 画界面，并知道怎么验证。本文对应 0.46.1；可直接运行的独立能力样例见 [A/B/C 验收](../../examples/capability-ecosystem/README.md)。本地 ZIP/目录包的安装与模块兼容规则见 [本地导入指南](local-extension-import.md)。

Loom 运行在 SillyTavern 里，是一个"给扩展用的框架"：它负责扩展的注册、权限、事件、状态和界面基础设施；具体功能由扩展实现。

## 1. 最小扩展包

```
extensions/hello-loom/
├── manifest.json
└── index.js
```

`manifest.json` 描述身份与依赖：

```json
{
    "id": "hello-loom",
    "name": "Hello Loom",
    "version": "0.1.0",
    "author": "your-name",
    "description": "示例扩展",
    "entry": "index.js",
    "dependencies": [],
    "permissions": []
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 必须与目录名一致；`/^[a-z0-9][a-z0-9._-]*$/i` |
| `name` | 是 | 显示名 |
| `version` | 是 | 字符串，Loom 不做语义化校验 |
| `author` | 否 | 作者标识；与 `id` 组成身份 `author:id`。缺省视为 `anonymous` |
| `entry` | 是 | 包内入口 `.js`，必须存在 |
| `description` | 否 | 面板与索引里显示 |
| `dependencies` | 否 | 硬依赖扩展 id；激活时必须健康 `active` 或 `unmanaged`（含传递依赖） |
| `permissions` | 否 | 激活时向用户申请的权限（会弹同意提示） |

`npm run extensions:index` 会对仓库 bundled 包的「清单字段 + 入口源码」计算内容哈希并写进索引，修改入口后需重新生成。0.51.0 起，仓库 bundled、模块 URL、本地 ZIP/文件夹包和已保存脚本共享 Loom 本体的“安装与扩展”列表及启停/重载/移除操作；脚本编辑保留在脚本编辑器，本地来源仍由适配器保存包字节和处理安全预览。目录名不要求等于本地包 ID，入口也支持 `.mjs`；SHA-256 覆盖全部规范路径与文件字节。0.46.1 还支持根目录多文件选择，以及 `new URL(path, import.meta.url)` 中的变量、模板和拼接资源路径；路径按所在模块解析，预览不执行表达式。完整差异见 [本地导入指南](local-extension-import.md)。

`index.js` 默认导出一个对象或返回该对象的函数：

```js
export default {
    activate({ id }) { /* 注册能力、挂界面、订阅事件 */ },
    deactivate({ id }) { /* 可选：释放自己的资源 */ },
};
```

- `activate` 在依赖满足、声明权限已提出申请后调用；不会等待用户同意，受保护调用仍需实际授权。钩子必须同步，不能声明为 async 或返回 Promise/thenable；异步模块工厂仍可使用。抛错会让扩展进入 `failed`，释放该代次资源并恢复激活前可克隆数据；已提交的宿主写入不回滚。
- `deactivate` 也是同步钩子，用于停止定时器及外部监听。Core 的直接停用保留注册资源与数据但关闭能力入口；完整卸载会统一清理，详见第 4 节。
- 身份（id/name/version）来自 `manifest.json`，钩子来自代码；加载器会把两者合并。

## 2. 注册一个能力

能力是扩展对外暴露的、带输入/输出契约的函数。提供者与调用者都可以是普通扩展；新业务不需要登记 Core 白名单。入口通过代次绑定 client 调用，能力内部通过 context.call 组合。

```js
export default {
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'hello.greet',
            name: 'Say hello',
            description: '返回一句问候',
            contractVersion: 1,
            effects: ['pure'],
            input: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string', minLength: 1 } },
                additionalProperties: false,
            },
            output: {
                type: 'object',
                required: ['message'],
                properties: { message: { type: 'string' } },
                additionalProperties: false,
            },
            execute: input => ({ message: `Hello, ${input.name}!` }),
        });
    },
};
```

支持的 schema 子集：`type`（含类型数组）、`enum`、`const`、`required`、`properties`、`items`、`additionalProperties`、`minimum`/`maximum`、`minLength`/`maxLength`、`minItems`/`maxItems`。不支持的写法会在注册时直接报错。输入在调用前校验，输出在返回后校验——不要把未校验的数据传出去。

在 activate 内创建入口 client，供按钮、计时器等复用；停用或重载后旧 client 永久失效，新一轮 activate 重新创建：

```js
const client = globalThis.Loom.createCapabilityClient(id);
const found = client.inspect('loom-host', 'worlds.list', { contractVersion: 1 });
if (!found.success) { /* 根据 found.error.code 显示不可用原因 */ }
const result = await client.call('loom-host', 'worlds.list', null, { contractVersion: 1 });
if (!result.success) { /* 根据 result.error.code 处理拒绝或降级 */ }
else { /* 使用 result.data */ }
```

inspect 是同步的瞬时检查，不保证随后的调用一定成功。listCapabilities 可列出描述；显式指定提供者与契约版本，不自动选择替代服务。包 version 与能力 contractVersion 相互独立，后者是默认 1 的正安全整数，调用时精确匹配；不兼容返回 CONTRACT_INCOMPATIBLE。

组合提供者在 handler 中使用 context.call，保留内部生成的 origin、直接 caller、requestId 与调用链。例如 C 将 B 的输出加工后再公开：

```js
async execute(input, context) {
    const result = await context.call('capability-example-b', 'double', input, { contractVersion: 1 });
    if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
    return { value: result.data.value + 1 };
}
```

自调用同样使用 context.call(id, otherCapability, input, options)。重复的（提供者、能力）构成调用环会拒绝，最大 32 帧。handler 内另建 client 或使用旧全局 executeCapability 会开启新根调用，无法保留父链；外部传入的 caller/origin/chain 不构成上游凭据。旧全局入口保留兼容，caller 是协作声明，不是身份认证。

不要直接 return 子调用失败 envelope：它会成为外层成功的 data。应像上例抛出带 code 的错误，或定义明确的业务降级输出；普通异常返回 EXECUTION_FAILED。

输入和输出即使未声明 schema，也必须是有限 JSON 数据（null、字符串、布尔、有限数、普通对象、稠密数组），并在边界复制。undefined 输入转 null，undefined 输出拒绝；函数、DOM/宿主实例、bigint、symbol、访问器、循环引用、稀疏数组及超深数据均拒绝。不得通过公共能力共享私有状态的可变引用。

能力可补充以下声明：

```js
globalThis.Loom.registerCapability(id, {
    id: 'my.tool', name: 'My tool',
    contractVersion: 1,
    effects: ['read'],
    hostCompatibility: '说明实际核验过的宿主版本与访问路径',
    permissions: [],
    servicePermissions: [],
    errors: [{ code: 'NOT_FOUND', description: '目标不存在' }],
    compatibility: { since: '0.44.0', deprecated: false },
    execute: () => null,
});
```

- effects 可为 pure/read/write/generate/unknown；默认 unknown，pure 不与其他类别混用。宿主兼容声明默认空字符串，缺少证据时不编造支持范围。
- errors、compatibility（since/deprecated/notes）、effects、hostCompatibility 是作者元数据，不授予权限，也不执行宿主版本探测；只有 contractVersion 做精确兼容检查。
- 普通业务扩展通过公开能力访问宿主。独立适配扩展可集中封装经过核验的宿主 API，记录版本、检测、失败与副作用；无需增加 Core 业务分支，也不会因注册自动获得文件系统或宿主未提供的权限。

自定义数据类型也可以登记稳定的身份（Loom 不解释内容，只做契约命名）：

```js
globalThis.Loom.registerType(id, {
    id: 'note',
    name: 'Note',
    schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
});
// getType(id, 'note') / listTypes(id) 按 `扩展id:类型id` 识别
```

## 3. 权限

能力有两种权限声明，扩展清单负责申请：

1. permissions 是本次操作权限，Core 对已知调用链上的每个请求者检查。例如 A→C→B→Host 写世界书，A/C/B 均需该次写操作的授权，不能借用 B 的授权。
2. servicePermissions 是使用当前服务的权限，只检查直接 caller；不要求原始 A 继承提供者无关的内部服务权限。
3. manifest.permissions 只在激活时提出申请，不授予权限。pending/拒绝不阻止激活，调用仍会返回 PERMISSION_DENIED；details.missing/denied/serviceMissing 说明缺口。

```js
globalThis.Loom.checkPermission(id, 'host.worldinfo.write');   // 是否已授权
globalThis.Loom.requestPermission(id, 'host.worldinfo.write', { reason: '需要写入世界书' });
```

`requestPermission` 会显示按扩展合并的紧凑提醒；用户点击“管理权限”后，在 Loom 面板中按扩展展开，查看清单声明、申请原因、相关能力并逐项授权或撤销。能力的 permissions/servicePermissions 是调用方的要求，不表示提供者自己需要它；未声明、未申请的能力权限放在高级入口，须显式手工授予。授权按扩展 ID 保存在宿主设置里，正常停启、重载、更新和刷新后保留；更新新增且从未授予的权限保持关闭，真正移除扩展会删除授权。持久恢复取决于宿主成功保存；拒绝只结束当前申请，再次申请不会自动批准。详见 [权限管理](permission-management.md)。权限是**访问约束，不是沙箱**——同一页面里的脚本理论上可以绕过，Loom 不承诺对抗恶意脚本。

## 4. 状态与事件

```js
globalThis.Loom.setState(id, 'counter', 3);      // 更新内存，已接入的宿主会尝试保存
globalThis.Loom.getState(id, 'counter');         // 当前值

globalThis.Loom.subscribe(id, 'host:message:sent', payload => { /* ... */ });
```

普通键的全局 state API 保持本地值语义。对外共享请注册能力。异步工作优先使用 client.getState/setState/deleteState（仅当前 owner）或 handler 的 context 同名方法（仅执行提供者），它们复制 JSON 数据并检查代次和请求是否仍有效。

需要拒绝过期预览时，调用 `client.openVersionedState(key)`。该键会隔离旧引用并限制为有限 JSON，旧入口写入也会推进修订。需要核验保存时，显式选择 `{ storage: 'browser' }` 并检查版本 2。回执只覆盖本地记录，ST 设置的排队保存无法证明单次写入成功。参阅[接口、错误处理和回退步骤](versioned-state.md)。

直接 deactivateExtension(id) 先取消调用并使旧 client 失效，随后运行同步停用钩子；保留 state、grants、能力描述、订阅和组件，但 inactive 不接受能力调用。再次激活可对每个保留能力替换一次；同轮重复注册仍拒绝，监听/类型/组件没有替换窗口，作者须自行保持幂等。

需要完整重建时，unloadExtension(id, { preserveData: true }) 后重新 import；面板停用/重载采用这一清理并保留数据的方式。默认 unloadExtension/unregisterExtension 则清空状态、授权与运行资源。跨刷新恢复取决于 store 成功落盘；函数和 DOM 等不可克隆值不保留。

context.signal 会在请求关闭时 abort（包括成功结束），client.signal 随 owner 代次结束。停用、失败、卸载、依赖失效、撤销所需授权、调用 signal 或 timeoutMs 均会结束相关请求；旧 handler 的 context.call/state 与迟到成功被拒。宿主适配器在 await 后、下一次写入前调用 context.assertActive()。已经提交的宿主/网络操作不能回滚，Promise 超时也不能打断同步死循环或任意全局调用。

宿主事件是白名单转发（host:chat:changed、host:message:sent、host:worldinfo:updated 等），只带 { source, event }。core:capability:completed 在已进入 handler 的请求结束后异步发出，仅有 requestId/origin/caller/target/capabilityId/contractVersion/durationMs/success/errorCode，不含输入输出、聊天或密钥。预执行拒绝没有完成事件，应检查返回 envelope；诊断默认不持久化。

## 5. 界面

LoomUI 是声明式视图树，渲染到任意容器：

```js
const view = globalThis.LoomUI.createView(id, {
    target: '#my-container',       // CSS 选择器或元素；省略则挂到 document.body
    root: {
        component: 'card',
        props: { title: '我的扩展' },
        children: [
            { component: 'text', props: { text: '你好' } },
            { component: 'button', props: { label: '点我' }, on: { click: () => alert('hi') } },
        ],
    },
});
```

- 节点形状：`{ component, props?, children?, on?, key? }`；字符串会被当作 `text`。
- 可用组件：`text`、`button`（`label`）、`input`、`textarea`、`toggle`、`select`、`card`、`row`、`column`、`grid`、`divider`、`list`、`badge`、`image`、`tabs`、`modal`、`menu`。
- `select` 的 `options` 既可以是字符串，也可以是 `{ value, label }`（例如显示"条目 12"而值是 `"12"`）。
- 局部更新：`view.setProps([0, 1], { text: '新文本' })`、`view.setChildren([...], [...])`；`path` 是从根开始的下标数组。
- `key` 用于列表重排：带 `key` 的子节点在重排时保留元素与焦点。
- `tabs` 与 `modal` 是受控组件：交互只上报意图，由你的 `props` 决定显示状态。
- 事件处理器的参数是 `{ event, payload, path, viewId, extensionId }`；`select`/`input`/`textarea`/`toggle` 的 `change` 把新值放在 `payload` 里（如 `payload.value`）。
- 更新属性用 setProps，结构变化用 setChildren/reconcileRoot 保留匹配节点；setRoot 用于完整重建。避免每次输入都重建整棵树。

可复用的组合界面建议注册成**复合组件**，而不是把同一棵树复制到多处：

```js
globalThis.LoomUI.registerCompositeComponent(id, {
    id: 'greeting',
    name: 'Greeting',
    props: { name: { type: 'string', default: 'world' } },
    build: props => ({ component: 'text', props: { text: `Hello ${props.name}` } }),
});
// 之后任何视图都可以用 { component: 'greeting', props: { name: 'Loom' } }
```

复合组件与普通组件共享身份、属性校验、事件与清理；内部嵌套视图增量协调，卸载时销毁。声明 structure 支持绑定、事件、本地 hooks 和实例 CSS，并可单独导出/导入；非空 CSS 需要浏览器原生 @scope，详见 API_INDEX。

如果界面要放进酒馆自己的面板（而不是浮在页面上），用槽位：

```js
const view = globalThis.LoomUI.mountToSlot(id, 'settings', {
    root: { component: 'text', props: { text: '我的设置' } },
});
// view 为 null 说明容器还没渲染出来，稍后再挂一次即可
globalThis.LoomUI.unmountFromSlot(id, 'settings');
```

可用槽位：`settings`（扩展设置列）、`settings2`、`menu`（魔杖菜单）、`leftNav`。槽位是白名单，未知槽位会直接报错；卸载扩展时挂载的界面会被自动移除。

## 6. 上下文注入

如果扩展需要影响模型读到的内容，用注入能力（需要单独授权 `host.prompt.inject`）：

```js
// client 在本轮 activate 中创建；handler 内改用 context.call。
await client.call('loom-host', 'prompt.set', {
    text: '保持角色设定，不要跳出。',
    position: 'in_chat',   // in_prompt / in_chat / before_prompt
    depth: 4,
    role: 'system',        // system / user / assistant
    key: 'main',
}, { contractVersion: 1 });

await client.call('loom-host', 'prompt.list', null, { contractVersion: 1 });
await client.call('loom-host', 'prompt.clear', { all: true }, { contractVersion: 1 });
```

要点：

- 键会被命名空间化为 `loom:<你的 id>:<key>`，因此不会和其他扩展冲突，也看不到别人的注入；
- 写入后会回读校验，宿主没存下来会得到 `PROMPT_INJECT_FAILED`；
- 扩展卸载时它写入的所有注入会自动清除；
- 这是持续提示词槽位；请求级生成前管线的实际时点、等待/取消与结果提交尚待宿主实证，不能用本接口替代。实体文件存储也未因 state 持久化而实现。

## 7. 脚本：一个文件就够了

不是每个小功能都值得建扩展目录。面板「脚本」区可以直接粘贴一个 ES 模块并运行：不需要 `manifest.json`、不需要目录、不需要跑索引。

```js
export default {
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'my.tool',
            name: 'My tool',
            input: { type: 'object', required: ['text'], properties: { text: { type: 'string' } }, additionalProperties: false },
            output: { type: 'string' },
            execute: input => input.text.trim(),
        });
    },
};
```

- 身份（`script-<名称>`）由 Loom 生成，脚本只写钩子；能力、权限、状态、错误、卸载都按普通扩展处理。
- 脚本保存在 Loom 的持久状态里，刷新页面后自动重新运行；删除脚本会卸载它。
- 每个脚本都在统一的 **安装与扩展** 列表中停用/启用、重新加载或移除：停用会卸载脚本但保留源码、可克隆状态与授权，刷新后也不会自动运行；启用会重新运行并恢复数据。
- 在统一列表点 **编辑** 会把源码载入脚本编辑区，保存时按「保存修改」更新原脚本；**重新加载** 会重跑当前源码。两者都保留可克隆状态与授权。授权仍按扩展 id 恢复，修改源码或内容指纹不会自动撤销授权。移除脚本则清理这些数据，即使它已经停用。
- 脚本不是沙箱：它是本地加载器，信任边界与扩展相同——不要用它运行来源不明的代码。

## 8. 第三方自注册扩展

如果扩展不在 `extensions/` 下（例如由另一段代码在运行时注入），可以请求 Loom 登记：

```js
const { id, status } = globalThis.LoomUI.registerExternal({
    id: 'my-tool',
    name: '我的工具',
    version: '1.0.0',
    author: 'someone',
    description: '一句话说明',
    permissions: ['host.chat.read'],
});
// status === 'pending'：已弹出确认，用户允许后才会真正注册
```

流程与约定：

- 首次请求是 `pending`：面板上方会弹出确认卡，列出 id、版本、作者、说明与**声明的权限**；
- 允许后 Loom 以 `origin: 'external'` 注册它，声明的权限再走正常的授权流程；
- 拒绝会记住，重复请求会直接报错；面板提供「改判允许 / 清除记录」；
- 决定会被持久化，刷新后不会重复询问，启动时只恢复已允许的记录；
- 这是**协作式确认，不是沙箱**：绕过本接口直接调用全局运行时不会被阻止。它的价值是让用户知道"有第三方代码要进来"。

## 9. 安装、启用与重载

1. 扩展：把目录放进 `extensions/<id>/`，运行 `npm run extensions:index`。
2. 刷新酒馆页面，或在面板「安装与扩展」里点 **重新扫描**（不必刷新页面）；面板会列出它，状态 `active`。
3. 面板按类别折叠：安装与扩展、脚本默认展开，扩展状态/宿主环境/权限/事件/公开能力默认收起，点标题展开；展开状态会被记住。
4. 每行可以 **停用/启用**（保留可克隆状态与授权并记住选择，刷新后仍然停用）、**重新加载**（修改代码后重新导入；手动安装的模块会带缓存参数，确保读到新文件）、**移除**（仅手动安装的扩展，会删除该扩展的状态与授权）。重载和重新扫描 inactive 扩展也保留可克隆状态与授权；运行资源在重新导入前清理。

手动安装（不放进仓库）：在面板输入模块地址（相对 Loom 根目录或绝对 URL），安装记录会持久化，刷新后自动恢复。

## 10. 调试

- 面板「扩展」列表显示每个扩展的状态与错误信息；
- 「安装问题」区显示导入/脚本失败的原因；
- `globalThis.Loom.getExtensionState('<id>')` 读取状态与最后错误；
- `globalThis.LoomUI.isReady()` 判断安装器是否已完成启动（索引与脚本已加载）；
- 单元测试放在相邻的 `*.test.js`，`npm test` 无需浏览器；
- 端到端验证用 npm run verify:browser，按 README 显式配置 LOOM_ST_ROOT/LOOM_ST_USER/LOOM_ST_DATA_ROOT/LOOM_ST_URL 并使用隔离用户。验证脚本只操作本轮夹具，临时设置修改须恢复并核对落盘。

## 11. 完整例子

`extensions/hello-loom/` 是最小可用包。完整业务示例由独立仓库维护：[世界书管理器](https://github.com/shayo-yoo/world-book-manager)展示宿主能力、原生字段编辑与场景分组；[角色面板](https://github.com/shayo-yoo/character-panel)展示消息块、扩展状态、上下文注入与回执处理。两者都通过 Loom 扩展管理器安装和更新。

世界书管理器的两个容易踩的点，示例注释和独立仓库说明都有记录：

- **读完整内容要用 `worlds.export`**：`worlds.entries` 为展示会把内容截断到 2000 字，拿截断内容回写会毁数据。
- worlds.entry.create 返回整数 uid；update/remove 输入需要 String(uid)，直接传数字会得到 INVALID_INPUT。

## 12. 消息内面板与回执：完整示例

独立的[角色面板仓库](https://github.com/shayo-yoo/character-panel)是一个可运行的样板，把"界面 + 数据 + 上下文"串成一条闭环，四步对应四个能力：

| 步骤 | 做法 |
|---|---|
| 在消息里显示面板 | `LoomUI.registerBlock(id, { id, build })` + 往消息写入 `⟦loom:<kind>⟧⟦/loom⟧` |
| 保存数据 | `Loom.setState(id, 'panel', {...})`（宿主持久化） |
| 让 AI 看到状态 | `prompt.set` 注入自然语言，含`【角色状态】`与`【回执规则】` |
| 让 AI 改状态 | 解析它消息里的 `[[item:药水:+1]]` 之类回执 |

两个容易踩的坑，示例里都处理了：

- **渲染后标记就没有了**：块的标记会被替换成控件容器，所以数据变了要调 `LoomUI.rerenderBlocks(id)`（重建实时视图），而不是再 `refreshBlocks`（那是从文本里找新块）；
- **回执只处理一次**：激活时把已有消息的下标记为"已处理"，之后只处理新消息，否则刷新/重载会把历史回执重复应用。

回执语法刻意保持朴素（`[[gold:+10]]`、`[[item:药水:-1]]`、`[[exp:+50]]`、`[[level:+1]]`）：模型能照着模仿，短到留在消息里几乎不占 token，而且它本身就是一份可读的操作日志。若希望它完全不出现在上下文里，可以把回执也写成块（`⟦loom:receipt⟧…⟦/loom⟧`），代价是**模型看不到语法就学不会**——这是个取舍，示例选择了"可学习"。

调试这类扩展时：

- 面板里「扩展」区能看到它的状态与错误；
- 注入是否生效，看 `prompt.list`（只能看到自己的）；
- 回执没生效时优先检查 `host.chat.read` 授权——没授权就读不到消息，代码里会打印一次警告。

### 面板怎么"出现"

块本身只是一段标记，**不会自己出现**。每一步都是显式的：

1. 往消息里写标记（示例用 `chat.append` 写一条系统消息）；
2. 渲染器把标记换成控件（自动，见上）；
3. 数据变了重建控件（`rerenderBlocks`）。

示例扩展把这三步收成一个能力 `panel.show`，并给它配了一个入口：挂到酒馆的魔杖菜单（`LoomUI.mountToSlot(id, "menu", …)`），点一下就把面板插进当前聊天，已经有了就只重绘。**不要**在激活或宿主事件里自动写消息——那会把界面塞进每一段对话，示例最初就是这样在用户聊天里堆了八条相同消息。

这一轮的三个真实故障，值得记住：

| 故障 | 原因 | 修法 |
|---|---|---|
| 面板完全不出现 | 标记从未写入，渲染器无标记可找 | 提供显式入口；激活只绘制"已存在"的标记 |
| 面板出现过又消失 | `refreshBlocks` 在标记缺失时销毁了活动控件 | 标记缺失且已有 `.loom-block` 时不销毁 |
| 改了扩展代码却仍是旧行为 | 浏览器缓存 ES 模块 | 导入时用包指纹做 cache-busting（`?v=<contentHash>`） |

## 13. 常见错误

| 现象 | 原因 |
|---|---|
| 面板里看不到包 | 没跑 `npm run extensions:index`，或 `id` 与目录名不一致 |
| 状态 `failed` + `MANIFEST_INVALID` | manifest 字段不合规（id 非法、entry 不存在） |
| 调用返回 `PERMISSION_DENIED` | 能力声明了权限而调用方没获授权；先 `requestPermission` |
| 调用返回 `INVALID_INPUT` | 输入不符合声明的 schema（多余字段也会被拒） |
| `CAPABILITY_NOT_FOUND` | 目标能力未注册、已卸载，或 id 写错 |
| `PROVIDER_UNAVAILABLE` | 提供者停用/失败/依赖不健康；恢复后重新发现 |
| `CONTRACT_INCOMPATIBLE` | 提供者契约版本与 pin 不匹配 |
| `CALLER_UNAVAILABLE` / `CALL_CANCELLED` | 旧 client 或请求已失效；新 activate 创建 client |
| 刷新后手动安装的扩展消失 | 安装记录在 `loom-ui` 状态里；检查宿主 settings 是否持久化 |
| 数据变了但面板没变 | 渲染后标记已被替换，用 `rerenderBlocks` 而不是 `refreshBlocks` |
| 回执一直不生效 | 没批 `host.chat.read`（读不到消息），或消息不是新消息（索引已被标记处理） |
| 双向回执重复应用 | 激活时没有把历史消息标记为已处理 |

## 14. 给 AI 的压缩版

如果要把项目交给 AI 写扩展，直接给它 `docs/guides/ai-extension-authoring.md`：那是同一套规则的机器向摘要（能力表、schema 子集、组件必填 props、块与回执、错误码、自检清单），比本文更短、更适合作为提示词上下文。
