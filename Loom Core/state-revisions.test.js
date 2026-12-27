import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const owner = 'revision-test';
const key = 'counter';
const put = value => ({ present: true, value });
const del = { present: false, value: null };
const browser = { storage: 'browser' };
const signal = () => AbortSignal.timeout(2000);
const tick = () => new Promise(resolve => setImmediate(resolve));
const client = (id = owner) => core.createCapabilityClient(id);
function setup(store, id = owner) {
    if (store) core.setStateStore(store);
    core.registerExtension({ id, name: id });
    return client(id);
}
function fixture(initial = {}) {
    const writes = [];
    return {
        writes, load: () => structuredClone(initial),
        save: (id, snapshot) => writes.push({ id, snapshot }),
        remove: id => writes.push({ id, snapshot: null }),
    };
}
function backend(save = async row => row, rows = []) {
    return { ...fixture(), versioned: {
        assertAvailable() {}, load: id => rows.filter(row => row.owner === id), save, removeOwner() {},
    } };
}
function receipt(host, revision, operationId = 'op', token = signal()) {
    return host.readReceipt({ operationId, revision }, token);
}

afterEach(() => {
    core.setStateStore(null);
    for (const { id } of core.listExtensions()) core.unregisterExtension(id);
});

test('A01 legacy snapshot, reads, owner/key isolation and closed discovery', () => {
    const store = fixture({ counter: 7 });
    const a = setup(store), b = client();
    const x = a.openVersionedState(key), y = b.openVersionedState(key);
    assert.deepEqual(Object.keys(x), ['contractVersion', 'read', 'commit']);
    assert.equal(x.contractVersion, 1);
    assert.ok(Object.isFrozen(x) && Number.isSafeInteger(x.read()) && x.read() >= 0);
    assert.equal(x.read(), y.read());
    assert.equal(a.getState(key), 7);
    assert.deepEqual(store.writes, []);
    assert.throws(() => a.openVersionedState(key, browser), { code: 'UNSUPPORTED' });
    assert.throws(() => a.openVersionedState('  '), /key/);
    const z = setup(null, 'neighbor').openVersionedState(key);
    const before = x.read();
    z.commit(z.read(), put(11));
    b.setState('other', 2);
    assert.equal(x.read(), before);
    assert.equal(a.getState(key), 7);
});

test('A02/A03 two clients, ABA, same-value writes and stale confirmations', () => {
    const store = fixture();
    const a = setup(store), b = client();
    const x = a.openVersionedState(key), y = b.openVersionedState(key);
    const r0 = x.read(), r1 = x.commit(r0, put(7));
    const stale = expected => {
        const revision = x.read(), value = a.getState(key), count = store.writes.length;
        assert.throws(() => y.commit(expected, put(99)),
            error => Object.getOwnPropertyDescriptor(error, 'code')?.value === 'HOST_REVISION_CONFLICT');
        assert.deepEqual([x.read(), b.getState(key), store.writes.length], [revision, value, count]);
    };
    stale(r0);
    const r2 = y.commit(r1, put(8)), r3 = x.commit(r2, put(7));
    assert.ok(r3 > r2 && r2 > r1 && r1 > r0);
    stale(r1);
    assert.ok(y.commit(r3, put(7)) > r3);
    stale(r3);
    const revision = y.read();
    const nested = new Proxy({ x: 1 }, {
        ownKeys(target) { a.setState(key, 12); return Reflect.ownKeys(target); },
    });
    assert.throws(() => y.commit(revision, put(nested)), { code: 'HOST_REVISION_CONFLICT' });
    assert.equal(a.getState(key), 12);
});

