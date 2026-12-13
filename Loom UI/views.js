/**
 * Loom UI view engine.
 *
 * A mounted view is an entry tree: every rendered node keeps its element, its
 * resolved props, its child entries and its lifecycle registrations. That is
 * what makes incremental updates possible — `setProps` reuses the element,
 * `setChildren` reconciles children by key or by index+component instead of
 * rebuilding the view, and only nodes that genuinely disappeared are disposed.
 *
 * Views are owned by an extension and released automatically when it is
 * unregistered from Core.
 */

import { addCleanup, listExtensions } from '../Loom%20Core/index.js';
import { getComponent, resolveProps } from './components.js';
import { copyNodeStyles, applyNodeStyles, releaseNodeStyles, captureNodeStyles, restoreNodeStyles } from './node-styles.js';
import {
    appendNodeChild,
    describeNode,
    emitNodeEvent,
    removeNodeAt,
    locateNode,
    normalizeNode,
    serializeNode,
    updateNodeProps,
    validateNode,
} from './view-tree.js';

const views = new Map();
const cleanupBound = new Set();
let idCounter = 0;
let activeTransaction = null;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

function pathKey(path) {
    return path.join('.');
}

function requireRegisteredExtension(extensionId) {
    if (typeof extensionId !== 'string' || !ID_PATTERN.test(extensionId)) {
        throw new TypeError('View extension id must contain only letters, numbers, dot, underscore, or hyphen.');
    }
    if (!listExtensions().some(extension => extension.id === extensionId)) {
        throw new Error(`Register the extension before creating views: ${extensionId}`);
    }
}

/* ------------------------------------------------------------------------- */
/* entry tree                                                                 */
/* ------------------------------------------------------------------------- */

function pathOf(entry) {
    const path = [];
    let cursor = entry;
    while (cursor && cursor.parent) {
        path.unshift(cursor.index);
        cursor = cursor.parent;
    }
    return path;
}

function hostFor(entry, index) {
    const content = entry.content;
    if (typeof content === 'function') {
        const host = content(index);
        if (!(host instanceof Element)) {
            throw new TypeError(`Component ${entry.definition.id} did not provide a container for child ${index}.`);
        }
        return host;
    }
    return content;
}

/**
 * Mount a validated node and its subtree. Cleanups and mount callbacks are
 * registered through the context so components never have to know when the tree
 * is attached or torn down.
 */
function mountNode(node, context, parent) {
    const definition = getComponent(node.component);
    if (!definition) throw new Error(`Unknown component: ${node.component}`);
    const props = resolveProps(definition, node.props);

    const cleanups = [];
    const mountCallbacks = [];
    let entry = null;

    const mountContext = {
        // Read the node through the entry so a reconciled update (which swaps
        // `entry.node`) also swaps the event handlers, not just props.
        emit: (eventName, payload) => emitNodeEvent(
            definition,
            entry?.node?.on ?? node.on,
            context,
            pathOf(entry),
            eventName,
            payload,
        ),
        get path() {
            return pathOf(entry);
        },
        extensionId: context.extensionId,
        /**
         * Teardown for when this node leaves the DOM (view destroyed, root
         * replaced, subtree removed or rebuilt). Runs before `unmount`.
         */
        onCleanup(cleanup) {
            if (typeof cleanup !== 'function') {
                throw new TypeError(`Component ${definition.id} onCleanup expects a function.`);
            }
            cleanups.push(cleanup);
        },
        /** Work that needs a connected element: focus moves, measurement. */
        onMount(callback) {
            if (typeof callback !== 'function') {
                throw new TypeError(`Component ${definition.id} onMount expects a function.`);
            }
            mountCallbacks.push(callback);
        },
    };

    try {
        const mounted = definition.mount(props, mountContext);
        const element = mounted?.element ?? mounted;
        if (!(element instanceof Element)) {
            throw new TypeError(`Component ${definition.id} did not return a DOM element.`);
        }
        element.dataset.loomComponent = definition.id;

        entry = {
            element, definition, context: mountContext, node, props,
            content: mounted?.content ?? element,
            children: [], cleanups, mountCallbacks,
            mountRan: false, disposed: false,
            parent: parent ?? null, index: parent ? -1 : 0,
        };
        entry.nodeStyles = applyNodeStyles(element, node);
        if (definition.container) {
            for (const [index, childNode] of node.children.entries()) {
                const childEntry = mountNode(childNode, context, entry);
                // Track the child before asking the container to attach it: that
                // callback can throw as well as a child's mount.
                entry.children.push(childEntry);
                childEntry.index = index;
                hostFor(entry, index).append(childEntry.element);
            }
        }
        return entry;
    } catch (error) {
        if (entry) {
            disposeEntry(entry);
            entry.element.remove();
        } else {
            // A mount can register external resources before throwing or before
            // returning an invalid element. There is no element to unmount yet.
            runCleanups(cleanups);
        }
        throw error;
    }
}

