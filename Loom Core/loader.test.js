import test from 'node:test';
import assert from 'node:assert/strict';
import { afterEach } from 'node:test';
import {
    activateExtension,
    addCleanup,
    checkPermission,
    deactivateExtension,
    emit,
    getExtensionState,
    getRuntimeInfo,
    getState,
    grantPermission,
    importExtension,
    listExtensionStates,
    listExtensions,
    listPermissionRequests,
    listPermissions,
    listStateKeys,
    loadExtension,
    registerExtension,
    setState,
    startExtensions,
    subscribe,
    unloadExtension,
    unregisterExtension,
} from './index.js';

const prefix = 'loader-test';
const ids = {
    base: `${prefix}-base`,
    dependent: `${prefix}-dependent`,
    broken: `${prefix}-broken`,
    plain: `${prefix}-plain`,
};

afterEach(() => {
    for (const id of Object.values(ids)) unregisterExtension(id);
});

function manifest(overrides = {}) {
    return { id: ids.base, name: 'Loader Base', version: '1.0.0', ...overrides };
}

test('loads a manifest, registers identity, and activates it', () => {
    const calls = [];
    const loaded = loadExtension(manifest({
        entry: 'extensions/base/index.js',
        activate: event => calls.push(['activate', event.id]),
        deactivate: event => calls.push(['deactivate', event.id]),
    }));

    assert.deepEqual(loaded, {
        id: ids.base,
        name: 'Loader Base',
        version: '1.0.0',
        state: 'loaded',
        entry: 'extensions/base/index.js',
        dependencies: [],
        missingDependencies: [],
        permissions: [],
        error: null,
    });
    assert.ok(listExtensions().some(extension => extension.id === ids.base), 'identity is registered on load');
    assert.deepEqual(calls, [], 'loading must not run extension code');

    const active = activateExtension(ids.base);
    assert.equal(active.state, 'active');
    assert.deepEqual(calls, [['activate', ids.base]]);

    const inactive = deactivateExtension(ids.base);
    assert.equal(inactive.state, 'inactive');
    assert.deepEqual(calls, [['activate', ids.base], ['deactivate', ids.base]]);
});

test('validates manifests and rejects duplicates', () => {
    assert.throws(() => loadExtension(), /must be an object/);
    assert.throws(() => loadExtension({ name: 'No id' }), /Manifest id must/);
    assert.throws(() => loadExtension({ id: ids.base }), /Manifest name is required/);
    assert.throws(() => loadExtension(manifest({ version: '' })), /version must be a non-empty string/);
    assert.throws(() => loadExtension(manifest({ entry: '' })), /entry must be a non-empty string/);
    assert.throws(() => loadExtension(manifest({ activate: 'nope' })), /activate must be a function/);
    assert.throws(() => loadExtension(manifest({ dependencies: 'x' })), /dependencies must be an array/);
    assert.throws(() => loadExtension(manifest({ dependencies: ['bad id'] })), /dependencies entries/);
    assert.throws(() => loadExtension(manifest({ dependencies: [ids.base] })), /must not include the extension itself/);
    assert.throws(() => loadExtension(manifest({ permissions: ['bad permission'] })), /permissions must be valid permission names/);

    loadExtension(manifest());
    assert.throws(() => loadExtension(manifest({ name: 'Duplicate' })), /already loaded/);
});

test('refuses to activate an extension that was never loaded', () => {
    assert.throws(() => activateExtension('never-loaded'), /not loaded/);
    assert.throws(() => deactivateExtension('never-loaded'), /not loaded/);
    assert.deepEqual(unloadExtension('never-loaded'), { removed: false, cleanupErrors: [] });
});

test('blocks activation on missing dependencies without running the hook', () => {
    const calls = [];
    loadExtension(manifest({ id: ids.base, name: 'Base' }));
    loadExtension(manifest({
        id: ids.dependent,
        name: 'Dependent',
        dependencies: [ids.base],
        activate: () => calls.push('dependent-activate'),
    }));

    const blocked = activateExtension(ids.dependent);
    assert.equal(blocked.state, 'failed');
    assert.equal(blocked.error.code, 'DEPENDENCY_MISSING');
    assert.deepEqual(blocked.error.details.missing, [ids.base]);
    assert.deepEqual(calls, [], 'a blocked extension must not run its hook');

    // Only an *active* dependency unblocks it.
    activateExtension(ids.base);
    const activated = activateExtension(ids.dependent);
    assert.equal(activated.state, 'active');
    assert.deepEqual(calls, ['dependent-activate']);
});

test('treats a deactivated dependency as unmet', () => {
    loadExtension(manifest({ id: ids.base, name: 'Base' }));
    loadExtension(manifest({ id: ids.dependent, name: 'Dependent', dependencies: [ids.base] }));
    activateExtension(ids.base);
    activateExtension(ids.dependent);
    deactivateExtension(ids.base);

    // Re-activation is rejected while the dependency is inactive.
    deactivateExtension(ids.dependent);
    const blocked = activateExtension(ids.dependent);
    assert.equal(blocked.state, 'failed');
    assert.equal(blocked.error.code, 'DEPENDENCY_MISSING');
});

test('accepts an unmanaged bootstrap extension as a satisfied dependency', () => {
    // Extensions registered directly (the host adapter, the UI) ran their setup
    // already; they can never become `active` through the loader, so requiring
    // that state would make them unusable as dependencies.
    registerExtension({ id: ids.plain, name: 'Bootstrap' });
    loadExtension(manifest({ id: ids.dependent, name: 'Dependent', dependencies: [ids.plain] }));

    const state = activateExtension(ids.dependent);
    assert.equal(state.state, 'active');
});

test('reports an unknown dependency as unmet', () => {
    loadExtension(manifest({ id: ids.dependent, name: 'Dependent', dependencies: ['never-registered'] }));
    const blocked = activateExtension(ids.dependent);
    assert.equal(blocked.error.code, 'DEPENDENCY_MISSING');
    assert.deepEqual(blocked.error.details.missing, ['never-registered']);
});

