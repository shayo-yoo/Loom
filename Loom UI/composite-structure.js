/** JSON resources and the deliberately small declarative composite language. */
import { getComponent, resolveProps } from './components.js';
import { copyNodeStyles } from './node-styles.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const PROP_TYPES = new Set(['array', 'boolean', 'number', 'object', 'string']);
const NODE_KEYS = new Set(['component', 'key', 'props', 'bind', 'on', 'children', 'className', 'style']);

export function assertRecord(value, path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError(path + ' must be a plain object.');
    }
}

export function assertKeys(value, allowed, path) {
    for (const key of Object.keys(value)) {
        if (!allowed.has(key)) throw new TypeError(path + ' has unsupported field "' + key + '".');
    }
}

/** Copy JSON without invoking accessors or silently discarding executable values. */
export function copyJson(value, path = 'Composite resource', ancestors = new Set()) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value === 0 ? 0 : value;
    if (!value || typeof value !== 'object') throw new TypeError(path + ' must contain only JSON values.');
    if (ancestors.has(value)) throw new TypeError(path + ' contains a circular JSON reference.');
    if (!Array.isArray(value)) assertRecord(value, path);
    if (Object.getOwnPropertySymbols(value).length) throw new TypeError(path + ' cannot contain symbol keys.');
    ancestors.add(value);
    try {
        const isArray = Array.isArray(value);
        const result = isArray ? [] : {};
        const names = Object.getOwnPropertyNames(value);
        const arrayLength = isArray ? Object.getOwnPropertyDescriptor(value, 'length').value : 0;
        if (isArray && names.length !== arrayLength + 1) {
            throw new TypeError(path + ' must be a dense JSON array without extra fields.');
        }
        for (const key of names) {
            if (isArray && key === 'length') continue;
            if (FORBIDDEN_KEYS.has(key)) throw new TypeError(path + ' contains forbidden key "' + key + '".');
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
                throw new TypeError(path + '.' + key + ' must be an enumerable data property.');
            }
            if (isArray) {
                if (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= arrayLength) {
                    throw new TypeError(path + ' must be a JSON array without extra fields.');
                }
            }
            result[key] = copyJson(descriptor.value, path + '.' + key, ancestors);
        }
        return result;
    } finally {
        ancestors.delete(value);
    }
}

export function normalizeResourceProps(props = {}) {
    const copied = copyJson(props, 'Composite props');
    assertRecord(copied, 'Composite props');
    const normalized = [];
    for (const [name, raw] of Object.entries(copied)) {
        const definition = typeof raw === 'string' ? { type: raw } : raw;
        assertRecord(definition, 'Composite prop ' + name);
        assertKeys(definition, new Set(['type', 'required', 'default', 'description']), 'Composite prop ' + name);
        const type = definition.type ?? 'string';
        if (!PROP_TYPES.has(type)) throw new TypeError('Composite prop ' + name + ' has unsupported type "' + type + '".');
        if (definition.required !== undefined && typeof definition.required !== 'boolean') {
            throw new TypeError('Composite prop ' + name + ' required must be a boolean.');
        }
        if (definition.description !== undefined && typeof definition.description !== 'string') {
            throw new TypeError('Composite prop ' + name + ' description must be a string.');
        }
        if (Object.hasOwn(definition, 'default')) {
            // Use the registry's type semantics, including its handling of null.
            resolveProps({ id: 'composite', props: [{ name, type }] }, { [name]: definition.default });
        }
        normalized.push({ name, type, required: definition.required ?? false, default: definition.default });
    }
    return { props: copied, normalized };
}

function sampleValue(type) {
    return { array: [], boolean: false, number: 0, object: {}, string: '' }[type];
}