function runCleanups(cleanups, start = 0) {
    const pending = cleanups.splice(start);
    for (let index = pending.length - 1; index >= 0; index -= 1) {
        try {
            pending[index]();
        } catch (error) {
            console.error('[Loom UI] Component cleanup failed:', error);
        }
    }
}

/**
 * Release one entry and its subtree: leaves first, then cleanups (most recent
 * first), then the component's `unmount` while the element still exists.
 */
function disposeEntry(entry) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;

    for (let index = entry.children.length - 1; index >= 0; index -= 1) {
        disposeEntry(entry.children[index]);
    }
    runCleanups(entry.cleanups);
    if (typeof entry.definition?.unmount === 'function') {
        try {
            entry.definition.unmount(entry.element, entry.props, entry.context);
        } catch (error) {
            console.error('[Loom UI] Component unmount failed:', error);
        }
    }
}

/** Rebuild the path -> entry index and refresh `data-loom-path` markers. */
function reindex(record) {
    const mounts = new Map();
    const visit = (entry, path) => {
        entry.index = path.length > 0 ? path[path.length - 1] : 0;
        const key = pathKey(path);
        if (entry.element?.dataset) entry.element.dataset.loomPath = key;
        mounts.set(key, entry);
        entry.children.forEach((child, index) => visit(child, [...path, index]));
    };
    visit(record.root, []);
    record.mounts = mounts;
}

/** Run `onMount` callbacks once per mount, parent-first, after attachment. */
function runMountCallbacks(record) {
    const visit = entry => {
        if (entry.disposed || entry.element.isConnected === false) return;
        if (!entry.mountRan) {
            entry.mountRan = true;
            for (const callback of entry.mountCallbacks) {
                try {
                    callback(entry.element, entry.props, entry.context);
                } catch (error) {
                    console.error('[Loom UI] Component mount callback failed:', error);
                }
            }
        }
        entry.children.forEach(visit);
    };
    visit(record.root);
}

/* ------------------------------------------------------------------------- */
/* reconciliation                                                             */
/* ------------------------------------------------------------------------- */

function entryKey(node, index) {
    return node.key === undefined ? `index:${index}:${node.component}` : `key:${String(node.key)}`;
}

function shallowEqual(left, right) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(key => {
        if (!Object.hasOwn(right, key)) return false;
        if (Object.is(left[key], right[key])) return true;
        // Props may carry arrays/objects (menu items, options). Fall back to a
        // structural comparison rather than treating any object as changed.
        if (left[key] && right[key] && typeof left[key] === 'object' && typeof right[key] === 'object') {
            try {
                return JSON.stringify(left[key]) === JSON.stringify(right[key]);
            } catch {
                return false;
            }
        }
        return false;
    });
}

function sameNode(left, right) {
    const a = normalizeNode(left);
    const b = normalizeNode(right);
    if (a.component !== b.component || !shallowEqual(a.props, b.props)) return false;
    if (a.key !== b.key || a.className !== b.className
        || !shallowEqual(a.style ?? {}, b.style ?? {})) return false;
    const aEvents = Object.keys(a.on);
    const bEvents = Object.keys(b.on);
    if (aEvents.length !== bEvents.length || !aEvents.every(name => Object.is(a.on[name], b.on[name]))) return false;
    return Array.isArray(a.children) && Array.isArray(b.children)
        && a.children.length === b.children.length
        && a.children.every((child, index) => sameNode(child, b.children[index]));
}

