# Loom 扩展开发速查（给 AI 用）

这是一份**面向 AI 的压缩规范**：读完后应能直接写出可运行的 Loom 扩展或脚本。人类向的完整说明见 `writing-an-extension.md`，二者冲突时以代码与 `API_INDEX.md` 为准。

## 0. 三条硬约束

1. **没有构建步骤**。原生 ES module，`import`/`export` 即可，不要引入打包器。
2. **宿主适配集中**。业务扩展使用公开能力；独立适配扩展可以封装已核验的宿主 API，集中记录版本、检测、权限、取消和副作用，不把业务分支加入 Core。注册不会凭空增加宿主/磁盘权限。
3. **资源归属明确**。能力、组件、块、状态、订阅归 owner；默认卸载清理，临时保留数据用 preserveData。owner/caller 是同页协作元数据，不是认证或沙箱。

## 1. 最小扩展包

```
extensions/<id>/
├── manifest.json
└── index.js
```

```json
{
  "id": "<id>",           // 必须等于目录名，/^[a-z0-9][a-z0-9._-]*$/i
  "name": "显示名",
  "version": "0.1.0",
  "author": "作者标识",     // 可选，与 id 组成身份 author:id
  "entry": "index.js",     // 必须是存在的 .js
  "dependencies": [],      // 依赖的扩展 id
  "permissions": []        // 激活时向用户申请
}
```

```js
export default {
    activate({ id }) { /* 注册能力/界面/订阅 */ },
    deactivate({ id }) { /* 可选：停止自己的定时器 */ },
};
```

仓库内 bundled 包执行 npm run extensions:index；独立模块可用 LoomUI.installExtension(url)，无需更新索引或 Core。仓库内置、URL、本地 ZIP/目录包和已保存脚本会出现在 Loom 本体同一个“安装与扩展”管理列表，并共用启停、重载和移除操作；脚本仍可在编辑器创建/修改，本地包仍由 UI 内部适配器负责字节校验与 IndexedDB 账户隔离。清单 entry 可为 .js/.mjs，包中使用相对 ESM、@loom/core 或 globalThis.Loom；不支持计算式 import、裸 npm/Node require。字面量资源使用 new URL('./资源', import.meta.url)，完整限制见 [本地包指南](local-extension-import.md)。本地包字节仅保存于当前浏览器/origin/酒馆账户的 IndexedDB，不等于宿主实体文件；不要把临时 blob URL 交给 URL 安装器。钩子必须同步，不返回 Promise；模块工厂可异步。激活时仅申请权限，不等待批准；抛错进入 failed 并释放该代次资源/恢复可克隆数据，不能回滚已提交的宿主副作用。

## 2. 注册能力（对外接口）

```js
globalThis.Loom.registerCapability(id, {
    id: 'my.tool',                 // 稳定 id，能力全名是 <扩展id>:<能力id>
    name: 'My tool',
    description: '一句话说明',
    contractVersion: 1,             // 正安全整数；调用可要求精确匹配
    effects: ['pure'],             // pure/read/write/generate/unknown；默认 unknown
    hostCompatibility: '',          // 如实记录已验证范围；不是版本探测
    permissions: [],               // 操作权限：已知调用链请求者均需授权
    servicePermissions: [],        // 服务权限：仅直接 caller
    errors: [{ code: 'NOT_FOUND', description: '目标不存在' }],  // 可选，仅说明
    compatibility: { since: '0.34.0', deprecated: false },       // 可选
    input: {                       // 可选 schema；未声明仍执行 JSON 数据边界
        type: 'object',
        required: ['text'],
        properties: { text: { type: 'string', minLength: 1, maxLength: 4000 } },
        additionalProperties: false,
    },
    output: { type: 'string' },    // 可选；返回后校验
    execute: async (input, context) => {
        // context: caller/origin/target/capabilityId/requestId/callChain/signal
        // call/assertActive/hasPermission/getState/setState/deleteState
        return input.text;
    },
});
```

**schema 子集**（只支持这些关键字，其他会注册失败）：
`type`（可用数组）、`enum`、`const`、`required`、`properties`、`items`、`additionalProperties`、`minimum`/`maximum`（**可为负数**）、`minLength`/`maxLength`/`minItems`/`maxItems`（非负整数）。

