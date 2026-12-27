# Loom 更新需求｜扩展自有状态的并发控制与持久化回执

**交接对象**　Loom Core、Loom Host 与扩展开发接口维护者
**提出方**　织谱（Loom Loreflow，`loom-loreflow`）
**状态**　待 Loom 团队评估实现 · 需求稿 1.0 · 2026-12-27
**核验基线**　本地 Loom 0.52.0，SillyTavern 1.19.1，织谱 1.0.6 工作区。本文可独立转交，所列版本为核验环境，未假定远端代码与本地一致。

## 1. 请求与完成标准

请为普通附属扩展提供**按当前账户、扩展和状态键隔离的版本化读写**，并在后端能提供证据时，允许扩展查询**某一次写入的持久化结果**。名称和内部实现由 Loom 维护者决定。以下两档可分别交付，织谱按实际可用能力启用对应功能。

| 交付档位 | 必须具备的行为 | 织谱可开展的工作 |
|---|---|---|
| A · 原子修订 | 读取权威修订号。原子比较期望修订并写入或删除。冲突时明确拒绝且不修改数据 | 在真实宿主验证变量变更预览、确认、一次性撤销与冲突恢复。输出仍留在本地 |
| B · 可核验保存 | 包含 A。写入时原子关联操作 ID，可单独查询该次写入的回读和持久化结果，等待可取消 | 验证确认提交、等待保存、重新核对会话与权限、最多一次调用输出回调的完整流程 |

两档都是织谱启用“**保存成功后再派发**”所需的条件。若目前只支持 A，请如实声明 A，B 可后续补足。现有扩展可继续使用原接口。无需在 Loom 中实现世界书逻辑、工作流解释器、变量作用域、聊天派发、模型调用或任意文件访问。

**建议优先交付的最小范围**　一个扩展自有键、有限 JSON 值、同一权威运行时内的并发调用。暂不要求多键事务、多设备锁、任意历史版本查询或永久回执库。若多个页面可同时写同一后端，必须说明一致性边界，见第 5 节。

## 2. 已核对的现状与问题

| 0.52.0 核对位置 | 当前行为 | 待补缺口 |
|---|---|---|
| `Loom Core/capabilities.js` 的 `createClient` 与能力执行上下文 | 提供受生命周期约束的 `getState`、`setState`、`deleteState`，通过 Core 操作扩展自有状态 | 缺少可供调用者核对的修订与条件写入 |
| `Loom Core/index.js` 的 `setState`、`deleteState`、`saveStateSnapshot` | 更新内存注册表后调用快照存储。保存异常可被捕获并警告，原写入仍可能返回新值 | 写后立即读取可能看到新值，调用者仍无法知道保存是否成功 |
| `Loom Host/index.js` 的 `createStateStore`、`saveSettings` | 按扩展保存整份设置快照，调用 `saveSettingsDebounced` 排队保存 | 当前接口没有把某一次修改与独立的保存完成证据关联 |

**可复现的三个场景**

1. 两个控制器都从值 7 开始。甲要改成 8，乙要改成 9。两个控制器若各自先检查再写，乙可能覆盖甲。把比较和写入放在同一个权威操作内，只允许一个成功。
2. 甲预览时读到 7，期间乙依次写入 8、7。若只比较内容，甲的旧确认仍会通过。修订号必须能识别这两次变化，通常称为 ABA 问题。
3. 隔离测试中让状态存储的 `save` 抛错，Core 仍可能回读到 8。若据此发出依赖这次修改的输出，重新加载后可能只剩 7。旧值回填也可能覆盖第三方新修改。需能表达“运行时已变，持久化未确认”。

## 3. 对外契约建议

沿用 `createCapabilityClient(extensionId)` 的所有者和生命周期。建议增加按键取得提供者的可选入口，例如 `client.openVersionedState(key)`。**这是建议名称，并非 Loom 0.52.0 已有接口**。也可提供等价的客户端方法，由织谱封装为以下接口。

```ts
type Json = null | boolean | number | string | Json[] | { [name: string]: Json }
type Payload = { present: true, value: Json } | { present: false, value: null }
type ReceiptQuery = { operationId: string, revision: number }
type Receipt = ReceiptQuery & {
  contractVersion: 1
  readback: boolean
  durable: boolean
}
type RevisionHost =
  | {
      contractVersion: 1
      read(): number
      commit(expectedRevision: number, payload: Payload): number
    }
  | {
      contractVersion: 2
      read(): number
      commit(expectedRevision: number, payload: Payload, operationId: string | null): number
      readReceipt(query: ReceiptQuery, signal: AbortSignal): Receipt | Promise<Receipt>
    }
```

### 3.1 发现、读取与提交