function validateReconcileNode(node, previous, path = 'root') {
    const normalized = normalizeNode(node);
    const definition = getComponent(normalized.component);
    if (!definition) {
        if (previous && sameNode(normalized, previous.node)) return previous.node;
        throw new Error('Component definition is unavailable: ' + normalized.component + ' (at ' + path + ').');
    }
    if (!Array.isArray(normalized.children)) {
        throw new TypeError('Node ' + path + ' children must be an array.');
    }
    const validated = validateNode({ ...normalized, children: [] }, path);
    if (normalized.children.length > 0 && !definition.container) {
        throw new TypeError('Component ' + definition.id + ' is not a container and cannot have children.');
    }
    const previousChildren = previous
        ? new Map(previous.children.map((child, index) => [entryKey(child.node, index), child]))
        : new Map();
    const children = normalized.children.map((child, index) => validateReconcileNode(
        child, previousChildren.get(entryKey(normalizeNode(child), index)), path + '[' + index + ']',
    ));
    const seen = new Set();
    children.forEach((child, index) => {
        if (child.key === undefined) return;
        const key = String(child.key);
        if (seen.has(key)) throw new TypeError('Duplicate node key "' + key + '" among siblings (at ' + path + '[' + index + ']).');
        seen.add(key);
    });
    return { ...validated, children };
}

/** Prepare every mount before touching the live tree or running updates. */
function prepareEntry(entry, node, context, transaction) {
    const definition = getComponent(node.component);
    if (!definition) {
        if (entry && sameNode(node, entry.node)) {
            transaction.invalidated.push(entry);
            return { entry, node: entry.node, props: entry.props, fresh: false, stale: true, children: [] };
        }
        throw new Error('Component definition is unavailable: ' + node.component + '.');
    }
    const props = resolveProps(definition, node.props);
    const compatible = entry && entry.definition === definition
        && entryKey(entry.node, 0) === entryKey(node, 0);
    const changed = compatible && (!shallowEqual(entry.props, props) || transaction.forceUpdate === entry);
    if (!compatible || (changed && typeof definition.update !== 'function')) {
        const next = mountNode(node, context, entry?.parent ?? null);
        transaction.created.push(next);
        if (entry) transaction.retired.push(entry);
        return { entry: next, node, props, fresh: true };
    }

    const plan = { entry, node, props, fresh: false, update: changed, children: [] };
    const byKey = new Map(entry.children.map((child, index) => [entryKey(child.node, index), child]));
    const used = new Set();
    for (const [index, child] of node.children.entries()) {
        const match = byKey.get(entryKey(child, index));
        if (match) used.add(match);
        plan.children.push(prepareEntry(match, child, context, transaction));
    }
    for (const previous of entry.children) {
        if (!used.has(previous)) transaction.retired.push(previous);
    }
    return plan;
}

function applyUpdates(plan, transaction) {
    if (plan.fresh || plan.stale) return;
    const entry = plan.entry;
    const stylesChanged = entry.node.className !== plan.node.className
        || !shallowEqual(entry.node.style ?? {}, plan.node.style ?? {});
    if (plan.update || stylesChanged) {
        transaction.styled.push({ entry, snapshot: captureNodeStyles(entry.element, entry.nodeStyles, plan.node) });
        releaseNodeStyles(entry.element, entry.nodeStyles);
    }
    if (plan.update) {
        // Include the throwing update: it may already have changed DOM or
        // registered resources. Metadata and handlers stay old until commit.
        transaction.applied.push({
            entry, props: entry.props,
            cleanupCount: entry.cleanups.length,
            mountCount: entry.mountCallbacks.length,
        });
        entry.definition.update(entry.element, plan.props, entry.context);
    }
    if (plan.update || stylesChanged) entry.nodeStyles = applyNodeStyles(entry.element, plan.node);
    plan.children.forEach(child => applyUpdates(child, transaction));
}

/** Apply placements without disposing old entries, which rollback still needs. */
function placeEntries(plan) {
    if (plan.fresh || plan.stale) return;
    plan.children.forEach(placeEntries);
    const entry = plan.entry;
    const next = plan.children.map(child => child.entry);
    const hosts = next.map((child, index) => hostFor(entry, index));
    const unchanged = next.length === entry.children.length
        && next.every((child, index) => child === entry.children[index]
            && child.element.parentNode === hosts[index]);
    if (unchanged) return;
    const retained = new Set(next);
    for (const previous of entry.children) {
        if (!retained.has(previous)) previous.element.remove();
    }
    next.forEach((child, index) => hosts[index].append(child.element));
}

function commitEntries(plan, parent = null, index = 0) {
    const entry = plan.entry;
    entry.parent = parent;
    entry.index = index;
    if (plan.stale) return entry;
    if (!plan.fresh) {
        entry.node = plan.node;
        entry.props = plan.props;
        entry.children = plan.children.map((child, childIndex) => commitEntries(child, entry, childIndex));
    }
    return entry;
}