test('isolates activation failures and keeps other extensions usable', () => {
    loadExtension(manifest({ id: ids.broken, name: 'Broken', activate: () => { throw new Error('hook exploded'); } }));
    loadExtension(manifest({ id: ids.base, name: 'Base' }));

    const failed = activateExtension(ids.broken);
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error.code, 'ACTIVATION_FAILED');
    assert.equal(failed.error.message, 'hook exploded');

    const ok = activateExtension(ids.base);
    assert.equal(ok.state, 'active', 'a failed neighbour must not block others');
    assert.equal(activateExtension(ids.base).state, 'active', 'activating twice is idempotent');
    assert.equal(getRuntimeInfo().failedExtensionCount, 1);
    assert.equal(getRuntimeInfo().activeExtensionCount, 1);
});

test('a failed activation can be retried and clear the error', () => {
    let attempts = 0;
    loadExtension(manifest({
        id: ids.broken,
        name: 'Flaky',
        activate: () => {
            attempts += 1;
            if (attempts === 1) throw new Error('first attempt failed');
        },
    }));

    assert.equal(activateExtension(ids.broken).state, 'failed');
    const retried = activateExtension(ids.broken);
    assert.equal(retried.state, 'active');
    assert.equal(retried.error, null);
    assert.equal(attempts, 2);
});

test('requests declared permissions instead of granting them', () => {
    loadExtension(manifest({
        id: ids.base,
        name: 'Permission Seeker',
        permissions: ['host.chat.read', 'host.chat.read'],
    }));
    assert.deepEqual(listPermissionRequests(), [], 'loading must not raise prompts');

    const state = activateExtension(ids.base);
    assert.equal(state.state, 'active');
    const requests = listPermissionRequests().filter(request => request.extensionId === ids.base);
    assert.equal(requests.length, 1, 'duplicate declarations collapse');
    assert.equal(requests[0].permission, 'host.chat.read');
    assert.match(requests[0].reason, /清单/);
    assert.equal(getRuntimeInfo().grantedPermissionCount, 0, 'activation never grants');
});

test('records a deactivation hook failure but still deactivates', () => {
    let calls = 0;
    loadExtension(manifest({
        id: ids.base,
        name: 'Base',
        deactivate: () => {
            calls += 1;
            throw new Error('teardown failed');
        },
    }));
    activateExtension(ids.base);

    const state = deactivateExtension(ids.base);
    assert.equal(state.state, 'inactive');
    assert.equal(state.error.code, 'DEACTIVATION_FAILED');
    assert.equal(state.error.message, 'teardown failed');

    // A repeated deactivate is a no-op: no hook call, and the recorded failure
    // is still reported rather than silently cleared.
    const again = deactivateExtension(ids.base);
    assert.equal(calls, 1, 'the hook must not run twice');
    assert.equal(again.error.code, 'DEACTIVATION_FAILED');
});

test('unloads an active extension and releases its registration', () => {
    loadExtension(manifest({ id: ids.base, name: 'Base' }));
    activateExtension(ids.base);

    const result = unloadExtension(ids.base);
    assert.deepEqual(result, { removed: true, cleanupErrors: [] });
    assert.equal(listExtensions().some(extension => extension.id === ids.base), false);
    assert.equal(getExtensionState(ids.base), null);
});

test('preserved unload deactivates and cleans up while keeping data for managed reloads', () => {
    let cleanups = 0;
    loadExtension(manifest({
        permissions: ['demo.pending'],
        deactivate: () => {
            setState(ids.base, 'value', 3);
            throw new Error('deactivation failed during retained unload');
        },
    }));
    activateExtension(ids.base);
    setState(ids.base, 'value', 2);
    grantPermission(ids.base, 'demo.read');
    addCleanup(ids.base, () => { cleanups += 1; });
    assert.deepEqual(unloadExtension(ids.base, { preserveData: true }), { removed: true, cleanupErrors: [] });
    assert.equal(cleanups, 1);
    assert.equal(getExtensionState(ids.base), null);
    assert.equal(checkPermission(ids.base, 'demo.read'), false);
    assert.deepEqual(listPermissionRequests(), []);
    assert.deepEqual(unloadExtension(ids.base, { preserveData: true }), { removed: false, cleanupErrors: [] });
    loadExtension(manifest());
    assert.equal(getState(ids.base, 'value'), 3, 'deactivation updates survive the reload');
    assert.deepEqual(listPermissions(ids.base), ['demo.read']);
    unloadExtension(ids.base);
    loadExtension(manifest());
    assert.deepEqual(listStateKeys(ids.base), []);
    assert.deepEqual(listPermissions(ids.base), []);
});

test('unload forwards preservation and later deletion for unmanaged or already-unloaded ids', () => {
    registerExtension({ id: ids.plain, name: 'Unmanaged' });
    setState(ids.plain, 'value', 'retained');
    grantPermission(ids.plain, 'demo.read');
    unloadExtension(ids.plain, { preserveData: true });
    registerExtension({ id: ids.plain, name: 'Reloaded' });
    assert.equal(getState(ids.plain, 'value'), 'retained');
    assert.deepEqual(listPermissions(ids.plain), ['demo.read']);
    unloadExtension(ids.plain, { preserveData: true });
    assert.deepEqual(unloadExtension(ids.plain), { removed: false, cleanupErrors: [] });
    registerExtension({ id: ids.plain, name: 'Deleted while disabled' });
    assert.deepEqual(listStateKeys(ids.plain), []);
    assert.deepEqual(listPermissions(ids.plain), []);
});