- 入口缺失、明确返回不支持或遇到未知版本时，扩展关闭依赖该能力的功能。只有声明第 2 版且当前存储后端能提供对应保证时，才进入 B。不要仅凭 Loom 版本号或方法名称判断。
- 使用 `client.getState(key)` 读取分离的值。提供者与此读取必须指向**同一份权威状态**。当前织谱按“读取修订 → 读值 → 再读修订”取得快照，两次修订不同则放弃。若 Loom 提供一致快照接口，也可由织谱适配。
- `read()` 和 `commit()` 在现有织谱契约中同步返回非负安全整数。每次成功提交返回严格更大的修订，允许跳号。达到上限时拒绝新写入，禁止回绕或重复使用。不要同步阻塞浏览器等待网络或落盘。若后端只能异步完成条件提交，请说明异步接口及取消语义，织谱将另作适配。不得将 Promise 或排队编号当作提交后的修订。
- `present: true` 保存有限 JSON 值，包括 JSON 的 `null`。`present: false, value: null` 删除键，之后旧接口读到 `undefined`。删除后保留足以拒绝旧写入的修订信息。输入、返回和存储相互隔离，不允许调用者通过修改对象引用绕过修订。
- 在同一不可分割的操作内，完成身份与参数检查、比较期望修订、替换值或删除、推进修订、关联本次操作 ID。提交返回后，当前运行时能读取新状态。若期望修订过期，抛出带自有数据属性 `code: 'HOST_REVISION_CONFLICT'` 的错误。**仅在确认未写入时**报告此错误。
- 旧 `setState`、`deleteState`、能力执行上下文、加载或回滚、快照恢复等可改变同一键的路径都应推进同一修订，或使旧提供者失效。同值成功写入也推进修订。若旧接口允许可变引用，需对纳入版本控制的键隔离引用或明确拒绝未受控写入。

### 3.2 操作标识和持久化回执

- 织谱在有变量变更且有待派发输出时传入新 UUID 字符串。无输出的写入、撤销和补偿传 `null`，仍推进修订，不能复用旧回执。本次操作 ID 由可信扩展代码生成，工作流输入不能自行声明保存成功。
- 第 2 版提交时将操作标识、键的存在性、值、新修订绑定到同一次运行时提交。持久化时应保存相应关联信息或等价的可验证记录。相同操作 ID 不能对应两次不同提交。若支持重试，应在声明的有效窗口内拒绝重复 ID 或幂等返回原结果，不产生第二次效果。织谱不会自动重试未知结果。
- `readReceipt({ operationId, revision }, signal)` 在同一账户、扩展、键与有效生命周期内查询。允许等待，可在保存失败、记录过期或操作被后续快照合并覆盖时明确拒绝。等待应有上限，取消只终止等待，不撤销已提交的数据。
- `readback: true` 表示已核实本次操作对应的修订及写入结果。`durable: true` 表示权威持久层已确认这一版可以按后端声明的保存语义恢复，例如实际保存完成后从独立读取路径查到对应的操作和修订。仅调度保存、延迟结束、内存回读、没有抛错或另一笔保存成功均不构成证明。请明确后端承诺的故障范围。
- 正向回执须同时匹配操作 ID、修订且两项确认均为真。若合并保存只落下新版，不能给被跳过的旧版补发成功回执。存储可以只保留最新可验证记录，旧查询返回已失效即可。
- 当前织谱适配器严格检查字段。宿主提供者版本为 1 或 2，回执格式独立为 1。回执只取下列五个字段，不带正文、状态值或宿主错误详情。Loom 若另带诊断信息，由适配层挑选字段后再交付。

```json
{
  "contractVersion": 1,
  "operationId": "07ac8510-8195-4c7b-b06e-b49f5a4327ba",
  "revision": 42,
  "readback": true,
  "durable": true
}
```

## 4. 最小联调用例

以下代码运行于**隔离测试账户**。准备同一测试扩展的两个有效客户端 `a` 和 `b`，使用可丢弃的新键。按实际 API 名称适配 `openVersionedState` 即可。成功路径中的 `assert` 失败应使测试失败。示例只写测试键，不触发模型或聊天行为。