/** Capture owned DOM structure and transient input state for failed updates. */
function captureDom(record) {
    const snapshots = [];
    const visit = node => {
        snapshots.push({
            node,
            children: [...(node.childNodes ?? [])],
            text: node.nodeType === 3 ? node.textContent : null,
            attributes: node.attributes ? [...node.attributes].map(attribute => [attribute.name, attribute.value]) : null,
            values: Object.fromEntries(['value', 'checked', 'disabled', 'scrollTop', 'scrollLeft', 'selectionStart', 'selectionEnd']
                .filter(key => key in node).map(key => [key, node[key]])),
        });
        for (const child of node.childNodes ?? []) visit(child);
    };
    visit(record.element);
    if (record.element.parentNode) {
        snapshots.push({ node: record.element.parentNode, children: [...record.element.parentNode.childNodes] });
    }
    return snapshots;
}

function restoreDom(snapshots) {
    for (const snapshot of snapshots) {
        const { node, children, attributes, values } = snapshot;
        if (node.nodeType === 3) {
            node.textContent = snapshot.text;
        } else if (children.length !== node.childNodes.length
            || children.some((child, index) => node.childNodes[index] !== child)) {
            node.replaceChildren(...children);
        }
        if (attributes) {
            const wanted = new Map(attributes);
            for (const attribute of [...node.attributes]) {
                if (!wanted.has(attribute.name)) node.removeAttribute(attribute.name);
            }
            for (const [name, value] of attributes) node.setAttribute(name, value);
        }
        if (values) {
            for (const [key, value] of Object.entries(values)) {
                if (key !== 'selectionStart' && key !== 'selectionEnd' && node[key] !== value) node[key] = value;
            }
            if (typeof values.selectionStart === 'number' && typeof node.setSelectionRange === 'function') {
                node.setSelectionRange(values.selectionStart, values.selectionEnd);
            }
        }
    }
}

function releaseCreated(transaction) {
    for (const entry of [...transaction.created].reverse()) {
        disposeEntry(entry);
        entry.element.remove();
    }
}

function destroyRecord(record) {
    if (record.destroyed) return false;
    record.destroyed = true;
    disposeEntry(record.root);
    record.element.remove();
    record.mounts = new Map();
    views.delete(record.id);
    return true;
}

function captureEntries(record) {
    const entries = [];
    const visit = entry => {
        entries.push({ entry, node: entry.node, props: entry.props,
            children: entry.children, parent: entry.parent, index: entry.index });
        entry.children.forEach(visit);
    };
    visit(record.root);
    return { tree: record.tree, root: record.root, element: record.element, mounts: record.mounts, entries };
}

function restoreEntries(record, previous) {
    for (const { entry, ...values } of previous.entries) Object.assign(entry, values);
    record.tree = previous.tree;
    record.root = previous.root;
    record.element = previous.element;
    record.mounts = previous.mounts;
}

function rollbackTransaction(transaction) {
    const { record } = transaction;
    const failures = [];
    for (const nested of [...transaction.nested].reverse()) {
        try { rollbackTransaction(nested); } catch (error) { failures.push(error); }
    }
    if (!record) {
        if (failures.length) throw new AggregateError(failures, 'View transaction rollback failed.');
        return;
    }
    if (!record.destroyed) {
        if (transaction.committed) restoreEntries(record, transaction.previous);
        for (const applied of [...transaction.applied].reverse()) {
            try {
                runCleanups(applied.entry.cleanups, applied.cleanupCount);
                applied.entry.mountCallbacks.length = applied.mountCount;
                applied.entry.definition.update(applied.entry.element, applied.props, applied.entry.context);
            } catch (error) {
                failures.push(error);
            }
        }
    }
    releaseCreated(transaction);
    if (record.destroyed) {
        for (const previous of transaction.retired) disposeEntry(previous);
    }
    if (!record.destroyed) {
        try {
            restoreDom(transaction.snapshots);
            for (const { entry, snapshot } of [...transaction.styled].reverse()) {
                entry.nodeStyles = restoreNodeStyles(entry.element, snapshot);
            }
            restoreRenderState(record, transaction.state);
        } catch (error) {
            failures.push(error);
        }
    }
    if (failures.length > 0) {
        destroyRecord(record);
        throw new AggregateError(failures, 'View update rollback failed; view destroyed: ' + record.id);
    }
}

