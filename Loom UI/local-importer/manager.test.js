import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as core from '../../Loom%20Core/index.js';
import { normalizePackage } from './archive.js';
import { fingerprintPackage } from './modules.js';
import { createPackageManager } from './manager.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sessions = new Set();
const ownerIds = new Set();
const globals = new Set();
const gates = new Set();
const transactions = new Set();
let sequence = 0;
let generation = 0;

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const gate = { promise, resolve, reject };
    gates.add(gate);
    return gate;
}

const turn = () => new Promise(resolve => setImmediate(resolve));
const withCode = code => error => { assert.equal(error.code, code); return true; };
const failure = (code, message = code) => Object.assign(new Error(message), { code });

/** Writes become visible only when their transaction commits; aborted bytes never replace the old record. */
function memoryStore(initial = [], backing = new Map(initial.map(record => [record.id, structuredClone(record)]))) {
    const calls = [];
    const plans = { put: [], remove: [] };
    let closed = false;
    let closeCount = 0;
    function live() { if (closed) throw failure('STORAGE_CLOSED'); }
    function transact(kind, value) {
        live();
        const candidate = structuredClone(value);
        const id = kind === 'put' ? candidate.id : candidate;
        calls.push({ kind, id, record: kind === 'put' ? structuredClone(candidate) : undefined });
        const plan = plans[kind].shift() ?? {};
        return new Promise((resolve, reject) => {
            let finished = false;
            const transaction = {
                kind, id, candidate,
                commit() {
                    if (finished) return;
                    finished = true;
                    transactions.delete(transaction);
                    if (kind === 'put') backing.set(id, candidate);
                    else backing.delete(id);
                    resolve();
                },
                abort(error = failure('STORAGE_TRANSACTION_FAILED', 'Transaction aborted after request success')) {
                    if (finished) return;
                    finished = true;
                    transactions.delete(transaction);
                    reject(error);
                },
            };
            transactions.add(transaction);
            queueMicrotask(() => {
                plan.started?.resolve(transaction);
                if (plan.hold) return;
                if (plan.error) transaction.abort(plan.error);
                else transaction.commit();
            });
        });
    }
    return {
        calls,
        async list() { live(); calls.push({ kind: 'list' }); return structuredClone([...backing.values()]); },
        async get(id) { live(); calls.push({ kind: 'get', id }); return structuredClone(backing.get(id)); },
        put: record => transact('put', record),
        remove: id => transact('remove', id),
        close() { if (!closed) { closed = true; closeCount++; calls.push({ kind: 'close' }); } },
        get closeCount() { return closeCount; },
        get closed() { return closed; },
        snapshot(id) { return structuredClone(id === undefined ? [...backing.values()] : backing.get(id)); },
        failNext(kind, error = failure('STORAGE_TRANSACTION_FAILED')) { plans[kind].push({ error }); },
        holdNext(kind) {
            const started = deferred();
            plans[kind].push({ hold: true, started });
            return started.promise;
        },
        reopen() { return memoryStore([], backing); },
    };
}

function fixture() {
    const key = `__loomLocalManagerTest${++sequence}`;
    const probe = { events: [], gate: null, entered: null };
    globalThis[key] = probe;
    globals.add(key);
    function files(suffix, { version = '1.0.0', author = 'test-author', dependencies = [], permissions = [], source, extra = [] } = {}) {
        const id = `local-manager-test-${sequence}-${suffix}`;
        ownerIds.add(id);
        const manifest = { id, name: `Local ${suffix}`, version, author, dependencies, permissions };
        const text = source ?? `
const probe = globalThis[${JSON.stringify(key)}];
const id = ${JSON.stringify(id)};
const version = ${JSON.stringify(version)};
probe.events.push(['evaluate', id, version]);
export default {
    activate() {
        probe.events.push(['activate', id, version]);
        globalThis.Loom.registerCapability(id, { id: 'version', name: 'Version', effects: ['pure'], execute: () => ({ version }) });
    },
    deactivate() { probe.events.push(['deactivate', id, version]); },
};
// fixture-bytes`;
        return [
            { path: 'manifest.json', data: encoder.encode(JSON.stringify(manifest)) },
            { path: 'index.js', data: encoder.encode(text) },
            ...extra.map(file => ({ path: file.path, data: new Uint8Array(file.data) })),
        ];
    }
    return { key, probe, files, idOf: files => normalizePackage(files).manifest.id };
}

async function savedRecord(files, { enabled = true } = {}) {
    const pkg = normalizePackage(files);
    return { schemaVersion: 1, id: pkg.manifest.id, manifest: pkg.manifest, files: pkg.files,
        byteLength: pkg.byteLength, contentHash: await fingerprintPackage(pkg), enabled, installedAt: 100, updatedAt: 200 };
}

