import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as rt from './index.js';

const id = suffix => 'cap-test-' + suffix;
const A = id('a');
const B = id('b');
const C = id('c');
const D = id('d');
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function direct(owner) { rt.registerExtension({ id: owner, name: owner }); }
function capability(owner, name, execute, extra = {}) {
    return rt.registerCapability(owner, { id: name, name, execute, ...extra });
}
function managed(owner, options = {}) {
    rt.loadExtension({ id: owner, name: owner, ...options });
    return rt.activateExtension(owner);
}
function unwrap(result) {
    if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
    return result.data;
}
function code(result, expected) {
    assert.equal(result.success, false);
    assert.equal(result.error.code, expected);
}

afterEach(() => {
    rt.setStateStore(null);
    rt.setPermissionStore(null);
    for (const owner of rt.listExtensions().map(entry => entry.id)) {
        if (owner.startsWith('cap-test-')) rt.unregisterExtension(owner);
    }
});

test('public metadata validates defaults and defensively copies service and operation contracts', () => {
    direct(B);
    const effects = ['read', 'write', 'read'];
    const permissions = ['demo.write'];
    const servicePermissions = ['service.use', 'service.use'];
    const input = { type: 'object', properties: { value: { type: 'integer' } } };
    const descriptor = capability(B, 'work', value => value, {
        contractVersion: 2, effects, permissions, servicePermissions, input, hostCompatibility: 'SillyTavern >=1.18',
    });
    effects.push('generate');
    permissions.push('unrelated');
    servicePermissions.push('unrelated');
    input.properties.value.type = 'string';
    descriptor.effects.push('generate');
    descriptor.servicePermissions.push('unrelated');
    descriptor.input.properties.value.type = 'string';
    const listed = rt.listCapabilities(B)[0];
    assert.equal(listed.contractVersion, 2);
    assert.deepEqual(listed.effects, ['read', 'write']);
    assert.deepEqual(listed.permissions, ['demo.write']);
    assert.deepEqual(listed.servicePermissions, ['service.use']);
    assert.equal(listed.input.properties.value.type, 'integer');
    assert.equal(listed.hostCompatibility, 'SillyTavern >=1.18');
    assert.equal(Object.hasOwn(listed, 'execute'), false);
    const defaults = capability(B, 'default', () => null);
    assert.equal(defaults.contractVersion, 1);
    assert.deepEqual(defaults.effects, ['unknown']);
    assert.deepEqual(defaults.servicePermissions, []);
    assert.equal(defaults.hostCompatibility, '');
    const malformed = [
        { contractVersion: 0 }, { contractVersion: 1.5 }, { contractVersion: Number.MAX_SAFE_INTEGER + 1 },
        { contractVersion: '1' }, { effects: [] }, { effects: 'read' }, { effects: ['other'] },
        { effects: ['pure', 'write'] }, { effects: [,] }, { hostCompatibility: {} },
        { permissions: [,] }, { servicePermissions: [,] },
        { servicePermissions: 'service.use' }, { servicePermissions: ['bad permission'] },
    ];
    for (const extra of malformed) assert.throws(() => capability(B, 'invalid', () => null, extra), TypeError);
    assert.equal(globalThis.Loom.createCapabilityClient, rt.createCapabilityClient);
    assert.equal(globalThis.Loom.inspectCapability, rt.inspectCapability);
});