function finalizeTransaction(transaction) {
    transaction.nested.forEach(finalizeTransaction);
    if (!transaction.record) return;
    for (const entry of transaction.invalidated ?? []) disposeEntry(entry);
    for (const previous of transaction.retired) disposeEntry(previous);
    if (!transaction.record.destroyed) {
        restoreRenderState(transaction.record, transaction.state, { onlyLostFocus: true });
        runMountCallbacks(transaction.record);
    }
}

/**
 * Internal synchronous boundary for several reconciliations. It only rolls
 * back view-owned state and registered resources; callers must restore their
 * own CSS/configuration and avoid irreversible external side effects.
 * This helper is intentionally not part of the LoomUI facade.
 */
export function withViewTransaction(operation) {
    if (typeof operation !== 'function') throw new TypeError('View transaction expects a synchronous function.');
    const parentTransaction = activeTransaction;
    const transaction = { nested: [] };
    let result;
    activeTransaction = transaction;
    try {
        result = operation();
        if (result && typeof result.then === 'function') {
            throw new TypeError('View transactions must be synchronous.');
        }
    } catch (error) {
        activeTransaction = null;
        try {
            rollbackTransaction(transaction);
        } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'View transaction rollback failed.', { cause: error });
        }
        throw error;
    } finally {
        activeTransaction = parentTransaction;
    }
    if (parentTransaction) parentTransaction.nested.push(transaction);
    else finalizeTransaction(transaction);
    return result;
}

/**
 * Synchronous nested view updates participate in the surrounding update, so a
 * composite cannot dispose its old children before a later sibling succeeds.
 * Hooks must still avoid irreversible third-party side effects. A rollback hook
 * that rejects closes the affected view instead of leaving inconsistent state.
 */
function reconcileView(record, tree, { forceUpdate = null, replaceRoot = false } = {}) {
    if (record.updating) throw new Error('View update already in progress: ' + record.id);
    record.updating = true;
    const parentTransaction = activeTransaction;
    const transaction = { record, created: [], retired: [], invalidated: [], applied: [], styled: [], nested: [], forceUpdate, committed: false };
    try {
        transaction.state = captureRenderState(record);
        transaction.snapshots = captureDom(record);
        transaction.previous = captureEntries(record);
        const context = { extensionId: record.extensionId, viewId: record.id };
        tree = replaceRoot ? validateNode(tree) : validateReconcileNode(tree, record.root);
        const plan = prepareEntry(replaceRoot ? null : record.root, tree, context, transaction);
        if (replaceRoot) transaction.retired.push(record.root);
        activeTransaction = transaction;
        applyUpdates(plan, transaction);
        if (record.destroyed) throw new Error('View destroyed during update: ' + record.id);
        placeEntries(plan);
        if (plan.entry !== record.root) record.element.replaceWith(plan.entry.element);
        record.root = commitEntries(plan);
        record.tree = tree;
        record.element = record.root.element;
        reindex(record);
        transaction.committed = true;
    } catch (error) {
        // Rollback hooks may update their nested views after those views have
        // already been restored. Those operations are not new parent work.
        activeTransaction = null;
        try {
            if (transaction.snapshots) rollbackTransaction(transaction);
            else releaseCreated(transaction);
        } catch (rollbackError) {
            throw new AggregateError([error, rollbackError],
                'View update rollback failed; view destroyed: ' + record.id, { cause: error });
        }
        throw error;
    } finally {
        activeTransaction = parentTransaction;
        record.updating = false;
    }
    if (parentTransaction) parentTransaction.nested.push(transaction);
    else finalizeTransaction(transaction);
}

/** Clone structure without serializing away handlers or prop values. */
function copyTree(node) {
    return copyNodeStyles(node, { ...node, props: { ...node.props }, children: node.children.map(copyTree) });
}

/* ------------------------------------------------------------------------- */
/* render state (focus / selection / scroll)                                  */
/* ------------------------------------------------------------------------- */