function harness({ saved = [], store = memoryStore(saved), probe = { events: [] }, materializeError = () => null,
    rescan = async () => {}, onChange = () => {}, isIdReserved = () => false } = {}) {
    const runtimes = [];
    const imports = [];
    const starts = [];
    const bridge = {
        ...core,
        async importExtension(entry, options) {
            imports.push({ entry, options: structuredClone(options) });
            const result = await core.importExtension(entry, options);
            probe.events.push(['loaded', options.manifest.id, result.state]);
            return result;
        },
        startExtensions(options) {
            starts.push(structuredClone(options));
            return core.startExtensions(options);
        },
    };
    const manager = createPackageManager({ core: bridge, store, rescan, onChange, isIdReserved,
        materialize(pkg, { plan }) {
            const error = materializeError(pkg);
            if (error) throw error;
            assert.ok(plan.modules.some(module => module.path === pkg.manifest.entry));
            const source = decoder.decode(pkg.files.find(file => file.path === pkg.manifest.entry).data);
            const entry = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}#local-manager-generation-${++generation}`;
            const runtime = { id: pkg.manifest.id, version: pkg.manifest.version, entry, releaseCount: 0,
                release() { if (this.releaseCount === 0) this.releaseCount++; } };
            runtimes.push(runtime);
            return runtime;
        },
    });
    sessions.add(manager);
    return { manager, store, runtimes, imports, starts, probe };
}

function attachBusinessStores() {
    const state = new Map();
    let grants = [];
    core.setStateStore({
        load: id => structuredClone(state.get(id) ?? null),
        save: (id, snapshot) => state.set(id, structuredClone(snapshot)),
        remove: id => state.delete(id),
    });
    core.setPermissionStore({ load: () => structuredClone(grants), save: snapshot => { grants = structuredClone(snapshot); } });
    return { state, get grants() { return structuredClone(grants); } };
}

function seedBusiness(id) {
    core.setState(id, 'draft', { text: 'user-owned draft', nested: [1, 2] });
    core.setState(id, 'counter', 7);
    core.grantPermission(id, 'host.settings.write');
}

function assertBusiness(id) {
    assert.deepEqual(core.getState(id, 'draft'), { text: 'user-owned draft', nested: [1, 2] });
    assert.equal(core.getState(id, 'counter'), 7);
    assert.deepEqual(core.listStateKeys(id), ['counter', 'draft']);
    assert.deepEqual(core.listPermissions(id), ['host.settings.write']);
}

async function assertVersion(id, version) {
    assert.deepEqual(await core.createCapabilityClient(id).call(id, 'version', null), { success: true, data: { version } });
}

async function installed(options = {}) {
    const f = fixture();
    const files = f.files('package');
    const h = harness({ ...options, probe: f.probe });
    await h.manager.ready;
    await h.manager.install(await h.manager.preview(files));
    return { ...h, ...f, files, id: f.idOf(files) };
}

afterEach(async () => {
    // Release a held async factory even when an assertion failed, so teardown cannot hang.
    for (const gate of gates) gate.resolve();
    for (const transaction of transactions) transaction.abort();
    await Promise.allSettled([...sessions].map(manager => manager.close()));
    for (const id of ownerIds) core.unloadExtension(id);
    core.setStateStore(null);
    core.setPermissionStore(null);
    for (const key of globals) delete globalThis[key];
    sessions.clear(); ownerIds.clear(); globals.clear(); gates.clear();
});

test('confirmed recovery preserves disabled state without executing the package', async () => {
    const f = fixture();
    const h = harness({ probe: f.probe });
    try {
        const preview = await h.manager.preview(f.files('disabled-legacy'));
        await h.manager.install({ ...preview, restoreDisabled: true });
        assert.equal(h.manager.list()[0].state, 'disabled');
        assert.equal(h.imports.length, 0);
        assert.equal((await h.store.get(preview.pkg.manifest.id)).enabled, false);
    } finally { await h.manager.close(); }
});

test('restore loads every enabled package before dependency-ordered activation and leaves disabled bytes unexecuted', async () => {
    const f = fixture();
    const providerFiles = f.files('provider');
    const provider = f.idOf(providerFiles);
    const consumerFiles = f.files('consumer', { dependencies: [provider] });
    const consumer = f.idOf(consumerFiles);
    const disabledFiles = f.files('disabled');
    const disabled = f.idOf(disabledFiles);
    const saved = [await savedRecord(consumerFiles), await savedRecord(disabledFiles, { enabled: false }), await savedRecord(providerFiles)];
    let rescans = 0;
    const h = harness({ saved, probe: f.probe, rescan: async () => {
        rescans++;
        assert.equal(core.getExtensionState(consumer).state, 'active');
        assert.equal(core.getExtensionState(provider).state, 'active');
    } });
    assert.equal(h.manager.restoring, true);
    await h.manager.ready;
    assert.equal(h.manager.restoring, false);
    assert.deepEqual(h.imports.map(call => call.options.manifest.id), [consumer, provider]);
    assert.ok(h.imports.every(call => call.options.activate === false));
    const firstActivation = f.probe.events.findIndex(event => event[0] === 'activate');
    assert.equal(f.probe.events.slice(0, firstActivation).filter(event => event[0] === 'loaded').length, 2);
    assert.deepEqual(f.probe.events.filter(event => event[0] === 'activate').map(event => event[1]), [provider, consumer]);
    assert.equal(core.getExtensionState(disabled), null);
    assert.equal(h.manager.list().find(record => record.id === disabled).state, 'disabled');
    assert.equal(rescans, 1);
    assert.equal(h.store.calls.filter(call => ['put', 'remove'].includes(call.kind)).length, 0);
});