test('A04 null, last-key removal, tombstone, legacy and capability writes share the ledger', async () => {
    const store = fixture();
    const a = setup(store);
    const host = a.openVersionedState(key);
    const first = host.commit(host.read(), put(null));
    assert.equal(a.getState(key), null);
    const missing = host.commit(first, del);
    assert.equal(a.getState(key), undefined);
    assert.equal(store.writes.at(-1).snapshot, null);
    assert.equal(a.deleteState(key), false);
    assert.equal(host.read(), missing);
    const again = host.commit(missing, del);
    assert.ok(again > missing);
    assert.equal(core.setState(owner, key, 7), 7);
    const written = host.read();
    assert.ok(written > again);
    core.registerCapability(owner, { id: 'edit', name: 'Edit', execute(_input, context) {
        context.setState(key, 7);
        assert.ok(host.read() > written);
        return context.deleteState(key);
    } });
    assert.deepEqual(await a.call(owner, 'edit'), { success: true, data: true });
    assert.ok(host.read() > written + 1);
    assert.throws(() => host.commit(written, put(null)), { code: 'HOST_REVISION_CONFLICT' });
    assert.equal(a.getState(key), undefined);
    const last = host.commit(host.read(), put(null));
    assert.equal(a.deleteState(key), true);
    assert.ok(host.read() > last);
});

test('A05 promotion detaches legacy aliases, input, output and stored copies, including special JSON keys', () => {
    const store = fixture();
    const a = setup(store);
    const old = { nested: [7] };
    core.setState(owner, key, old);
    const alias = core.getState(owner, key);
    const host = a.openVersionedState(key);
    alias.nested[0] = 11;
    assert.deepEqual(a.getState(key), { nested: [7] });
    const value = { nested: [8] };
    host.commit(host.read(), put(value));
    value.nested[0] = 99;
    core.getState(owner, key).nested[0] = 90;
    store.writes.at(-1).snapshot.counter.nested[0] = 97;
    assert.deepEqual(a.getState(key), { nested: [8] });
    const detached = core.setState(owner, key, value);
    detached.nested[0] = 74;
    assert.deepEqual(a.getState(key), { nested: [99] });
    const special = a.openVersionedState('__proto__');
    special.commit(special.read(), put(JSON.parse('{"__proto__":{"x":3}}')));
    const snapshot = store.writes.at(-1).snapshot;
    assert.ok(Object.hasOwn(snapshot, '__proto__'));
    assert.deepEqual(snapshot.__proto__.__proto__, { x: 3 });
    const live = () => 12;
    core.setState(owner, 'untracked', live);
    assert.equal(core.getState(owner, 'untracked'), live);
    assert.throws(() => a.openVersionedState('untracked'), { code: 'INVALID_STATE' });
});

test('A05 malformed, non-JSON, inherited and accessor inputs have no effect', () => {
    const store = fixture({ counter: 7 });
    const host = setup(store).openVersionedState(key);
    const before = host.read();
    let invoked = false;
    const cyclic = {}; cyclic.self = cyclic;
    for (const value of [null, undefined, {}, { present: true }, { ...del, extra: 1 }, { ...del, value: 0 },
        Object.create(del), put(undefined), put(Infinity), put(NaN), put(1n), put(cyclic), put(() => 1),
        put(new Date()), put([, 2]), { get present() { invoked = true; return true; }, value: null }]) {
        assert.throws(() => host.commit(before, value), { code: 'INVALID_STATE' });
    }
    for (const revision of [-1, NaN, 1.1, 2 ** 53, null, undefined, '1']) {
        assert.throws(() => host.commit(revision, put(2)), { code: 'INVALID_REVISION' });
    }
    assert.throws(() => core.setState(owner, key, new Map()), { code: 'INVALID_STATE' });
    assert.throws(() => host.commit(before, put(3), 'op'), { code: 'INVALID_OPERATION_ID' });
    assert.equal(invoked, false);
    assert.equal(host.read(), before);
    assert.equal(client().getState(key), 7);
    assert.deepEqual(store.writes, []);
});