test('ordinary A calls composer C which calls B, preserving trusted origin, request and chain', async () => {
    for (const owner of [A, B, C]) direct(owner);
    let composerContext;
    let providerContext;
    capability(B, 'double', (input, context) => { providerContext = context; return input * 2; }, {
        input: { type: 'integer' }, output: { type: 'integer' }, effects: ['pure'],
    });
    capability(C, 'compose', async (input, context) => {
        composerContext = context;
        return unwrap(await context.call(B, 'double', input, {
            contractVersion: 1, caller: B, origin: B, requestId: 'forged', callChain: [],
        })) + 1;
    });
    const client = rt.createCapabilityClient(A);
    assert.deepEqual(await client.call(C, 'compose', 4, { caller: B, contractVersion: 1 }), { success: true, data: 9 });
    assert.equal(composerContext.caller, A);
    assert.equal(providerContext.caller, C);
    assert.equal(providerContext.origin, A);
    assert.equal(providerContext.requestId, composerContext.requestId);
    assert.deepEqual(providerContext.callChain.map(frame => [frame.caller, frame.target, frame.capabilityId]),
        [[A, C, 'compose'], [C, B, 'double']]);
    assert.ok(Object.isFrozen(providerContext.callChain));
    assert.ok(Object.isFrozen(providerContext.callChain[0]));
    assert.deepEqual(await rt.createCapabilityClient(B).call(B, 'double', 3), { success: true, data: 6 });
    assert.deepEqual(await rt.executeCapability(B, 'double', 2, { caller: A }), { success: true, data: 4 });
});

test('discovery reports absence, lifecycle, exact versions and caller availability without execution', async () => {
    direct(A);
    let calls = 0;
    rt.loadExtension({ id: B, name: B, activate() { capability(B, 'work', () => { calls += 1; return 1; }, { contractVersion: 2 }); } });
    const client = rt.createCapabilityClient(A);
    code(client.inspect(B, 'work'), 'CAPABILITY_NOT_FOUND');
    rt.activateExtension(B);
    code(client.inspect(B, 'missing'), 'CAPABILITY_NOT_FOUND');
    code(client.inspect(B, 'work', { contractVersion: 1 }), 'CONTRACT_INCOMPATIBLE');
    const found = client.inspect(B, 'work', { contractVersion: 2 });
    assert.equal(found.success, true);
    assert.equal(found.data.extensionId, B);
    assert.equal(Object.hasOwn(found.data, 'execute'), false);
    assert.equal(calls, 0);
    code(rt.inspectCapability(B, 'work', { caller: id('ghost') }), 'CALLER_NOT_FOUND');
    code(rt.inspectCapability('bad id', 'work'), 'INVALID_ID');
    code(rt.inspectCapability(B, 'work', { contractVersion: 0 }), 'INVALID_OPTIONS');
    code(await client.call(B, 'work', null, { timeoutMs: 0 }), 'INVALID_OPTIONS');
    code(await client.call(B, 'work', null, { signal: {} }), 'INVALID_OPTIONS');
    rt.deactivateExtension(B);
    const unavailable = client.inspect(B, 'work');
    code(unavailable, 'PROVIDER_UNAVAILABLE');
    assert.equal(unavailable.error.details.state, 'inactive');
    code(await client.call(B, 'work'), 'PROVIDER_UNAVAILABLE');
    rt.activateExtension(B);
    assert.equal(client.inspect(B, 'work', { contractVersion: 2 }).success, true);
    assert.equal(calls, 0);
    rt.loadExtension({ id: C, name: C });
    code(rt.inspectCapability(B, 'work', { caller: C }), 'CALLER_UNAVAILABLE');
});

test('operation permissions constrain every upstream principal while service grants apply only to direct caller', async () => {
    for (const owner of [A, B, C, D]) direct(owner);
    capability(C, 'compose', async (input, context) => unwrap(await context.call(B, 'service', null)));
    capability(B, 'service', async (input, context) => unwrap(await context.call(D, 'write', null)), {
        servicePermissions: ['service.use'],
    });
    let writes = 0;
    capability(D, 'write', (input, context) => {
        writes += 1;
        return { caller: context.caller, origin: context.origin, probe: context.hasPermission('extra.check') };
    }, { permissions: ['host.write'], effects: ['write'] });
    for (const owner of [B, C]) rt.grantPermission(owner, 'host.write');
    rt.grantPermission(C, 'service.use');
    const client = rt.createCapabilityClient(A);
    const denied = await client.call(C, 'compose');
    code(denied, 'PERMISSION_DENIED');
    assert.deepEqual(denied.error.details.denied, [{ extensionId: A, missing: ['host.write'] }]);
    assert.equal(writes, 0, 'a permitted proxy cannot lend its operation grant to A');
    rt.grantPermission(A, 'host.write');
    rt.grantPermission(A, 'extra.check');
    rt.grantPermission(B, 'extra.check');
    const allowed = unwrap(await client.call(C, 'compose'));
    assert.deepEqual(allowed, { caller: B, origin: A, probe: false });
    assert.equal(rt.checkPermission(A, 'service.use'), false, 'A need not inherit C service access');
    rt.grantPermission(C, 'extra.check');
    assert.equal(unwrap(await client.call(C, 'compose')).probe, true);
    rt.revokePermission(C, 'service.use');
    const serviceDenied = await client.call(C, 'compose');
    code(serviceDenied, 'PERMISSION_DENIED');
    assert.deepEqual(serviceDenied.error.details.serviceMissing, ['service.use']);
    assert.deepEqual(serviceDenied.error.details.denied, []);
});

