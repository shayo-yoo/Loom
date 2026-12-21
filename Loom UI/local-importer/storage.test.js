import test from 'node:test';
import assert from 'node:assert/strict';
import { openPackageStore, findLegacyPackages, previewLegacyPackage } from './storage.js';

test('legacy search is read-only, excludes unrelated scopes and verifies old packages before restoration', async t => {
    const scope = '["default-user","123"]';
    const { store, indexedDB } = await open(scope);
    await store.put(packageRecord('sample', { enabled: false }));
    store.close();
    const names = [scope, '["default-user"]', '["alice","123"]', '["default-user","abc"]'];
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
        open: indexedDB.open.bind(indexedDB),
        databases: async () => names.map(key => ({ name: databaseName(key) })),
    } });
    t.after(() => { if (previous) Object.defineProperty(globalThis, 'indexedDB', previous); else delete globalThis.indexedDB; });
    const result = await findLegacyPackages(new AbortController().signal);
    assert.equal(result.failed, 0);
    assert.deepEqual(result.items.map(item => item.scope), [scope]);
    assert.equal(indexedDB.openCalls.length, 2);
    const [item] = result.items;
    const preview = { action: 'install', pkg: { manifest: { id: item.id } }, contentHash: item.contentHash };
    const manager = { preview: async () => preview };
    assert.equal((await previewLegacyPackage(item, manager)).restoreDisabled, true);
    await assert.rejects(previewLegacyPackage({ ...item, scope: names[2] }, manager), /标识/);
    await assert.rejects(previewLegacyPackage({ ...item, contentHash: 'stale' }, manager), /改变/);
    preview.action = 'update';
    await assert.rejects(previewLegacyPackage(item, manager), /覆盖/);
    preview.contentHash = 'mismatch';
    await assert.rejects(previewLegacyPackage(item, manager), /校验/);
    assert.equal(indexedDB.transactions.filter(tx => tx.mode === 'readwrite').length, 1);
});

const turn = () => new Promise(resolve => setImmediate(resolve));
const databaseName = scope => `loom-local-importer-v1:${scope}`;

function packageRecord(id = 'sample', overrides = {}) {
    return {
        schemaVersion: 1,
        id,
        manifest: { id, name: 'Sample', entry: 'index.js', dependencies: [] },
        files: [{ path: 'index.js', data: new Uint8Array([1, 2, 3]) }],
        byteLength: 3,
        contentHash: 'fnv1a64:1234',
        enabled: true,
        installedAt: 1_000,
        updatedAt: 2_000,
        ...overrides,
    };
}

/**
 * Small async IDB fake: requests and transaction completion are separate turns.
 * Writes are staged until completion, so an abort after request success really
 * discards the candidate. Held transactions make early promise resolution visible.
 */