test('A06 account replacement rejects access, store changes and revoke invalidate saved handles', () => {
    let account = {};
    const store = { ...fixture(), scope: () => account };
    const a = setup(store), x = a.openVersionedState(key);
    x.commit(x.read(), put(7));
    core.grantPermission(owner, 'demo.write');
    core.revokePermission(owner, 'demo.write');
    assert.throws(x.read, { code: 'STATE_UNAVAILABLE' });
    const y = a.openVersionedState(key);
    core.setStateStore(store);
    assert.throws(y.read, { code: 'STATE_UNAVAILABLE' });
    const z = a.openVersionedState(key);
    const revision = z.read();
    account = {};
    assert.throws(() => z.commit(revision, put(8)), { code: 'STATE_UNAVAILABLE' });
    assert.throws(() => a.getState(key), { code: 'STATE_UNAVAILABLE' });
    assert.throws(() => a.setState(key, 9), { code: 'STATE_UNAVAILABLE' });
    assert.equal(store.writes.length, 1);
});

test('A06 failed load refuses enrollment, retry recovers original value without overwriting it', t => {
    t.mock.method(console, 'warn', () => {});
    const store = fixture();
    store.load = () => { throw Error('unavailable'); };
    const a = setup(store);
    assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
    assert.deepEqual(store.writes, []);
    store.load = () => ({ counter: 7 });
    core.setStateStore(store);
    const host = a.openVersionedState(key);
    assert.equal(a.getState(key), 7);
    assert.equal(typeof host.read(), 'number');
    assert.deepEqual(store.writes, []);
});

test('A06 only an explicit null or a snapshot dictionary can start a writable namespace', t => {
    t.mock.method(console, 'warn', () => {});
    const store = fixture();
    const a = setup(store);
    for (const invalid of [undefined, false, [], new Map([[key, 7]]), new Date(), Promise.resolve({ counter: 7 })]) {
        store.load = () => invalid;
        core.setStateStore(store);
        assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
        a.setState('local', 1);
        assert.deepEqual(store.writes, []);
    }
    store.load = () => Object.assign(Object.create(null), { counter: 7 });
    core.setStateStore(store);
    assert.equal(a.getState(key), 7);
    assert.equal(a.openVersionedState(key).contractVersion, 1);
    store.load = () => null;
    core.setStateStore(store);
    assert.equal(a.openVersionedState('fresh').contractVersion, 1);
});

test('A06 preserving a partially read namespace cannot make it writable by refreshing the store', t => {
    t.mock.method(console, 'warn', () => {});
    const store = fixture();
    store.load = () => { throw Error('not ready'); };
    setup(store).setState('local', 1);
    core.unregisterExtension(owner, { preserveData: true });
    core.setStateStore(store);
    const a = setup();
    assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
    a.setState('local', 2);
    assert.deepEqual(store.writes, []);
    store.load = () => ({ counter: 7 });
    core.setStateStore(store);
    assert.equal(a.getState(key), 7);
    assert.equal(a.getState('local'), 2);
});

test('A06 a failed local read cannot pin a stale mirror across a successful retry', t => {
    t.mock.method(console, 'warn', () => {});
    const store = backend();
    store.load = () => ({ counter: 7, obsolete: true });
    store.versioned.load = () => { throw Error('not ready'); };
    const a = setup(store);
    assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
    a.setState('local', 1);
    assert.deepEqual(store.writes, []);
    store.load = () => ({ counter: 9 });
    store.versioned.load = () => [];
    core.setStateStore(store);
    assert.equal(a.getState(key), 9);
    assert.equal(a.getState('obsolete'), undefined);
    const host = a.openVersionedState(key);
    host.commit(host.read(), put(10));
    assert.deepEqual(store.writes.at(-1).snapshot, { counter: 10, local: 1 });
});

test('A05/B06 a retained checkpoint never shares a mutable value with the mirror store', async () => {
    const store = backend();
    const host = setup(store).openVersionedState(key, browser);
    const revision = host.commit(host.read(), put({ score: 7 }), 'op');
    await receipt(host, revision);
    core.unregisterExtension(owner, { preserveData: true });
    const mirror = store.writes.at(-1).snapshot;
    mirror.counter.score = 8;
    const a = setup();
    const live = a.openVersionedState(key);
    mirror.counter.score = 9;
    assert.equal(live.read(), revision);
    assert.deepEqual(a.getState(key), { score: 7 });
    await assert.rejects(receipt(live, revision), { code: 'RECEIPT_EXPIRED' });
});