test('reports unmanaged extensions alongside loaded ones', () => {
    registerExtension({ id: ids.plain, name: 'Registered Directly' });
    loadExtension(manifest({ id: ids.base, name: 'Managed' }));

    const states = listExtensionStates();
    const plain = states.find(state => state.id === ids.plain);
    const managed = states.find(state => state.id === ids.base);
    assert.equal(plain.state, 'unmanaged');
    assert.deepEqual(plain.dependencies, []);
    assert.equal(managed.state, 'loaded');
    assert.deepEqual(getExtensionState(ids.plain).state, 'unmanaged');
});

test('emits lifecycle events for load, activate, fail, deactivate and unload', async () => {
    registerExtension({ id: ids.plain, name: 'Observer' });
    const events = [];
    for (const name of [
        'core:extension:loaded',
        'core:extension:activated',
        'core:extension:failed',
        'core:extension:deactivated',
        'core:extension:unloaded',
    ]) {
        subscribe(ids.plain, name, payload => events.push([name, payload.id, payload.state ?? null]));
    }

    loadExtension(manifest({ id: ids.base, name: 'Base' }));
    activateExtension(ids.base);
    deactivateExtension(ids.base);
    activateExtension(ids.base);
    loadExtension(manifest({ id: ids.broken, name: 'Broken', activate: () => { throw new Error('boom'); } }));
    activateExtension(ids.broken);
    unloadExtension(ids.base);

    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(events.map(([name]) => name), [
        'core:extension:loaded',
        'core:extension:activated',
        'core:extension:deactivated',
        'core:extension:activated',
        'core:extension:loaded',
        'core:extension:failed',
        // Unloading an active extension deactivates it first.
        'core:extension:deactivated',
        'core:extension:unloaded',
    ]);
    // The lifecycle channel is a normal Loom event: listeners receive the payload
    // and a failing listener is reported without breaking delivery.
    assert.deepEqual(await emit('core:extension:loaded', { id: ids.plain, state: 'loaded' }), {
        delivered: 1,
        errors: [],
    });
});

test('starts every loaded extension in dependency order', () => {
    const order = [];
    loadExtension(manifest({
        id: ids.base,
        name: 'Base',
        activate: () => order.push('base'),
    }));
    loadExtension(manifest({
        id: ids.dependent,
        name: 'Dependent',
        dependencies: [ids.base],
        activate: () => order.push('dependent'),
    }));
    // Declared before its dependency to prove the order is computed, not declarative.
    loadExtension(manifest({
        id: ids.plain,
        name: 'Plain',
        activate: () => order.push('plain'),
    }));

    const result = startExtensions();
    // Only the dependency constraint is guaranteed; independent extensions start
    // in load order.
    assert.deepEqual(order.slice().sort(), ['base', 'dependent', 'plain']);
    assert.ok(order.indexOf('base') < order.indexOf('dependent'), 'the dependency started first');
    assert.deepEqual(result.activated.slice().sort(), [ids.base, ids.dependent, ids.plain].sort());
    assert.deepEqual(result.failed, []);
});

test('a dependent starts after its dependency even when it loads first', () => {
    let dependencyWasActive = null;
    loadExtension(manifest({
        id: ids.dependent,
        name: 'Dependent',
        dependencies: [ids.base],
        activate: () => {
            dependencyWasActive = getExtensionState(ids.base).state === 'active';
        },
    }));
    loadExtension(manifest({ id: ids.base, name: 'Base' }));

    startExtensions();
    assert.equal(dependencyWasActive, true, 'the hook saw its dependency already active');
});

test('startExtensions reports failures instead of throwing, and blocks dependents', () => {
    loadExtension(manifest({
        id: ids.broken,
        name: 'Broken',
        activate: () => { throw new Error('nope'); },
    }));
    loadExtension(manifest({ id: ids.dependent, name: 'Dependent', dependencies: [ids.broken] }));

    const result = startExtensions();
    const failedIds = result.failed.map(entry => entry.id);
    assert.deepEqual(failedIds.sort(), [ids.broken, ids.dependent].sort());
    assert.equal(result.failed.find(entry => entry.id === ids.broken).error.code, 'ACTIVATION_FAILED');
    assert.equal(result.failed.find(entry => entry.id === ids.dependent).error.code, 'DEPENDENCY_MISSING');
});

test('a dependency cycle fails both members rather than hanging', () => {
    loadExtension(manifest({ id: ids.base, name: 'A', dependencies: [ids.dependent] }));
    loadExtension(manifest({ id: ids.dependent, name: 'B', dependencies: [ids.base] }));

    const result = startExtensions();
    assert.deepEqual(result.activated, []);
    assert.deepEqual(result.failed.map(entry => entry.error.code).sort(), ['DEPENDENCY_MISSING', 'DEPENDENCY_MISSING']);
});

test('startExtensions is idempotent for already active extensions', () => {
    loadExtension(manifest({ id: ids.base, name: 'Base' }));
    activateExtension(ids.base);

    const result = startExtensions();
    assert.deepEqual(result.activated, [ids.base]);
    assert.deepEqual(result.failed, []);
});

test('imports an extension module and activates it', async () => {
    const source = `export default { id: '${ids.plain}', name: 'Imported', version: '2.1.0',
        activate: () => { globalThis.__loomImportedActivated = true; } };`;
    const result = await importExtension(`data:text/javascript,${encodeURIComponent(source)}`);

    assert.equal(result.id, ids.plain);
    assert.equal(result.state, 'active');
    assert.equal(globalThis.__loomImportedActivated, true);
    assert.equal(getExtensionState(ids.plain).version, '2.1.0');
    delete globalThis.__loomImportedActivated;
});

test('merges a package manifest.json with the module hooks', async () => {
    // A package ships identity in manifest.json and hooks in code; both must land
    // in the same registration.
    const result = await importExtension(
        `data:text/javascript,${encodeURIComponent(`export default { activate: () => { globalThis.__loomPackageHook = true; } };`)}`,
        { manifest: { id: ids.plain, name: 'Packaged', version: '3.0.0', dependencies: [] } },
    );

    assert.equal(result.state, 'active', 'the package activates with its JSON identity');
    assert.equal(globalThis.__loomPackageHook, true, 'the code hook runs');
    const state = getExtensionState(ids.plain);
    assert.equal(state.name, 'Packaged');
    assert.equal(state.version, '3.0.0');
    delete globalThis.__loomPackageHook;
});