function fakeIndexedDB() {
    const databases = new Map();
    const connections = [];
    const transactions = [];
    const plans = [];
    const blocked = [];
    const openCalls = [];
    const factory = {
        databases, connections, transactions, openCalls,
        planTransaction(plan) { plans.push(plan); },
        blockNextOpen: false,
        openFailure: null,
        openThrows: null,
        upgradeFailure: null,
        resumeBlocked() { for (const resume of blocked.splice(0)) setImmediate(resume); },
        open(name, version) {
            if (factory.openThrows) throw factory.openThrows;
            openCalls.push({ name, version });
            const request = {};
            const mustBlock = factory.blockNextOpen;
            factory.blockNextOpen = false;
            function finishOpen() {
                if (factory.openFailure) {
                    request.error = factory.openFailure;
                    request.onerror?.({ target: request });
                    return;
                }
                let state = databases.get(name);
                const upgrading = !state;
                state ??= { stores: new Map(), version };
                const database = connection(state);
                request.result = database;
                if (upgrading) {
                    let aborted = false;
                    request.transaction = { abort() { aborted = true; } };
                    request.onupgradeneeded?.({ target: request, oldVersion: 0, newVersion: version });
                    if (aborted) {
                        database.close();
                        request.error = new DOMException('Upgrade aborted', 'AbortError');
                        request.onerror?.({ target: request });
                        return;
                    }
                    databases.set(name, state);
                }
                request.onsuccess?.({ target: request });
            }
            setImmediate(() => {
                if (mustBlock) {
                    blocked.push(finishOpen);
                    request.onblocked?.({ target: request });
                } else finishOpen();
            });
            return request;
        },
        versionChange(scope) {
            const state = databases.get(databaseName(scope));
            for (const database of connections) {
                if (database.state === state && !database.closed) database.onversionchange?.({ newVersion: 2 });
            }
        },
    };

    function connection(state) {
        const database = {
            state,
            closed: false,
            closeCalls: 0,
            objectStoreNames: { contains(name) { return state.stores.has(name); } },
            createObjectStore(name, options) {
                if (factory.upgradeFailure) throw factory.upgradeFailure;
                const store = { keyPath: options.keyPath, records: new Map() };
                state.stores.set(name, store);
                return store;
            },
            close() { database.closed = true; database.closeCalls++; },
            transaction(name, mode) {
                if (database.closed) throw new DOMException('Connection closed', 'InvalidStateError');
                const persistent = state.stores.get(name);
                if (!persistent) throw new DOMException('Missing store', 'NotFoundError');
                const plan = plans.shift() ?? {};
                const staged = new Map(persistent.records);
                const transaction = {
                    mode, name,
                    error: null,
                    finished: false,
                    requestSucceeded: false,
                    abort(error = new DOMException('Transaction aborted', 'AbortError')) {
                        if (transaction.finished) return;
                        transaction.finished = true;
                        transaction.error = error;
                        setImmediate(() => transaction.onabort?.({ target: transaction }));
                    },
                    complete() {
                        if (transaction.finished) return;
                        assert.equal(transaction.requestSucceeded, true, 'complete only after a request succeeds');
                        transaction.finished = true;
                        if (mode === 'readwrite') persistent.records = staged;
                        setImmediate(() => transaction.oncomplete?.({ target: transaction }));
                    },
                    objectStore(requestedName) {
                        assert.equal(requestedName, name);
                        function operation(kind, value) {
                            // Native IDB snapshots put() data synchronously, before request success.
                            const candidate = kind === 'put' ? structuredClone(value) : value;
                            const request = {};
                            setImmediate(() => {
                                if (transaction.finished) return;
                                if (plan.requestError) {
                                    request.error = plan.requestError;
                                    request.onerror?.({ target: request });
                                    transaction.onerror?.({ target: transaction });
                                    transaction.abort(plan.requestError);
                                    return;
                                }
                                if (kind === 'put') { staged.set(candidate.id, candidate); request.result = candidate.id; }
                                if (kind === 'delete') staged.delete(candidate);
                                if (kind === 'get') request.result = structuredClone(staged.get(candidate));
                                if (kind === 'getAll') request.result = structuredClone([...staged.values()]);
                                transaction.requestSucceeded = true;
                                request.onsuccess?.({ target: request });
                                if (!plan.hold) setImmediate(() => {
                                    if (plan.abortAfterSuccess) transaction.abort(plan.abortAfterSuccess);
                                    else transaction.complete();
                                });
                            });
                            return request;
                        }
                        return {
                            keyPath: persistent.keyPath,
                            put: value => operation('put', value),
                            delete: id => operation('delete', id),
                            get: id => operation('get', id),
                            getAll: () => operation('getAll'),
                        };
                    },
                };
                transactions.push(transaction);
                return transaction;
            },
        };
        connections.push(database);
        return database;
    }
    return factory;
}

async function open(scope = 'alice:created-1', indexedDB = fakeIndexedDB()) {
    return { store: await openPackageStore({ scope, indexedDB }), indexedDB };
}

function hasCode(code) {
    return error => { assert.equal(error.code, code); return true; };
}

test('opening asynchronously creates only the scope database, v1 packages with id keyPath', async () => {
    const indexedDB = fakeIndexedDB();
    let settled = false;
    const pending = openPackageStore({ scope: 'alice:created-1', indexedDB }).then(store => { settled = true; return store; });
    assert.equal(settled, false);
    const store = await pending;
    assert.deepEqual(indexedDB.openCalls, [{ name: databaseName('alice:created-1'), version: 1 }]);
    const state = indexedDB.databases.get(databaseName('alice:created-1'));
    assert.equal(state.stores.size, 1);
    assert.equal(state.stores.get('packages').keyPath, 'id');
    assert.deepEqual(await store.list(), []);
    assert.equal(await store.get('missing'), undefined);
    store.close();
});