test('A06 a legacy write interrupted by a retained reload cannot mutate the new registration', () => {
    const store = fixture({ counter: 7 });
    const original = setup(store).openVersionedState(key);
    let replacement;
    const input = new Proxy({ score: 9 }, {
        ownKeys(target) {
            if (!replacement) {
                core.unregisterExtension(owner, { preserveData: true });
                replacement = setup();
            }
            return Reflect.ownKeys(target);
        },
    });
    assert.throws(() => core.setState(owner, key, input), { code: 'STATE_UNAVAILABLE' });
    assert.throws(original.read, { code: 'CALLER_UNAVAILABLE' });
    assert.equal(replacement.getState(key), 7);
    assert.equal(store.writes.at(-1).snapshot.counter, 7);
});

test('A06 detaching a store cannot bypass the live or retained account boundary', () => {
    const first = {}, second = {};
    const original = { ...fixture(), scope: () => first };
    const replacement = { ...fixture({ counter: 42 }), scope: () => second };
    const a = setup(original);
    a.setState(key, 7);
    setup(null, 'retained').setState(key, 8);
    core.unregisterExtension('retained', { preserveData: true });
    core.setStateStore(null);
    assert.throws(() => core.setStateStore(replacement), { code: 'STATE_UNAVAILABLE' });
    core.unregisterExtension(owner);
    assert.throws(() => core.setStateStore(replacement), { code: 'STATE_UNAVAILABLE' });
    core.setStateStore(original);
    assert.equal(setup(null, 'retained').getState(key), 8);
    assert.deepEqual(replacement.writes, []);
});

test('A06 a reentrant legacy getter cannot overwrite a newer snapshot or resurrect an unregistered owner', () => {
    const store = fixture();
    const a = setup(store);
    const host = a.openVersionedState(key);
    host.commit(host.read(), put(7));
    let update = true;
    core.setState(owner, 'legacy', { get label() {
        if (update) {
            update = false;
            host.commit(host.read(), put(8));
        }
        return 'inner';
    } });
    assert.equal(a.getState(key), 8);
    assert.equal(store.writes.at(-1).snapshot.counter, 8);
    core.setState(owner, 'legacy', { get label() {
        core.unregisterExtension(owner);
        return 'removed';
    } });
    assert.equal(store.writes.at(-1).snapshot, null);
});

test('B06 refreshing the same store keeps live revisions, pending saves and tombstones ahead of stale snapshots', async () => {
    const writes = [];
    const store = backend(row => { writes.push(row); return row; },
        [{ owner, key, revision: 42, operationId: 'saved', ...put(7) }]);
    store.load = () => ({ counter: 7 });
    const a = setup(store);
    const original = a.openVersionedState(key, browser);
    const revision = original.commit(42, del, 'deleted');
    const pending = receipt(original, revision, 'deleted');
    core.setStateStore(store);
    await assert.rejects(pending, { code: 'STATE_UNAVAILABLE' });
    await tick();
    const fresh = a.openVersionedState(key);
    assert.equal(fresh.contractVersion, 2);
    assert.equal(fresh.read(), revision);
    assert.equal(a.getState(key), undefined);
    assert.deepEqual(writes, [{ owner, key, revision, operationId: 'deleted', ...del }]);
    await assert.rejects(receipt(fresh, revision, 'deleted'), { code: 'RECEIPT_EXPIRED' });
});

test('B06 a retained owner keeps its browser writer across detach and reattach, but never transfers it to a new store', async () => {
    const writes = [];
    const store = backend(row => { writes.push(row); return row; });
    const a = setup(store);
    const original = a.openVersionedState(key, browser);
    const revision = original.commit(original.read(), put(7), 'first');
    await receipt(original, revision, 'first');
    core.unregisterExtension(owner, { preserveData: true });
    core.setStateStore(null);
    core.setStateStore(store);
    const b = setup();
    const restored = b.openVersionedState(key);
    assert.equal(restored.contractVersion, 2);
    assert.equal(restored.read(), revision);
    assert.equal(b.getState(key), 7);
    await assert.rejects(receipt(restored, revision, 'first'), { code: 'RECEIPT_EXPIRED' });
    b.setState(key, 8);
    await tick();
    assert.equal(writes.at(-1).value, 8);
    core.unregisterExtension(owner, { preserveData: true });
    const replacement = setup(fixture());
    assert.equal(replacement.openVersionedState(key).contractVersion, 1);
    assert.equal(replacement.getState(key), 8);
});