test('JSON inputs, outputs and controlled owner state never share mutable references', async () => {
    direct(A);
    direct(B);
    let handlerInput;
    const privateOutput = { nested: { value: 'provider' } };
    const privateState = { list: ['before'] };
    rt.setState(B, 'saved', privateState);
    capability(B, 'work', (input, context) => {
        handlerInput = input;
        input.nested.value = 'handler';
        const read = context.getState('saved');
        read.list.push('local');
        context.setState('new', input);
        input.nested.value = 'later';
        return privateOutput;
    });
    const original = { nested: { value: 'caller' } };
    const client = rt.createCapabilityClient(A);
    const pending = client.call(B, 'work', original);
    original.nested.value = 'caller changed';
    const result = unwrap(await pending);
    assert.notEqual(handlerInput, original);
    assert.equal(original.nested.value, 'caller changed');
    assert.deepEqual(privateState, { list: ['before'] });
    assert.deepEqual(rt.getState(B, 'new'), { nested: { value: 'handler' } });
    result.nested.value = 'consumer';
    assert.equal(privateOutput.nested.value, 'provider');
    privateOutput.nested.value = 'late provider';
    assert.equal(result.nested.value, 'consumer');
    const ownClient = rt.createCapabilityClient(B);
    const ownedValue = { values: [1] };
    const echoed = ownClient.setState('owned', ownedValue);
    ownedValue.values.push(2);
    echoed.values.push(3);
    const read = ownClient.getState('owned');
    read.values.push(4);
    assert.deepEqual(rt.getState(B, 'owned'), { values: [1] });
    assert.equal(ownClient.deleteState('owned'), true);
    assert.equal(ownClient.getState('owned'), undefined);
});

test('finite plain JSON IO is mandatory even without schemas and accessors are never invoked', async () => {
    direct(A);
    direct(B);
    let executions = 0;
    let output = null;
    capability(B, 'work', () => { executions += 1; return output; });
    const cyclic = {}; cyclic.self = cyclic;
    let getterCalls = 0;
    const accessor = { get value() { getterCalls += 1; return 'bad'; } };
    const extraArray = [1]; extraArray.extra = 2;
    const symbolObject = { [Symbol('secret')]: 1 };
    const hidden = {}; Object.defineProperty(hidden, 'value', { value: 1 });
    const invalid = [NaN, Infinity, 1n, () => {}, Symbol('x'), new Date(), new Map(), cyclic,
        { value: undefined }, { value: () => {} }, [, 1], accessor, extraArray, symbolObject, hidden];
    const client = rt.createCapabilityClient(A);
    for (const value of invalid) code(await client.call(B, 'work', value), 'INVALID_INPUT');
    assert.equal(executions, 0);
    assert.equal(getterCalls, 0);
    for (const value of [...invalid, undefined]) {
        output = value;
        code(await client.call(B, 'work'), 'INVALID_OUTPUT');
    }
    assert.equal(getterCalls, 0);
    output = null;
    assert.deepEqual(await client.call(B, 'work'), { success: true, data: null });
    capability(B, 'typed', () => 'wrong', { output: { type: 'integer' } });
    code(await client.call(B, 'typed'), 'INVALID_OUTPUT');
});