test('a persisted missing dependency is reported without executing its hook and installing the provider recovers it', async () => {
    const f = fixture();
    const providerFiles = f.files('provider');
    const provider = f.idOf(providerFiles);
    const consumerFiles = f.files('consumer', { dependencies: [provider] });
    const consumer = f.idOf(consumerFiles);
    const h = harness({ saved: [await savedRecord(consumerFiles)], probe: f.probe });
    await h.manager.ready;
    assert.equal(core.getExtensionState(consumer).error.code, 'DEPENDENCY_MISSING');
    assert.ok(h.manager.list()[0].error);
    assert.equal(f.probe.events.some(event => event[0] === 'activate'), false);
    assert.equal(h.store.snapshot(consumer).enabled, true);
    await h.manager.install(await h.manager.preview(providerFiles));
    assert.equal(core.getExtensionState(consumer).state, 'active');
    assert.equal(h.manager.list().find(record => record.id === consumer).error, null);
    assert.deepEqual(f.probe.events.filter(event => event[0] === 'activate').map(event => event[1]), [provider, consumer]);
    await assertVersion(consumer, '1.0.0');
});

test('installing a consumer before its dependency keeps a recoverable package instead of rolling it back', async () => {
    const f = fixture();
    const providerFiles = f.files('provider');
    const provider = f.idOf(providerFiles);
    const consumerFiles = f.files('consumer', { dependencies: [provider] });
    const consumer = f.idOf(consumerFiles);
    const h = harness({ probe: f.probe });
    await h.manager.ready;
    assert.deepEqual(await h.manager.install(await h.manager.preview(consumerFiles)), { id: consumer, identical: false, enabled: true, pendingDependencies: true });
    assert.equal(h.store.snapshot(consumer).id, consumer);
    assert.equal(core.getExtensionState(consumer).error.code, 'DEPENDENCY_MISSING');
    await h.manager.install(await h.manager.preview(providerFiles));
    assert.equal(core.getExtensionState(consumer).state, 'active');
    assert.equal(h.manager.list().find(record => record.id === consumer).error, null);
});

test('preview copies raw bytes, computes a real SHA-256 and never allocates or executes modules', async () => {
    const f = fixture();
    const files = f.files('preview', { extra: [{ path: 'asset.bin', data: new Uint8Array([0, 255, 42]) }] });
    const h = harness({ probe: f.probe });
    await h.manager.ready;
    const preview = await h.manager.preview(files);
    assert.equal(preview.action, 'install');
    assert.equal(preview.previousVersion, null);
    assert.match(preview.contentHash, /^sha256:[0-9a-f]{64}$/);
    const hash = createHash('sha256');
    for (const file of [...preview.pkg.files].sort((a, b) => a.path.localeCompare(b.path))) {
        const path = Buffer.from(file.path);
        const header = Buffer.alloc(8);
        header.writeUInt32BE(path.length, 0); header.writeUInt32BE(file.data.length, 4);
        hash.update(header); hash.update(path); hash.update(file.data);
    }
    assert.equal(preview.contentHash, `sha256:${hash.digest('hex')}`);
    for (const original of files) {
        const copied = preview.pkg.files.find(file => file.path === original.path);
        assert.notEqual(copied.data, original.data);
        assert.deepEqual(copied.data, original.data);
    }
    files.find(file => file.path === 'index.js').data.fill(0);
    assert.notEqual(preview.pkg.files.find(file => file.path === 'index.js').data[0], 0);
    assert.deepEqual(f.probe.events, []);
    assert.deepEqual(h.imports, []);
    assert.deepEqual(h.runtimes, []);
    assert.deepEqual(h.store.snapshot(), []);
    await h.manager.install(preview);
    assert.equal(f.probe.events.filter(event => event[0] === 'evaluate').length, 1);
    const saved = h.store.snapshot(preview.pkg.manifest.id);
    preview.pkg.files[0].data.fill(0);
    assert.notDeepEqual(saved.files[0].data, preview.pkg.files[0].data);
    assert.deepEqual(h.store.snapshot(saved.id), saved);
});

test('identical content is a no-op while same-author different bytes are previewed and installed as an update', async () => {
    const h = await installed();
    seedBusiness(h.id);
    const oldClient = core.createCapabilityClient(h.id);
    const before = h.store.snapshot(h.id);
    const callCount = h.store.calls.length;
    const same = await h.manager.preview(h.files);
    assert.equal(same.action, 'identical');
    assert.equal(same.previousVersion, '1.0.0');
    assert.deepEqual(await h.manager.install(same), { id: h.id, identical: true });
    assert.equal(h.runtimes.length, 1);
    assert.equal(h.imports.length, 1);
    assert.equal(h.store.calls.slice(callCount).filter(call => ['put', 'remove'].includes(call.kind)).length, 0);
    assert.equal(oldClient.signal.aborted, false);
    const update = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0'));
    assert.equal(update.action, 'update');
    assert.equal(update.previousVersion, '1.0.0');
    await h.manager.install(update);
    assert.equal(h.runtimes[0].releaseCount, 1);
    assert.notEqual(h.runtimes[0].entry, h.runtimes[1].entry);
    assert.equal(oldClient.signal.aborted, true);
    assert.equal(h.store.snapshot(h.id).installedAt, before.installedAt);
    assert.equal(h.store.snapshot(h.id).manifest.version, '2.0.0');
    assertBusiness(h.id);
    await assertVersion(h.id, '2.0.0');
});