test('B06 missing or malformed local load results cannot turn a stale mirror into a writable versioned key', t => {
    t.mock.method(console, 'warn', () => {});
    const store = backend();
    store.load = () => ({ counter: 7 });
    for (const result of [undefined, null, {}, [{ owner, key, revision: 1, operationId: null, ...put(1) },
        { owner, key, revision: 2, operationId: null, ...put(2) }]]) {
        store.versioned.load = () => result;
        const a = setup(store);
        assert.throws(() => a.openVersionedState(key, browser), { code: 'STATE_UNAVAILABLE' });
        assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
        core.unregisterExtension(owner, { preserveData: true });
        core.unregisterExtension(owner);
    }
    assert.equal(store.writes.filter(row => row.snapshot).length, 0);
});

test('A06 a settings switch inside legacy cloning cannot copy the snapshot to another account', t => {
    t.mock.method(console, 'warn', () => {});
    let account = {};
    const store = { ...fixture(), scope: () => account };
    const a = setup(store);
    const host = a.openVersionedState(key);
    core.setState(owner, 'old', { get data() { account = {}; return 42; } });
    assert.deepEqual(store.writes, []);
    assert.throws(host.read, { code: 'STATE_UNAVAILABLE' });
});

test('A06 a failed activation cannot enroll a legacy key or persist a non-JSON checkpoint', async () => {
    const writes = [];
    const store = backend(row => { writes.push(row); return row; });
    const original = new Date(123);
    store.load = () => ({ counter: original });
    core.setStateStore(store);
    core.loadExtension({ id: owner, name: owner, activate() {
        core.setState(owner, key, 7);
        const host = client().openVersionedState(key, browser);
        host.commit(host.read(), put(8), 'transient');
        throw Error('rollback');
    } });
    assert.equal(core.activateExtension(owner).state, 'failed');
    await tick();
    assert.deepEqual(writes, []);
    assert.deepEqual(core.getState(owner, key), original);
    const live = new Map();
    core.setState(owner, key, live);
    assert.equal(core.getState(owner, key), live);
});

test('A06 failed activation, restart and preserveData never revive an expired client', () => {
    const store = fixture({ counter: 7 });
    core.setStateStore(store);
    let failed;
    core.loadExtension({ id: owner, name: owner, activate() {
        if (failed) return;
        failed = client().openVersionedState(key);
        failed.commit(failed.read(), put(99));
        throw Error('rollback');
    } });
    assert.equal(core.activateExtension(owner).state, 'failed');
    assert.throws(failed.read, { code: 'CALLER_UNAVAILABLE' });
    assert.equal(core.getState(owner, key), 7);
    core.activateExtension(owner);
    const active = client().openVersionedState(key);
    const revision = active.commit(active.read(), put(8));
    core.deactivateExtension(owner);
    core.activateExtension(owner);
    assert.throws(active.read, { code: 'CALLER_UNAVAILABLE' });
    const next = client().openVersionedState(key);
    assert.throws(() => next.commit(revision, del), { code: 'HOST_REVISION_CONFLICT' });
    next.commit(next.read(), del);
    core.unloadExtension(owner, { preserveData: true });
    const reloaded = setup();
    assert.throws(next.read, { code: 'CALLER_UNAVAILABLE' });
    assert.equal(reloaded.getState(key), undefined);
    const again = reloaded.openVersionedState(key);
    assert.ok(again.read() > revision);
    core.unregisterExtension(owner);
    assert.throws(again.read, { code: 'CALLER_UNAVAILABLE' });
});