test('typed error diagnostics are detached and non-JSON diagnostic details are withheld', async () => {
    direct(B);
    const details = { missing: ['example'] };
    capability(B, 'typed', () => { throw Object.assign(new Error('denied'), { code: 'EXAMPLE_DENIED', details }); });
    const failed = await rt.executeCapability(B, 'typed');
    assert.deepEqual(failed, { success: false, error: { code: 'EXAMPLE_DENIED', message: 'denied', details } });
    details.missing.push('late');
    assert.deepEqual(failed.error.details, { missing: ['example'] });
    capability(B, 'live-error', () => { throw Object.assign(new Error('denied'), { code: 'EXAMPLE_DENIED', details: { live: () => {} } }); });
    assert.equal(Object.hasOwn((await rt.executeCapability(B, 'live-error')).error, 'details'), false);
});

test('composition detects recursive capability cycles and allows at most 32 frames', async () => {
    direct(A); direct(B);
    capability(A, 'cycle', async (input, context) => unwrap(await context.call(B, 'cycle')));
    capability(B, 'cycle', async (input, context) => unwrap(await context.call(A, 'cycle')));
    code(await rt.createCapabilityClient(A).call(A, 'cycle'), 'CALL_CYCLE');
    for (let index = 0; index <= 32; index += 1) {
        capability(B, 'depth.' + index, async (stop, context) => index === stop
            ? context.callChain.length : unwrap(await context.call(B, 'depth.' + (index + 1), stop)));
    }
    const client = rt.createCapabilityClient(A);
    assert.deepEqual(await client.call(B, 'depth.0', 31), { success: true, data: 32 });
    code(await client.call(B, 'depth.0', 32), 'CALL_DEPTH_EXCEEDED');
});

test('concurrent roots and sibling composition retain independent chains and request ids', async () => {
    for (const owner of [A, B, C]) direct(owner);
    const gates = [deferred(), deferred()];
    const contexts = [];
    capability(B, 'leaf', (input, context) => ({ requestId: context.requestId, origin: context.origin, depth: context.callChain.length }));
    capability(B, 'parallel', async (input, context) => {
        contexts[input] = context;
        await gates[input].promise;
        return Promise.all([context.call(B, 'leaf'), context.call(B, 'leaf')]);
    });
    const first = rt.createCapabilityClient(A).call(B, 'parallel', 0);
    const second = rt.createCapabilityClient(C).call(B, 'parallel', 1);
    assert.notEqual(contexts[0].requestId, contexts[1].requestId);
    gates[1].resolve(); gates[0].resolve();
    const [one, two] = await Promise.all([first, second]);
    for (const [result, context, owner] of [[one, contexts[0], A], [two, contexts[1], C]]) {
        assert.equal(result.success, true);
        for (const child of result.data) assert.deepEqual(unwrap(child), { requestId: context.requestId, origin: owner, depth: 2 });
    }
});

test('activating permits self calls and outbound calls, blocks other callers and lifecycle reentry', async () => {
    direct(A); direct(D);
    capability(D, 'healthy', () => 7);
    let client;
    let self;
    let outbound;
    let outsider;
    let activationState;
    rt.loadExtension({ id: B, name: B, activate() {
        activationState = rt.getExtensionState(B).state;
        assert.throws(() => rt.activateExtension(B), { code: 'LIFECYCLE_BUSY' });
        assert.throws(() => rt.deactivateExtension(B), { code: 'LIFECYCLE_BUSY' });
        client = rt.createCapabilityClient(B);
        capability(B, 'self', () => 3);
        self = client.call(B, 'self');
        outbound = client.call(D, 'healthy');
        outsider = rt.executeCapability(B, 'self', null, { caller: A });
    } });
    assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
    assert.equal(rt.activateExtension(B).state, 'active');
    assert.equal(activationState, 'activating');
    assert.deepEqual(await self, { success: true, data: 3 });
    assert.deepEqual(await outbound, { success: true, data: 7 });
    code(await outsider, 'PROVIDER_UNAVAILABLE');
});

