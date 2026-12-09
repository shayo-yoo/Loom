/** Named UI compositions: compatible builders and editable JSON resources. */
import { addCleanup } from '../Loom%20Core/index.js';
import { getComponent, registerComponent } from './components.js';
import { createView, getView, withViewTransaction } from './views.js';
import { validateNode } from './view-tree.js';
import {
    assertKeys, assertRecord, compileStructure, copyInstanceValue, copyJson,
    normalizeResourceProps, validateStructure,
} from './composite-structure.js';
import { createCompositeStyle, prepareCompositeCss } from './composite-styles.js';

// Registry identity is authoritative, including manual unregister/re-register.
const composites = new WeakMap();
const RESOURCE_KEYS = new Set(['kind', 'schemaVersion', 'id', 'name', 'description', 'props', 'events', 'structure', 'css']);

function localHooks(value = {}) {
    assertRecord(value, 'Composite hooks');
    const hooks = Object.create(null);
    for (const [name, hook] of Object.entries(value)) {
        if (typeof hook !== 'function') throw new TypeError('Composite hook "' + name + '" must be a function.');
        hooks[name] = hook;
    }
    return hooks;
}

function recordFor(id) {
    const component = getComponent(id);
    return component ? composites.get(component) : null;
}

function assertAcyclic(id, dependencies) {
    const visiting = new Set([id]);
    const visited = new Set();
    const visit = (next, path) => {
        if (visiting.has(next)) throw new TypeError('Circular composite reference: ' + [...path, next].join(' -> '));
        if (visited.has(next)) return;
        const component = getComponent(next);
        if (!component) throw new Error('Unknown component: ' + next);
        visiting.add(next);
        const record = composites.get(component);
        for (const child of record?.configuration.dependencies ?? []) visit(child, [...path, next]);
        visiting.delete(next);
        visited.add(next);
    };
    for (const next of dependencies) visit(next, [id]);
}

function prepareDefinition(definition, hooks) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
        throw new TypeError('Composite component definition must be an object.');
    }
    const declarative = Object.hasOwn(definition, 'structure');
    if (declarative && definition.build !== undefined) {
        throw new TypeError('Composite definition must use either structure or build, not both.');
    }
    if (!declarative && typeof definition.build !== 'function') {
        throw new TypeError('Composite component build must be a function returning a view node, or provide structure.');
    }
    const css = prepareCompositeCss(definition.css ?? '');
    if (!declarative) {
        return {
            mode: 'build', build: definition.build, props: definition.props ?? {},
            events: definition.events ?? [], css, resource: null, dependencies: [], hooks,
        };
    }
    const resource = copyJson({
        kind: 'loom.composite', schemaVersion: 1,
        id: definition.id, name: definition.name,
        description: definition.description ?? 'Composite component',
        props: definition.props ?? {}, events: definition.events ?? [],
        structure: definition.structure, css: definition.css ?? '',
    });
    const props = normalizeResourceProps(resource.props);
    if (!Array.isArray(resource.events) || resource.events.some(event => typeof event !== 'string' || !event)
        || new Set(resource.events).size !== resource.events.length) {
        throw new TypeError('Composite events must be an array of distinct non-empty strings.');
    }
    const dependencies = validateStructure(resource.structure, props.normalized, resource.events, hooks, resource.id);
    assertAcyclic(resource.id, dependencies);
    return { mode: 'structure', resource, props: props.props, events: resource.events, dependencies, css, hooks };
}

function componentSnapshot(component) {
    return {
        id: component.id, extensionId: component.extensionId, name: component.name,
        description: component.description, container: component.container,
        props: component.props.map(prop => {
            const result = { ...prop };
            if (prop.default !== undefined) {
                try { result.default = copyJson(prop.default); }
                catch { result.default = prop.default; } // Builder metadata can stay opaque; only resources are JSON.
            }
            return result;
        }),
        events: [...component.events],
    };
}

function description(record) {
    const configuration = record.configuration;
    return {
        ...componentSnapshot(record.component),
        mode: configuration.mode,
        editable: { structure: configuration.mode === 'structure', css: true },
        dependencies: [...configuration.dependencies],
        css: configuration.css.source,
        resource: configuration.resource ? copyJson(configuration.resource) : null,
    };
}

function prepareTree(configuration, props, context, instance) {
    let ownedProps = props;
    if (configuration.mode === 'structure') {
        ownedProps = {};
        for (const [name, value] of Object.entries(props)) {
            ownedProps[name] = copyInstanceValue(value, instance?.props?.[name]);
        }
    }
    const tree = configuration.mode === 'build' ? configuration.build(ownedProps, context)
        : compileStructure(configuration.resource.structure, ownedProps, context, configuration.hooks, instance?.tree);
    return { tree: validateNode(tree), props: ownedProps };
}

function restoreTree(record, instance, tree) {
    if (getView(instance.view.id)) instance.view.reconcileRoot(tree);
    else instance.view = createView(record.extensionId, { root: tree, target: instance.element });
    instance.tree = tree;
    instance.view.runMountCallbacks();
}