入口调用与发现（client 在 activate 内创建，UI/timer 复用）：

```js
const client = globalThis.Loom.createCapabilityClient(id);
const found = client.inspect('loom-host', 'worlds.list', { contractVersion: 1 });
const result = await client.call('loom-host', 'worlds.list', null, { contractVersion: 1 });
if (!result.success) { /* 处理 result.error.code */ }
else { /* 使用 result.data */ }
```

handler 内组合必须用 await context.call(providerId, capabilityId, input, { contractVersion: 1 })，保留 origin/直接 caller/requestId 及权限链；自调用也一样。子失败需 throw Object.assign(new Error(result.error.message), result.error) 或映射为声明的业务降级；直接 return 失败 envelope 会成为外层成功 data。不要在 handler 内使用 fresh client/global 调用开启新根。重复（provider, capability）拒 CALL_CYCLE，最多 32 帧。

输入输出必须有限 JSON：复制普通对象/稠密数组；拒函数/DOM/实例/bigint/symbol/访问器/循环/非有限数/稀疏数组/超深数据。undefined 输入为 null，undefined 输出拒绝。版本默认 1，pin 精确匹配；effects/hostCompatibility/errors/compatibility 仅说明，不授予权限、不自动选择提供者。

permissions 检查已知请求链，servicePermissions 只检查直接 caller；缺授权 PERMISSION_DENIED，提供者自己的 grant 不会转借上游。全局 caller 入口保留兼容，但不能认证身份，同页 JS 可以绕过协作约束。

直接 deactivate 保留资源/data/grants，但拒新调用并使旧 client 永久失效；重新 activate 每个 retained 能力可替换一次，其他订阅/类型/组件须幂等。完整刷新用 unloadExtension(id, { preserveData: true }) 后 import，面板停用/重载采用此方式。stop/failure/unload/依赖失效/撤权会取消相关请求；context 仅请求开放期间有效，signal 请求结束也会 abort。await 后、下一次外部副作用前用 context.assertActive()，已提交写入不能回滚。client 的 state 方法只操作 owner，context 的只操作 provider，均复制 JSON。

独立安装、B 自调用、A→B、A→C→B 及缺失/停用/不兼容降级的实测样例：[capability-ecosystem](../../examples/capability-ecosystem/README.md)。

## 3. 宿主机能力速查

| 能力 | 要点 | 权限 |
|---|---|---|
| `context.snapshot` / `characters.list` / `characters.get` | 只读 | 无 |
| `worlds.list` / `worlds.entries` | `entries` 返回 `{ total, offset, limit, hasMore, entries }`，正文截断 2000 字 | 无 |
| `worlds.export` | 整本原始数据（编辑前取全文用它） | 无 |
| `worlds.entry.create` / `update` / `remove` | create 返回整数 uid；update/remove 输入 String(uid)；update 只改传入字段 | `host.worldinfo.write` |
| `worlds.create` / `remove` / `import` / `rename` | 删除/改名需回显名字；`rename` 可带 `migrateCards` | `host.worldinfo.manage` |
| `characters.update` | 只用传入字段；写 PNG 的 V2 data 块 | `host.characters.write` |
| `characters.create` / `remove` | 删除需回显头像名；保留聊天目录 | `host.characters.manage` |
| `chat.messages` | `{ total, offset, limit, hasMore, messages }`，offset 是过滤排序后的分页偏移；messages[].index 才是原位置；可 query/order | `host.chat.read` |
| `chat.append` | 系统消息，类型 `generic`/`assistant_note` | `host.chat.write` |
| `chat.edit` / `chat.delete` | 编辑返回原文；删除需 `expect` 回显当前文本 | `host.chat.write` |
| `prompt.set` / `clear` / `list` | 注入上下文，键按调用方命名空间隔离 | `host.prompt.inject` |
| `prompt.filterStats` | 块过滤计数 | 无 |

## 4. 界面（LoomUI 视图）