test('deactivation retains resources, expires clients and permits one retained capability replacement on reactivation', async () => {
    let runs = 0;
    let cleanups = 0;
    const clients = [];
    const deactivatingStates = [];
    managed(B, { activate() {
        runs += 1;
        const revision = runs;
        clients.push(rt.createCapabilityClient(B));
        capability(B, 'revision', () => revision);
        assert.throws(() => capability(B, 'revision', () => 99), /already registered/);
        if (runs === 1) rt.addCleanup(B, () => { cleanups += 1; });
    }, deactivate() {
        deactivatingStates.push(rt.getExtensionState(B).state);
        assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
        assert.throws(() => rt.activateExtension(B), { code: 'LIFECYCLE_BUSY' });
        assert.throws(() => rt.deactivateExtension(B), { code: 'LIFECYCLE_BUSY' });
    } });
    rt.setState(B, 'saved', { value: 1 });
    rt.grantPermission(B, 'demo.keep');
    const before = rt.listCapabilities(B);
    assert.equal(unwrap(await clients[0].call(B, 'revision')), 1);
    rt.deactivateExtension(B);
    assert.deepEqual(rt.listCapabilities(B), before);
    assert.deepEqual(rt.getState(B, 'saved'), { value: 1 });
    assert.equal(rt.checkPermission(B, 'demo.keep'), true);
    assert.equal(cleanups, 0);
    assert.equal(clients[0].signal.aborted, true);
    rt.activateExtension(B);
    assert.equal(unwrap(await clients[1].call(B, 'revision')), 2);
    code(await clients[0].call(B, 'revision'), 'CALLER_UNAVAILABLE');
    assert.throws(() => clients[0].setState('saved', 'stale'), { code: 'CALLER_UNAVAILABLE' });
    assert.throws(() => capability(B, 'revision', () => 99), /already registered/);
    rt.deactivateExtension(B);
    rt.activateExtension(B);
    assert.equal(unwrap(await clients[2].call(B, 'revision')), 3);
    assert.deepEqual(deactivatingStates, ['deactivating', 'deactivating']);
    rt.unloadExtension(B, { preserveData: true });
    assert.equal(cleanups, 1);
});

for (const scenario of ['caller-deactivate', 'provider-deactivate', 'caller-unload', 'provider-unload', 'caller-reload', 'provider-reload', 'caller-dependency-loss', 'provider-dependency-loss']) {
    test('in-flight call cancels promptly on ' + scenario, { timeout: 1500 }, async () => {
        const gate = deferred();
        let context;
        const dependencyOwner = scenario.startsWith('caller-') ? A : B;
        if (scenario.endsWith('dependency-loss')) managed(D);
        const callerManifest = { dependencies: dependencyOwner === A && scenario.endsWith('dependency-loss') ? [D] : [] };
        const providerManifest = { dependencies: dependencyOwner === B && scenario.endsWith('dependency-loss') ? [D] : [], activate() {
            capability(B, 'pending', async (input, controlled) => {
                context = controlled;
                await gate.promise;
                controlled.setState('late', 'bad');
                return 'late';
            });
        } };
        managed(A, callerManifest);
        managed(B, providerManifest);
        const client = rt.createCapabilityClient(A);
        const pending = client.call(B, 'pending');
        assert.ok(context);
        const owner = scenario.startsWith('caller-') ? A : B;
        if (scenario.endsWith('dependency-loss')) rt.unregisterExtension(D);
        else if (scenario.endsWith('deactivate')) rt.deactivateExtension(owner);
        else {
            rt.unloadExtension(owner, { preserveData: true });
            if (scenario.endsWith('reload')) managed(owner, owner === A ? callerManifest : providerManifest);
        }
        assert.equal(context.signal.aborted, true);
        code(await pending, 'CALL_CANCELLED');
        assert.throws(() => context.setState('late', 'bad'), { code: 'CALL_CANCELLED' });
        code(await context.call(B, 'pending'), 'CALL_CANCELLED');
        gate.resolve();
        await turn();
        if (rt.getExtensionState(B)) assert.equal(rt.getState(B, 'late'), undefined);
        if (scenario.endsWith('dependency-loss')) {
            assert.deepEqual(rt.getExtensionState(dependencyOwner).missingDependencies, [D]);
            managed(D);
            assert.deepEqual(rt.getExtensionState(dependencyOwner).missingDependencies, []);
        }
    });
}

