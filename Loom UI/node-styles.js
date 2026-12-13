/** Optional node presentation, independent of component props and lifecycle. */
export function copyNodeStyles(node, target = {}) {
    if (node.className !== undefined) {
        if (typeof node.className !== 'string') throw new TypeError('Node className must be a string.');
        target.className = node.className;
    }
    if (node.style !== undefined) {
        const style = node.style;
        if (!style || typeof style !== 'object' || Array.isArray(style)
            || ![Object.prototype, null].includes(Object.getPrototypeOf(style))) {
            throw new TypeError('Node style must be a plain object of CSS string values.');
        }
        if (Object.getOwnPropertySymbols(style).length) throw new TypeError('Node style cannot contain symbol keys.');
        const copied = {};
        for (const name of Object.getOwnPropertyNames(style)) {
            const descriptor = Object.getOwnPropertyDescriptor(style, name);
            if (!/^(?:--[a-zA-Z0-9_-]+|-?[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/.test(name)) {
                throw new TypeError('Invalid node CSS property name: ' + name);
            }
            if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string') {
                throw new TypeError('Node style values must be enumerable string data properties: ' + name);
            }
            copied[name] = descriptor.value;
        }
        target.style = copied;
    }
    return target;
}

const tokens = value => [...new Set((value ?? '').split(/\s+/).filter(Boolean))];
const read = (element, name) => ({ value: element.style.getPropertyValue(name),
    priority: element.style.getPropertyPriority?.(name) ?? '' });
const equal = (a, b) => a.value === b.value && a.priority === b.priority;
function write(element, name, value) {
    if (value.value === '') element.style.removeProperty(name);
    else element.style.setProperty(name, value.value, value.priority);
}

/** Release only values still owned by this layer; preserve later component edits. */
export function releaseNodeStyles(element, ownership) {
    if (!ownership) return;
    for (const name of ownership.classes) element.classList.remove(name);
    for (const [name, item] of ownership.styles) {
        if (equal(read(element, name), item.applied)) write(element, name, item.previous);
    }
}

export function applyNodeStyles(element, node) {
    const ownership = { classes: [], styles: new Map() };
    for (const name of tokens(node.className)) {
        if (!element.classList.contains(name)) {
            element.classList.add(name);
            ownership.classes.push(name);
        }
    }
    for (const [name, value] of Object.entries(node.style ?? {})) {
        const previous = read(element, name);
        element.style.setProperty(name, value);
        ownership.styles.set(name, { previous, applied: read(element, name) });
    }
    return ownership;
}

/** Explicit snapshots also work in small DOM fixtures without reflected style attributes. */
export function captureNodeStyles(element, ownership, next) {
    const names = new Set([...(ownership?.styles.keys() ?? []), ...Object.keys(next.style ?? {})]);
    return { ownership, className: element.className,
        styles: new Map([...names].map(name => [name, read(element, name)])) };
}

export function restoreNodeStyles(element, snapshot) {
    if (element.className !== snapshot.className) element.className = snapshot.className;
    for (const [name, value] of snapshot.styles) write(element, name, value);
    return snapshot.ownership;
}