const gitSource = { repo: 'loom/example', sha: 'a'.repeat(40) };

test('tracking identical local bytes persists across restart without re-execution and rejects stale previews', async () => {
    const h = await installed();
    const track = await h.manager.preview(h.files, gitSource);
    const stale = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0'));
    assert.equal(track.action, 'track');
    assert.equal(h.manager.list()[0].github, null);
    assert.equal((await h.manager.install(track)).tracked, true);
    assert.equal(h.imports.length, 1);
    await assert.rejects(h.manager.install(stale), withCode('STALE_PREVIEW'));
    const saved = h.store.snapshot(h.id);
    await h.manager.close();
    const restored = harness({ saved: [saved], probe: h.probe });
    await restored.manager.ready;
    assert.deepEqual(restored.manager.list()[0].github, gitSource);
    assert.equal(restored.manager.list()[0].state, 'active');
});

test('GitHub updates check ID and repo, retain disabled state and detach on local replacement', async () => {
    const h = await installed();
    await h.manager.install(await h.manager.preview(h.files, gitSource));
    await h.manager.setEnabled(h.id, false);
    const next = { ...gitSource, sha: 'b'.repeat(40) };
    const files = fixtureFilesUpdate(h, '2.0.0');
    await assert.rejects(h.manager.preview(files, next, 'different'), withCode('SOURCE_MISMATCH'));
    await assert.rejects(h.manager.preview(files, { ...next, repo: 'other/example' }, h.id), withCode('SOURCE_MISMATCH'));
    await h.manager.install(await h.manager.preview(files, next, h.id));
    assert.deepEqual(h.store.snapshot(h.id).github, next);
    assert.equal(h.manager.list()[0].state, 'disabled');
    await h.manager.install(await h.manager.preview(h.files));
    assert.equal(h.manager.list()[0].github, null);
    assert.equal(h.imports.length, 1);
});

test('failed GitHub activation restores the previous commit and files', async () => {
    const h = await installed();
    await h.manager.install(await h.manager.preview(h.files, gitSource));
    const before = h.store.snapshot(h.id);
    const bad = fixtureFilesUpdate(h, '2.0.0', 'export default { activate() { throw new Error("failed update"); } };');
    const preview = await h.manager.preview(bad, { ...gitSource, sha: 'c'.repeat(40) }, h.id);
    await assert.rejects(h.manager.install(preview), /failed update/);
    assert.deepEqual(h.store.snapshot(h.id), before);
    assert.deepEqual(h.manager.list()[0].github, gitSource);
    assert.equal(h.manager.list()[0].state, 'active');
});

function fixtureFilesUpdate(h, version, source) {
    const manifest = JSON.parse(decoder.decode(h.files.find(file => file.path === 'manifest.json').data));
    manifest.version = version;
    const original = decoder.decode(h.files.find(file => file.path === 'index.js').data);
    return [
        { path: 'manifest.json', data: encoder.encode(JSON.stringify(manifest)) },
        { path: 'index.js', data: encoder.encode(source ?? original.replace('const version = "1.0.0"', `const version = ${JSON.stringify(version)}`)) },
    ];
}

test('mutating preview bytes is rejected at commit before the current package is unloaded', async () => {
    const h = await installed();
    const preview = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0'));
    const entry = preview.pkg.files.find(file => file.path === 'index.js').data;
    entry[entry.length - 1] ^= 1; // Valid JavaScript comment changes the fingerprint, not the parser result.
    const before = h.store.snapshot(h.id);
    await assert.rejects(h.manager.install(preview), withCode('CONTENT_CHANGED'));
    assert.deepEqual(h.store.snapshot(h.id), before);
    assert.equal(h.runtimes.length, 1);
    assert.equal(h.runtimes[0].releaseCount, 0);
    await assertVersion(h.id, '1.0.0');
});

test('author conflicts and reserved IDs are refused without allocating a candidate', async () => {
    const h = await installed();
    const conflict = fixtureFilesUpdate(h, '2.0.0');
    const manifestFile = conflict.find(file => file.path === 'manifest.json');
    const manifest = JSON.parse(decoder.decode(manifestFile.data));
    manifest.author = 'another-author'; manifestFile.data = encoder.encode(JSON.stringify(manifest));
    await assert.rejects(h.manager.preview(conflict), withCode('IDENTITY_CONFLICT'));
    for (const id of ['local-importer', 'loom-core', 'loom-ui', 'loom-host']) {
        const files = [{ path: 'manifest.json', data: encoder.encode(JSON.stringify({ id, name: id })) },
            { path: 'index.js', data: encoder.encode('export default {};') }];
        await assert.rejects(h.manager.preview(files), withCode('ID_CONFLICT'));
    }
    assert.equal(h.runtimes.length, 1);
    await assertVersion(h.id, '1.0.0');
});

test('a persisted record from another source reserves an ID even when its runtime is disabled', async () => {
    const f = fixture();
    const files = f.files('reserved-by-url');
    const id = f.idOf(files);
    const h = harness({ isIdReserved: candidate => candidate === id });
    await h.manager.ready;
    await assert.rejects(h.manager.preview(files), withCode('ID_CONFLICT'));
    assert.deepEqual(h.runtimes, []);
    assert.deepEqual(h.store.snapshot(), []);
    await h.manager.close();
});