test('activation failure cancels self and outbound work, expires saved clients and permits clean retry', { timeout: 1500 }, async () => {
    const gate = deferred();
    direct(D);
    capability(D, 'pending', () => gate.promise);
    const clients = [];
    const pending = [];
    let failedContext;
    let fail = true;
    rt.loadExtension({ id: B, name: B, activate() {
        const client = rt.createCapabilityClient(B);
        clients.push(client);
        capability(B, 'self', async (input, context) => { failedContext = context; return gate.promise; });
        pending.push(client.call(B, 'self'), client.call(D, 'pending'));
        rt.addCleanup(B, () => {
            assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
            assert.throws(() => rt.activateExtension(B), { code: 'LIFECYCLE_BUSY' });
        });
        if (fail) throw new Error('activation failed');
    } });
    assert.equal(rt.activateExtension(B).state, 'failed');
    assert.equal(clients[0].signal.aborted, true);
    for (const result of await Promise.all(pending)) code(result, 'CALL_CANCELLED');
    assert.throws(() => failedContext.assertActive(), { code: 'CALL_CANCELLED' });
    fail = false;
    assert.equal(rt.activateExtension(B).state, 'active');
    code(await clients[0].call(D, 'pending'), 'CALLER_UNAVAILABLE');
    gate.resolve('ready');
    for (const result of await Promise.all(pending.slice(2))) assert.equal(result.success, true);
});

test('revoking an upstream operation grant cancels nested work before late state or proxy calls', { timeout: 1500 }, async () => {
    for (const owner of [A, B, C]) direct(owner);
    const gate = deferred();
    let context;
    capability(C, 'proxy', async (input, controlled) => unwrap(await controlled.call(B, 'write')));
    capability(B, 'write', async (input, controlled) => {
        context = controlled;
        await gate.promise;
        controlled.setState('late', true);
        return true;
    }, { permissions: ['host.write'], servicePermissions: ['service.use'] });
    rt.grantPermission(A, 'host.write'); rt.grantPermission(C, 'host.write'); rt.grantPermission(C, 'service.use');
    const client = rt.createCapabilityClient(A);
    const pending = client.call(C, 'proxy');
    rt.revokePermission(A, 'host.write');
    assert.equal(context.signal.aborted, true);
    code(await pending, 'CALL_CANCELLED');
    assert.equal(context.hasPermission('host.write'), false);
    rt.grantPermission(A, 'host.write');
    assert.throws(() => context.assertActive(), { code: 'CALL_CANCELLED' });
    gate.resolve(); await turn();
    assert.equal(rt.getState(B, 'late'), undefined);
});

test('revoking a direct service grant also promptly cancels its pending request', { timeout: 1500 }, async () => {
    direct(A); direct(B);
    let context;
    capability(B, 'service', (input, controlled) => { context = controlled; return new Promise(() => {}); }, { servicePermissions: ['service.use'] });
    rt.grantPermission(A, 'service.use');
    const pending = rt.createCapabilityClient(A).call(B, 'service');
    rt.revokePermission(A, 'service.use');
    assert.equal(context.signal.aborted, true);
    code(await pending, 'CALL_CANCELLED');
});