test('a package manifest cannot drop the module activate hook', async () => {
    const result = await importExtension(
        `data:text/javascript,${encodeURIComponent('export default { activate: () => {} };')}`,
        { manifest: { id: ids.dependent, name: 'No hook override' } },
    );
    assert.equal(result.state, 'active');
    assert.deepEqual(result.error, null);
});

test('imports a manifest exported as a function or via options', async () => {
    const asFunction = await importExtension(
        `data:text/javascript,${encodeURIComponent(`export default () => ({ id: '${ids.base}', name: 'From factory' });`)}`,
    );
    assert.equal(asFunction.state, 'active');

    const viaOptions = await importExtension(
        `data:text/javascript,${encodeURIComponent('export const other = 1;')}`,
        { manifest: { id: ids.dependent, name: 'From options' } },
    );
    assert.equal(viaOptions.state, 'active');
});

test('imports can stop at load without activating', async () => {
    const result = await importExtension(
        `data:text/javascript,${encodeURIComponent(`export default { id: '${ids.plain}', name: 'Loaded only' };`)}`,
        { activate: false },
    );
    assert.equal(result.state, 'loaded');
    assert.equal(getExtensionState(ids.plain).state, 'loaded');
});

test('import failures are reported, never thrown', async () => {
    const broken = await importExtension('data:text/javascript,this is not javascript');
    assert.equal(broken.state, 'failed');
    assert.equal(broken.error.code, 'IMPORT_FAILED');

    const noManifest = await importExtension(`data:text/javascript,${encodeURIComponent('export const x = 1;')}`);
    assert.equal(noManifest.state, 'failed');
    assert.equal(noManifest.error.code, 'MANIFEST_MISSING');

    const invalidManifest = await importExtension(
        `data:text/javascript,${encodeURIComponent('export default { name: "No id" };')}`,
    );
    assert.equal(invalidManifest.state, 'failed');
    assert.equal(invalidManifest.error.code, 'MANIFEST_INVALID');

    const factoryThrows = await importExtension(
        `data:text/javascript,${encodeURIComponent('export default () => { throw new Error("factory boom"); };')}`,
    );
    assert.equal(factoryThrows.state, 'failed');
    assert.equal(factoryThrows.error.code, 'MANIFEST_FAILED');

    await assert.rejects(() => importExtension(''), /non-empty string/);
});


import * as failureRuntime from './index.js';

test('native async lifecycle hooks are rejected before their body runs', () => {
    let ran = false;
    loadExtension(manifest({ activate: async () => { ran = true; } }));
    const state = activateExtension(ids.base);
    assert.equal(ran, false);
    assert.equal(state.state, 'failed');
    assert.equal(state.error.code, 'ACTIVATION_FAILED');
    assert.equal(state.error.details.reason, 'ASYNC_LIFECYCLE_UNSUPPORTED');
    assert.equal(state.then, undefined, 'the lifecycle API remains synchronous');
    assert.ok(failureRuntime.listExtensions().some(extension => extension.id === ids.base));
    unloadExtension(ids.base);
    loadExtension(manifest({ activate: async function* () { ran = true; } }));
    assert.equal(activateExtension(ids.base).error.details.reason, 'ASYNC_LIFECYCLE_UNSUPPORTED');
    assert.equal(ran, false);
});

test('dynamic lifecycle thenables fail synchronously and consume rejected work', async () => {
    for (const hook of [
        () => Promise.reject(new Error('late activate rejection')),
        () => ({ then(resolve, reject) { reject(new Error('thenable rejected')); } }),
        () => ({ then(resolve) { resolve(); } }),
    ]) {
        loadExtension(manifest({ activate: hook }));
        const state = activateExtension(ids.base);
        assert.equal(state.state, 'failed');
        assert.equal(state.error.details.reason, 'ASYNC_LIFECYCLE_UNSUPPORTED');
        unloadExtension(ids.base);
    }
    loadExtension(manifest({ activate: () => Object.defineProperty({}, 'then', { get() { throw new Error('activate then getter'); } }) }));
    assert.match(activateExtension(ids.base).error.message, /activate then getter/);
    await new Promise(resolve => setImmediate(resolve));
});

test('deactivation rejects asynchronous hooks while retaining the inactive contract', async () => {
    let ran = false;
    loadExtension(manifest({ deactivate: async () => { ran = true; } }));
    activateExtension(ids.base);
    let state = deactivateExtension(ids.base);
    assert.equal(ran, false);
    assert.equal(state.state, 'inactive');
    assert.equal(state.error.code, 'DEACTIVATION_FAILED');
    assert.equal(state.error.details.reason, 'ASYNC_LIFECYCLE_UNSUPPORTED');
    unloadExtension(ids.base);
    loadExtension(manifest({ deactivate: () => Promise.reject(new Error('late deactivate rejection')) }));
    activateExtension(ids.base);
    state = deactivateExtension(ids.base);
    assert.equal(state.state, 'inactive');
    assert.equal(state.error.details.reason, 'ASYNC_LIFECYCLE_UNSUPPORTED');
    await new Promise(resolve => setImmediate(resolve));
});

