/** Additive author API: scoped ownership, local state and the existing view engine. */
import * as core from '../Loom%20Core/index.js';
import { getComponent, registerComponent, unregisterComponent } from './components.js';
import { registerCompositeComponent } from './composite.js';
import { copyJson } from './composite-structure.js';
import { createView, getView } from './views.js';
import { SLOTS } from './slots.js';
import { createCompositeStyle, prepareCompositeCss } from './composite-styles.js';
import { registerHtmlComponent } from './html-template.js';

let nextApp = 0;
function issue(code, message) { return Object.assign(new Error(message), { code }); }
function errorInfo(error) { return Object.freeze({ code: typeof error?.code === 'string' ? error.code : 'UI_ACTION_FAILED', message: error instanceof Error ? error.message : String(error) }); }
function callWithSignals(client, targetId, capabilityId, input, options, actionSignal) {
    if (!options || typeof options !== 'object' || Array.isArray(options)
        || (options.signal !== undefined && !(options.signal instanceof AbortSignal))) {
        return client.call(targetId, capabilityId, input, options);
    }
    const externalSignal = options.signal;
    if (!externalSignal) return client.call(targetId, capabilityId, input, { ...options, signal: actionSignal });
    const controller = new AbortController();
    const abort = () => controller.abort();
    const unlink = () => {
        actionSignal.removeEventListener('abort', abort);
        externalSignal.removeEventListener('abort', abort);
    };
    actionSignal.addEventListener('abort', abort, { once: true });
    externalSignal.addEventListener('abort', abort, { once: true });
    if (actionSignal.aborted || externalSignal.aborted) abort();
    let call;
    try { call = client.call(targetId, capabilityId, input, { ...options, signal: controller.signal }); }
    catch (error) { unlink(); throw error; }
    return Promise.resolve(call).finally(unlink);
}
function immutable(value) {
    if (value && typeof value === 'object') { for (const child of Object.values(value)) immutable(child); Object.freeze(value); }
    return value;
}
function stateCopy(value) {
    const copy = copyJson(value, 'UI state');
    if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw new TypeError('UI state must be a plain JSON object.');
    return immutable(copy);
}
function synchronous(fn, args, label) {
    if (Object.prototype.toString.call(fn) === '[object AsyncFunction]') throw new TypeError(label + ' must be synchronous.');
    const value = fn(...args);
    if (value && typeof value.then === 'function') { void Promise.resolve(value).catch(() => {}); throw new TypeError(label + ' must be synchronous.'); }
    return value;
}

/** Call in activate (or while active). An expired scope never revives on re-enable. */
export function forExtension(extensionId) {
    const client = core.createCapabilityClient(extensionId);
    const controller = new AbortController();
    const apps = new Set();
    const components = new Map();
    let detachCleanup = () => {};
    const expire = () => {
        if (controller.signal.aborted) return;
        controller.abort();
        client.signal.removeEventListener('abort', expire);
        for (const app of [...apps]) { try { app.destroy(); } catch { /* Continue releasing sibling apps. */ } }
        for (const [id, definition] of components) if (getComponent(id) === definition) unregisterComponent(id);
        components.clear();
        detachCleanup();
    };
    function live() {
        if (controller.signal.aborted || client.signal.aborted) throw issue('UI_SCOPE_DISPOSED', 'This UI scope has expired; create a new scope during activation.');
    }
    client.signal.addEventListener('abort', expire, { once: true });
    detachCleanup = core.addCleanup(extensionId, expire);
    function componentId(name) {
        live();
        if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new TypeError('Local UI name must be an identifier.');
        return extensionId + '.' + name;
    }
    return Object.freeze({
        extensionId, signal: controller.signal, componentId,
        registerComponent(definition) { live(); const value = registerComponent(extensionId, { ...definition, id: componentId(definition?.id) }); components.set(value.id, getComponent(value.id)); return value; },
        registerCompositeComponent(definition) { live(); const value = registerCompositeComponent(extensionId, { ...definition, id: componentId(definition?.id) }); components.set(value.id, getComponent(value.id)); return value; },
        registerHtmlComponent(definition) { live(); const value = registerHtmlComponent(extensionId, { ...definition, id: componentId(definition?.id) }); components.set(value.id, getComponent(value.id)); return value; },
        mount(options) {
            live();
            const app = createApp(extensionId, client, options, () => apps.delete(app));
            apps.add(app);
            if (app.signal.aborted) apps.delete(app);
            return app;
        },
        dispose: expire,
    });
}

