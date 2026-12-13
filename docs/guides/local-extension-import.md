# 从 ZIP、文件夹或根目录多文件安装 Loom 扩展

Loom 自 0.45.0 自带普通扩展“本地扩展导入”（local-importer），本指南对应 0.46.1 的兼容修复。它负责系统文件选择、校验、保存和运行包；Core 不包含 ZIP 或文件管理业务。

## 使用

1. 刷新酒馆页面，从魔杖菜单或扩展设置打开 Loom 面板，找到“本地扩展导入”。若被停用，在原扩展管理区重新启用它。
2. 推荐点击“选择 ZIP（推荐）”，从系统文件管理器一次选择完整 ZIP，无需解压。支持目录的设备也可用“选择文件夹”；只有根目录文件的小包可用“多选根目录文件”，同时选择 manifest.json、入口和所有依赖文件。包含子目录的包应使用 ZIP 或保留相对路径的文件夹输入。
3. 查看名称、版本、ID、作者、依赖、声明权限、文件列表、SHA-256 指纹、外部模块地址和包兼容提示。预览只读取和解析，尚未执行包代码；变量资源路径会注明在运行时检查。
4. 点击“安装并运行”，将包安装到当前浏览器的 Loom 扩展列表中。仅状态为 active 才显示运行成功；缺少依赖时保留包并提示处理依赖，错误不会显示成已运行。需要的权限会显示紧凑提醒，点击“管理权限”后在对应扩展组按需授权；申请权限不等于已批准。同 ID 更新保留旧授权，新增权限默认关闭，见 [权限管理指南](permission-management.md)。
5. 下次刷新当前地址、当前浏览器中的同一酒馆账户，已启用包会从本地保存的字节重新装载。管理列表提供停用、启用、重新载入和“移除（含数据）”。

安装代码前确认来源可信。扩展与酒馆共享页面运行环境；校验与权限记录不能把不可信 JavaScript 变成安全代码。

## 包格式

```text
my-extension/
├── manifest.json
├── index.js
├── lib/
│   └── greeting.js
└── assets/
    └── greeting.txt
```

可以选整个目录，或把这些文件压缩成 ZIP。清单位于根部，或位于唯一的外层目录下；压缩时保留相对目录。包内文件名使用 UTF-8，按 Unicode NFC 统一比较。

```json
{
  "id": "my-local-greeter",
  "name": "本地问候示例",
  "version": "1.0.0",
  "author": "your-name",
  "entry": "index.js",
  "dependencies": [],
  "permissions": []
}
```

`id` 与作者使用字母、数字、点、下划线和短横线，开头必须是字母或数字；权限名还允许冒号。入口必须是包中存在的 `.js` 或 `.mjs`，省略时为 `index.js`；version 省略时为 `0.1.0`。ID 来自清单，目录名无需相同；仓库内 bundled 包仍要求目录名等于 ID。不要把函数、钩子或自报 contentHash 放入 JSON 清单。

入口例如：

```js
import { registerCapability } from '@loom/core';
import { greet } from './lib/greeting.js';

export default {
    activate({ id }) {
        registerCapability(id, {
            id: 'greet', name: '问候', contractVersion: 1, effects: ['pure'],
            input: { type: 'string' }, output: { type: 'string' },
            execute: name => greet(name),
        });
    },
};
```

辅助模块例如：

```js
export const greet = name => `你好，${name}`;
```

支持静态相对 import/export、循环模块、字面量 `import('./lib/tool.js')`，以及 `new URL(资源路径, import.meta.url)` 形式的包内文件资源引用。资源路径可写为字符串、变量、模板字符串或拼接表达式，例如下面几种写法：

```js
const path = './assets/greeting.txt';
const file = new URL(path, import.meta.url);
const icon = new URL(`./assets/${name}.png`, import.meta.url);
const text = new URL('assets/' + name + '.txt', import.meta.url);
```

路径按代码所在模块的目录定位，子模块可用 `../` 访问仍在包内的文件。字面量与不带变量的模板在预览时检查；计算得到的文件路径在运行时检查，不在预览时执行表达式。返回标准 URL 对象，可用于 fetch 或图片等资源。路径统一 NFC，支持百分号编码的文件名；二进制与作为资源读取的 JavaScript 保留原始字节。

`@loom/core` 指向当前 Loom 的公共模块；也可使用 globalThis.Loom 与 globalThis.LoomUI。显式 HTTP(S) 或宿主根路径的模块引用会在预览中列出，运行时仍需网络与 CORS 支持。

不支持 Node.js 的 require、node_modules 或裸 npm 包名。计算式 import、其它 import.meta 用法、CSS 中相对资源重写、任意 fetch('./资源') 均不能按包目录自动解析。资源 URL 必须指向包内实际文件，不支持目录基址、超出包根的路径、查询参数或片段；外部资源可直接使用其绝对地址。作者应使用上面的包内资源写法，或事先输出浏览器可用的 ESM 文件。只安装实际需要的运行产物，不导入整个开发仓库。