test('activation failure clears owner resources and restores cloned state grants and requests', async t => {
    const rt = failureRuntime;
    const savedState = new Map();
    let savedGrants = [];
    let fail = true;
    const neighbor = 'loader-neighbor';
    t.mock.method(console, 'warn', () => {});
    rt.setStateStore({ load: id => savedState.get(id) ?? null,
        save: (id, snapshot) => savedState.set(id, structuredClone(snapshot)), remove: id => savedState.delete(id) });
    rt.setPermissionStore({ load: () => [{ extensionId: 'loader-pending-late', permissions: ['demo.late'] }],
        save: grants => { savedGrants = structuredClone(grants); } });
    try {
        rt.registerExtension({ id: neighbor, name: 'Neighbor' });
        rt.setState(neighbor, 'untouched', { value: 9 });
        rt.registerCapability(neighbor, { id: 'echo', name: 'Neighbor', execute: () => 9 });
        loadExtension(manifest({ permissions: ['demo.declared'], activate() {
            rt.getState(ids.base, 'nested').items.push('mutated');
            rt.setState(ids.base, 'added', true);
            rt.revokePermission(ids.base, 'demo.before');
            rt.grantPermission(ids.base, 'demo.new');
            const prior = rt.listPermissionRequests().find(request => request.extensionId === ids.base && request.permission === 'demo.before-request');
            if (prior) rt.resolvePermissionRequest(prior.id, { approved: true });
            rt.requestPermission(ids.base, 'demo.new-request');
            rt.registerCapability(ids.base, { id: 'partial', name: 'Partial', execute: () => 42 });
            rt.registerType(ids.base, { id: 'partial', name: 'Partial' });
            rt.subscribe(ids.base, 'demo:partial', () => {});
            rt.addCleanup(ids.base, () => {
                rt.setState(ids.base, 'cleanup-added', true);
                rt.grantPermission(ids.base, 'demo.cleanup');
                throw new Error('cleanup failed');
            });
            if (fail) throw new Error('original hook failure');
        } }));
        rt.setState(ids.base, 'nested', { items: ['before'] });
        rt.grantPermission(ids.base, 'demo.before');
        const prior = rt.requestPermission(ids.base, 'demo.before-request');
        const state = activateExtension(ids.base);
        assert.equal(state.state, 'failed');
        assert.equal(state.error.message, 'original hook failure');
        assert.match(state.error.details.rollback.cleanupErrors[0].message, /cleanup failed/);
        assert.deepEqual(rt.getState(ids.base, 'nested'), { items: ['before'] });
        assert.deepEqual(rt.listStateKeys(ids.base), ['nested']);
        assert.deepEqual(rt.listPermissions(ids.base), ['demo.before']);
        assert.deepEqual(rt.listPermissionRequests().filter(request => request.extensionId === ids.base).map(request => request.id), [prior.requestId]);
        assert.deepEqual(savedState.get(ids.base), { nested: { items: ['before'] } });
        assert.deepEqual(savedGrants.find(entry => entry.extensionId === ids.base).permissions, ['demo.before']);
        assert.deepEqual(savedGrants.find(entry => entry.extensionId === 'loader-pending-late').permissions, ['demo.late']);
        assert.deepEqual(rt.listCapabilities(ids.base), []);
        assert.deepEqual(rt.listTypes(ids.base), []);
        assert.equal((await rt.emit('demo:partial', null)).delivered, 0);
        assert.equal((await rt.executeCapability(neighbor, 'echo', null)).data, 9);
        assert.deepEqual(rt.getState(neighbor, 'untouched'), { value: 9 });
        fail = false;
        assert.equal(activateExtension(ids.base).state, 'active', 'all cleared resources can register on retry');
        assert.equal((await rt.executeCapability(ids.base, 'partial', null)).data, 42);
    } finally {
        rt.setStateStore(null);
        rt.setPermissionStore(null);
        rt.unregisterExtension(neighbor);
        unloadExtension(ids.base);
    }
});

test('rollback reports failed persistence without replacing restored in-memory data or the hook error', t => {
    const rt = failureRuntime;
    let failing = false;
    t.mock.method(console, 'warn', () => {});
    rt.setStateStore({ load: () => null, save() { if (failing) throw new Error('state offline'); }, remove() { if (failing) throw new Error('state offline'); } });
    rt.setPermissionStore({ load: () => [], save() { if (failing) throw new Error('grants offline'); } });
    try {
        loadExtension(manifest({ activate() {
            rt.setState(ids.base, 'saved', { value: 'new' });
            rt.grantPermission(ids.base, 'demo.new');
            failing = true;
            throw new Error('primary failure');
        } }));
        rt.setState(ids.base, 'saved', { value: 'old' });
        rt.setState(ids.base, 'live-only', () => 'not cloneable');
        rt.grantPermission(ids.base, 'demo.old');
        const state = activateExtension(ids.base);
        assert.equal(state.error.message, 'primary failure');
        assert.deepEqual(state.error.details.rollback.restoreErrors.map(error => error.code), ['STATE_STORE_RESTORE_FAILED', 'PERMISSION_STORE_RESTORE_FAILED']);
        assert.deepEqual(state.error.details.rollback.skippedStateKeys, ['live-only']);
        assert.deepEqual(rt.getState(ids.base, 'saved'), { value: 'old' });
        assert.equal(rt.getState(ids.base, 'live-only'), undefined);
        assert.deepEqual(rt.listPermissions(ids.base), ['demo.old']);
    } finally {
        rt.setStateStore(null);
        rt.setPermissionStore(null);
        unloadExtension(ids.base);
    }
});

test('failed reactivation clears resources owned before activation without reviving old runtime objects', async () => {
    const rt = failureRuntime;
    let fail = false;
    let cleanupCount = 0;
    loadExtension(manifest({ activate() {
        if (!fail) {
            rt.registerCapability(ids.base, { id: 'running', name: 'Running', execute: () => 1 });
            rt.addCleanup(ids.base, () => { cleanupCount += 1; });
        } else throw new Error('reactivation failed');
    } }));
    activateExtension(ids.base);
    rt.setState(ids.base, 'keep', { value: 2 });
    deactivateExtension(ids.base);
    assert.equal((await rt.executeCapability(ids.base, 'running', null)).error.code, 'PROVIDER_UNAVAILABLE', 'inactive resources remain registered but cannot execute');
    fail = true;
    assert.equal(activateExtension(ids.base).state, 'failed');
    assert.equal(cleanupCount, 1);
    assert.deepEqual(rt.listCapabilities(ids.base), []);
    assert.deepEqual(rt.getState(ids.base, 'keep'), { value: 2 });
});

