import { ENTRY_FIELD_DEFINITIONS, ENTRY_PATCH_PROPERTIES, applyEntryPatch } from './world-entry-fields.js';

export { ENTRY_FIELD_DEFINITIONS, applyEntryPatch };
const groupLabels = { basic: '基本与其它', matching: '触发与匹配', injection: '注入位置与角色', recursion: '递归连锁与时序', grouping: '分组与概率', filters: '筛选与其它' };
const basicLabels = { comment: '条目名称 / 备注', content: '条目完整内容', enabled: '启用条目' };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isList = field => ['string[]', 'strings', 'array'].includes(field.type);
const isJson = field => ['object', 'json'].includes(field.type);
const isNumber = field => ['number', 'integer'].includes(field.type);
function initialValue(entry, field) {
    if (field.key === 'enabled') return entry.disable !== true;
    return entry[field.native] ?? (field.nullable ? null : field.default ?? (field.type === 'boolean' ? false : isList(field) ? [] : isJson(field) ? {} : isNumber(field) ? 0 : ''));
}
function format(value, field) {
    if (value === null) return '';
    if (field.legacyBoolean && typeof value === 'boolean') return value ? '1' : '0';
    if (isList(field)) return Array.isArray(value) ? value.join('\n') : '';
    if (isJson(field)) return JSON.stringify(value, null, 2);
    return field.type === 'boolean' ? Boolean(value) : String(value);
}
function validateValue(value, schema) {
    if (value === null && Array.isArray(schema.type) && schema.type.includes('null')) return;
    const type = Array.isArray(schema.type) ? schema.type.find(type => type !== 'null') : schema.type;
    if (type === 'object') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要 JSON 对象');
        for (const key of schema.required || []) if (!Object.hasOwn(value, key)) throw new Error('缺少 ' + key);
        for (const [key, item] of Object.entries(value)) {
            if (!schema.properties?.[key] && schema.additionalProperties === false) throw new Error('不支持属性 ' + key);
            if (schema.properties?.[key]) validateValue(item, schema.properties[key]);
        }
    } else if (type === 'array') {
        if (!Array.isArray(value)) throw new Error('需要数组');
        for (const item of value) if (schema.items) validateValue(item, schema.items);
    } else if (type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== type) throw new Error('类型应为 ' + type);
    if (schema.enum && !schema.enum.includes(value)) throw new Error('请选择支持的选项');
}
function parse(raw, field) {
    if (raw === null && field.nullable) return null;
    if (field.type === 'boolean') return raw === true || raw === 'true';
    if (isNumber(field)) {
        if (String(raw).trim() === '') throw new Error('请输入数值');
        const value = Number(raw);
        if (!Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))) throw new Error('请输入有效' + (field.type === 'integer' ? '整数' : '数值'));
        if (field.min !== undefined && value < field.min) throw new Error('不能小于 ' + field.min);
        if (field.max !== undefined && value > field.max) throw new Error('不能大于 ' + field.max);
        return value;
    }
    if (isList(field)) return String(raw).split(/\r?\n/).filter(line => line.trim() !== '');
    if (isJson(field)) {
        let value; try { value = JSON.parse(raw); } catch { throw new Error('请输入有效 JSON'); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请输入 JSON 对象');
        return value;
    }
    return String(raw);
}
export function createEntryDraft(entry) {
    const values = {}, baseline = {};
    for (const field of ENTRY_FIELD_DEFINITIONS) {
        const value = initialValue(entry, field);
        values[field.key] = value === null ? null : format(value, field);
        baseline[field.key] = values[field.key];
    }
    return { values, baseline };
}
export function draftPatch(draft) {
    const patch = {}, errors = {};
    if (!draft) return { patch, errors, dirty: false };
    for (const field of ENTRY_FIELD_DEFINITIONS) {
        const raw = draft.values[field.key];
        if (equal(raw, draft.baseline[field.key])) continue;
        try {
            const value = parse(raw, field);
            validateValue(value, ENTRY_PATCH_PROPERTIES[field.key]);
            // Equivalent formatting (e.g. 04) must not produce a write either.
            let original; try { original = parse(draft.baseline[field.key], field); } catch { original = Symbol(); }
            if (!equal(value, original)) patch[field.key] = value;
        } catch (error) { errors[field.key] = field.label + '：' + error.message; }
    }
    return { patch, errors, dirty: Object.keys(patch).length > 0 || Object.keys(errors).length > 0 };
}