## 手机选择与常见错误

- 安卓文件管理器只允许选一个文件时，使用“选择 ZIP（推荐）”，一次选择完整压缩包。只选择 index.js 不能读取旁边未被选择的清单；浏览器不提供这种隐式访问。
- 若文件夹入口报告未提供相对路径，使用 ZIP。导入器会拒绝丢失目录信息的输入，避免把不同目录的同名文件混在一起。不支持目录或多选 API 的浏览器会禁用对应入口并提示 ZIP。
- 根目录多选只适用于所有运行文件都直接在同一根目录的小包；选择清单和入口仍须补齐其它依赖。缺清单、入口或资源时，提示会指出实际缺项。
- 旧版本出现“资源 URL 必须使用 new URL('相对文件', import.meta.url)”时，刷新已更新到 0.46.1 的 Loom 再选包。变量、模板和拼接形式现已支持；其它不兼容语法仍会给出具体错误。
- “安装到 Loom”保存的是浏览器包库，供当前账户刷新后恢复。它不会将一个 SillyTavern 原生插件或任意仓库 ZIP 自动转换为 Loom 包，也不写入服务器扩展目录；包格式仍须符合本指南。

## 更新与依赖

再次选择相同 ID、相同作者但内容不同的包，预览会显示“更新旧版本 → 新版本（保留数据）”；相同内容无需重装。任何文件或清单字节改变都会改变指纹，与 ZIP 压缩方式及外层目录无关。更换作者、与 URL/脚本/内置扩展 ID 冲突，均拒绝覆盖。

更新先校验并准备候选，再保存字节、启动扩展；正常导入、激活或存储失败时恢复旧包。扩展自有的可克隆状态和已有授权继续按原 ID 保留；这不等于撤回已提交的宿主写入或任意模块顶层副作用。如果旧包运行恢复也失败，会保留记录并报告恢复失败。

缺少硬依赖时包仍可保存，界面显示等待依赖。本地管理器在恢复时先装载全部启用包，再按依赖启动；安装其它本地包也会重新检查待启动包。通过原 URL 安装器补齐依赖后，请点击该本地包的“重新载入”。原有已 active 但降级的消费者恢复依赖健康状态时不会自动重跑 activate。

本地包由本地管理列表管理，原 URL 安装记录、脚本列表继续使用各自的入口。不要将运行期间的 blob URL 粘贴到 URL 安装器。

## 保存位置与限制

- 字节保存在浏览器 IndexedDB，按当前站点 origin 和真实酒馆账户的 handle + created 隔离。地址、端口、浏览器、浏览器用户配置或酒馆账户改变后看到的是独立包库；它不会同步到服务器、另一台电脑或浏览器。
- 清除站点数据、浏览器回收存储或使用临时浏览模式可能丢失包，请保留原始 ZIP/文件夹。包不会写到酒馆扩展目录或你的文档目录；Loom 的宿主实体文件存储需求仍未完成。
- 同账户同站点只能有一个页面管理本地包。其它页面会显示占用提示；关闭占用页后在原扩展管理区重新启用或重载 local-importer。
- 停用 local-importer 会卸载其本地包运行代次，保留包、状态和授权；重新启用恢复。无法中止的 import/异步模块工厂迟到后只清理自身入口，不会卸载较新的同 ID 实例。关闭会话等待已经开始的数据库事务完成；取消前已提交或正在提交的保存可能留待下次恢复，不承诺撤回它。
- 停用单个本地包保留字节、状态和授权。移除会删除该包以及该扩展 ID 对应的数据和授权。组件、能力等运行资源始终按 owner 清理。
- 支持单卷、未加密的 store/deflate ZIP；不支持 ZIP64、符号链接或特殊文件。上限 512 项、单文件 5 MiB、压缩包与解压后文件合计分别 20 MiB。忽略的 .git/Finder 元数据仍计入预算，node_modules 直接拒绝。非法路径、重复规范路径、损坏 CRC、大小异常或缺失入口均在执行前拒绝。
- 浏览器需支持 IndexedDB、Web Locks、Web Crypto、blob ESM 和原生追加 import map；deflate ZIP 还需 DecompressionStream('deflate-raw')。缺少 API 时显示错误；目录选择与系统对话框外观取决于设备和浏览器。0.46.1 的真实 Chromium 输入、390px 与其它平台未验证范围见 [本轮验收记录](../engineering-governance/history/recent/CHG-20261212-061.md)；初版历史验收见 [0.45 记录](../engineering-governance/history/recent/CHG-20261211-057.md)。

扩展开发接口见 [作者指南](writing-an-extension.md)，架构取舍见 [本地导入 ADR](../engineering-governance/decisions/ADR-20261211-003.md)。