test('caller signal and timeout cancel, consume late results and invalidate all saved context methods', { timeout: 1500 }, async () => {
    direct(A); direct(B);
    const gates = [deferred(), deferred()];
    const contexts = [];
    capability(B, 'pending', async (index, context) => {
        contexts[index] = context;
        await gates[index].promise;
        context.setState('late', true);
        return 'late';
    });
    const client = rt.createCapabilityClient(A);
    const aborted = new AbortController();
    aborted.abort();
    code(await client.call(B, 'pending', 0, { signal: aborted.signal }), 'CALL_CANCELLED');
    assert.equal(contexts[0], undefined, 'already aborted requests never enter the handler');
    const aborter = new AbortController();
    const pending = client.call(B, 'pending', 0, { signal: aborter.signal });
    aborter.abort();
    code(await pending, 'CALL_CANCELLED');
    code(await client.call(B, 'pending', 1, { timeoutMs: 5 }), 'CALL_TIMEOUT');
    for (const context of contexts) {
        assert.equal(context.signal.aborted, true);
        assert.throws(() => context.assertActive(), { code: 'CALL_CANCELLED' });
        assert.throws(() => context.getState('saved'), { code: 'CALL_CANCELLED' });
        assert.throws(() => context.setState('late', true), { code: 'CALL_CANCELLED' });
        assert.throws(() => context.deleteState('saved'), { code: 'CALL_CANCELLED' });
        code(await context.call(B, 'pending', 0), 'CALL_CANCELLED');
    }
    gates[0].resolve(); gates[1].resolve(); await turn();
    assert.equal(rt.getState(B, 'late'), undefined);
    let saved;
    capability(B, 'saved', (input, context) => { saved = context; return 1; });
    assert.equal(unwrap(await client.call(B, 'saved')), 1);
    assert.throws(() => saved.assertActive(), { code: 'CALL_CANCELLED' });
});

test('a completed parent cancels an unawaited child and cannot leave a reusable call context', { timeout: 1500 }, async () => {
    direct(A); direct(B); direct(C);
    let child;
    let childContext;
    capability(C, 'wait', (input, context) => { childContext = context; return new Promise(() => {}); });
    capability(B, 'spawn', (input, context) => { child = context.call(C, 'wait'); return 'done'; });
    assert.equal(unwrap(await rt.createCapabilityClient(A).call(B, 'spawn')), 'done');
    code(await child, 'CALL_CANCELLED');
    assert.equal(childContext.signal.aborted, true);
});