/** One native input per common setting; only structured filters use JSON. */
export function mountEntryEditor(parent, changed) {
    const doc = parent.ownerDocument, controls = new Map(), groups = new Map();
    const el = (tag, text, into) => { const node = doc.createElement(tag); if (text) node.textContent = text; into.append(node); return node; };
    const ordered = [...ENTRY_FIELD_DEFINITIONS].sort((a, b) => Number(Boolean(basicLabels[b.key])) - Number(Boolean(basicLabels[a.key])));
    for (const field of ordered) {
        let into = parent;
        if (!basicLabels[field.key]) {
            const name = field.group || '其它设置';
            if (!groups.has(name)) { const details = el('details', '', parent); details.className = 'loom-wbm-settings'; el('summary', groupLabels[name] || name, details); groups.set(name, el('div', '', details)); }
            into = groups.get(name);
        }
        const wrap = el('label', field.key === 'enabled' ? '启用' : field.label, into);
        let node;
        const multi = isList(field) && field.items?.enum;
        const choices = field.options || (multi ? field.items.enum.map(value => ({value, label: ({normal:'普通生成',continue:'继续',impersonate:'代写用户',swipe:'滑动重生成',regenerate:'重新生成',quiet:'静默生成'})[value] || value})) : null);
        if (choices || (field.type === 'boolean' && field.nullable)) {
            node = el('select', '', wrap);
            if (multi) { node.multiple = true; node.size = Math.min(6, choices.length); }
            if (field.nullable) { const option = el('option', '继承全局设置', node); option.value = ''; }
            for (const item of choices || [{ value: true, label: '是' }, { value: false, label: '否' }]) {
                const value = typeof item === 'object' ? item.value : item;
                const option = el('option', typeof item === 'object' ? item.label : String(item), node); option.value = String(value);
            }
        } else if (field.type === 'boolean') {
            wrap.className = 'loom-wbm-check'; node = el('input', '', wrap); node.type = 'checkbox';
        } else {
            node = el(field.key === 'content' || isList(field) || isJson(field) ? 'textarea' : 'input', '', wrap);
            if (isNumber(field)) { node.type = 'number'; node.step = field.type === 'integer' ? '1' : 'any'; if (field.min !== undefined) node.min = field.min; if (field.max !== undefined) node.max = field.max; }
            if (node.tagName === 'TEXTAREA') node.rows = field.key === 'content' ? 8 : 3;
        }
        node.setAttribute('aria-label', basicLabels[field.key] || field.label); node.dataset.field = field.key;
        let inherit = null;
        if (field.nullable && node.tagName !== 'SELECT') {
            inherit = el('select', '', wrap); inherit.setAttribute('aria-label', field.label + '继承方式');
            for (const [value, label] of [['inherit', '继承全局设置'], ['custom', '自定义']]) { const option = el('option', label, inherit); option.value = value; }
        }
        if (isList(field)) el('small', multi ? '可选择多项；不选则不限制生成类型。' : '每行一项；正则表达式中的逗号保持原样。', wrap);
        if (isJson(field)) el('small', field.key === 'characterFilter' ? 'JSON 对象，例如 {"isExclude":false,"names":["角色文件标识（去扩展名）"],"tags":[]}；需要 isExclude、names、tags 三项，tags 填标签 ID。' : 'JSON 对象；仅修改确认了解的属性，其余属性请保留。', wrap);
        const error = el('small', '', wrap); error.className = 'loom-wbm-field-error'; error.id = 'loom_wbm_error_' + field.key; node.setAttribute('aria-describedby', error.id);
        const change = () => changed(field.key, multi ? [...node.selectedOptions].map(option => option.value).join('\n') : inherit?.value === 'inherit' || (field.nullable && node.tagName === 'SELECT' && node.value === '') ? null : node.type === 'checkbox' ? node.checked : node.value);
        node.addEventListener('input', change); node.addEventListener('change', change);
        inherit?.addEventListener('change', () => { node.disabled = inherit.value === 'inherit'; change(); });
        controls.set(field.key, { node, inherit, error, field });
    }
    return {
        sync(draft, saving = false) {
            const errors = draftPatch(draft).errors;
            for (const [key, { node, inherit, error, field }] of controls) {
                const raw = draft?.values[key];
                if (node.type === 'checkbox') node.checked = raw === true;
                else {
                    const value = raw === null || raw === undefined ? '' : String(raw);
                    // Preserve unrecognized old enum values until explicitly changed.
                    if (node.tagName === 'SELECT' && !node.multiple && value !== '' && ![...node.options].some(option => option.value === value)) { const option = el('option', '原值：' + value, node); option.value = value; }
                    if (node.multiple) {
                        const selected = value.split('\n').filter(Boolean);
                        for (const item of selected) if (![...node.options].some(option => option.value === item)) { const option = el('option', '原值：' + item, node); option.value = item; }
                        for (const option of node.options) option.selected = selected.includes(option.value);
                    }
                    else node.value = value;
                }
                if (inherit) { inherit.value = raw === null ? 'inherit' : 'custom'; inherit.disabled = !draft || saving; }
                node.disabled = !draft || saving || Boolean(inherit && raw === null);
                error.textContent = errors[key] || ''; node.setAttribute('aria-invalid', String(Boolean(errors[key])));
            }
        },
        validate(draft) {
            const result = draftPatch(draft);
            for (const [key, { node, error }] of controls) { error.textContent = result.errors[key] || ''; node.setAttribute('aria-invalid', String(Boolean(result.errors[key]))); }
            return result;
        },
    };
}
