import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import * as core from '../../Loom%20Core/index.js';
import { installDomFixture, createEvent } from '../../Loom UI/dom-fixture.js';
import { normalizePackage } from './archive.js';
import { fingerprintPackage } from './modules.js';
import importer from './index.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
let sequence = 0;

function packageFiles(version = '1.0.0') {
    return [
        new File([JSON.stringify({ id: 'session-picker-test', name: 'Session picker', version, entry: 'index.js' })], 'manifest.json'),
        new File(['globalThis.__localSessionExecuted = true; export default { activate() {} };'], 'index.js'),
    ];
}

function directoryFiles(files) {
    return files.map(file => {
        const selected = new File([file], file.name);
        Object.defineProperty(selected, 'webkitRelativePath', { value: 'wrapped/' + file.name });
        return selected;
    });
}

// A real stored ZIP exercises readZip through the production session, not a
// replacement preview method. Archive edge cases live in archive.test.js.
async function zipFile(files) {
    const local = [], central = [];
    let offset = 0;
    for (const file of files) {
        const data = Buffer.from(await file.arrayBuffer()), name = Buffer.from(file.name);
        const checksum = crc32(data), header = Buffer.alloc(30), record = Buffer.alloc(46);
        header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
        header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
        record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8);
        record.writeUInt32LE(checksum, 16); record.writeUInt32LE(data.length, 20); record.writeUInt32LE(data.length, 24); record.writeUInt16LE(name.length, 28); record.writeUInt32LE(offset, 42);
        local.push(header, name, data); central.push(record, name); offset += header.length + name.length + data.length;
    }
    const directory = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return new File([...local, directory, end], 'package.zip', { type: 'application/zip' });
}

/** Minimal IDB surface for session wiring and disabled updates. Transaction
 * failures have a separate suite; a preview here must never start a write. */
function previewDatabase(initial) {
    const calls = [], records = new Map(initial.map(record => [record.id, structuredClone(record)]));
    const connections = [];
    return {
        calls, records, get closed() { return connections.every(database => database.closed); },
        open(name, version) {
            calls.push({ kind: 'open', name, version });
            const request = {};
            const database = {
                closed: false,
                objectStoreNames: { contains: name => name === 'packages' },
                close() { database.closed = true; },
                transaction(name, mode) {
                    assert.equal(name, 'packages'); assert.ok(['readonly', 'readwrite'].includes(mode)); assert.equal(database.closed, false);
                    const transaction = {};
                    function operation(kind, value) {
                        const candidate = structuredClone(value);
                        calls.push({ kind, id: kind === 'put' ? candidate.id : value });
                        if (kind === 'put') assert.equal(mode, 'readwrite');
                        const result = {};
                        queueMicrotask(() => {
                            result.result = structuredClone(kind === 'getAll' ? [...records.values()] : kind === 'get' ? records.get(value) : candidate.id);
                            result.onsuccess?.();
                            queueMicrotask(() => {
                                if (kind === 'put') records.set(candidate.id, candidate);
                                transaction.oncomplete?.();
                            });
                        });
                        return result;
                    }
                    transaction.objectStore = () => ({ getAll: () => operation('getAll'), get: id => operation('get', id), put: value => operation('put', value) });
                    return transaction;
                },
            };
            connections.push(database);
            queueMicrotask(() => { request.result = database; request.onsuccess?.(); });
            return request;
        },
    };
}

async function setup(t, { records = [] } = {}) {
    const dom = installDomFixture(), globals = new Map(), lockJobs = [], scopes = [];
    const database = previewDatabase(records), components = new Map(), requests = [];
    let root;
    const id = 'session-importer-test-' + ++sequence;
    const create = document.createElement.bind(document);
    document.createElement = name => {
        const element = create(name);
        if (name === 'input') { element.multiple = false; element.webkitdirectory = false; }
        return element;
    };
    dom.fixture.Element.prototype.click = function () { if (!this.disabled) this.dispatchEvent(createEvent('click')); };
    function global(name, value) {
        globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    }
    global('fetch', async (url, options) => {
        requests.push({ url, options });
        return { ok: true, json: async () => ({ handle: 'test-account', created: 123 }) };
    });
    global('navigator', { locks: { request(name, options, callback) {
        scopes.push({ name, options });
        const work = Promise.resolve().then(() => callback({})); lockJobs.push(work); return work;
    } } });
    global('indexedDB', database);
    global('__localSessionExecuted', false);
    global('LoomUI', {
        isReady: () => true,
        listComponents: () => [...components.values()],
        registerComponent: (owner, component) => { assert.equal(owner, id); components.set(component.id, component); },
        mountToSlot(owner, slot, options) {
            assert.equal(owner, id); assert.equal(slot, 'panel');
            root = components.get(options.root.component).mount(); document.body.append(root); return { element: root };
        },
        unmountFromSlot() { components.get('local-importer-panel')?.unmount(); root?.remove(); },
        rescanExtensions: async () => {},
    });
    t.after(async () => {
        importer.deactivate(); core.unregisterExtension(id); await Promise.allSettled(lockJobs);
        for (const [name, descriptor] of globals) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
        dom.uninstall();
    });
    core.registerExtension({ id, name: 'Session importer test' }); importer.activate({ id });
    const action = name => root.querySelector('[data-action="' + name + '"]');
    const input = name => root.querySelector('[data-local-import="' + name + '"]');
    async function idle() {
        for (let attempt = 0; attempt < 200; attempt++) {
            if (root.getAttribute('aria-busy') === 'false') return;
            await turn();
        }
        assert.fail('session did not become idle: ' + input('status').textContent);
    }
    await idle();
    const change = (kind, files) => { input(kind).files = files; input(kind).dispatchEvent(createEvent('change')); };
    return { database, scopes, requests, action, input, change, idle, get root() { return root; }, restart() { importer.deactivate(); importer.activate({ id }); } };
}