```js
async function checkVersionedState(a, b, signal) {
  const assert = (ok, label) => { if (!ok) throw new Error(label) }
  const key = 'probe-' + crypto.randomUUID()
  const x = a.openVersionedState(key)
  const y = b.openVersionedState(key)
  assert([1, 2].includes(x.contractVersion) &&
    x.contractVersion === y.contractVersion, 'provider version')
  const hasReceipt = x.contractVersion === 2
  const write = (host, rev, value, id = null) => {
    const payload = value === undefined
      ? { present: false, value: null } : { present: true, value }
    return hasReceipt ? host.commit(rev, payload, id) : host.commit(rev, payload)
  }
  const rejectStale = (rev, value) => {
    const before = x.read()
    let conflict = false
    try { write(y, rev, 99) }
    catch (error) { conflict = error.code === 'HOST_REVISION_CONFLICT' }
    assert(conflict && x.read() === before && a.getState(key) === value, 'stale write')
  }
  const r0 = x.read()
  assert(Number.isSafeInteger(r0) && r0 >= 0 && r0 === y.read(), 'initial revision')
  const r1 = write(x, r0, 7)
  assert(r1 > r0 && y.read() === r1 && b.getState(key) === 7, 'shared state')
  rejectStale(r0, 7)
  const r2 = write(y, r1, 8)
  const operationId = crypto.randomUUID()
  const r3 = write(x, r2, 7, operationId)
  assert(r3 > r2 && r2 > r1, 'monotonic')
  rejectStale(r1, 7)
  if (hasReceipt) {
    const receipt = await x.readReceipt({ operationId, revision: r3 }, signal)
    assert(receipt.contractVersion === 1 && receipt.operationId === operationId &&
      receipt.revision === r3 && receipt.readback === true && receipt.durable === true &&
      y.read() === r3 && b.getState(key) === 7, 'exact receipt')
  }
  const r4 = write(y, r3, undefined)
  assert(r4 > r3 && a.getState(key) === undefined, 'delete')
  const r5 = write(x, r4, null)
  assert(r5 > r4 && b.getState(key) === null, 'stored null')
  rejectStale(r3, null)
  b.deleteState(key)
  assert(x.read() > r5 && a.getState(key) === undefined, 'legacy delete')
  return { level: hasReceipt ? 'B' : 'A', passed: true }
}
```

此例验证一次正常回执和条件写入。还需通过下表的独立重开、故障与隔离测试，才能确认真实持久化能力。请使用有界的 `AbortSignal`，并记录超时值。

## 5. 集成边界和兼容方案

| 模块 | 建议职责与检查点 |
|---|---|
| Core | 在现有状态入口统一管理修订。明确哪些键支持版本化，检查直接调用和能力上下文两条写入路径。处理扩展停用、卸载、保留数据重装、激活失败回滚和存储切换 |
| Host / 持久层 | 明确提交与实际保存之间的边界。保证旧快照迟到不能覆盖更新的持久版本。整份扩展快照保存时，回执必须能核对到特定键和修订。若依赖 ST 新接口或服务端支持，请列出缺口并保持 A 档 |
| 客户端与开发文档 | 提供能力发现、版本、错误及取消约定。说明后端范围、时限、回执保留窗口、容量、降级方式与旧版数据迁移。若有类型声明，同步更新 |
| Loom UI | 核查后台状态、生命周期与管理界面兼容。无需新增织谱专用控件，避免把 UI 本地 `setState` 与扩展持久状态混用 |
| 织谱 | 负责预览、用户确认、业务授权、会话核对、主动请求回执和输出回调。回执失败时不发出输出，不擅自回滚已提交的值 |

- **作用域**　账户、扩展所有者和键由受控上下文确定。调用方不能通过传入其他所有者 ID、猜测操作 ID 或复用旧句柄读取他人状态。切换账户、撤销权限、停用扩展后，旧句柄和等待均失效。诊断只需错误码、修订、操作标识与必要状态，不记录变量正文。
- **重启与多写入者**　持久版本应随相应数据一起恢复。若修订仅在本次运行时有效，重开必须使旧句柄和旧回执彻底失效，禁止重用旧数值产生假匹配。单页面内存序列号只证明本页面内的顺序。若多个标签页、设备或后台进程共享同一后端，需要后端条件写入或有效的单写者协调，超出可保证范围时应拒绝或明确降级。
- **旧数据和回退**　保留 `getState/setState/deleteState` 的既有签名与返回语义。修订和回执元数据由 Loom 管理，不在扩展业务 JSON 中注入字段。旧库无元数据时按现有值建立初始视图，加载失败不得以空对象覆盖。若需调整存储布局，请提供升级前备份、保留数据卸载与降级恢复演练。
- **性能与资源**　优先利用现有存储边界。允许批量、合并和异步保存，不能把成功回执错误转移给另一笔操作。限制等待者与回执记录的数量、生命周期和额外内存。不要为每次读取同步请求磁盘。无需指定 SQLite 或固定数据库。

### 错误与调用方行为

除条件冲突码外，其他名称均为建议，可由适配器映射。