test('a foreign registration blocks preview and a registration appearing after preview blocks commit', async () => {
    const f = fixture();
    const files = f.files('foreign');
    const id = f.idOf(files);
    const h = harness({ probe: f.probe });
    await h.manager.ready;
    const preview = await h.manager.preview(files);
    const foreignEntry = 'https://foreign.invalid/local-manager-test.js';
    core.loadExtension({ id, name: 'Foreign source', entry: foreignEntry });
    core.activateExtension(id);
    seedBusiness(id);
    await assert.rejects(h.manager.preview(files), withCode('ID_CONFLICT'));
    await assert.rejects(h.manager.install(preview), withCode('ID_CONFLICT'));
    assert.equal(core.getExtensionState(id).entry, foreignEntry);
    assertBusiness(id);
    assert.deepEqual(h.runtimes, []);
    assert.deepEqual(h.store.snapshot(), []);
});

for (const phase of ['materialize', 'import', 'factory', 'activation', 'storage']) {
    test(`failed update during ${phase} restores the old package, capability, state and grants`, async () => {
        const durable = attachBusinessStores();
        let failMaterialize = false;
        const h = await installed({ materializeError: pkg => failMaterialize && pkg.manifest.version === '2.0.0'
            ? failure('MATERIALIZE_FAILED', 'Candidate allocation failed') : null });
        seedBusiness(h.id);
        const old = h.store.snapshot(h.id);
        const stateBefore = structuredClone(durable.state.get(h.id));
        const grantsBefore = durable.grants;
        let source;
        let expected;
        if (phase === 'materialize') { failMaterialize = true; expected = 'MATERIALIZE_FAILED'; }
        if (phase === 'import') { source = 'throw new Error("Candidate module evaluation failed"); export default {};'; expected = 'IMPORT_FAILED'; }
        if (phase === 'factory') { source = 'export default function () { throw new Error("Candidate manifest factory failed"); }'; expected = 'MANIFEST_FAILED'; }
        if (phase === 'activation') {
            source = `export default { activate() {
                const core = globalThis.Loom;
                core.setState(${JSON.stringify(h.id)}, 'draft', { text: 'candidate draft' });
                core.setState(${JSON.stringify(h.id)}, 'candidate-only', true);
                core.revokePermission(${JSON.stringify(h.id)}, 'host.settings.write');
                core.grantPermission(${JSON.stringify(h.id)}, 'host.chat.write');
                core.registerCapability(${JSON.stringify(h.id)}, { id: 'candidate', name: 'Candidate', execute: () => null });
                throw new Error('Candidate activation failed');
            } };`;
            expected = 'ACTIVATION_FAILED';
        }
        const preview = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0', source));
        if (phase === 'storage') { h.store.failNext('put'); expected = 'STORAGE_TRANSACTION_FAILED'; }
        await assert.rejects(h.manager.install(preview), withCode(expected));
        assert.deepEqual(h.store.snapshot(h.id), old);
        assert.equal(core.getExtensionState(h.id).state, 'active');
        assert.equal(core.getExtensionState(h.id).version, '1.0.0');
        assertBusiness(h.id);
        assert.deepEqual(durable.state.get(h.id), stateBefore);
        assert.deepEqual(durable.grants, grantsBefore);
        assert.equal(core.listCapabilities(h.id).some(capability => capability.id === 'candidate'), false);
        assert.equal(h.manager.list().find(record => record.id === h.id).version, '1.0.0');
        assert.ok(h.runtimes.slice(0, -1).every(runtime => runtime.releaseCount === 1));
        assert.equal(h.runtimes.at(-1).releaseCount, 0);
        await assertVersion(h.id, '1.0.0');
    });
}

for (const phase of ['import', 'activation', 'storage']) {
    test(`failed first install during ${phase} leaves no saved package, runtime or permission request`, async () => {
        const f = fixture();
        const files = f.files('new-failure', { permissions: ['host.settings.write'], source: phase === 'import'
            ? 'throw new Error("First import failed"); export default {};'
            : phase === 'activation' ? 'export default { activate() { throw new Error("First activation failed"); } };' : undefined });
        const id = f.idOf(files);
        const h = harness({ probe: f.probe });
        await h.manager.ready;
        const preview = await h.manager.preview(files);
        if (phase === 'storage') h.store.failNext('put');
        await assert.rejects(h.manager.install(preview), withCode({ import: 'IMPORT_FAILED', activation: 'ACTIVATION_FAILED', storage: 'STORAGE_TRANSACTION_FAILED' }[phase]));
        assert.equal(h.store.snapshot(id), undefined);
        assert.equal(core.getExtensionState(id), null);
        assert.deepEqual(h.manager.list(), []);
        assert.equal(core.listPermissionRequests().some(request => request.extensionId === id), false);
        assert.ok(h.runtimes.every(runtime => runtime.releaseCount === 1));
    });
}