test('records persist across reopen and read results cannot mutate stored package bytes or manifest', async () => {
    const { store, indexedDB } = await open();
    const record = packageRecord();
    const saving = store.put(record);
    record.manifest.name = 'Changed after put';
    record.files[0].data[0] = 99;
    assert.equal(await saving, undefined);
    const saved = await store.get('sample');
    assert.equal(saved.manifest.name, 'Sample');
    assert.deepEqual(saved.files[0].data, new Uint8Array([1, 2, 3]));
    saved.manifest.dependencies.push('other');
    saved.files[0].data[0] = 88;
    const listed = await store.list();
    assert.deepEqual(listed, [packageRecord()]);
    listed[0].manifest.name = 'Changed read result';
    store.close();
    const reopened = await openPackageStore({ scope: 'alice:created-1', indexedDB });
    assert.deepEqual(await reopened.get('sample'), packageRecord());
    await reopened.put(packageRecord('sample', { enabled: false, updatedAt: 3_000 }));
    assert.equal((await reopened.list()).length, 1, 'same id replaces one record');
    assert.equal((await reopened.get('sample')).enabled, false);
    reopened.close();
});

test('put remains pending after request success and resolves only at transaction completion', async () => {
    const { store, indexedDB } = await open();
    indexedDB.planTransaction({ hold: true });
    let settled = false;
    const pending = store.put(packageRecord()).then(() => { settled = true; });
    await turn();
    const transaction = indexedDB.transactions.at(-1);
    assert.equal(transaction.requestSucceeded, true);
    assert.equal(settled, false);
    assert.equal(indexedDB.databases.get(databaseName('alice:created-1')).stores.get('packages').records.size, 0);
    transaction.complete();
    await pending;
    assert.equal(settled, true);
    assert.deepEqual(await store.get('sample'), packageRecord());
    store.close();
});

test('aborting after successful put rejects and retains the previously committed record', async () => {
    const { store, indexedDB } = await open();
    const old = packageRecord();
    await store.put(old);
    indexedDB.planTransaction({ abortAfterSuccess: new DOMException('Quota exhausted', 'QuotaExceededError') });
    await assert.rejects(store.put(packageRecord('sample', { enabled: false })), error => {
        assert.equal(error.code, 'STORAGE_TRANSACTION_FAILED');
        assert.match(error.message, /Quota exhausted/);
        assert.equal(error.cause.name, 'QuotaExceededError');
        return true;
    });
    assert.deepEqual(await store.get('sample'), old);
    store.close();
});

test('delete waits for completion; a late abort preserves the committed package', async () => {
    const { store, indexedDB } = await open();
    await store.put(packageRecord());
    indexedDB.planTransaction({ abortAfterSuccess: new DOMException('Cancelled delete', 'AbortError') });
    await assert.rejects(store.remove('sample'), hasCode('STORAGE_TRANSACTION_FAILED'));
    assert.deepEqual(await store.get('sample'), packageRecord());
    indexedDB.planTransaction({ hold: true });
    let settled = false;
    const removing = store.remove('sample').then(result => { settled = true; return result; });
    await turn();
    const transaction = indexedDB.transactions.at(-1);
    assert.equal(transaction.requestSucceeded, true);
    assert.equal(settled, false);
    transaction.complete();
    assert.equal(await removing, undefined);
    assert.equal(await store.get('sample'), undefined);
    await store.remove('missing');
    store.close();
});

test('read request success followed by abort does not return provisional records', async () => {
    const { store, indexedDB } = await open();
    await store.put(packageRecord());
    for (const read of [() => store.get('sample'), () => store.list()]) {
        indexedDB.planTransaction({ abortAfterSuccess: new DOMException('Read aborted', 'AbortError') });
        await assert.rejects(read(), hasCode('STORAGE_TRANSACTION_FAILED'));
    }
    store.close();
});

