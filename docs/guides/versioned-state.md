# 扩展自有状态的条件提交和保存回执

Loom 0.53.0 为普通扩展增加 `client.openVersionedState(key, options?)`。一个键只属于当前账户下的一个扩展。每次成功提交都会推进修订，即使内容相同，或值从 7 变成 8 又变回 7。适合先预览、再确认的操作。

## 选择保存方式

| 需要的保证 | 打开方式 | 可以据此判断什么 |
|---|---|---|
| A · 同一页面防止旧确认覆盖新修改 | `client.openVersionedState(key)` | 普通键返回版本 1。比较和写入同步完成。ST 设置仍由宿主异步保存，无法确认某一笔已经落盘。 |
| B · 确认一次写入已在当前浏览器保存 | `client.openVersionedState(key, { storage: 'browser' })` | 成功时返回版本 2。同步提交后可以异步查询这一次写入的回执。此模式以本地 IndexedDB 记录为准。 |

以提供者的 `contractVersion` 为准。旧版客户端可能没有入口。需要 B 时务必明确指定后端。遇到未知版本、竞争、读取失败或环境不支持时，关闭依赖它的操作。**不要自动改写到 A**，另一个页面读到的 ST 副本可能较旧。

打开 B 不写业务值。该键第一次成功存入本地后，同一环境下重开会优先使用本地记录。即使省略选项，已经在当前运行时选择或恢复为 B 的键也会返回版本 2。原有版本 1 句柄维持原接口，仍共享修订。两个版本都支持 `client.getState(key)`。Loom UI 的 `app.setState` 只更新界面实例。

## 最小接入

在扩展激活时用自己的运行时 ID 创建客户端。下面的示例将一个键的读取、确认和结果核验分开。只在用户确认后调用返回的函数。每份预览只使用一次。可直接参考[完整的计数器示例](../../examples/versioned-state/preview.js)和 [TypeScript 类型](../../types/loom-state.d.ts)。

```js
function preview(client, key, next, requireProof) {
    if (typeof client.openVersionedState !== 'function') throw Error('UNSUPPORTED');
    const host = requireProof
        ? client.openVersionedState(key, { storage: 'browser' })
        : client.openVersionedState(key);
    if (![1, 2].includes(host.contractVersion) ||
        (requireProof && host.contractVersion !== 2)) throw Error('UNSUPPORTED');

    const expected = host.read();
    const before = client.getState(key);
    if (host.read() !== expected) throw Error('请重新预览');
    const payload = next === undefined
        ? { present: false, value: null }
        : { present: true, value: structuredClone(next) };
    let used = false;
    return { before, async confirm(signal) {
        if (used) throw Error('请重新预览');
        used = true;
        signal.throwIfAborted();
        const operationId = requireProof ? crypto.randomUUID() : null;
        let revision;
        try {
            revision = host.contractVersion === 2
                ? host.commit(expected, payload, operationId)
                : host.commit(expected, payload);
        } catch (error) {
            if (error?.code === 'HOST_REVISION_CONFLICT') return { status: 'conflict' };
            throw error;
        }
        if (!requireProof) return { status: 'committed', revision };
        try {
            const r = await host.readReceipt({ operationId, revision }, signal);
            if (r.contractVersion === 1 && r.operationId === operationId &&
                r.revision === revision && r.readback === true && r.durable === true &&
                !signal.aborted && !client.signal.aborted && host.read() === revision) {
                return { status: 'verified', receipt: r };
            }
        } catch { /* 已提交的值可能仍在内存或磁盘中。 */ }
        return { status: 'unconfirmed', revision };
    } };
}

// 在 activate({ id }) 中创建 client，UI 用 draft.before 显示预览。
const client = Loom.createCapabilityClient(id);
const draft = preview(client, 'counter', 8, true);
// 用户确认后再调用 await draft.confirm(AbortSignal.timeout(5000))。
```

由扩展在确认前及等待后检查聊天、授权、预览和输出是否仍然有效。只有 `verified` 且这些检查都通过，才可调用一次输出回调。回执只证明这次状态写入。它不覆盖聊天、世界书、ST 设置、模型或输出回调的外部效果。Loom 不替扩展执行派发、补偿或自动重试。