test('a provisional package put never activates or replaces durable bytes before commit and an abort restores the old runtime', async () => {
    const h = await installed();
    seedBusiness(h.id);
    const before = h.store.snapshot(h.id);
    const preview = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0'));
    const transactionReady = h.store.holdNext('put');
    const work = h.manager.install(preview);
    const outcome = work.then(value => ({ value }), error => ({ error }));
    const transaction = await transactionReady;
    assert.equal(core.getExtensionState(h.id).state, 'loaded');
    assert.equal(core.getExtensionState(h.id).version, '2.0.0');
    assert.deepEqual(h.store.snapshot(h.id), before);
    assert.equal(h.probe.events.some(event => event[0] === 'activate' && event[2] === '2.0.0'), false);
    transaction.abort();
    assert.equal((await outcome).error.code, 'STORAGE_TRANSACTION_FAILED');
    assert.deepEqual(h.store.snapshot(h.id), before);
    assertBusiness(h.id);
    await assertVersion(h.id, '1.0.0');
});

test('restore refuses changed persisted bytes without materializing them and still starts a healthy neighbour', async () => {
    const f = fixture();
    const corruptFiles = f.files('corrupt');
    const corrupt = await savedRecord(corruptFiles);
    const data = corrupt.files.find(file => file.path === 'index.js').data;
    data[data.length - 1] ^= 1;
    const healthyFiles = f.files('healthy');
    const healthy = f.idOf(healthyFiles);
    const h = harness({ saved: [corrupt, await savedRecord(healthyFiles)], probe: f.probe });
    await h.manager.ready;
    assert.equal(core.getExtensionState(corrupt.id), null);
    assert.match(h.manager.list().find(record => record.id === corrupt.id).error, /指纹/);
    assert.equal(h.runtimes.length, 1);
    assert.equal(h.runtimes[0].id, healthy);
    await assertVersion(healthy, '1.0.0');
});

test('disable, enable and reload allocate fresh generations while preserving user state and grants', async () => {
    const durable = attachBusinessStores();
    const h = await installed();
    seedBusiness(h.id);
    const before = h.store.snapshot(h.id);
    const firstClient = core.createCapabilityClient(h.id);
    await h.manager.setEnabled(h.id, false);
    assert.equal(core.getExtensionState(h.id), null);
    assert.equal(h.store.snapshot(h.id).enabled, false);
    assert.equal(h.manager.list()[0].state, 'disabled');
    assert.equal(firstClient.signal.aborted, true);
    assert.equal(h.runtimes[0].releaseCount, 1);
    assert.deepEqual(durable.state.get(h.id), { draft: { text: 'user-owned draft', nested: [1, 2] }, counter: 7 });
    assert.ok(durable.grants.some(row => row.extensionId === h.id && row.permissions.includes('host.settings.write')));
    await assert.rejects(h.manager.reload(h.id), withCode('PACKAGE_DISABLED'));
    await h.manager.setEnabled(h.id, true);
    assertBusiness(h.id);
    const secondClient = core.createCapabilityClient(h.id);
    await h.manager.reload(h.id);
    assert.equal(secondClient.signal.aborted, true);
    assert.equal(h.runtimes.length, 3);
    assert.equal(new Set(h.runtimes.map(runtime => runtime.entry)).size, 3);
    assert.equal(h.store.snapshot(h.id).contentHash, before.contentHash);
    assert.equal(h.store.snapshot(h.id).installedAt, before.installedAt);
    assertBusiness(h.id);
    await assertVersion(h.id, '1.0.0');
});

for (const disabled of [false, true]) {
    test(`remove deletes the package and all saved business state/grants for an ${disabled ? 'already disabled' : 'active'} package`, async () => {
        const durable = attachBusinessStores();
        const h = await installed();
        seedBusiness(h.id);
        if (disabled) await h.manager.setEnabled(h.id, false);
        await h.manager.remove(h.id);
        assert.deepEqual(h.manager.list(), []);
        assert.equal(h.store.snapshot(h.id), undefined);
        assert.equal(core.getExtensionState(h.id), null);
        assert.equal(durable.state.has(h.id), false);
        assert.equal(durable.grants.some(row => row.extensionId === h.id), false);
        assert.ok(h.runtimes.every(runtime => runtime.releaseCount === 1));
        core.loadExtension({ id: h.id, name: 'Probe retained data' });
        assert.deepEqual(core.listStateKeys(h.id), []);
        assert.deepEqual(core.listPermissions(h.id), []);
    });
}

test('a failed package delete leaves its original active generation and data intact', async () => {
    const h = await installed();
    seedBusiness(h.id);
    const before = h.store.snapshot(h.id);
    const entry = core.getExtensionState(h.id).entry;
    h.store.failNext('remove');
    await assert.rejects(h.manager.remove(h.id), withCode('STORAGE_TRANSACTION_FAILED'));
    assert.deepEqual(h.store.snapshot(h.id), before);
    assert.equal(core.getExtensionState(h.id).entry, entry);
    assert.equal(h.runtimes[0].releaseCount, 0);
    assertBusiness(h.id);
    await assertVersion(h.id, '1.0.0');
});

test('a failed enable-state commit leaves the old runtime and durable enabled value unchanged', async () => {
    const h = await installed();
    seedBusiness(h.id);
    const entry = core.getExtensionState(h.id).entry;
    h.store.failNext('put');
    await assert.rejects(h.manager.setEnabled(h.id, false), withCode('STORAGE_TRANSACTION_FAILED'));
    assert.equal(h.store.snapshot(h.id).enabled, true);
    assert.equal(core.getExtensionState(h.id).entry, entry);
    assertBusiness(h.id);
    await assertVersion(h.id, '1.0.0');
});