test('release guard prevents same-generation client creation from abort and cleanup reentry', { timeout: 1500 }, async () => {
    direct(A); direct(B);
    let context;
    const client = rt.createCapabilityClient(B);
    capability(B, 'wait', (input, controlled) => { context = controlled; return new Promise(() => {}); });
    let abortChecked = false;
    client.signal.addEventListener('abort', () => {
        assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
        abortChecked = true;
    });
    rt.addCleanup(B, () => assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' }));
    const pending = rt.createCapabilityClient(A).call(B, 'wait');
    rt.unregisterExtension(B);
    assert.equal(abortChecked, true);
    assert.equal(context.signal.aborted, true);
    code(await pending, 'CALL_CANCELLED');
    direct(B);
    capability(B, 'fresh', () => 'new');
    assert.equal(unwrap(await rt.createCapabilityClient(B).call(B, 'fresh')), 'new');
    code(await client.call(B, 'fresh'), 'CALLER_UNAVAILABLE');
});

test('abort reentry can replace the same id without old cleanup deleting replacement resources or data', { timeout: 1500 }, async () => {
    direct(A); direct(B);
    let replacement;
    let nestedRemoval;
    let cleanups = 0;
    const old = rt.createCapabilityClient(B);
    capability(B, 'wait', (input, context) => {
        context.signal.addEventListener('abort', () => {
            assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
            nestedRemoval = rt.unregisterExtension(B);
            direct(B);
            rt.setState(B, 'replacement', { good: true });
            rt.grantPermission(B, 'demo.new');
            capability(B, 'fresh', () => 'new');
            rt.subscribe(B, 'demo:replacement', () => {});
            rt.addCleanup(B, () => { cleanups += 10; });
            replacement = rt.createCapabilityClient(B);
        }, { once: true });
        return new Promise(() => {});
    });
    rt.addCleanup(B, () => { cleanups += 1; });
    const pending = rt.createCapabilityClient(A).call(B, 'wait');
    rt.unregisterExtension(B, { preserveData: true });
    code(await pending, 'CALL_CANCELLED');
    assert.equal(nestedRemoval.removed, true);
    assert.equal(cleanups, 1);
    assert.deepEqual(rt.getState(B, 'replacement'), { good: true });
    assert.equal(rt.checkPermission(B, 'demo.new'), true);
    assert.equal(unwrap(await replacement.call(B, 'fresh')), 'new');
    assert.equal((await rt.emit('demo:replacement')).delivered, 1);
    assert.deepEqual(rt.listCapabilities(B).map(item => item.id), ['fresh']);
    code(await old.call(B, 'fresh'), 'CALLER_UNAVAILABLE');
    rt.unregisterExtension(B);
    assert.equal(cleanups, 11);
});

test('reentrant revocation rescans calls already visited by the outer authorization pass', { timeout: 1500 }, async () => {
    direct(A); direct(B);
    const contexts = [];
    for (const [index, permission] of ['demo.first', 'demo.second'].entries()) {
        rt.grantPermission(A, permission);
        capability(B, 'pending.' + index, (input, context) => {
            contexts[index] = context;
            if (index === 1) context.signal.addEventListener('abort', () => rt.revokePermission(A, 'demo.first'));
            return new Promise(() => {});
        }, { permissions: [permission] });
    }
    const client = rt.createCapabilityClient(A);
    const first = client.call(B, 'pending.0');
    const second = client.call(B, 'pending.1');
    rt.revokePermission(A, 'demo.second');
    assert.equal(contexts[0].signal.aborted, true);
    assert.equal(contexts[1].signal.aborted, true);
    code(await first, 'CALL_CANCELLED');
    code(await second, 'CALL_CANCELLED');
});

test('dependency release cancels consumers before dependency cleanup executes', { timeout: 1500 }, async () => {
    direct(A); managed(D);
    let context;
    managed(B, { dependencies: [D], activate() {
        capability(B, 'wait', (input, controlled) => { context = controlled; return new Promise(() => {}); });
    } });
    const pending = rt.createCapabilityClient(A).call(B, 'wait');
    rt.addCleanup(D, () => {
        assert.equal(context.signal.aborted, true);
        assert.throws(() => context.setState('late', true), { code: 'CALL_CANCELLED' });
        assert.throws(() => rt.createCapabilityClient(B), { code: 'CALLER_UNAVAILABLE' });
    });
    const result = rt.unregisterExtension(D);
    assert.deepEqual(result.cleanupErrors, []);
    code(await pending, 'CALL_CANCELLED');
});

test('completion diagnostics contain only attribution, duration and final status after contexts close', async () => {
    for (const owner of [A, B, C]) direct(owner);
    const events = [];
    const contexts = [];
    rt.subscribe(C, 'core:capability:completed', diagnostic => {
        events.push(diagnostic);
        assert.throws(() => contexts.find(context => context.capabilityId === diagnostic.capabilityId).assertActive(), { code: 'CALL_CANCELLED' });
    });
    capability(B, 'success', (input, context) => { contexts.push(context); return { secret: input.secret }; });
    capability(B, 'failure', (input, context) => { contexts.push(context); throw Object.assign(new Error('private message'), { code: 'EXAMPLE_ERROR', details: { secret: input.secret } }); });
    const client = rt.createCapabilityClient(A);
    assert.deepEqual(await client.call(B, 'success', { secret: 'not in event' }), { success: true, data: { secret: 'not in event' } });
    code(await client.call(B, 'failure', { secret: 'not in event' }), 'EXAMPLE_ERROR');
    code(await client.call(B, 'absent'), 'CAPABILITY_NOT_FOUND');
    await turn();
    assert.equal(events.length, 2, 'rejections before handler entry do not emit completion diagnostics');
    for (const event of events) {
        assert.deepEqual(Object.keys(event).sort(), ['requestId', 'origin', 'caller', 'target', 'capabilityId', 'contractVersion', 'durationMs', 'success', 'errorCode'].sort());
        assert.equal(event.origin, A); assert.equal(event.caller, A); assert.equal(event.target, B);
        assert.ok(event.durationMs >= 0);
        assert.equal(JSON.stringify(event).includes('not in event'), false);
        assert.equal(Object.isFrozen(event), true);
    }
    assert.equal(events[0].success, true);
    assert.equal(events[0].errorCode, null);
    assert.equal(events[1].errorCode, 'EXAMPLE_ERROR');
});