test('request failure rejects, preserving the original error and durable data', async () => {
    const { store, indexedDB } = await open();
    const error = new DOMException('Disk unavailable', 'UnknownError');
    indexedDB.planTransaction({ requestError: error });
    await assert.rejects(store.put(packageRecord()), failure => {
        assert.equal(failure.code, 'STORAGE_TRANSACTION_FAILED');
        assert.equal(failure.cause, error);
        return true;
    });
    assert.deepEqual(await store.list(), []);
    store.close();
});

test('accounts and recreated accounts have separate stores even with the same package id', async () => {
    const indexedDB = fakeIndexedDB();
    const alice = await openPackageStore({ scope: 'alice:created-1', indexedDB });
    const bob = await openPackageStore({ scope: 'bob:created-1', indexedDB });
    const recreatedAlice = await openPackageStore({ scope: 'alice:created-2', indexedDB });
    await alice.put(packageRecord('same', { contentHash: 'alice' }));
    await bob.put(packageRecord('same', { contentHash: 'bob' }));
    assert.deepEqual(await recreatedAlice.list(), []);
    assert.equal((await alice.get('same')).contentHash, 'alice');
    assert.equal((await bob.get('same')).contentHash, 'bob');
    await alice.remove('same');
    assert.equal((await bob.list()).length, 1);
    for (const store of [alice, bob, recreatedAlice]) store.close();
});

test('close is idempotent and rejects every new operation without creating transactions', async () => {
    const { store, indexedDB } = await open();
    const connection = indexedDB.connections.at(-1);
    const before = indexedDB.transactions.length;
    store.close();
    store.close();
    for (const operation of [() => store.list(), () => store.get('sample'), () => store.put(packageRecord()), () => store.remove('sample')]) {
        await assert.rejects(operation(), hasCode('STORAGE_CLOSED'));
    }
    assert.equal(connection.closeCalls, 1);
    assert.equal(indexedDB.transactions.length, before);
});

test('close allows an already-started native transaction to commit', async () => {
    const { store, indexedDB } = await open();
    indexedDB.planTransaction({ hold: true });
    const pending = store.put(packageRecord());
    await turn();
    const transaction = indexedDB.transactions.at(-1);
    store.close();
    transaction.complete();
    await pending;
    const reopened = await openPackageStore({ scope: 'alice:created-1', indexedDB });
    assert.deepEqual(await reopened.get('sample'), packageRecord());
    reopened.close();
});

test('versionchange closes the connection and rejects future operations', async () => {
    const { store, indexedDB } = await open();
    const connection = indexedDB.connections.at(-1);
    indexedDB.versionChange('alice:created-1');
    assert.equal(connection.closed, true);
    await assert.rejects(store.list(), hasCode('STORAGE_CLOSED'));
    assert.equal(connection.closeCalls, 1);
});

test('abnormal connection close also marks the store closed', async () => {
    const { store, indexedDB } = await open();
    indexedDB.connections.at(-1).onclose();
    await assert.rejects(store.get('sample'), hasCode('STORAGE_CLOSED'));
});

test('empty scopes and unavailable IndexedDB never open a shared fallback database', async () => {
    const indexedDB = fakeIndexedDB();
    for (const scope of [undefined, null, '', ' \t', 1, {}, []]) {
        await assert.rejects(openPackageStore({ scope, indexedDB }), hasCode('INVALID_SCOPE'));
    }
    assert.deepEqual(indexedDB.openCalls, []);
    for (const unavailable of [null, {}, { open: true }]) {
        await assert.rejects(openPackageStore({ scope: 'alice:created-1', indexedDB: unavailable }), hasCode('STORAGE_UNAVAILABLE'));
    }
});

test('blocked open rejects clearly and closes a later successful connection', async () => {
    const indexedDB = fakeIndexedDB();
    (await openPackageStore({ scope: 'alice:created-1', indexedDB })).close();
    indexedDB.blockNextOpen = true;
    await assert.rejects(openPackageStore({ scope: 'alice:created-1', indexedDB }), error => {
        assert.equal(error.code, 'STORAGE_BLOCKED');
        assert.match(error.message, /another tab/i);
        return true;
    });
    indexedDB.resumeBlocked();
    await turn();
    assert.equal(indexedDB.connections.at(-1).closed, true, 'late success must not leak an open database');
});

