# 原生世界书条目设置覆盖

管理器0.4.1的自注册worlds.entry.update能力与UI共用包内[字段定义](./world-entry-fields.js)，覆盖原生模板39项及角色筛选characterFilter，共40项。无需修改Loom Host，原版Host create/update保持8字段。按SillyTavern [release world-info.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/world-info.js)及1.19.1模板/控件核对。

| 分组 | 支持的设置 / patch key |
| --- | --- |
| 基本 | 备注comment、正文content、启用enabled、主关键词keys、常驻constant、使用备注addMemo |
| 触发匹配 | 副关键词secondaryKeys、启用副关键词selective、逻辑selectiveLogic、向量vectorized、扫描深度scanDepth、区分大小写caseSensitive、完整词matchWholeWords |
| 注入 | 位置position、角色role、深度depth、顺序order、出口outletName、忽略预算ignoreBudget |
| 递归与时序 | 不被递归触发excludeRecursion、阻止后续递归preventRecursion、递归层级delayUntilRecursion、黏性sticky、冷却cooldown、延迟delay |
| 分组概率 | 概率probability、启用概率useProbability、包含组group、覆盖groupOverride、权重groupWeight、组评分useGroupScoring |
| 筛选与扫描来源 | 用户设定matchPersonaDescription、角色描述matchCharacterDescription、性格matchCharacterPersonality、角色深度提示matchCharacterDepthPrompt、场景matchScenario、创作者备注matchCreatorNotes、自动化automationId、生成类型triggers、角色/标签characterFilter |

## 枚举与继承
- position：0角色定义前、1角色定义后、2作者注释前、3作者注释后、4聊天指定深度、5示例前、6示例后、7指定出口。role：0 System、1 User、2 Assistant。selectiveLogic：0 AND ANY、1 NOT ALL、2 NOT ANY、3 AND ALL。
- scanDepth/caseSensitive/matchWholeWords/useGroupScoring/sticky/cooldown/delay支持null。保留原生继承/未设置语义，界面可选继承或自定义。characterFilter可用null清除筛选。
- delayUntilRecursion接受非负整数，也兼容旧格式布尔值；未修改时保留原始格式。
- triggers使用生成类型多选，允许normal/continue/impersonate/swipe/regenerate/quiet，不选即不限制生成类型。关键词每行一个，正则中的逗号不会拆开。
- characterFilter使用JSON对象，已知结构为isExclude:boolean、names:string[]、tags:string[]；names是原生角色文件标识（通常为去除头像扩展名的文件名），tags是标签ID。必须按宿主标识填写，显示名称不保证匹配。

## 保存与边界
- keys→key、secondaryKeys→keysecondary、enabled→反转disable，其余字段保留原名。UID/hash/displayIndex等身份/内部字段不允许编辑；不存在独立原生filters设置，未知插件filters仍保留但不加入可写白名单。
- 仅提交用户实际更改值，不用表单默认值覆盖原始缺失字段；没有改动时不写入。保存前克隆原书，错误保留草稿，避免本扩展提前污染宿主返回的读取对象。酒馆saveWorldInfo本身可能先更新缓存再请求网络，本扩展不保证网络失败时宿主内部缓存回滚，也无法加强宿主未检查的HTTP状态。
- 没有备注/名称时标题回退主关键词、副关键词、UID，名称排序使用显示标题，不改原comment。
- 支持原生条目设置，不等于复刻整个原生管理页：全局预算/全局扫描设置/激活世界书与角色聊天绑定、导入导出、新建删除等本轮未增加管理器入口；Host既有create/remove能力保留。原生引擎负责触发语义。
- 向量匹配、自动化和指定出口依赖宿主版本与相关扩展；保存成功只代表字段已写入，不保证相关外部功能已启用。
- 并发仍是最后写入者覆盖，未引入修订号；不同页面同时编辑请先刷新。手机布局与输入法实际遮挡/绘制须在真机酒馆复核，DOM测试不能替代视觉验收。