## 读写契约

- `read()` 同步返回非负安全整数。修订允许跳号，不用它计算修改次数。先读修订，再取分离的值，再读一次修订，两次不一致就重新预览。A 的修订只在当前运行时有效。B 从本地恢复已保存的修订。不要跨账户、键、页面或客户端代次复用旧预览。
- `commit(expectedRevision, payload[, operationId])` 同步完成条件判断、值替换或删除、修订推进及操作 ID 关联，返回更大的修订。过期时抛出带自有 `code` 的 `HOST_REVISION_CONFLICT`，该次写入没有生效。普通异常不能推断为冲突。达到 `Number.MAX_SAFE_INTEGER` 后拒绝写入。
- 载荷只含 `present` 与 `value` 两个自有字段。保存空值用 `{ present: true, value: null }`，删除用 `{ present: false, value: null }`。删除后读到 `undefined`，修订仍在。条件删除不存在的键仍算一次提交，旧 `deleteState` 删除不存在的键则返回 false。
- 键为非空白字符串。版本化键要求有限 JSON，使用普通对象、稠密数组和有限数。拒绝环、访问器、函数、Symbol、稀疏数组和额外的不可枚举属性。沿用 Core 的深度限制，校验从载荷根节点计，容器深度上限 128。打开时隔离原有引用。全局、客户端及能力处理器的旧写入口都推进相同修订并让旧回执失效。未选择版本化的键保持原有语义。
- B 有待核验操作时用新 UUID，其他写入可传 `null`。允许 1 至 160 位 ASCII 字符，首位为字母、数字或下划线，其余还允许点、冒号、短横线。每个扩展在当前运行时记住最近 1024 个非空 ID 和仍可查询的操作。恢复时将本地各键末笔 ID 记入去重窗口。始终生成新 ID，窗口外不提供永久去重。
- `readReceipt({ operationId, revision }, signal)` 要求两字段查询和 `AbortSignal`。成功返回冻结的五字段对象 `{ contractVersion: 1, operationId, revision, readback: true, durable: true }`。查询与回执的字段不同。只查询当前代次中该键最新且未失效的有 ID 提交。允许重复查询同一有效回执，扩展负责防止重复派发。
- 每个扩展最多跟踪 256 个键（包括删除记录）、64 笔排队或执行中的本地写入、32 个待完成查询。查询上限 10 秒。取消只结束本次等待。开页准备浏览器后端的上限为 5 秒。多个同步写入可合并为末版，跳过、被替换或失败的版本不能借用末版成功。

## 持久化证据和边界

ST 1.19.1 的 `saveSettingsDebounced` 对整份设置排队，`SETTINGS_UPDATED` 没有单次操作标识。普通 ST 设置使用 `extensionSettings.__loom.state[extensionId]`，只保存业务快照。ST 保存成功、失败或迟到均不能单独证明 B。若需服务端或跨设备保证，需要宿主提供按账户和键比较修订、原子保存操作记录和独立查询的接口。

B 已在 ST 1.19.1 和 Chrome 159 的本机回环地址验证。需要可用的同源账户、Web Locks、IndexedDB 和严格持久性事务。页面启动时获取当前浏览器配置、源和 ST 账户的独占锁并读取记录。单用户使用稳定的默认账户标识，多用户使用账户名和创建时间。数据库与本地安装包分开。第二个页面无法获取 B，关闭占锁页后需刷新。不同浏览器配置、源、设备之间不协调。所有脚本共享页面，锁和客户端身份采用协作约束。

写事务先检查已有修订，再保存 owner、key、revision、operationId、present、value。仅在严格事务完成、新只读事务独立取回整条记录、逐项匹配且查询时重新确认登录账户后，才给正向回执。普通读取无需访问网络。账户变更以页面上下文和查询时的 `/api/users/me` 为检测点。网络不可用时无法给出新确认。