for (const kind of ['files', 'folder', 'zip']) {
    test('production ' + kind + ' session previews a complete package without saving or executing it', async t => {
        const h = await setup(t), files = packageFiles();
        h.change(kind, kind === 'zip' ? [await zipFile(files)] : kind === 'folder' ? directoryFiles(files) : files);
        await h.idle();
        assert.match(h.input('preview').textContent, /Session picker · 1.0.0/);
        assert.match(h.input('preview').textContent, /sha256:/);
        assert.equal(h.action('install').disabled, false);
        assert.equal(h.input('status').classList.contains('li-error'), false);
        assert.equal(globalThis.__localSessionExecuted, false);
        assert.equal(core.getExtensionState('session-picker-test'), null);
        assert.equal(h.database.records.size, 0);
        assert.equal(h.database.calls.filter(call => call.kind === 'get').length, 1);
        assert.deepEqual(h.scopes, [{ name: 'loom-local-importer:["test-account","123"]', options: { mode: 'exclusive', ifAvailable: true } }]);
        assert.equal(h.requests[0].url, '/api/users/me');
        h.action('cancel-preview').click();
        assert.equal(h.action('install'), null);
        assert.equal(globalThis.__localSessionExecuted, false);
    });
}

test('production session keeps directory validation strict and explicit root files usable', async t => {
    const h = await setup(t), files = packageFiles();
    h.change('folder', files); await h.idle();
    assert.match(h.input('status').textContent, /相对路径/);
    assert.match(h.input('status').textContent, /完整 ZIP/);
    assert.equal(h.action('install'), null);
    h.change('files', [files[1]]); await h.idle();
    assert.match(h.input('status').textContent, /缺少 manifest.json/);
    assert.match(h.input('status').textContent, /不会自动读取/);
    h.change('files', files); await h.idle();
    assert.equal(h.action('install').disabled, false);
    assert.equal(globalThis.__localSessionExecuted, false);
});

test('production disabled update requires confirmation and preserves disabled bytes until then', async t => {
    const original = packageFiles('0.9.0');
    const pkg = normalizePackage(await Promise.all(original.map(async file => ({ path: file.name, data: new Uint8Array(await file.arrayBuffer()) }))));
    const record = { schemaVersion: 1, id: pkg.manifest.id, manifest: pkg.manifest, files: pkg.files, byteLength: pkg.byteLength,
        contentHash: await fingerprintPackage(pkg), enabled: false, installedAt: 100, updatedAt: 100 };
    const h = await setup(t, { records: [record] });
    h.change('files', packageFiles()); await h.idle();
    assert.match(h.action('install').textContent, /更新 0.9.0 → 1.0.0（保留数据）/);
    h.action('cancel-preview').click();
    assert.deepEqual(h.database.records.get(record.id), record);
    assert.equal(h.database.calls.some(call => call.kind === 'put'), false);
    assert.equal(globalThis.__localSessionExecuted, false);
    h.change('files', packageFiles()); await h.idle();
    h.action('install').click(); await h.idle();
    const updated = h.database.records.get(record.id);
    assert.equal(updated.enabled, false);
    assert.equal(updated.manifest.version, '1.0.0');
    assert.equal(updated.installedAt, record.installedAt);
    assert.notEqual(updated.contentHash, record.contentHash);
    assert.equal(h.database.calls.filter(call => call.kind === 'put').length, 1);
    assert.match(h.input('status').textContent, /已更新到本机 Loom，扩展保持停用/);
    assert.doesNotMatch(h.input('status').textContent, /并运行/);
    assert.equal(core.getExtensionState(record.id), null);
    assert.equal(globalThis.__localSessionExecuted, false);
});

test('stopping a production session during file reading prevents late preview and allows a fresh session', async t => {
    const h = await setup(t), files = packageFiles();
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const held = { name: files[0].name, size: files[0].size, arrayBuffer: () => gate };
    h.change('files', [held, files[1]]);
    const oldRoot = h.root, oldInput = h.input('files'), oldStatus = h.input('status').textContent;
    importer.deactivate();
    assert.equal(h.requests[0].options.signal.aborted, true);
    resume(await files[0].arrayBuffer()); await turn();
    assert.equal(oldRoot.querySelector('[data-action="install"]'), null);
    assert.equal(oldRoot.querySelector('[data-local-import="status"]').textContent, oldStatus);
    const reads = h.database.calls.filter(call => call.kind === 'get').length;
    oldInput.files = files; oldInput.dispatchEvent(createEvent('change')); await turn();
    assert.equal(h.database.calls.filter(call => call.kind === 'get').length, reads);
    assert.equal(h.database.closed, true);
    assert.equal(globalThis.__localSessionExecuted, false);
    h.restart(); await h.idle();
    assert.notEqual(h.root, oldRoot);
    assert.equal(h.requests[1].options.signal.aborted, false);
    h.change('files', files); await h.idle();
    assert.match(h.input('preview').textContent, /Session picker/);
    assert.equal(h.action('install').disabled, false);
    assert.equal(oldRoot.querySelector('[data-action="choose-files"]').disabled, true);
    assert.equal(h.database.records.size, 0);
    assert.equal(globalThis.__localSessionExecuted, false);
});