export function registerCompositeComponent(extensionId, definition) {
    const hooks = localHooks(definition?.hooks);
    const configuration = prepareDefinition(definition, hooks);
    const record = { extensionId, configuration, component: null, instances: new Set() };
    const instances = new WeakMap();
    registerComponent(extensionId, {
        id: definition.id, name: definition.name,
        description: definition.description ?? 'Composite component',
        container: true, props: configuration.props, events: configuration.events,
        mount(props, context) {
            const element = document.createElement('div');
            element.className = 'loom-composite';
            element.dataset.composite = definition.id;
            const instance = { element, context, props: null, tree: null, view: null, style: null, disposed: false, detach: null };
            const dispose = () => {
                if (instance.disposed) return;
                instance.disposed = true;
                try {
                    if (instance.view && getView(instance.view.id)) instance.view.destroy();
                } finally {
                    instance.style?.destroy();
                    instance.detach?.();
                    record.instances.delete(instance);
                    instances.delete(element);
                }
            };
            instance.dispose = dispose;
            // Both the consumer node and the provider extension own this lifetime.
            context.onCleanup(dispose);
            try {
                instance.detach = addCleanup(extensionId, dispose);
                instance.style = createCompositeStyle(element, record.configuration.css);
                const prepared = prepareTree(record.configuration, props, context, instance);
                instance.view = createView(extensionId, { root: prepared.tree, target: element });
                instance.tree = prepared.tree;
                instance.props = prepared.props;
                instances.set(element, instance);
                record.instances.add(instance);
                // Nested createView is initially detached; flush after the outer mount.
                context.onMount(() => { if (!instance.disposed) instance.view.runMountCallbacks(); });
                return element;
            } catch (error) {
                dispose();
                throw error;
            }
        },
        update(element, props, context) {
            const instance = instances.get(element);
            if (!instance || instance.disposed) throw new Error('Composite instance has been disposed: ' + definition.id);
            const prepared = prepareTree(record.configuration, props, context, instance);
            try {
                instance.view.reconcileRoot(prepared.tree);
            } catch (error) {
                // The view engine may dispose a view if both update and rollback throw.
                // Restore a usable previous tree when possible, without committing props.
                if (!getView(instance.view.id)) restoreTree(record, instance, instance.tree);
                throw error;
            }
            instance.tree = prepared.tree;
            instance.props = prepared.props;
            instance.context = context;
        },
        unmount(element) { instances.get(element)?.dispose(); },
    });
    record.component = getComponent(definition.id);
    composites.set(record.component, record);
    return componentSnapshot(record.component);
}

export function describeCompositeComponent(id) {
    const record = recordFor(id);
    return record ? description(record) : null;
}

/** Edits are staged for every mounted instance before any definition is committed. */
export function updateCompositeComponent(extensionId, id, patch) {
    const record = recordFor(id);
    if (!record) throw new Error('Composite component not found: ' + id);
    if (record.extensionId !== extensionId) throw new Error('Only the owning extension may edit composite: ' + id);
    const copied = copyJson(patch, 'Composite update');
    assertRecord(copied, 'Composite update');
    assertKeys(copied, new Set(['structure', 'css']), 'Composite update');
    const previous = record.configuration;
    const changesStructure = Object.hasOwn(copied, 'structure');
    if (previous.mode === 'build' && changesStructure) throw new Error('A build composite has no editable structure: ' + id);
    const candidate = previous.mode === 'structure'
        ? prepareDefinition({ ...previous.resource, ...copied }, previous.hooks)
        : { ...previous, css: prepareCompositeCss(copied.css ?? previous.css.source) };
    const staged = [...record.instances].map(instance => ({
        instance, oldTree: instance.tree,
        prepared: changesStructure ? prepareTree(candidate, instance.props, instance.context, instance) : null,
    }));
    const touched = [];
    try {
        withViewTransaction(() => {
            for (const item of staged) {
                touched.push(item);
                if (item.prepared) item.instance.view.reconcileRoot(item.prepared.tree);
                item.instance.style.update(candidate.css);
            }
        });
    } catch (error) {
        const failures = [];
        for (const item of touched.reverse()) {
            try {
                // Views roll back together before retiring old entries. A destroyed
                // view means a component also threw while rolling back: remount if possible.
                if (item.prepared && !getView(item.instance.view.id)) restoreTree(record, item.instance, item.oldTree);
                item.instance.style.update(previous.css);
            } catch (rollbackError) { failures.push(rollbackError); }
        }
        if (failures.length) throw new AggregateError([error, ...failures], 'Composite update and rollback failed: ' + id);
        throw error;
    }
    record.configuration = candidate;
    for (const item of staged) {
        if (item.prepared) {
            item.instance.tree = item.prepared.tree;
            item.instance.props = item.prepared.props;
        }
    }
    return description(record);
}

export function exportCompositeComponent(id) {
    const record = recordFor(id);
    if (!record) throw new Error('Composite component not found: ' + id);
    if (!record.configuration.resource) throw new Error('Cannot export the structure of a build composite: ' + id);
    return copyJson(record.configuration.resource);
}

export function importCompositeComponent(extensionId, resource, options = {}) {
    const copied = copyJson(resource);
    assertRecord(copied, 'Composite resource');
    assertKeys(copied, RESOURCE_KEYS, 'Composite resource');
    if (copied.kind !== 'loom.composite' || copied.schemaVersion !== 1 || !Object.hasOwn(copied, 'structure')) {
        throw new TypeError('Unsupported composite resource kind or schemaVersion.');
    }
    assertRecord(options, 'Composite import options');
    assertKeys(options, new Set(['id', 'hooks']), 'Composite import options');
    return registerCompositeComponent(extensionId, { ...copied, id: options.id ?? copied.id, hooks: options.hooks });
}