function createApp(extensionId, client, options = {}, onDispose) {
    if (!options || typeof options !== 'object' || typeof options.render !== 'function') throw new TypeError('UI mount requires a synchronous render(state, app) function.');
    if (options.slot !== undefined && options.target !== undefined) throw new TypeError('Choose either slot or target, not both.');
    const slot = options.target === undefined ? options.slot ?? 'panel' : null;
    if (slot !== null && !Object.hasOwn(SLOTS, slot)) throw new TypeError('Unknown UI slot: ' + slot);
    const target = slot === null ? options.target : SLOTS[slot];
    if (!(typeof target === 'string' || target instanceof Element)) throw new TypeError('UI target must be an Element or selector.');
    const timeoutMs = options.timeoutMs ?? 15000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('UI mount timeoutMs must be a positive safe integer.');
    if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw new TypeError('UI mount signal must be an AbortSignal.');
    if (options.onError !== undefined && typeof options.onError !== 'function') throw new TypeError('UI onError must be a function.');
    const preparedCss = prepareCompositeCss(options.css ?? '');
    const definitions = options.actions ?? {};
    if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions) || Object.values(definitions).some(action => typeof action !== 'function')) throw new TypeError('UI actions must be a map of functions.');
    const id = extensionId + '.' + (options.name ?? 'app-' + (++nextApp));
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw new TypeError('UI app name must be an identifier.');
    let state = stateCopy(options.state ?? {});
    const controller = new AbortController();
    let view = null, wrapper = null, timer = null, rendering = false, updating = false, mounted = false;
    let appStyle = null;
    let lastError = null;
    let renderState = null;
    let resolveReady, rejectReady;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    void ready.catch(() => {}); // synchronous lifecycle authors may observe through status instead
    const actionRecords = new Map();
    const app = {
        id, extensionId, ready, signal: controller.signal,
        get state() { return renderState ?? state; },
        get status() { return !mounted && lastError ? 'failed' : controller.signal.aborted ? 'disposed' : mounted ? 'mounted' : 'waiting'; },
        get error() { return lastError; },
        get element() { return wrapper; },
        actions: Object.create(null),
        setState(patch) {
            assertLive();
            if (rendering) throw issue('UI_RENDER_WRITE', 'Do not change state while rendering; use an event or action.');
            if (updating) throw issue('UI_STATE_REENTRY', 'State updater cannot re-enter UI state changes.');
            updating = true;
            try {
                const changes = typeof patch === 'function' ? synchronous(patch, [state], 'State updater') : patch;
                assertLive();
                const copied = stateCopy(changes);
                const candidate = stateCopy({ ...state, ...copied });
                draw(candidate);
                assertLive();
                state = candidate;
                lastError = null;
                return state;
            } finally { updating = false; }
        },
        bind(key) {
            assertLive();
            if (typeof key !== 'string' || !Object.hasOwn(renderState ?? state, key)) throw new TypeError('Bind an existing top-level UI state key: ' + key);
            return Object.freeze({ get value() { return (renderState ?? state)[key]; }, set: value => app.setState({ [key]: value }) });
        },
        refresh() { assertLive(); draw(state); lastError = null; return app; },
        destroy() {
            if (controller.signal.aborted) return false;
            controller.abort();
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', dispose);
            client.signal.removeEventListener('abort', dispose);
            for (const record of actionRecords.values()) record.cancel(false);
            try {
                const currentView = getView(id);
                if (view && currentView?.extensionId === extensionId && currentView.element === view.element) view.destroy();
            }
            finally { appStyle?.destroy(); appStyle = null; wrapper?.remove(); view = null; rejectReady(issue('UI_APP_DISPOSED', 'UI app was disposed before it mounted.')); onDispose(); }
            return true;
        },
    };
    function assertLive() {
        if (controller.signal.aborted || client.signal.aborted) throw issue('UI_APP_DISPOSED', 'This UI app has been disposed.');
    }
    function report(error) {
        lastError = errorInfo(error);
        try { options.onError?.(lastError, app); } catch { /* Reporting must not break cleanup. */ }
    }
    function draw(candidate) {
        if (!view) return;
        assertLive();
        if (rendering) throw issue('UI_RENDER_REENTRY', 'UI render cannot re-enter itself.');
        rendering = true; renderState = candidate;
        try {
            const tree = synchronous(options.render, [candidate, app], 'UI render');
            assertLive();
            view.reconcileRoot(tree);
        } catch (error) { report(error); throw error; }
        finally { rendering = false; renderState = null; }
    }
    function redrawAction() {
        if (controller.signal.aborted || !view) return;
        try { draw(state); } catch { /* Previous view is retained; app.error/onError exposes failure. */ }
    }
    for (const [name, handler] of Object.entries(definitions)) {
        let current = null, pending = false, error = null, result;
        const record = {
            get pending() { return pending; }, get error() { return error; }, get result() { return result; },
            run(...args) {
                if (controller.signal.aborted || client.signal.aborted) return Promise.resolve({ success: false, error: errorInfo(issue('UI_APP_DISPOSED', 'This UI app has been disposed.')) });
                if (rendering) return Promise.resolve({ success: false, error: errorInfo(issue('UI_RENDER_WRITE', 'Actions cannot start while rendering.')) });
                if (current) return current.promise;
                let finish;
                const token = { controller: new AbortController(), promise: new Promise(resolve => { finish = resolve; }), finish: value => finish(value) };
                current = token; pending = true; error = null; result = undefined;
                const active = () => !controller.signal.aborted && !client.signal.aborted && current === token && !token.controller.signal.aborted;
                const requireActive = () => { if (!active()) throw issue('UI_ACTION_CANCELLED', 'This UI action is no longer active.'); };
                const context = Object.freeze({
                    signal: token.controller.signal,
                    get state() { requireActive(); return state; },
                    setState(patch) { requireActive(); return app.setState(patch); },
                    call(targetId, capabilityId, input, callOptions = {}) { requireActive(); return callWithSignals(client, targetId, capabilityId, input, callOptions, token.controller.signal); },
                });
                redrawAction();
                void Promise.resolve().then(async () => {
                    requireActive();
                    const value = await handler(context, ...args);
                    requireActive();
                    return value;
                }).then(value => {
                    if (!active()) return;
                    current = null; pending = false; result = value;
                    token.finish({ success: true, data: value }); redrawAction();
                }, cause => {
                    if (!active()) return;
                    current = null; pending = false; error = errorInfo(cause);
                    token.finish({ success: false, error }); redrawAction();
                });
                return token.promise;
            },
            cancel(redraw = true) {
                const token = current;
                if (!token) return false;
                current = null; pending = false;
                token.controller.abort();
                token.finish({ success: false, error: errorInfo(issue('UI_ACTION_CANCELLED', 'UI action was cancelled.')) });
                if (redraw) redrawAction();
                return true;
            },
        };
        Object.freeze(record); actionRecords.set(name, record); app.actions[name] = record;
    }
    Object.freeze(app.actions);
    Object.freeze(app);
    function dispose() { app.destroy(); }
    client.signal.addEventListener('abort', dispose, { once: true });
    options.signal?.addEventListener('abort', dispose, { once: true });
    const deadline = Date.now() + timeoutMs;
    function attempt() {
        timer = null;
        if (controller.signal.aborted) return;
        if (options.signal?.aborted || client.signal.aborted) { dispose(); return; }
        try {
            const container = typeof target === 'string' ? document.querySelector(target) : target;
            if (container) {
                if (getView(id)) throw issue('UI_APP_EXISTS', 'UI view already exists: ' + id);
                wrapper = document.createElement('div');
                wrapper.className = 'loom-app'; wrapper.dataset.loomApp = id;
                if (slot) wrapper.dataset.slot = slot;
                appStyle = createCompositeStyle(wrapper, preparedCss);
                container.append(wrapper);
                rendering = true; renderState = state;
                try {
                    const tree = synchronous(options.render, [state, app], 'UI render');
                    assertLive();
                    view = createView(extensionId, { id, target: wrapper, root: tree });
                } finally { rendering = false; renderState = null; }
                if (controller.signal.aborted) { view?.destroy(); wrapper.remove(); return; }
                mounted = true; resolveReady(app); return;
            }
            if (Date.now() >= deadline) throw issue('UI_MOUNT_TIMEOUT', 'UI mount target did not appear: ' + target);
            timer = setTimeout(attempt, Math.min(50, Math.max(1, deadline - Date.now())));
        } catch (error) {
            report(error); rejectReady(error); dispose();
        }
    }
    // Defer so the returned app is available to the scope's disposal bookkeeping.
    queueMicrotask(attempt);
    return app;
}