test('dependency health reports transitive loss and recovery without rerunning active dependents', async () => {
    const rt = failureRuntime;
    const observer = 'loader-health-observer';
    const changes = [];
    let dependentRuns = 0;
    let leafRuns = 0;
    rt.registerExtension({ id: observer, name: 'Health Observer' });
    rt.subscribe(observer, 'core:extension:dependency-changed', event => changes.push(event));
    try {
        loadExtension(manifest({ id: ids.plain, name: 'Leaf', dependencies: [ids.dependent], activate: () => { leafRuns += 1; } }));
        loadExtension(manifest({ id: ids.dependent, name: 'Dependent', dependencies: [ids.base], activate: () => { dependentRuns += 1; } }));
        loadExtension(manifest());
        startExtensions();
        await new Promise(resolve => setImmediate(resolve));
        changes.length = 0;
        deactivateExtension(ids.base);
        assert.deepEqual(getExtensionState(ids.dependent).missingDependencies, [ids.base]);
        assert.deepEqual(getExtensionState(ids.plain).missingDependencies, [ids.base]);
        assert.equal(getExtensionState(ids.plain).state, 'active');
        listExtensionStates();
        getExtensionState(ids.plain);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(changes.length, 2, 'unchanged reads do not emit a notification storm');
        assert.deepEqual(changes.find(change => change.id === ids.plain), { id: ids.plain, missing: [ids.base], previousMissing: [] });
        loadExtension(manifest({ id: ids.broken, name: 'New Consumer', dependencies: [ids.dependent] }));
        assert.deepEqual(activateExtension(ids.broken).error.details.missing, [ids.base], 'an active unhealthy provider cannot satisfy new activation');
        activateExtension(ids.base);
        assert.deepEqual(getExtensionState(ids.plain).missingDependencies, []);
        assert.equal(dependentRuns, 1);
        assert.equal(leafRuns, 1);
        rt.unregisterExtension(ids.base);
        assert.equal(getExtensionState(ids.base), null, 'direct unregister is reconciled lazily');
        assert.deepEqual(getExtensionState(ids.plain).missingDependencies, [ids.base]);
        const copy = getExtensionState(ids.plain);
        copy.missingDependencies.length = 0;
        assert.deepEqual(getExtensionState(ids.plain).missingDependencies, [ids.base]);
    } finally {
        rt.unregisterExtension(observer);
    }
});

test('unmanaged dependency health follows direct unregister and registration on read', () => {
    failureRuntime.registerExtension({ id: ids.base, name: 'Bootstrap' });
    loadExtension(manifest({ id: ids.dependent, name: 'Consumer', dependencies: [ids.base] }));
    assert.equal(activateExtension(ids.dependent).state, 'active');
    failureRuntime.unregisterExtension(ids.base);
    assert.deepEqual(getExtensionState(ids.dependent).missingDependencies, [ids.base]);
    failureRuntime.registerExtension({ id: ids.base, name: 'Bootstrap Again' });
    assert.deepEqual(getExtensionState(ids.dependent).missingDependencies, []);
    assert.deepEqual(getExtensionState(ids.base).missingDependencies, []);
});

test('scoped start uses dependency order but never starts providers outside its candidate set', () => {
    let unrelatedRuns = 0;
    loadExtension(manifest({ id: ids.dependent, name: 'Consumer', dependencies: [ids.base] }));
    loadExtension(manifest());
    loadExtension(manifest({ id: ids.plain, name: 'Not Selected', activate: () => { unrelatedRuns += 1; } }));
    let result = startExtensions({ ids: [ids.dependent] });
    assert.equal(result.failed[0].error.code, 'DEPENDENCY_MISSING');
    assert.equal(getExtensionState(ids.base).state, 'loaded');
    result = startExtensions({ ids: [ids.dependent, ids.base, ids.dependent] });
    assert.deepEqual(result.activated, [ids.base, ids.dependent]);
    assert.deepEqual(result.failed, []);
    assert.equal(unrelatedRuns, 0);
    assert.equal(getExtensionState(ids.plain).state, 'loaded');
    assert.deepEqual(startExtensions({ ids: [] }), { activated: [], failed: [] });
    assert.equal(startExtensions({ ids: ['not-loaded'] }).failed[0].error.code, 'EXTENSION_NOT_LOADED');
    assert.throws(() => startExtensions({ ids: 'all' }), /array of valid extension ids/);
    assert.throws(() => startExtensions({ ids: ['../invalid'] }), /array of valid extension ids/);
});

test('scoped dependency cycles fail and do not activate unrelated packages', () => {
    loadExtension(manifest({ dependencies: [ids.dependent] }));
    loadExtension(manifest({ id: ids.dependent, name: 'Other', dependencies: [ids.base] }));
    loadExtension(manifest({ id: ids.plain, name: 'Disabled elsewhere' }));
    const result = startExtensions({ ids: [ids.base, ids.dependent] });
    assert.deepEqual(result.failed.map(entry => entry.error.code), ['DEPENDENCY_MISSING', 'DEPENDENCY_MISSING']);
    assert.equal(getExtensionState(ids.plain).state, 'loaded');
});