本地记录可以跨浏览器进程重启恢复，包括删除标记。清除站点数据、浏览器淘汰、无痕会话结束、设备故障或绕过协议直接修改数据库均不在保证范围内。ST 同时保存兼容副本，可能超前或落后。第一次 B 写入失败且旧本地记录不存在时，重开只能以可读的 ST 副本为起点。内存已更新且保存不确定时，先核对实际恢复值。

## 失败处理

| 返回或错误码 | 调用方处理 |
|---|---|
| `HOST_REVISION_CONFLICT` | 放弃旧确认，重新读取并预览。 |
| `UNSUPPORTED`、`STATE_UNAVAILABLE`、`CALLER_UNAVAILABLE` | 停止操作。核对环境、账户和扩展生命周期。旧值未知时禁止初始化覆盖。 |
| `STATE_BUSY`、`STATE_KEY_LIMIT`、`RECEIPT_LIMIT` | 检查是否有另一页占锁，或已达到相应容量。重新判断当前状态后再操作。 |
| `INVALID_STATE`、`INVALID_REVISION`、`INVALID_OPERATION_ID`、`INVALID_RECEIPT_QUERY`、`DUPLICATE_OPERATION_ID`、`REVISION_EXHAUSTED` | 修正调用参数或停止写入。非法字段结构可能在 JSON 校验时直接失败。 |
| `SAVE_FAILED`、`RECEIPT_EXPIRED`、`RECEIPT_CANCELLED`、`RECEIPT_TIMEOUT` 或无确证的异常 | 不派发，不盲目重试或写回旧值。保留操作 ID 与修订供核对，避免记录状态正文。 |

停用、卸载、失败回滚、存储重挂或撤销该扩展的已授权限会使旧提供者失效。账户身份变化或后端连接中断也会阻断相应访问。重新激活须新建客户端和预览。旧回执在重开后不再签发。

自定义宿主接入 `setStateStore` 时，`load(extensionId)` 必须同步返回普通对象（也可以是空原型字典），确认该扩展没有数据时返回 `null`。若原来直接返回 `map.get(id)`，请先用 `map.has(id)` 区分键不存在与读取异常。漏返回的 `undefined`、数组、Map、Promise 或抛错都会阻止开通版本化及写回不完整的快照。修好存储后重新挂接，等兼容副本和本地记录都读完再确认当前值。普通 ST 用户无需修改配置。

## 升级、备份和回退

1. 关闭其他写入页并暂停自动操作。升级前备份 ST 设置和扩展实际读到的各键，记录键的存在性，保留缺失与 JSON null 的差别。不要把用户数据提交到仓库。
2. 首次升级保留旧数据格式。核对旧值后再选择 B。需要保留数据时用 `unloadExtension(id, { preserveData: true })`。真正移除会请求清理 ST 与本地记录，须在拥有 B 锁的页面进行，并核对结果。异步删除失败或在无锁页面移除时，本地数据仍可能存在。
3. 降级前单独导出 B 当前权威值和 ST 副本。核对选定值已进入 ST 并可由新页面读取。0.52.0 只认识 ST 副本。需要恢复旧备份时，按原有扩展入口逐键写入或删除并独立重开核对。
4. 再升级时，本地记录及删除标记仍优先。若希望保留降级期间的修改，先比较两份备份，再通过 B 用**当前**修订显式提交选定值，查询新回执并重开验证。不要复制旧回执、直接改库或清空整个站点。

## 复验

只使用一次性 ST 数据目录和本机测试地址，测试会写入临时扩展状态。用 `node --test "Loom Core/state-revisions.test.js"` 跑单元用例。浏览器另需 Playwright 和 Chrome，设置 `LOOM_ST_URL` 并运行 `node tests/browser/versioned-state.mjs`。可用 `LOOM_CHROME` 指定可执行文件，用 `LOOM_PLAYWRIGHT_PACKAGE` 指定能解析 Playwright 的绝对 package.json 路径。

可选的 `LOOM_LB_CHECKOUT` 指向已安装 esbuild 的织谱工作区，`LOOM_LEGACY_CHECKOUT` 指向完整 0.52.0 源码根目录。后者仅在演练页面替换 Loom 静态资源，实际 ST、账户和浏览器配置保持一致。用户会话、派发回调和异常登录响应使用测试夹具。
