/**
 * Small, pure authoring helpers for the existing Loom UI node protocol.
 *
 * Every props/options object may contain node `key`, `className` and `style`.
 * They are moved to node fields and never forwarded as component props. Positional arguments
 * (text, label, title, options and binding values) take precedence over props.
 * Component-specific props are otherwise validated by the existing view engine.
 * These helpers do not mount views, call Host capabilities or persist state.
 */

import { copyNodeStyles } from './node-styles.js';

function requireObject(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`${name} must be an object.`);
    }
    return value;
}

function requireType(value, type, name) {
    if (typeof value !== type) {
        throw new TypeError(`${name} must be a ${type}.`);
    }
    return value;
}

function makeNode(component, props, children, on) {
    const { key, className, style, ...componentProps } = props;
    if (key !== undefined && !(
        (typeof key === 'string' && key !== '')
        || (typeof key === 'number' && Number.isFinite(key))
    )) {
        throw new TypeError('Node key must be a non-empty string or a finite number.');
    }
    const node = { component, props: componentProps };
    if (children !== undefined) {
        if (!Array.isArray(children)) throw new TypeError('Node children must be an array.');
        node.children = [...children];
    }
    if (on !== undefined) node.on = on;
    if (key !== undefined) node.key = key;
    return copyNodeStyles({ className, style }, node);
}

function text(value, props = {}) {
    return makeNode('text', {
        ...requireObject(props, 'Text props'),
        text: requireType(value, 'string', 'Text'),
    });
}

function button(label, onClick, props = {}) {
    return makeNode('button', {
        ...requireObject(props, 'Button props'),
        label: requireType(label, 'string', 'Button label'),
    }, undefined, { click: requireType(onClick, 'function', 'Button onClick') });
}

function boundControl(component, binding, props, valueProp, payloadProp, type, live = false) {
    requireObject(binding, 'Binding');
    const value = requireType(binding.value, type, 'Binding value');
    requireType(binding.set, 'function', 'Binding set');
    let componentProps = requireObject(props, `${component} props`);
    let event = 'change';
    if (live) {
        const { event: selectedEvent = 'change', ...rest } = componentProps;
        if (selectedEvent !== 'change' && selectedEvent !== 'input') {
            throw new TypeError('Binding event must be change or input.');
        }
        event = selectedEvent;
        componentProps = rest;
    }
    return makeNode(component, { ...componentProps, [valueProp]: value }, undefined, {
        [event]: envelope => binding.set(requireType(
            envelope?.payload?.[payloadProp], type, 'Binding event value',
        )),
    });
}

/**
 * Input/textarea default to the existing blur/change contract. Set
 * `{ event: 'input' }` for live edits; only that event is bound, so the
 * subsequent native change does not call the setter a second time.
 * Bindings are controlled: text fields/select require strings, toggle a boolean.
 */
export const nodes = Object.freeze({
    text,
    button,
    row(children, props = {}) {
        return makeNode('row', requireObject(props, 'Row props'), children);
    },
    column(children, props = {}) {
        return makeNode('column', requireObject(props, 'Column props'), children);
    },
    card(title, children, props = {}) {
        return makeNode('card', {
            ...requireObject(props, 'Card props'),
            title: requireType(title, 'string', 'Card title'),
        }, children);
    },
    input(binding, props = {}) {
        return boundControl('input', binding, props, 'value', 'value', 'string', true);
    },
    textarea(binding, props = {}) {
        return boundControl('textarea', binding, props, 'value', 'value', 'string', true);
    },
    toggle(label, binding, props = {}) {
        return boundControl('toggle', binding, {
            ...requireObject(props, 'Toggle props'),
            label: requireType(label, 'string', 'Toggle label'),
        }, 'checked', 'checked', 'boolean');
    },
    select(options, binding, props = {}) {
        if (!Array.isArray(options)) throw new TypeError('Select options must be an array.');
        return boundControl('select', binding, {
            ...requireObject(props, 'Select props'),
            options: [...options],
        }, 'value', 'value', 'string');
    },
    field(label, control, props = {}) {
        requireObject(control, 'Field control');
        if (typeof control.component !== 'string' || control.component.trim() === '') {
            throw new TypeError('Field control must be a component node.');
        }
        return makeNode('field', {
            ...requireObject(props, 'Field props'),
            label: requireType(label, 'string', 'Field label'),
        }, [control]);
    },
    actionButton(action, options) {
        requireObject(action, 'Action');
        const pending = requireType(action.pending, 'boolean', 'Action pending');
        requireType(action.run, 'function', 'Action run');
        const { label, busyLabel, variant, disabled = false, key, className, style } = requireObject(options, 'Action button options');
        requireType(label, 'string', 'Action button label');
        if (busyLabel !== undefined) requireType(busyLabel, 'string', 'Action button busyLabel');
        if (variant !== undefined) requireType(variant, 'string', 'Action button variant');
        requireType(disabled, 'boolean', 'Action button disabled');
        const props = { key, className, style, disabled: pending || disabled };
        if (variant !== undefined) props.variant = variant;
        // The action owns pending/error/results, deduplication and cancellation.
        // Do not pass the UI event as business input or interpret the envelope.
        return button(pending ? (busyLabel ?? label) : label, () => {
            if (disabled || requireType(action.pending, 'boolean', 'Action pending')) return undefined;
            return action.run();
        }, props);
    },
    feedback(options = {}) {
        const {
            pending = false, error = null, message = '', empty = false,
            pendingMessage = '处理中…', emptyMessage = '暂无数据', key, className, style,
        } = requireObject(options, 'Feedback options');
        requireType(pending, 'boolean', 'Feedback pending');
        requireType(empty, 'boolean', 'Feedback empty');
        requireType(message, 'string', 'Feedback message');
        requireType(pendingMessage, 'string', 'Feedback pendingMessage');
        requireType(emptyMessage, 'string', 'Feedback emptyMessage');
        if (pending) return text(pendingMessage, { key, className, style, tone: 'muted' });
        if (error !== null && error !== undefined) {
            requireObject(error, 'Feedback error');
            const errorMessage = typeof error.message === 'string' ? error.message : '操作失败';
            return text(errorMessage, { key, className, style, tone: 'error' });
        }
        if (empty) return text(emptyMessage, { key, className, style, tone: 'muted' });
        return text(message, { key, className, style });
    },
});

/**
 * Return a new page array without changing the source array or its entries.
 * page is a safe integer clamped to [1, pages]; pageSize is a positive safe
 * integer. Empty input has page=1/pages=1 so pager controls need no special case.
 */
export function paginate(items, options = {}) {
    if (!Array.isArray(items)) throw new TypeError('Pagination items must be an array.');
    const { page = 1, pageSize = 10 } = requireObject(options, 'Pagination options');
    if (!Number.isSafeInteger(page)) throw new RangeError('Pagination page must be a safe integer.');
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
        throw new RangeError('Pagination pageSize must be a positive safe integer.');
    }
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const current = Math.min(pages, Math.max(1, page));
    const start = (current - 1) * pageSize;
    return {
        items: items.slice(start, start + pageSize),
        total,
        page: current,
        pages,
        pageSize,
        hasPrevious: current > 1,
        hasNext: current < pages,
    };
}