function captureRenderState(record) {
    const state = { focus: null, scroll: [], windowScroll: null };
    if (typeof document === 'undefined') return state;

    const active = document.activeElement;
    if (record.element && active && typeof record.element.contains === 'function' && record.element.contains(active)) {
        let node = active;
        let path = null;
        while (node) {
            const value = node.dataset?.loomPath;
            if (typeof value === 'string' && record.mounts.get(value)?.element === node) {
                path = value;
                break;
            }
            node = node.parentNode;
        }
        if (path !== null) {
            const hasSelection = typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number';
            state.focus = {
                path,
                element: active,
                selection: hasSelection ? { start: active.selectionStart, end: active.selectionEnd } : null,
            };
        }
    }

    for (const [path, entry] of record.mounts) {
        if (entry.element?.scrollTop > 0) state.scroll.push({ path, element: entry.element, top: entry.element.scrollTop });
    }
    if (typeof window !== 'undefined' && (window.scrollY || window.scrollX)) {
        state.windowScroll = { x: window.scrollX, y: window.scrollY };
    }
    return state;
}

function restoreRenderState(record, state, { onlyLostFocus = false } = {}) {
    if (state.windowScroll && typeof window !== 'undefined') {
        window.scrollTo?.(state.windowScroll.x, state.windowScroll.y);
    }
    for (const item of state.scroll) {
        const element = record.element.contains(item.element) ? item.element : record.mounts.get(item.path)?.element;
        if (element) element.scrollTop = item.top;
    }

    if (!state.focus) return;
    if (onlyLostFocus && typeof document !== 'undefined') {
        const active = document.activeElement;
        // Successful updates may deliberately move focus (for example, a modal
        // returns it to its opener) or change the active input's selection.
        // Only repair focus lost while replacing/moving nodes. Rollback always
        // restores the snapshot, including before a component's failed update.
        if (active && active !== document.body && active !== document.documentElement
            && active.isConnected !== false) return;
    }
    const element = record.element.contains(state.focus.element)
        ? state.focus.element : record.mounts.get(state.focus.path)?.element;
    if (!element || typeof element.focus !== 'function') return;
    if (onlyLostFocus) {
        for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
            if (ancestor.hidden) return;
        }
    }
    element.focus();
    if (state.focus.selection && typeof element.setSelectionRange === 'function') {
        const length = typeof element.value === 'string' ? element.value.length : 0;
        element.setSelectionRange(
            Math.min(state.focus.selection.start, length),
            Math.min(state.focus.selection.end, length),
        );
    }
}

/* ------------------------------------------------------------------------- */
/* view API                                                                   */
/* ------------------------------------------------------------------------- */

function resolveTarget(target) {
    if (target === undefined) return document.body;
    const element = typeof target === 'string' ? document.querySelector(target) : target;
    if (!(element instanceof Element)) {
        throw new Error(`View target not found: ${String(target)}`);
    }
    return element;
}

function bindCleanup(extensionId) {
    if (cleanupBound.has(extensionId)) return;
    cleanupBound.add(extensionId);
    addCleanup(extensionId, () => destroyAllViews(extensionId));
}

function entryAt(record, path) {
    if (!Array.isArray(path)) throw new TypeError('View path must be an array of child indexes.');
    for (const index of path) {
        if (!Number.isInteger(index) || index < 0) throw new TypeError('View path indexes must be non-negative integers.');
    }
    const key = pathKey(path);
    const entry = record.mounts.get(key);
    if (!entry) throw new Error(`View path not found: [${path.join(', ')}]`);
    return entry;
}


function viewApi(record) {
    const assertAlive = () => {
        if (record.destroyed) throw new Error(`View has been destroyed: ${record.id}`);
    };

    return {
        id: record.id,
        extensionId: record.extensionId,
        get element() {
            return record.element;
        },
        setRoot(node) {
            assertAlive();
            reconcileView(record, validateNode(node), { replaceRoot: true });
            return this;
        },
        /** Incremental root update; unlike setRoot, matching entries survive. */
        reconcileRoot(node) {
            assertAlive();
            reconcileView(record, node);
            return this;
        },
        /** Flush callbacks after a detached/nested view is attached by its host. */
        runMountCallbacks() {
            assertAlive();
            runMountCallbacks(record);
            return this;
        },
        setProps(path, props) {
            assertAlive();
            const entry = entryAt(record, path);
            const tree = copyTree(record.tree);
            updateNodeProps(tree, path, props);
            reconcileView(record, tree, { forceUpdate: entry });
            return this;
        },
        setChildren(path, children) {
            assertAlive();
            if (!Array.isArray(children)) throw new TypeError('View children must be an array.');
            const tree = copyTree(record.tree);
            // Validate the candidate with its mounted context so unchanged nodes
            // whose provider was removed can coexist with healthy siblings.
            locateNode(tree, path).children = children;
            reconcileView(record, tree);
            return this;
        },
        appendChild(path, child) {
            assertAlive();
            const tree = copyTree(record.tree);
            appendNodeChild(tree, path, child);
            reconcileView(record, tree);
            return this;
        },
        remove(path) {
            assertAlive();
            const tree = copyTree(record.tree);
            removeNodeAt(tree, path);
            reconcileView(record, tree);
            return this;
        },
        describe() {
            assertAlive();
            return describeNode(record.tree);
        },
        serialize() {
            assertAlive();
            return serializeNode(record.tree);
        },
        destroy() {
            return destroyRecord(record);
        },
    };
}