test('reload reports activation failures instead of resolving a failed runtime as success', async () => {
    const h = await installed();
    seedBusiness(h.id);
    // A runtime-only dependency is a normal example of a hook which can fail on a later reload.
    h.probe.rejectActivation = true;
    const managerFiles = fixtureFilesUpdate(h, '1.0.0', `
const probe = globalThis[${JSON.stringify(h.key)}];
export default { activate() { if (probe.rejectActivation) throw new Error('Reload hook failed'); } };
`);
    // Install the package while its environment is healthy, then let that environment change.
    h.probe.rejectActivation = false;
    await h.manager.install(await h.manager.preview(managerFiles));
    h.probe.rejectActivation = true;
    await assert.rejects(h.manager.reload(h.id), withCode('ACTIVATION_FAILED'));
    assert.equal(core.getExtensionState(h.id).state, 'failed');
    assertBusiness(h.id);
    assert.match(h.manager.list()[0].error, /Reload hook failed/);
});

test('enabling a package reports a failed hook while keeping a visible, retryable package record', async () => {
    const f = fixture();
    const files = f.files('enable-failure', { source: 'export default { activate() { throw new Error("Enable hook failed"); } };' });
    const id = f.idOf(files);
    const h = harness({ saved: [await savedRecord(files, { enabled: false })], probe: f.probe });
    await h.manager.ready;
    await assert.rejects(h.manager.setEnabled(id, true), withCode('ACTIVATION_FAILED'));
    assert.equal(h.store.snapshot(id).enabled, true);
    assert.equal(h.manager.list()[0].state, 'failed');
    assert.match(h.manager.list()[0].error, /Enable hook failed/);
});

test('closing is idempotent, unloads only owned runtimes, preserves data and can restore from saved bytes in a new session', async () => {
    const h = await installed();
    seedBusiness(h.id);
    const foreignId = `${h.id}-foreign`;
    ownerIds.add(foreignId);
    core.loadExtension({ id: foreignId, name: 'Unrelated package', entry: 'https://foreign.invalid/keep.js' });
    core.activateExtension(foreignId);
    const closing = h.manager.close();
    assert.equal(h.manager.close(), closing);
    await closing;
    assert.equal(h.store.closeCount, 1);
    assert.equal(core.getExtensionState(h.id), null);
    assert.equal(core.getExtensionState(foreignId).state, 'active');
    assert.equal(h.store.snapshot(h.id).enabled, true);
    assert.equal(h.runtimes[0].releaseCount, 1);
    const next = harness({ store: h.store.reopen(), probe: h.probe });
    await next.manager.ready;
    assertBusiness(h.id);
    await assertVersion(h.id, '1.0.0');
    await assert.rejects(h.manager.preview(h.files), withCode('SESSION_CLOSED'));
});

function asyncFactorySource(f) {
    return `const probe = globalThis[${JSON.stringify(f.key)}];
export default async function () {
    probe.entered.resolve();
    await probe.gate.promise;
    return { activate() { probe.events.push(['late-activate']); } };
}`;
}

test('close returns before an unfinished async factory, then cleans its late registration without activating it', { timeout: 2_000 }, async () => {
    const f = fixture();
    f.probe.entered = deferred(); f.probe.gate = deferred();
    const files = f.files('late-factory', { source: asyncFactorySource(f) });
    const id = f.idOf(files);
    const h = harness({ saved: [await savedRecord(files)], probe: f.probe });
    await f.probe.entered.promise;
    assert.equal(core.getExtensionState(id), null);
    let factoryFinished = false;
    const readyResult = h.manager.ready.then(() => { factoryFinished = true; return null; }, error => { factoryFinished = true; return error; });
    await h.manager.close();
    assert.equal(h.store.closed, true, 'an unbounded factory cannot retain the session storage lock');
    assert.equal(factoryFinished, false, 'close must resolve without releasing the factory gate');
    assert.equal(h.runtimes[0].releaseCount, 1);
    f.probe.gate.resolve();
    assert.equal((await readyResult).code, 'SESSION_CLOSED');
    assert.equal(core.getExtensionState(id), null);
    assert.equal(f.probe.events.some(event => event[0] === 'late-activate'), false);
    assert.equal(h.store.closeCount, 1);
    assert.equal(h.store.snapshot(id).enabled, true);
});

test('a late async factory cannot unload a same-ID registration belonging to a newer source', async () => {
    const f = fixture();
    f.probe.entered = deferred(); f.probe.gate = deferred();
    const files = f.files('replaced-factory', { source: asyncFactorySource(f) });
    const id = f.idOf(files);
    const h = harness({ saved: [await savedRecord(files)], probe: f.probe });
    await f.probe.entered.promise;
    const closing = h.manager.close();
    const newEntry = 'https://foreign.invalid/new-generation.js';
    core.loadExtension({ id, name: 'New generation', version: '9.0.0', entry: newEntry });
    core.activateExtension(id);
    seedBusiness(id);
    f.probe.gate.resolve();
    await closing;
    await assert.rejects(h.manager.ready, withCode('SESSION_CLOSED'));
    assert.equal(core.getExtensionState(id).entry, newEntry);
    assert.equal(core.getExtensionState(id).state, 'active');
    assertBusiness(id);
    assert.equal(h.runtimes[0].releaseCount, 1);
});