```js
const view = globalThis.LoomUI.createView(id, {
    target: '#my-box',            // 选择器或元素；省略挂 body
    root: {
        component: 'column',
        props: { gap: 4 },
        children: [
            { component: 'text', props: { text: '标题', variant: 'title' } },
            { component: 'button', props: { label: '点我' }, on: { click: () => {} } },
        ],
    },
});
```

节点：`{ component, props?, children?, on?, key? }`；字符串等价于 `text`。

**组件与必填 props**：`text(text)`、`button(label)`、`input(value…)`、`textarea(value…)`、`toggle(checked,label)`、`select(options,value)`（`options` 元素可为字符串或 `{value,label}`）、`card(title…)`、`row`/`column`(`gap`)、`grid`、`divider`、`list(items)`、`badge`、`image(src,alt)`、`tabs`（受控）、`modal`（受控）、`menu`。

事件回调参数：`{ event, payload, path, viewId, extensionId }`；`select`/`input`/`textarea`/`toggle` 的新值在 `payload`。

局部更新：`view.setProps(path, props)`、`view.setChildren(path, children)`、`view.setRoot(node)`；`path` 是下标数组。

**复合组件**（复用一整棵树）：

```js
globalThis.LoomUI.registerCompositeComponent(id, {
    id: 'my.card', name: 'My card',
    props: { title: { type: 'string', default: '' } },
    build: props => ({ component: 'card', props: { title: props.title }, children: ['内容'] }),
});
// 用法：{ component: 'my.card', props: { title: 'x' } }
```

**原生面板槽位**（放进酒馆自己的面板）：

```js
globalThis.LoomUI.mountToSlot(id, 'settings', { root: { component: 'text', props: { text: '设置' } } });
// 槽位：settings / settings2 / menu / leftNav；容器不存在时返回 null，稍后重试
```

## 5. 消息内交互（块）

块 = 只显示、不进提示词的区域。宿主适配器会把它从提示词里剥掉。

```js
// 1) 注册渲染器
globalThis.LoomUI.registerBlock(id, {
    id: 'my.panel', name: '我的面板',
    build: ({ inner }) => ({ component: 'text', props: { text: '内容 ' + inner } }),
});

// 2) 把标记写进消息（例如通过 chat.append）
const marker = '\u27E6loom:my.panel\u27E7\u27E6/loom\u27E7';

// 3) 数据变化后刷新已渲染的块
globalThis.LoomUI.rerenderBlocks(id);   // 重建实时视图
globalThis.LoomUI.refreshBlocks();      // 从消息文本里找新块（标记还在时用）
```

要点：

- 语法 `⟦loom:<kind>⟧载荷⟦/loom⟧` 或指针 `⟦loom:<kind>⟧`；`kind` 是标识符。
- 渲染只替换**文本节点**，不动酒馆的消息结构。
- 未知 kind、`build` 抛错 → 隐藏占位符（不会露出裸标记）。
- 同一条消息重复渲染只保留一个实例；扩展卸载会带走它的块与视图。
- 渲染后标记已被替换，**再改数据要用 `rerenderBlocks`**，`refreshBlocks` 找不到它。
- 块**不会自己出现**：必须先往消息里写标记。写入是可见副作用，只在用户明确要求时做（能力 + 菜单入口 `mountToSlot(id, "menu", …)`），不要在激活或宿主事件里自动写。
- 想"插一次、之后只更新"：先查聊天里是否已有该 kind 的标记，有就只重绘。

## 6. 上下文注入与回执

```js
await client.call('loom-host', 'prompt.set', {
    text: '【角色状态】…',
    key: 'status',            // 实际键：loom:<你的id>:status
    position: 'in_chat',      // in_prompt / in_chat / before_prompt
    depth: 1,
    role: 'system',           // system / user / assistant
}, { contractVersion: 1 });

await client.call('loom-host', 'prompt.list', null, { contractVersion: 1 });
await client.call('loom-host', 'prompt.clear', { all: true }, { contractVersion: 1 });
```

注入持续到改写/清除/卸载。请求级生成前管线及幂等提交仍待真实宿主时序实证，不能用持久 prompt 替代；state 持久化也不等于独立实体文件。