/**
 * Create a view from a declarative node tree.
 * @param {string} extensionId Owning extension (must be registered with Core).
 * @param {{ id?: string, target?: Element|string, root: object|string }} options
 */
export function createView(extensionId, options = {}) {
    requireRegisteredExtension(extensionId);
    if (!options || typeof options !== 'object') throw new TypeError('View options must be an object.');
    if (options.root === undefined) throw new TypeError('View options require a root node.');

    const id = options.id ?? `loom-view-${++idCounter}`;
    if (typeof id !== 'string' || id.trim() === '') throw new TypeError('View id must be a non-empty string.');
    if (views.has(id)) throw new Error(`View already exists: ${id}`);

    const tree = validateNode(options.root);
    const target = resolveTarget(options.target);
    const root = mountNode(tree, { extensionId, viewId: id }, null);
    try {
        target.append(root.element);
    } catch (error) {
        disposeEntry(root);
        root.element.remove();
        throw error;
    }

    const record = {
        id,
        extensionId,
        target,
        tree,
        root,
        element: root.element,
        mounts: new Map(),
        destroyed: false,
    };
    views.set(id, record);
    reindex(record);
    bindCleanup(extensionId);
    runMountCallbacks(record);
    return viewApi(record);
}

/**
 * Serialize a mounted view into plain JSON-compatible data (no event handlers).
 * The result can be passed to `createView` / `createViewFromSerialized`.
 */
export function serializeView(viewId) {
    const record = views.get(viewId);
    if (!record) throw new Error(`View not found: ${viewId}`);
    return serializeNode(record.tree);
}

function assertSerializedTree(node, path = 'root') {
    if (typeof node === 'string') return;
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
        throw new TypeError(`Serialized view node must be a string or an object (at ${path}).`);
    }
    if (node.on !== undefined) {
        throw new TypeError(`Serialized view cannot contain event handlers (at ${path}).`);
    }
    if (node.children !== undefined) {
        if (!Array.isArray(node.children)) {
            throw new TypeError(`Serialized view children must be an array (at ${path}).`);
        }
        node.children.forEach((child, index) => assertSerializedTree(child, `${path}[${index}]`));
    }
}

/**
 * Mount a view from a tree produced by `serializeView` (or any handler-free tree).
 *
 * @param {string} extensionId Owning extension (must be registered with Core).
 * @param {object|string} serialized Handler-free node tree.
 * @param {{ id?: string, target?: Element|string }} [options]
 */
export function createViewFromSerialized(extensionId, serialized, options = {}) {
    assertSerializedTree(serialized);
    return createView(extensionId, { ...options, root: serialized });
}

export function getView(viewId) {
    const record = views.get(viewId);
    return record ? viewApi(record) : null;
}

export function listViews(extensionId) {
    return [...views.values()]
        .filter(record => extensionId === undefined || record.extensionId === extensionId)
        .map(record => ({ id: record.id, extensionId: record.extensionId, root: describeNode(record.tree) }));
}

export function destroyAllViews(extensionId) {
    let destroyed = 0;
    for (const record of [...views.values()]) {
        if (extensionId === undefined || record.extensionId === extensionId) {
            disposeEntry(record.root);
            record.element.remove();
            record.destroyed = true;
            record.mounts = new Map();
            views.delete(record.id);
            destroyed += 1;
        }
    }
    if (extensionId !== undefined) cleanupBound.delete(extensionId);
    return destroyed;
}

export function resetViews() {
    for (const record of views.values()) {
        disposeEntry(record.root);
        record.element.remove();
    }
    views.clear();
    cleanupBound.clear();
    idCounter = 0;
}