| 情况 | 建议结果 | 织谱处理 |
|---|---|---|
| 期望修订过期，确定未写入 | `HOST_REVISION_CONFLICT` | 拒绝旧确认，重新读取并预览 |
| 不支持能力、存储未就绪或旧值未知 | `UNSUPPORTED` / `STATE_UNAVAILABLE` | 停止依赖该能力的操作，不初始化覆盖 |
| 输入无效、修订溢出、重复 ID | 明确错误，原值及修订不变 | 修正输入或重新核对，不猜测成功 |
| 提交中断，不能确定是否已写 | `HOST_COMMIT_FAILED` 等不确定错误 | 保留现场，核对版本并进入恢复，不冒充冲突 |
| 保存失败、过期或证据不足 | 明确拒绝、`durable: false` 或 `readback: false` | 仍可提示运行时状态已改变，禁止派发 |
| 超时、取消、权限丢失或扩展停用 | 拒绝并清理等待资源 | 作废旧请求，迟到回执不得触发输出 |

## 6. 验收矩阵

每项记录运行环境、实际后端、触发步骤、期望与实测结果。测试替身可验证分支，真实保存证据须来自实际支持的宿主。

| 编号 | 操作 | 通过条件 |
|---|---|---|
| A01 | 旧版状态不含修订，读取后从两个客户端访问同一键 | 旧值保留。读操作不产生新业务写入。两端修订一致 |
| A02 | 甲乙持同一修订同时提交，另在校验后、提交前插入一次写入 | 仅一个条件写入成功。过期方收到冲突，不能更改值、修订或回执 |
| A03 | 依次写入 7、8、7，再用第一次读到的修订提交。另测同值写入 | 旧修订失效。同值成功写入同样推进修订 |
| A04 | 保存 null、删除、重建，混用旧接口及能力上下文写入 | 缺失与 null 可区分，所有真实变更都使旧修订失效 |
| A05 | 修改传入对象和返回对象，传入非法修订或不可接受的载荷 | 不能绕过提交改变权威值，拒绝的提交无副作用 |
| A06 | 账户切换、停用重开、保留数据更新、加载或激活失败、卸载 | 不串账户或扩展，旧句柄不能操作新实例，旧值未知时不覆盖 |
| B01 | 同一提交写入值、修订及 ID，取得成功回执，再关闭并独立重开实际存储 | 新读取路径取得相同状态与可核验证据。附保存完成、重新加载的实测结果 |
| B02 | 保存排队后失败、后端拒绝或请求超时，内存仍能读到新值 | 不签发正向回执。原值、新值和恢复状态有可解释结果 |
| B03 | 使用错误 ID、错误修订、不同键或不同扩展查询，重复使用同一 ID | 不能获得另一笔写入的有效确认，不能重复生效或泄漏状态 |
| B04 | 连续提交、合并保存、逆序完成，等待期间再写入或撤销 | 未保存的中间版不能借用末版回执。迟到保存不会覆盖新版。旧输出不派发 |
| B05 | 等待前取消、等待中取消、停用、注销再重开，随后返回迟到回执 | 请求结束、监听释放，不产生额外写入或输出 |
| B06 | 相同扩展两个键交错写入，另测最后一个键删除和进程重开 | 无快照丢失、无跨键误确认，删除后不能复活旧值或重用旧凭证 |
| B07 | 在声明支持的多页面或多进程范围竞争写入 | 已承诺的一致性成立。超出支持范围时有可观察的拒绝或降级，不能虚报成功 |

**织谱侧联验**　从 `variableStoreV1` 的预览、确认、回读到独立请求回执。成功时仅派发一次。期间切换聊天、改变授权、修改变量、撤销、重复请求或返回旧回执，均不得派发。回执仅覆盖本次变量写入，不证明世界书、聊天记录、其他扩展或回调产生的外部效果已保存。

## 7. 请交付和反馈的内容

1. 可联调的 Loom 构建版本、公开接口和最小样例。请标明支持 A 还是 B，以及适用的 ST 版本和存储后端。
2. 底层保存确认依赖什么事件或返回值，如何关联到某一操作与修订，合并保存与失败重试如何判定。若缺少底层确认，请列出待补宿主接口。
3. 修订有效范围、跨页或跨进程保证、过期和取消语义、兼容迁移与回滚步骤，以及上述验收结果和未验证项。
4. 若接口形态不同，请给出发现、读取、条件提交、回执查询及冲突处理的对应关系。特别标注提交是否异步，方便织谱调整适配层。

织谱侧已有私有实验契约与独立测试，可按需对照 `core/workflow-v2-host.js`、`core/workflow-v2-dispatch.js`、`adapter/workflow-v2-commit.js`、`adapter/workflow-v2-delivery.js` 和 `tests/workflow-v2-delivery.test.mjs`。现有临时数据库测试仅证明协议可联验，不能代替 Loom 实际后端验收。
