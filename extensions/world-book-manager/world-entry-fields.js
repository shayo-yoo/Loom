/**
 * Browser-only native world-entry contract. No Core or DOM dependencies.
 * Sources (checked 2026-12-13): SillyTavern release and 1.19.1 public/scripts/world-info.js
 * newWorldInfoEntryDefinition/newWorldInfoEntryTemplate, world_info_position,
 * world_info_logic, public/scripts/constants.js GENERATION_TYPE_TRIGGERS,
 * and public/index.html native entry controls.
 * https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/world-info.js
 * https://github.com/SillyTavern/SillyTavern/blob/1.19.1/public/scripts/world-info.js
 * null preserves native inheritance/absence semantics; missing patch keys never write.
 * delayUntilRecursion additionally accepts native legacy booleans (true = level 1).
 * characterFilter is absent from new-entry defaults; null clears that optional filter.
 * Other vendor fields (including filters) survive load/save but cannot be raw patched.
 */
const field = (key, label, type, group, defaultValue, extra = {}) => ({
    key, native: key, label, type, group, default: defaultValue, ...extra,
});
const strings = { type: 'string' };
const options = labels => labels.map((label, value) => ({ value, label }));

export const ENTRY_FIELD_DEFINITIONS = [
    field('keys', '主关键词', 'array', 'basic', [], { native: 'key', items: strings }),
    field('secondaryKeys', '副关键词', 'array', 'matching', [], { native: 'keysecondary', items: strings }),
    field('comment', '备注 / 名称', 'string', 'basic', ''),
    field('content', '内容', 'string', 'basic', ''),
    field('enabled', '启用', 'boolean', 'basic', true, { native: 'disable' }),
    field('constant', '常驻', 'boolean', 'basic', false),
    field('vectorized', '向量匹配', 'boolean', 'matching', false),
    field('selective', '启用副关键词', 'boolean', 'matching', true),
    field('selectiveLogic', '副关键词逻辑', 'integer', 'matching', 0, { options: options(['AND ANY', 'NOT ALL', 'NOT ANY', 'AND ALL']) }),
    field('addMemo', '使用备注', 'boolean', 'basic', false),
    // Keep the established signed integer order API; native imports can exceed UI bounds.
    field('order', '顺序 / 优先级', 'integer', 'injection', 100),
    field('position', '注入位置', 'integer', 'injection', 0, { options: options(['角色定义之前', '角色定义之后', '作者注释之前', '作者注释之后', '聊天指定深度', '示例消息之前', '示例消息之后', '指定出口']) }),
    field('role', '注入角色', 'integer', 'injection', 0, { options: options(['System', 'User', 'Assistant']) }),
    field('depth', '注入深度', 'integer', 'injection', 4, { min: 0, max: 1000 }),
    field('outletName', '出口名称', 'string', 'injection', ''),
    field('ignoreBudget', '忽略预算', 'boolean', 'injection', false),
    field('excludeRecursion', '不被递归触发', 'boolean', 'recursion', false),
    field('preventRecursion', '阻止后续递归', 'boolean', 'recursion', false),
    field('delayUntilRecursion', '延迟至递归层级', 'integer', 'recursion', 0, { min: 0, legacyBoolean: true }),
    ...[['sticky', '黏性消息数'], ['cooldown', '冷却消息数'], ['delay', '延迟消息数']].map(([key, label]) => field(key, label, 'integer', 'recursion', null, { nullable: true, min: 0, max: 999999 })),
    field('probability', '触发概率 (%)', 'number', 'grouping', 100, { min: 0, max: 100 }),
    field('useProbability', '启用概率', 'boolean', 'grouping', true),
    field('group', '包含组', 'string', 'grouping', ''),
    field('groupOverride', '组优先覆盖', 'boolean', 'grouping', false),
    field('groupWeight', '组权重', 'number', 'grouping', 100, { min: 1, max: 999999 }),
    field('useGroupScoring', '组评分', 'boolean', 'grouping', null, { nullable: true }),
    field('scanDepth', '扫描深度', 'integer', 'matching', null, { nullable: true, min: 0, max: 1000 }),
    field('caseSensitive', '区分大小写', 'boolean', 'matching', null, { nullable: true }),
    field('matchWholeWords', '匹配完整单词', 'boolean', 'matching', null, { nullable: true }),
    ...[['matchPersonaDescription', '扫描用户设定'], ['matchCharacterDescription', '扫描角色描述'], ['matchCharacterPersonality', '扫描角色性格'], ['matchCharacterDepthPrompt', '扫描角色深度提示'], ['matchScenario', '扫描场景'], ['matchCreatorNotes', '扫描创作者备注']].map(([key, label]) => field(key, label, 'boolean', 'filters', false)),
    field('automationId', '自动化 ID', 'string', 'filters', ''),
    field('triggers', '生成类型筛选', 'array', 'filters', [], { items: { type: 'string', enum: ['normal', 'continue', 'impersonate', 'swipe', 'regenerate', 'quiet'] } }),
    { key: 'characterFilter', native: 'characterFilter', label: '角色 / 标签筛选', type: 'object', group: 'filters', nullable: true,
        properties: { isExclude: { type: 'boolean' }, names: { type: 'array', items: strings }, tags: { type: 'array', items: strings } },
        required: ['isExclude', 'names', 'tags'], additionalProperties: false },
];

export const ENTRY_PATCH_PROPERTIES = Object.fromEntries(ENTRY_FIELD_DEFINITIONS.map(definition => {
    const schema = { type: definition.nullable ? [definition.type, 'null'] : definition.legacyBoolean ? [definition.type, 'boolean'] : definition.type };
    if (definition.options) schema.enum = definition.options.map(option => option.value);
    if (definition.min !== undefined) schema.minimum = definition.min;
    if (definition.max !== undefined) schema.maximum = definition.max;
    for (const key of ['items', 'properties', 'required', 'additionalProperties']) {
        if (Object.hasOwn(definition, key)) schema[key] = definition[key];
    }
    return [definition.key, schema];
}));

export const WORLD_ENTRY_DEFAULTS = Object.fromEntries(ENTRY_FIELD_DEFINITIONS
    .filter(definition => Object.hasOwn(definition, 'default'))
    .map(definition => [definition.native, definition.key === 'enabled' ? !definition.default : structuredClone(definition.default)]));

// Exported metadata is shared by Host and UI; keep consumers from changing write policy.
function freezeTree(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}
freezeTree(ENTRY_FIELD_DEFINITIONS);
freezeTree(ENTRY_PATCH_PROPERTIES);
freezeTree(WORLD_ENTRY_DEFAULTS);

/** Apply an already schema-validated patch in place; return entry. Never write raw keys. */
export function applyEntryPatch(entry, patch) {
    for (const key of Object.keys(patch)) {
        if (!Object.hasOwn(ENTRY_PATCH_PROPERTIES, key)) throw new TypeError('Unknown world entry patch field: ' + key);
    }
    for (const definition of ENTRY_FIELD_DEFINITIONS) {
        if (!Object.hasOwn(patch, definition.key)) continue;
        entry[definition.native] = definition.key === 'enabled' ? !patch.enabled : structuredClone(patch[definition.key]);
    }
    return entry;
}