/** Validate definitions before registration, without requiring actual instance props. */
export function validateStructure(structure, ownProps, ownEvents, hooks, ownId) {
    const dependencies = new Set();
    const declared = new Map(ownProps.map(prop => [prop.name, prop]));
    const visit = (node, path) => {
        assertRecord(node, path);
        assertKeys(node, NODE_KEYS, path);
        copyNodeStyles(node);
        if (typeof node.component !== 'string' || !node.component) throw new TypeError(path + ' requires a component id.');
        if (node.component === ownId) throw new TypeError('Circular composite reference: ' + ownId + ' -> ' + ownId);
        const component = getComponent(node.component);
        if (!component) throw new Error('Unknown component: ' + node.component + ' (at ' + path + ').');
        dependencies.add(node.component);
        if (node.key !== undefined && !((typeof node.key === 'string' && node.key !== '')
            || (typeof node.key === 'number' && Number.isFinite(node.key)))) {
            throw new TypeError(path + ' key must be a non-empty string or a finite number.');
        }
        const props = node.props ?? {};
        const bind = node.bind ?? {};
        const on = node.on ?? {};
        assertRecord(props, path + '.props');
        assertRecord(bind, path + '.bind');
        assertRecord(on, path + '.on');
        const candidateProps = { ...props };
        for (const [target, source] of Object.entries(bind)) {
            if (Object.hasOwn(props, target)) throw new TypeError(path + ' cannot both set and bind prop "' + target + '".');
            if (typeof source !== 'string' || !declared.has(source)) {
                throw new TypeError(path + ' binds an undeclared composite prop "' + source + '".');
            }
            const destination = component.props.find(prop => prop.name === target);
            if (!destination) throw new TypeError('Component ' + node.component + ' does not accept prop "' + target + '".');
            if (destination.type !== declared.get(source).type) {
                throw new TypeError(path + ' binding "' + target + '" has incompatible prop types.');
            }
            candidateProps[target] = sampleValue(destination.type);
        }
        copyJson(resolveProps(component, candidateProps), path + '.resolvedProps');
        for (const [event, action] of Object.entries(on)) {
            if (!component.events.includes(event)) throw new TypeError('Component ' + node.component + ' does not emit event "' + event + '".');
            assertRecord(action, path + '.on.' + event);
            const names = Object.keys(action);
            if (names.length !== 1 || !['emit', 'hook'].includes(names[0]) || typeof action[names[0]] !== 'string') {
                throw new TypeError(path + '.on.' + event + ' requires exactly one emit or hook name.');
            }
            if (names[0] === 'emit' && !ownEvents.includes(action.emit)) {
                throw new TypeError('Composite ' + ownId + ' does not emit event "' + action.emit + '".');
            }
            if (names[0] === 'hook' && !Object.hasOwn(hooks, action.hook)) {
                throw new TypeError('Missing local composite hook: ' + action.hook);
            }
        }
        const children = node.children ?? [];
        if (!Array.isArray(children)) throw new TypeError(path + '.children must be an array.');
        if (children.length && !component.container) throw new TypeError('Component ' + node.component + ' is not a container and cannot have children.');
        const keys = new Set();
        children.forEach((child, index) => {
            visit(child, path + '[' + index + ']');
            if (child.key === undefined) return;
            const key = String(child.key);
            if (keys.has(key)) throw new TypeError('Duplicate node key "' + key + '" among siblings.');
            keys.add(key);
        });
    };
    visit(structure, 'structure');
    return [...dependencies].sort();
}

/** Each instance owns JSON values; unchanged values retain identity during reconciliation. */
export function copyInstanceValue(value, previous) {
    const copied = copyJson(value, 'Composite instance props');
    return previous !== undefined && JSON.stringify(copied) === JSON.stringify(previous) ? previous : copied;
}

export function compileStructure(structure, props, context, hooks, previous) {
    const component = getComponent(structure.component);
    if (!component) throw new Error('Unknown component: ' + structure.component);
    const supplied = { ...structure.props };
    for (const [target, source] of Object.entries(structure.bind ?? {})) {
        if (props[source] !== undefined) supplied[target] = props[source];
    }
    const resolved = resolveProps(component, supplied);
    const node = { component: structure.component, props: {}, children: [], on: {} };
    if (structure.key !== undefined) node.key = structure.key;
    copyNodeStyles(structure, node);
    const old = previous?.component === structure.component && previous?.key === structure.key ? previous : null;
    for (const [name, value] of Object.entries(resolved)) {
        node.props[name] = copyInstanceValue(value, old?.props[name]);
    }
    for (const [event, action] of Object.entries(structure.on ?? {})) {
        node.on[event] = action.emit !== undefined
            ? value => context.emit(action.emit, value.payload)
            : value => hooks[action.hook](value, props, context);
    }
    node.children = (structure.children ?? []).map((child, index) => {
        const prior = child.key === undefined ? old?.children[index]
            : old?.children.find(item => item.key === child.key && item.component === child.component);
        return compileStructure(child, props, context, hooks, prior);
    });
    return node;
}