test('a rejected blocked request cannot perform a late schema upgrade', async () => {
    const indexedDB = fakeIndexedDB();
    indexedDB.blockNextOpen = true;
    await assert.rejects(openPackageStore({ scope: 'new-account', indexedDB }), hasCode('STORAGE_BLOCKED'));
    indexedDB.resumeBlocked();
    await turn();
    assert.equal(indexedDB.databases.has(databaseName('new-account')), false);
    assert.equal(indexedDB.connections.at(-1).closed, true);
});

test('synchronous open, asynchronous open and upgrade errors are reported', async () => {
    for (const field of ['openThrows', 'openFailure', 'upgradeFailure']) {
        const indexedDB = fakeIndexedDB();
        indexedDB[field] = new DOMException(`Failed ${field}`, 'UnknownError');
        await assert.rejects(openPackageStore({ scope: 'alice:created-1', indexedDB }), error => {
            assert.equal(error.code, 'STORAGE_OPEN_FAILED');
            assert.match(error.message, new RegExp(field));
            return true;
        });
    }
});

test('malformed records reject before a transaction and leave committed records untouched', async () => {
    const { store, indexedDB } = await open();
    await store.put(packageRecord());
    const invalid = [
        null, [], {},
        packageRecord('sample', { schemaVersion: 2 }),
        packageRecord('sample', { id: '' }),
        packageRecord('sample', { manifest: null }),
        packageRecord('sample', { manifest: [] }),
        packageRecord('sample', { manifest: { id: 'other' } }),
        packageRecord('sample', { files: {} }),
        packageRecord('sample', { files: [null] }),
        packageRecord('sample', { files: [{ path: '', data: new Uint8Array(3) }] }),
        packageRecord('sample', { files: [{ path: 'index.js', data: [1, 2, 3] }] }),
        packageRecord('sample', { files: [{ path: 'index.js', data: new ArrayBuffer(3) }] }),
        packageRecord('sample', { files: [{ path: 'a', data: new Uint8Array(1) }, { path: 'a', data: new Uint8Array(2) }] }),
        packageRecord('sample', { byteLength: -1 }),
        packageRecord('sample', { byteLength: 2 }),
        packageRecord('sample', { byteLength: 3.1 }),
        packageRecord('sample', { contentHash: '' }),
        packageRecord('sample', { contentHash: 123 }),
        packageRecord('sample', { enabled: 'yes' }),
        packageRecord('sample', { installedAt: '2026-12-11' }),
        packageRecord('sample', { installedAt: -1 }),
        packageRecord('sample', { updatedAt: NaN }),
        packageRecord('sample', { updatedAt: Infinity }),
        packageRecord('sample', { updatedAt: 1.1 }),
    ];
    const before = indexedDB.transactions.length;
    for (const record of invalid) await assert.rejects(store.put(record), hasCode('INVALID_RECORD'));
    assert.equal(indexedDB.transactions.length, before);
    assert.deepEqual(await store.get('sample'), packageRecord());
    for (const id of ['', ' ', null, undefined, 1, {}, []]) {
        await assert.rejects(store.get(id), hasCode('INVALID_ID'));
        await assert.rejects(store.remove(id), hasCode('INVALID_ID'));
    }
    store.close();
});

test('a synchronous structured-clone failure aborts the newly created transaction', async () => {
    const { store, indexedDB } = await open();
    const record = packageRecord();
    record.manifest.execute = () => {};
    await assert.rejects(store.put(record), hasCode('STORAGE_TRANSACTION_FAILED'));
    assert.equal(indexedDB.transactions.at(-1).finished, true);
    assert.deepEqual(await store.list(), []);
    store.close();
});

test('invalid persisted records are rejected on get and list instead of reaching the manager', async () => {
    const { store, indexedDB } = await open();
    const persistent = indexedDB.databases.get(databaseName('alice:created-1')).stores.get('packages');
    persistent.records.set('broken', packageRecord('broken', { schemaVersion: 9 }));
    await assert.rejects(store.get('broken'), hasCode('INVALID_RECORD'));
    await assert.rejects(store.list(), hasCode('INVALID_RECORD'));
    store.close();
});
