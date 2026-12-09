import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as runtime from '../Loom%20Core/index.js';

const A = 'capability-example-a';
const B = 'capability-example-b';
const C = 'capability-example-c';
const moduleUrl = file => new URL('../examples/capability-ecosystem/' + file + '.js', import.meta.url).href;
const install = file => runtime.importExtension(moduleUrl(file));
const callOptions = { contractVersion: 1 };

afterEach(() => {
    for (const id of [A, C, B]) runtime.unloadExtension(id);
});

test('independent ordinary modules support optional discovery, B self-call, A to B and A to C to B', async () => {
    assert.equal((await install('caller-a')).state, 'active');
    const a = runtime.createCapabilityClient(A);
    assert.equal(a.inspect(B, 'double', callOptions).error.code, 'CAPABILITY_NOT_FOUND');
    assert.deepEqual(await a.call(A, 'run', { via: 'b', value: 4 }, callOptions), {
        success: true, data: { status: 'degraded', via: 'b', reason: 'CAPABILITY_NOT_FOUND' },
    });

    assert.equal((await install('provider-b')).state, 'active');
    const b = runtime.createCapabilityClient(B);
    assert.equal(a.inspect(B, 'double', callOptions).data.effects[0], 'pure');
    assert.deepEqual(await b.call(B, 'self', { value: 4 }, callOptions), { success: true, data: { value: 8 } });
    assert.deepEqual(await a.call(A, 'run', { via: 'b', value: 4 }, callOptions), {
        success: true, data: { status: 'ready', via: 'b', value: 8 },
    });

    assert.equal((await install('composer-c')).state, 'active');
    const diagnostics = [];
    runtime.subscribe(A, 'core:capability:completed', event => diagnostics.push(event));
    assert.deepEqual(await a.call(A, 'run', { via: 'c', value: 4 }, callOptions), {
        success: true, data: { status: 'ready', via: 'c', value: 9 },
    });
    await new Promise(resolve => setImmediate(resolve));
    const nested = diagnostics.filter(event => event.target === B && event.capabilityId === 'double');
    assert.equal(nested.length, 1);
    assert.equal(nested[0].caller, C);
    assert.equal(nested[0].origin, A);
    assert.ok(diagnostics.every(event => event.requestId === nested[0].requestId));
});

test('hard dependencies block activation and stop calls during provider disable, then recover', async () => {
    assert.equal((await install('composer-c')).error.code, 'DEPENDENCY_MISSING');
    await install('provider-b');
    assert.equal(runtime.activateExtension(C).state, 'active');
    await install('caller-a');
    const a = runtime.createCapabilityClient(A);
    const oldB = runtime.createCapabilityClient(B);
    runtime.deactivateExtension(B);
    assert.equal(oldB.signal.aborted, true);
    assert.equal(a.inspect(B, 'double', callOptions).error.code, 'PROVIDER_UNAVAILABLE');
    assert.deepEqual(await a.call(A, 'run', { via: 'c', value: 4 }, callOptions), {
        success: true, data: { status: 'degraded', via: 'c', reason: 'PROVIDER_UNAVAILABLE' },
    });
    assert.equal(runtime.activateExtension(B).state, 'active');
    assert.equal((await oldB.call(B, 'double', { value: 4 }, callOptions)).error.code, 'CALLER_UNAVAILABLE');
    assert.equal((await a.call(A, 'run', { via: 'c', value: 4 }, callOptions)).data.value, 9);
});

test('a separately installed incompatible B update is refused before A or C consumes its output', async () => {
    await install('provider-b');
    await install('composer-c');
    await install('caller-a');
    const a = runtime.createCapabilityClient(A);
    runtime.unloadExtension(B, { preserveData: true });
    assert.equal((await install('provider-b-v2')).state, 'active');
    assert.equal(a.inspect(B, 'double', callOptions).error.code, 'CONTRACT_INCOMPATIBLE');
    assert.equal(a.inspect(B, 'double', { contractVersion: 2 }).success, true);
    for (const via of ['b', 'c']) {
        assert.deepEqual((await a.call(A, 'run', { via, value: 4 }, callOptions)).data,
            { status: 'degraded', via, reason: 'CONTRACT_INCOMPATIBLE' });
    }
    runtime.unloadExtension(B, { preserveData: true });
    assert.equal((await install('provider-b')).state, 'active');
    assert.equal((await a.call(A, 'run', { via: 'c', value: 4 }, callOptions)).data.value, 9);
});
