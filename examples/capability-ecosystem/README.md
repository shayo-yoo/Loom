# 普通扩展能力生态验收（Loom 0.44.0）

四个文件是分别安装的普通 ES 模块，不在 bundled 索引中，不需要修改 Core。它们没有宿主写入或模型调用。

| 模块 | 身份及契约 | 用途 |
| --- | --- | --- |
| provider-b.js | capability-example-b，double/self v1 | 输入 { value }，输出两倍；self 通过 context.call 调用自己的 double |
| composer-c.js | capability-example-c，compose v1 | 硬依赖 B，调用 B.double 后加一，再公开结果 |
| caller-a.js | capability-example-a，run v1 | 可选使用 B 或 C；不可用时返回明确的业务降级 |
| provider-b-v2.js | 同一 B 身份，double v2 | 输出改为 { doubled }；用于证明旧 pin 在消费结果前被拒 |

包 version 与 contractVersion 分开。所有调用明确指定提供者和契约版本；没有自动选择替代服务。

## 自动验收

仓库根目录运行：

```powershell
node --test tests/capability-ecosystem.test.js
```

三个集成用例通过真实 Core 的 importExtension 分别导入四个模块，验证独立安装、自调用、A→B、A→C→B、硬依赖恢复、停用/重启、旧 client 永久失效和不兼容更新。每例卸载本例扩展。

完整浏览器验收见根 README 的 LOOM_ST_* 配置，使用已初始化的隔离用户后运行 npm run verify:browser。该流程通过真实 LoomUI.installExtension 安装模块，还检查调用链诊断、代理借权拒绝、服务权限与操作权限分离、取消后迟到状态写入及清理恢复。会同时运行现有宿主写入夹具，不能把它当作只读检查。

## 手动复现

在可见 Loom 的隔离酒馆页面中执行。先确认 capability-example-a/b/c 尚未安装；这些固定 ID 仅供示例，勿覆盖已有同名扩展。

```js
await LoomUI.installExtension('examples/capability-ecosystem/caller-a.js');
const a = Loom.createCapabilityClient('capability-example-a');
const pin = { contractVersion: 1 };

// 缺失可选 B：CAPABILITY_NOT_FOUND；A 可激活并按自身策略降级。
a.inspect('capability-example-b', 'double', pin);
await a.call('capability-example-a', 'run', { value: 4, via: 'b' }, pin);
// { success: true, data: { status: 'degraded', via: 'b', reason: 'CAPABILITY_NOT_FOUND' } }

await LoomUI.installExtension('examples/capability-ecosystem/provider-b.js');
const oldB = Loom.createCapabilityClient('capability-example-b');
await oldB.call('capability-example-b', 'self', { value: 4 }, pin); // value: 8
await a.call('capability-example-a', 'run', { value: 4, via: 'b' }, pin); // ready, value: 8

await LoomUI.installExtension('examples/capability-ecosystem/composer-c.js');
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin); // ready, value: 9
```

C 的清单声明 B 为硬依赖；若先安装 C 而 B 不在，会进入 failed/DEPENDENCY_MISSING。补装 B 后可 activateExtension('capability-example-c') 重试。

观察调用链：

```js
const off = Loom.subscribe('capability-example-a', 'core:capability:completed', console.log);
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin);
off();
```

三条完成事件共享 requestId、origin 为 A；B 的直接 caller 为 C。事件只包含九项诊断元数据，不包含输入输出。预执行拒绝没有完成事件，应检查调用结果。

停用与恢复：

```js
Loom.deactivateExtension('capability-example-b');
oldB.signal.aborted; // true
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin);
// degraded, reason: PROVIDER_UNAVAILABLE
Loom.activateExtension('capability-example-b');
await oldB.call('capability-example-b', 'double', { value: 4 }, pin);
// success: false, error.code: CALLER_UNAVAILABLE
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin); // ready, value: 9
```

直接 deactivate 保留资源/data/grants，仅关闭能力入口并结束旧代次。示例可再次注册能力；一般扩展还需自行让订阅/类型/组件幂等。面板停用/重载使用卸载并保留数据，以便完整重建资源。

替换 B 的破坏性更新：

```js
await LoomUI.uninstallExtension('capability-example-b');
await LoomUI.installExtension('examples/capability-ecosystem/provider-b-v2.js');
a.inspect('capability-example-b', 'double', pin); // CONTRACT_INCOMPATIBLE
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin);
// degraded, reason: CONTRACT_INCOMPATIBLE
await LoomUI.uninstallExtension('capability-example-b');
await LoomUI.installExtension('examples/capability-ecosystem/provider-b.js');
await a.call('capability-example-a', 'run', { value: 4, via: 'c' }, pin); // ready, value: 9
```

uninstallExtension 是实际移除，会删除对应业务状态和授权；这里仅操作无业务数据的样例。结束后清理手动安装记录与资源：

```js
for (const id of ['capability-example-a', 'capability-example-c', 'capability-example-b']) {
    await LoomUI.uninstallExtension(id);
}
```

业务扩展应在激活中创建 client 并在后续入口复用，在 handler 内使用 context.call，才能保留内部调用链。上面的控制台 client 只用于手动验收。同页 JS 并非沙箱；完整权限与生命周期边界见 [作者指南](../../docs/guides/writing-an-extension.md) 和 [API 索引](../../docs/engineering-governance/API_INDEX.md)。