**回执模式**（让 AI 改你的数据）：在注入文本里说明格式，然后在收到消息时解析：

```js
globalThis.Loom.subscribe(id, 'host:message:received', async () => {
    const page = await client.call('loom-host', 'chat.messages',
        { limit: 50, offset: 0 }, { contractVersion: 1 });
    if (!page.success) return;
    for (const message of page.data.messages) { /* 解析 message.text 里的命令 */ }
});
```

要点：

- 只处理**新**消息：记录已处理的 `index`，否则刷新后会重复应用。
- 回执留在消息里会被后续轮次读到（少量 token），但它也是可读的操作日志。
- 用 `host:chat:changed` 重置索引集合。

## 7. 状态与事件

```js
globalThis.Loom.setState(id, 'key', value);   // 普通键保留本地引用，宿主尝试保存可克隆值
globalThis.Loom.getState(id, 'key');
globalThis.Loom.subscribe(id, 'host:message:received', payload => {});
```

预览确认请使用 [0.53.0 自有状态接口](versioned-state.md)。`client.openVersionedState(key)` 提供同步修订和条件提交。需要确证时指定 `{ storage: 'browser' }`，只接受版本 2 的精确回执，范围限当前浏览器配置、源和账户。确认后再核对会话与授权。超时或证据不足时保留现场，避免自动派发或补写旧值。

core:capability:completed 仅已进入 handler 的调用结束后发 metadata，不含 IO/聊天/密钥；预执行拒绝没有完成事件，需检查返回值。字段为 requestId/origin/caller/target/capabilityId/contractVersion/durationMs/success/errorCode（成功 null）；Core 不持久化。

可用 `host:*` 事件：`chat:changed`、`message:sent`、`message:received`、`character:edited`、`worldinfo:updated`、`generation:started`、`generation:ended`（payload 只有 `{ source, event }`）。

## 8. 脚本（不建目录）

面板「脚本」区粘贴即可，保存后的脚本在「安装与扩展」列表统一启停、重载、移除；点列表里的「编辑」回到脚本编辑区。也可以通过 API 管理：

```js
await globalThis.LoomUI.saveScript('名字', 'export default { activate({ id }) { /* … */ } };');
```

脚本有自动生成的 id（`script-<slug>`），其余与扩展完全一致；可 `setScriptEnabled` / `deleteScript`。

## 9. 错误码

`INVALID_INPUT`（schema 不符）、`PERMISSION_DENIED`、`CALLER_NOT_FOUND`、`CALLER_REQUIRED`、`CAPABILITY_NOT_FOUND`、`HOST_UNSUPPORTED`、`NO_CHAT`、`MESSAGE_NOT_FOUND`、`CONFIRMATION_REQUIRED`、`WORLD_NOT_FOUND`、`WORLD_EXISTS`、`ENTRY_NOT_FOUND`、`CHARACTER_NOT_FOUND`、`CHARACTER_EXISTS`、`CHARACTER_IN_USE`、`PROMPT_INJECT_FAILED`。

调用失败返回 { success: false, error: { code, message, details? } }。handler 普通异常为 EXECUTION_FAILED；带字符串 code 的错误保留 code。生态常见拒绝还有 PROVIDER_UNAVAILABLE、CALLER_UNAVAILABLE、CONTRACT_INCOMPATIBLE、CALL_CANCELLED、CALL_TIMEOUT、CALL_CYCLE、CALL_DEPTH_EXCEEDED、INVALID_OUTPUT/INVALID_OPTIONS。

## 10. 自检清单

- [ ] bundled 包目录名 == manifest.id、entry 存在且已更新索引；独立模块已实际安装验证
- [ ] 清单申请所需权限，未授权/撤权时有拒绝处理；操作权限沿链、服务权限仅直接 caller
- [ ] 能力/组件/块归 owner；deactivate 停止定时器与外部监听，重启创建新 client
- [ ] 只改自己写入的数据；临时数据用完删除
- [ ] 界面渲染失败时有回退，不把异常抛到消息渲染里
- [ ] 有新逻辑时有对应 `*.test.js`（`npm test` 不依赖浏览器）