test('a new manager can restore the same ID before an old async factory settles and late cleanup keeps its new entry', { timeout: 2_000 }, async () => {
    const f = fixture();
    f.probe.entered = deferred();
    const oldFactory = f.probe.gate = deferred();
    const files = f.files('new-session', { source: asyncFactorySource(f) });
    const id = f.idOf(files);
    const old = harness({ saved: [await savedRecord(files)], probe: f.probe });
    await f.probe.entered.promise;
    const oldOutcome = old.manager.ready.then(() => null, error => error);
    await old.manager.close();
    // The external wait has cleared for a new factory; the first invocation still awaits its captured old gate.
    f.probe.gate = { promise: Promise.resolve() };
    const next = harness({ store: old.store.reopen(), probe: f.probe });
    await next.manager.ready;
    const newEntry = core.getExtensionState(id).entry;
    assert.notEqual(newEntry, old.runtimes[0].entry);
    seedBusiness(id);
    oldFactory.resolve();
    assert.equal((await oldOutcome).code, 'SESSION_CLOSED');
    assert.equal(core.getExtensionState(id).entry, newEntry);
    assert.equal(core.getExtensionState(id).state, 'active');
    assertBusiness(id);
    assert.equal(next.runtimes[0].releaseCount, 0);
    assert.equal(old.store.calls.filter(call => ['put', 'remove'].includes(call.kind)).length, 0);
});

for (const completion of ['commit', 'abort']) {
    test(`close drains a pending ${completion} before a new session and the old update cannot write across that boundary`, { timeout: 2_000 }, async () => {
        const h = await installed();
        seedBusiness(h.id);
        const candidate = await h.manager.preview(fixtureFilesUpdate(h, '2.0.0'));
        const transactionReady = h.store.holdNext('put');
        const work = h.manager.install(candidate);
        const outcome = work.then(value => ({ value }), error => ({ error }));
        const transaction = await transactionReady;
        let next = null;
        const reopened = h.manager.close().then(async () => {
            next = harness({ store: h.store.reopen(), probe: h.probe });
            await next.manager.ready;
        });
        await turn();
        assert.equal(next, null, 'the new session waits for the old in-flight write');
        assert.equal(h.store.closed, false);
        assert.equal(core.getExtensionState(h.id), null);
        assert.equal(h.store.snapshot(h.id).manifest.version, '1.0.0');
        if (completion === 'commit') transaction.commit();
        else transaction.abort();
        await reopened;
        const result = await outcome;
        assert.equal(result.error.code, completion === 'commit' ? 'SESSION_CLOSED' : 'STORAGE_TRANSACTION_FAILED');
        const expectedVersion = completion === 'commit' ? '2.0.0' : '1.0.0';
        assert.equal(h.store.snapshot(h.id).manifest.version, expectedVersion);
        assert.equal(core.getExtensionState(h.id).entry, next.runtimes[0].entry);
        assertBusiness(h.id);
        await assertVersion(h.id, expectedVersion);
        assert.equal(h.store.calls.filter(call => call.kind === 'put').length, 2, 'close never starts an old-package rollback after draining');
        assert.equal(h.store.calls.at(-1).kind, 'close');
        assert.ok(h.runtimes.every(runtime => runtime.releaseCount === 1));
        assert.equal(next.runtimes[0].releaseCount, 0);
    });
}

test('close rejects queued actions before they read, write or import another package', async () => {
    const f = fixture();
    f.probe.entered = deferred(); f.probe.gate = deferred();
    const files = f.files('queued-factory', { source: asyncFactorySource(f) });
    const id = f.idOf(files);
    const h = harness({ saved: [await savedRecord(files)], probe: f.probe });
    await f.probe.entered.promise;
    const pending = [h.manager.setEnabled(id, false), h.manager.reload(id), h.manager.remove(id)];
    const results = Promise.all(pending.map(work => work.then(() => null, error => error)));
    const closing = h.manager.close();
    f.probe.gate.resolve();
    await closing;
    assert.ok((await results).every(error => error?.code === 'SESSION_CLOSED'));
    assert.deepEqual(h.store.calls.map(call => call.kind), ['list', 'close']);
    assert.equal(h.imports.length, 1);
    assert.equal(h.store.snapshot(id).enabled, true);
    assert.equal(core.getExtensionState(id), null);
});

test('installer rescan failure is a visible warning after a successful local commit and can recover', async () => {
    const f = fixture();
    const files = f.files('rescan');
    const id = f.idOf(files);
    let rejectRescan = true;
    const h = harness({ probe: f.probe, rescan: async () => { if (rejectRescan) throw new Error('Installer unavailable'); } });
    await h.manager.ready;
    await h.manager.install(await h.manager.preview(files));
    assert.match(h.manager.warning, /Installer unavailable/);
    assert.equal(h.store.snapshot(id).id, id);
    await assertVersion(id, '1.0.0');
    rejectRescan = false;
    await h.manager.reload(id);
    assert.equal(h.manager.warning, null);
});

test('UI observer exceptions cannot interrupt restoration or a local install transaction', async () => {
    const f = fixture();
    const files = f.files('observer');
    const h = harness({ probe: f.probe, onChange() { throw new Error('Unmounted view'); } });
    await h.manager.ready;
    await h.manager.install(await h.manager.preview(files));
    await assertVersion(f.idOf(files), '1.0.0');
});