test('B01/B03 exact readback, owner/key binding, invalid/duplicate ids and conflict retain the original receipt', async () => {
    const store = backend();
    const a = setup(store);
    const x = a.openVersionedState(key, browser), y = client().openVersionedState(key, browser);
    const other = a.openVersionedState('second', browser);
    const neighbor = setup(null, 'other').openVersionedState(key, browser);
    const r0 = x.read(), r1 = x.commit(r0, put(7), 'op');
    assert.equal(x.contractVersion, 2);
    assert.throws(() => y.commit(r0, put(99), 'uncommitted'), { code: 'HOST_REVISION_CONFLICT' });
    assert.throws(() => x.commit(r1, put(8), 'op'), { code: 'DUPLICATE_OPERATION_ID' });
    assert.throws(() => other.commit(other.read(), del, 'op'), { code: 'DUPLICATE_OPERATION_ID' });
    assert.throws(() => y.commit(r1, del, 'bad id'), { code: 'INVALID_OPERATION_ID' });
    for (const bad of [receipt(x, r0), receipt(y, r1, 'wrong'), receipt(other, r1), receipt(neighbor, r1)]) {
        await assert.rejects(bad, { code: 'RECEIPT_EXPIRED' });
    }
    assert.deepEqual(await receipt(y, r1), { contractVersion: 1, revision: r1, operationId: 'op', durable: true, readback: true });
    assert.equal(a.getState(key), 7);
    assert.ok(y.commit(r1, del, 'uncommitted') > r1);
});

test('B02 no positive acknowledgment for a failed, uncorrelated or incomplete write', async () => {
    const store = backend();
    const host = setup(store).openVersionedState(key, browser);
    for (const save of [() => { throw Error('private'); }, async () => { throw Error('private'); },
        async () => undefined, row => ({ ...row, operationId: 'other' }), row => ({ ...row, value: 42 }),
        row => ({ ...row, key: 'other' }), row => ({ ...row, revision: row.revision + 1 })]) {
        store.versioned.save = save;
        const id = crypto.randomUUID();
        const r = host.commit(host.read(), put(8), id);
        await assert.rejects(receipt(host, r, id), { code: 'SAVE_FAILED', message: 'SAVE_FAILED' });
        assert.equal(client().getState(key), 8);
    }
});

test('B04 coalescing and late proof cannot transfer a successful receipt to another revision', async () => {
    const pending = [];
    const store = backend(row => new Promise(resolve => pending.push(() => resolve(row))));
    const a = setup(store);
    const host = a.openVersionedState(key, browser);
    const r1 = host.commit(host.read(), put(7), 'first');
    const skipped = assert.rejects(receipt(host, r1, 'first'), { code: 'RECEIPT_EXPIRED' });
    const r2 = host.commit(r1, put(8), 'second');
    const late = assert.rejects(receipt(host, r2, 'second'), { code: 'RECEIPT_EXPIRED' });
    await tick();
    assert.equal(pending.length, 1);
    const r3 = host.commit(r2, put(9), 'third');
    const fresh = receipt(host, r3, 'third');
    await tick();
    pending[1]();
    assert.equal((await fresh).revision, r3);
    pending[0]();
    await Promise.all([late, skipped]);
    assert.equal((await receipt(host, r3, 'third')).revision, r3);
    a.setState(key, 9);
    await assert.rejects(receipt(host, r3, 'third'), { code: 'RECEIPT_EXPIRED' });
});

test('B05 abort before/during wait, timeout, capacity and unload release only waiters', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const store = backend(() => new Promise(() => {}));
    const a = setup(store), host = a.openVersionedState(key, browser);
    const r = host.commit(host.read(), put(8), 'op');
    const cancelled = new AbortController();
    const active = receipt(host, r, 'op', cancelled.signal);
    cancelled.abort();
    await assert.rejects(active, { code: 'RECEIPT_CANCELLED' });
    await assert.rejects(receipt(host, r, 'op', cancelled.signal), { code: 'RECEIPT_CANCELLED' });
    const timeout = receipt(host, r, 'op', new AbortController().signal);
    t.mock.timers.tick(10000);
    await assert.rejects(timeout, { code: 'RECEIPT_TIMEOUT' });
    const waiting = Array.from({ length: 32 }, () => assert.rejects(receipt(host, r), { code: 'CALLER_UNAVAILABLE' }));
    await assert.rejects(receipt(host, r), { code: 'RECEIPT_LIMIT' });
    assert.equal(a.getState(key), 8);
    core.unregisterExtension(owner, { preserveData: true });
    await Promise.all(waiting);
    assert.equal(setup().getState(key), 8);
    await assert.rejects(receipt(host, r), { code: 'CALLER_UNAVAILABLE' });
});