test('failed activation releases real UI and prompt owners and allows fresh cleanup binding', async () => {
    const rt = failureRuntime;
    const globals = new Map(['document', 'window', 'Node', 'Element', 'HTMLElement', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'SillyTavern', 'jQuery'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const { installDomFixture } = await import('../Loom UI/dom-fixture.js');
    const fixture = installDomFixture();
    const components = await import('../Loom UI/components.js');
    const views = await import('../Loom UI/views.js');
    const context = {
        extensionSettings: {}, extensionPrompts: {}, saveSettingsDebounced() {},
        setExtensionPrompt(key, value, position, depth, scan, role) {
            this.extensionPrompts[key] = { value, position, depth, role };
        },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.jQuery = undefined;
    let fail = true;
    let promptResult;
    try {
        await import('../Loom Host/index.js');
        loadExtension(manifest({ activate() {
            components.registerComponent(ids.base, { id: 'loader.rollback-widget', name: 'Rollback Widget',
                mount() { const element = document.createElement('div'); element.textContent = 'owned'; return element; } });
            views.createView(ids.base, { id: 'loader-rollback-view', target: document.body, root: { component: 'loader.rollback-widget' } });
            promptResult = rt.executeCapability('loom-host', 'prompt.set', { text: 'owned prompt' }, { caller: ids.base });
            assert.equal(Object.keys(context.extensionPrompts).length, 1, 'the real Host handler writes synchronously');
            if (fail) throw new Error('failed after UI and prompt setup');
        } }));
        rt.grantPermission(ids.base, 'host.prompt.inject');
        assert.equal(activateExtension(ids.base).state, 'failed');
        assert.equal((await promptResult).error.code, 'CALL_CANCELLED', 'rollback invalidates the pending result as well as cleaning its already-written prompt');
        assert.deepEqual(components.listComponents(ids.base), []);
        assert.deepEqual(views.listViews(ids.base), []);
        assert.equal(document.body.children.length, 0);
        assert.deepEqual(context.extensionPrompts, {});
        fail = false;
        assert.equal(activateExtension(ids.base).state, 'active', 'component/view/prompt cleanup markers all permit binding again');
        assert.equal((await promptResult).success, true);
        assert.equal(components.listComponents(ids.base).length, 1);
        assert.equal(views.listViews(ids.base).length, 1);
        assert.equal(Object.keys(context.extensionPrompts).length, 1);
        unloadExtension(ids.base);
        assert.deepEqual(components.listComponents(ids.base), []);
        assert.deepEqual(views.listViews(ids.base), []);
        assert.equal(document.body.children.length, 0);
        assert.deepEqual(context.extensionPrompts, {}, 'new prompt registration is also disposed on final unload');
    } finally {
        rt.setStateStore(null);
        rt.setPermissionStore(null);
        unloadExtension(ids.base);
        rt.unregisterExtension('loom-host');
        if (typeof fixture === 'function') fixture();
        else fixture?.restore?.();
        for (const [key, descriptor] of globals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
});


test('an unread persistent namespace blocks activation before the body without saving empty data', t => {
    const rt = failureRuntime;
    const saved = new Map([[ids.base, { stored: { value: 'keep' } }]]);
    const writes = [];
    let unreadable = true;
    let bodyRuns = 0;
    let cleanups = 0;
    t.mock.method(console, 'warn', () => {});
    rt.setStateStore({
        load(id) { if (unreadable) throw new Error('storage unreadable'); return saved.get(id) ?? null; },
        save(id, snapshot) { writes.push('save'); saved.set(id, structuredClone(snapshot)); },
        remove(id) { writes.push('remove'); saved.delete(id); },
    });
    try {
        loadExtension(manifest({ activate() {
            bodyRuns += 1;
            assert.deepEqual(rt.getState(ids.base, 'stored'), { value: 'keep' });
            rt.setState(ids.base, 'new', true);
        } }));
        rt.addCleanup(ids.base, () => {
            cleanups += 1;
            rt.setState(ids.base, 'during-cleanup', true);
        });
        let state = activateExtension(ids.base);
        assert.equal(state.state, 'failed');
        assert.equal(state.error.code, 'ACTIVATION_FAILED');
        assert.equal(state.error.details.reason, 'STATE_STORE_SNAPSHOT_FAILED');
        assert.equal(state.error.details.rollback.restoreErrors[0].code, 'STATE_STORE_SNAPSHOT_FAILED');
        assert.equal(bodyRuns, 0);
        assert.equal(cleanups, 1, 'pre-activation owner resources are still disposed');
        assert.deepEqual(writes, [], 'neither disposal nor rollback flushes unknown data');
        assert.deepEqual(saved.get(ids.base), { stored: { value: 'keep' } });
        state = activateExtension(ids.base);
        assert.equal(state.state, 'failed');
        assert.equal(bodyRuns, 0);
        assert.deepEqual(writes, []);
        unreadable = false;
        state = activateExtension(ids.base);
        assert.equal(state.state, 'active');
        assert.equal(bodyRuns, 1);
        assert.deepEqual(saved.get(ids.base), { stored: { value: 'keep' }, new: true });
    } finally {
        rt.setStateStore(null);
        unloadExtension(ids.base);
    }
});

test('unread grants block activation and preserve delayed grants and explicit changes on recovery', t => {
    const rt = failureRuntime;
    let readable = false;
    let runs = 0;
    let saved = [
        { extensionId: ids.base, permissions: ['demo.keep', 'demo.revoke'] },
        { extensionId: ids.dependent, permissions: ['demo.late'] },
        { extensionId: ids.broken, permissions: ['demo.remove'] },
    ];
    const writes = [];
    t.mock.method(console, 'warn', () => {});
    rt.setPermissionStore({
        load() { if (!readable) throw new Error('grant snapshot unreadable'); return structuredClone(saved); },
        save(snapshot) { saved = structuredClone(snapshot); writes.push(saved); },
    });
    try {
        loadExtension(manifest({ activate() { runs += 1; } }));
        rt.grantPermission(ids.base, 'demo.local');
        rt.revokePermission(ids.base, 'demo.revoke');
        rt.unregisterExtension(ids.broken);
        let state = activateExtension(ids.base);
        assert.equal(state.state, 'failed');
        assert.equal(state.error.details.reason, 'PERMISSION_STORE_SNAPSHOT_FAILED');
        assert.equal(runs, 0);
        assert.deepEqual(writes, []);
        assert.equal(saved.length, 3, 'failed checkpoint and rollback leave durable grants untouched');
        assert.equal(rt.checkPermission(ids.base, 'demo.local'), true);
        readable = true;
        state = activateExtension(ids.base);
        assert.equal(state.state, 'active');
        assert.equal(runs, 1);
        assert.equal(rt.checkPermission(ids.base, 'demo.keep'), true);
        assert.equal(rt.checkPermission(ids.base, 'demo.local'), true);
        assert.equal(rt.checkPermission(ids.base, 'demo.revoke'), false);
        assert.deepEqual(saved.filter(entry => Object.values(ids).includes(entry.extensionId)), [
            { extensionId: ids.base, permissions: ['demo.keep', 'demo.local'] },
            { extensionId: ids.dependent, permissions: ['demo.late'] },
        ]);
        registerExtension({ id: ids.dependent, name: 'Later' });
        assert.equal(rt.checkPermission(ids.dependent, 'demo.late'), true);
    } finally {
        rt.setPermissionStore(null);
        for (const id of Object.values(ids)) unregisterExtension(id);
    }
});

test('late state-store read failure cannot flush a partial live map over unknown durable keys', t => {
    const rt = failureRuntime;
    let readable = false;
    let runs = 0;
    let saved = { diskOnly: 'keep', local: 'old disk' };
    const writes = [];
    t.mock.method(console, 'warn', () => {});
    loadExtension(manifest({ activate() {
        runs += 1;
        assert.equal(rt.getState(ids.base, 'diskOnly'), 'keep');
        assert.equal(rt.getState(ids.base, 'local'), 'new memory');
        rt.setState(ids.base, 'activated', true);
    } }));
    rt.setState(ids.base, 'local', 'new memory');
    rt.setStateStore({
        load(id) { if (id !== ids.base) return null; if (!readable) throw new Error('late store unreadable'); return structuredClone(saved); },
        save(id, snapshot) { if (id === ids.base) { saved = structuredClone(snapshot); writes.push('save'); } },
        remove(id) { if (id === ids.base) { saved = null; writes.push('remove'); } },
    });
    try {
        rt.setState(ids.base, 'pending', true);
        const failed = activateExtension(ids.base);
        assert.equal(failed.error.details.reason, 'STATE_STORE_SNAPSHOT_FAILED');
        assert.equal(runs, 0);
        assert.deepEqual(writes, []);
        assert.deepEqual(saved, { diskOnly: 'keep', local: 'old disk' });
        readable = true;
        assert.equal(activateExtension(ids.base).state, 'active');
        assert.equal(runs, 1);
        assert.deepEqual(saved, { local: 'new memory', pending: true, diskOnly: 'keep', activated: true });
    } finally {
        rt.setStateStore(null);
        unregisterExtension(ids.base);
    }
});

test('selected activation orders candidates through an active external dependency chain', () => {
    let middleRuns = 0;
    const order = [];
    loadExtension(manifest());
    activateExtension(ids.base);
    loadExtension(manifest({ id: ids.dependent, dependencies: [ids.base], activate() { middleRuns += 1; } }));
    activateExtension(ids.dependent);
    unloadExtension(ids.base, { preserveData: true });
    loadExtension(manifest({ id: ids.plain, dependencies: [ids.dependent], activate() { order.push('consumer'); } }));
    loadExtension(manifest({ activate() { order.push('base'); } }));
    const result = startExtensions({ ids: [ids.plain, ids.base] });
    assert.deepEqual(result.failed, []);
    assert.deepEqual(order, ['base', 'consumer']);
    assert.equal(middleRuns, 1, 'the selection-external active provider is not restarted');
    assert.equal(getExtensionState(ids.plain).state, 'active');
    assert.deepEqual(getExtensionState(ids.plain).missingDependencies, []);
});

test('activation rollback leaves a reentrant replacement registration and its resources untouched', async () => {
    const rt = failureRuntime;
    let replacementCleanups = 0;
    let deliveries = 0;
    loadExtension(manifest({ activate() {
        let detach;
        detach = rt.addCleanup(ids.base, () => {
            detach();
            rt.unregisterExtension(ids.base, { preserveData: true });
            rt.registerExtension({ id: ids.base, name: 'Replacement' });
            rt.registerCapability(ids.base, { id: 'replacement', name: 'Replacement', execute: () => 'new' });
            rt.setState(ids.base, 'replacement', true);
            rt.subscribe(ids.base, 'replacement:event', () => { deliveries += 1; });
            rt.addCleanup(ids.base, () => { replacementCleanups += 1; });
        });
        throw new Error('original activation failed');
    } }));
    const state = activateExtension(ids.base);
    assert.equal(state.name, 'Replacement');
    assert.equal(state.state, 'unmanaged');
    assert.equal(rt.getState(ids.base, 'replacement'), true);
    assert.equal((await rt.executeCapability(ids.base, 'replacement', null)).data, 'new');
    await rt.emit('replacement:event', null);
    assert.equal(deliveries, 1);
    assert.equal(replacementCleanups, 0);
    assert.equal(rt.unregisterExtension(ids.base).removed, true);
    assert.equal(replacementCleanups, 1);
});

test('unload does not unregister a replacement created by the old deactivation hook', async () => {
    const rt = failureRuntime;
    let cleanupCount = 0;
    loadExtension(manifest({ deactivate() {
        rt.unregisterExtension(ids.base, { preserveData: true });
        rt.registerExtension({ id: ids.base, name: 'Replacement during deactivate' });
        rt.registerCapability(ids.base, { id: 'replacement', name: 'Replacement', execute: () => 42 });
        rt.addCleanup(ids.base, () => { cleanupCount += 1; });
    } }));
    activateExtension(ids.base);
    unloadExtension(ids.base);
    assert.equal(getExtensionState(ids.base).state, 'unmanaged');
    assert.equal((await rt.executeCapability(ids.base, 'replacement', null)).data, 42);
    assert.equal(cleanupCount, 0);
    unregisterExtension(ids.base);
    assert.equal(cleanupCount, 1);
});