test('B06 restore overrides stale mirror, handles tombstones, overflow and revoked authority', async () => {
    const rows = [{ owner, key, revision: 42, operationId: 'saved', ...del },
        { owner, key: 'other', revision: Number.MAX_SAFE_INTEGER, operationId: null, ...put(7) }];
    const store = backend(row => row, rows);
    store.load = () => ({ counter: 9 });
    const a = setup(store);
    assert.equal(a.getState(key), undefined);
    const host = a.openVersionedState(key, browser);
    assert.equal(host.read(), 42);
    await assert.rejects(receipt(host, 42, 'saved'), { code: 'RECEIPT_EXPIRED' });
    assert.throws(() => host.commit(42, put(9), 'saved'), { code: 'DUPLICATE_OPERATION_ID' });
    const full = a.openVersionedState('other', browser);
    assert.throws(() => full.commit(full.read(), del, null), { code: 'REVISION_EXHAUSTED' });
    assert.throws(() => a.setState('other', 1), { code: 'REVISION_EXHAUSTED' });
    assert.equal(a.getState('other'), 7);
    core.grantPermission(owner, 'demo.write');
    const pending = receipt(host, host.commit(42, put(7), 'op'));
    core.revokePermission(owner, 'demo.write');
    await assert.rejects(pending, { code: 'STATE_UNAVAILABLE' });
    assert.equal(a.getState(key), 7);
});

test('B05 late account checks stop on supersession, revoked access, closure and abort', async () => {
    const pending = [];
    const close = new AbortController();
    const store = backend();
    store.versioned.signal = close.signal;
    store.versioned.verifyScope = signal => new Promise(resolve => pending.push({ resolve, signal }));
    const a = setup(store);
    const host = a.openVersionedState(key, browser);
    function start(id, token) {
        return receipt(host, host.commit(host.read(), put(7), id), id, token);
    }
    const old = start('first');
    await tick();
    const cancel = new AbortController();
    const current = start('second', cancel.signal);
    await assert.rejects(old, { code: 'RECEIPT_EXPIRED' });
    await tick();
    assert.ok(pending[0].signal.aborted);
    cancel.abort();
    await assert.rejects(current, { code: 'RECEIPT_CANCELLED' });
    assert.ok(pending[1].signal.aborted);
    const waiting = start('third');
    await tick();
    const revision = host.read();
    close.abort();
    await assert.rejects(waiting, { code: 'STATE_UNAVAILABLE' });
    assert.ok(pending[2].signal.aborted);
    for (const job of pending) job.resolve(true);
    assert.throws(host.read, { code: 'STATE_UNAVAILABLE' });
    const fresh = receipt(host, revision, 'third');
    await assert.rejects(fresh, { code: 'STATE_UNAVAILABLE' });
    assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
    assert.throws(() => a.openVersionedState(key, browser), { code: 'STATE_UNAVAILABLE' });
    assert.equal(a.getState(key), 7);
});

test('B05 inactive, reloaded and removed generations cannot reissue receipts for retained commits', async () => {
    const writes = [], store = backend(row => { writes.push(row); return row; });
    core.setStateStore(store);
    core.loadExtension({ id: owner, name: owner });
    core.activateExtension(owner);
    const host = client().openVersionedState(key, browser);
    const r = host.commit(host.read(), put(8), 'op');
    const pending = receipt(host, r);
    core.deactivateExtension(owner);
    await assert.rejects(pending, { code: 'CALLER_UNAVAILABLE' });
    core.activateExtension(owner);
    const live = client().openVersionedState(key, browser);
    await assert.rejects(receipt(live, r), { code: 'RECEIPT_EXPIRED' });
    assert.equal(client().getState(key), 8);
    assert.equal(writes.length, 1);
    const latest = live.commit(live.read(), put(9), 'fresh');
    assert.equal((await receipt(live, latest, 'fresh')).revision, latest);
    core.unloadExtension(owner, { preserveData: true });
    const reloaded = setup();
    assert.equal(reloaded.getState(key), 9);
    await assert.rejects(receipt(reloaded.openVersionedState(key, browser), latest, 'fresh'), { code: 'RECEIPT_EXPIRED' });
});

test('B rollback never persists a failed activation or its cleanup, even at the final safe revision', async () => {
    const writes = [];
    const store = backend(row => { writes.push(row); return row; },
        [{ owner, key, revision: Number.MAX_SAFE_INTEGER - 1, operationId: null, ...put(7) }]);
    core.setStateStore(store);
    core.loadExtension({ id: owner, name: owner, activate() {
        const host = client().openVersionedState(key, browser);
        host.commit(host.read(), put(99), 'transient');
        throw Error('rejected');
    } });
    assert.equal(core.activateExtension(owner).state, 'failed');
    await tick();
    assert.equal(core.getState(owner, key), 7);
    assert.deepEqual(writes, [{ owner, key, revision: Number.MAX_SAFE_INTEGER, operationId: null, ...put(7) }]);
});

test('A/B refuse stale access during validation and limit key and identifier histories', () => {
    const a = setup(backend()), host = a.openVersionedState(key, browser);
    let revision = host.read();
    for (let i = 0; i < 1025; i++) revision = host.commit(revision, put(i), 'operation-' + i);
    assert.throws(() => host.commit(revision, del, 'operation-1'), { code: 'DUPLICATE_OPERATION_ID' });
    for (let index = 1; index < 256; index++) a.openVersionedState('key-' + index);
    assert.throws(() => a.openVersionedState('over-limit'), { code: 'STATE_KEY_LIMIT' });
    core.grantPermission(owner, 'demo.write');
    const input = new Proxy(put(99), {
        ownKeys(target) { core.revokePermission(owner, 'demo.write'); return Reflect.ownKeys(target); },
    });
    assert.throws(() => host.commit(revision, input, 'last'), { code: 'STATE_UNAVAILABLE' });
    assert.equal(a.getState(key), 1024);
});

test('B backpressure rejects before changing the runtime and allows same-turn coalescing', async () => {
    const writes = [];
    const a = setup(backend(row => { writes.push(row); return row; }));
    for (let i = 0; i < 64; i++) {
        const host = a.openVersionedState('k' + i, browser);
        host.commit(host.read(), put(1), null);
    }
    const full = a.openVersionedState(key, browser);
    const old = full.read();
    assert.throws(() => full.commit(old, put(2), 'retry'), { code: 'STATE_BUSY' });
    assert.equal(full.read(), old);
    assert.equal(a.getState(key), undefined);
    a.setState('k0', 2);
    await tick();
    assert.equal(writes.length, 64);
    assert.equal(writes.find(row => row.key === 'k0').value, 2);
    const revision = full.commit(old, put(2), 'retry');
    assert.equal((await receipt(full, revision, 'retry')).durable, true);
});

test('B recovery rejects malformed rows, ambiguous scopes and caller-supplied owner overrides', t => {
    t.mock.method(console, 'warn', () => {});
    const store = backend(row => row, [{ owner, key, revision: -1, operationId: null, ...put(9) }]);
    const scope = {};
    store.scope = () => scope;
    const a = setup(store);
    assert.throws(() => a.openVersionedState(key), { code: 'STATE_UNAVAILABLE' });
    assert.throws(() => core.setStateStore({ ...store, scope: () => ({}) }), { code: 'STATE_UNAVAILABLE' });
    assert.equal(store.writes.length, 0);
    store.versioned.load = () => [];
    core.setStateStore(store);
    assert.throws(() => a.openVersionedState(key, { ...browser, owner: 'other' }), { code: 'UNSUPPORTED' });
    assert.equal(a.openVersionedState(key, browser).contractVersion, 2);
});
