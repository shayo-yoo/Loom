import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, crc32 } from 'node:zlib';
import { readZip, readDirectory, normalizePackage, PACKAGE_LIMITS } from './archive.js';

const encoder = new TextEncoder();
const bytes = value => typeof value === 'string' ? encoder.encode(value) : value;
const manifest = overrides => JSON.stringify({ id: 'local-test', name: 'Local test', version: '1.0.0', entry: 'index.js', ...overrides });
const packageFiles = (overrides = {}, prefix = '') => [
    { path: prefix + 'manifest.json', data: bytes(manifest(overrides)) },
    { path: prefix + 'index.js', data: bytes('export default { activate() {} };') },
    { path: prefix + 'utils/math.js', data: bytes('export const double = value => value * 2;') },
];

/** Construct a real ZIP without invoking any filesystem or host endpoint. */
function makeZip(entries, options = {}) {
    const local = [];
    const central = [];
    let position = 0;
    for (const entry of entries) {
        const data = Buffer.from(bytes(entry.data ?? ''));
        const name = Buffer.from(entry.path);
        const localName = Buffer.from(entry.localName ?? entry.path);
        const method = entry.method ?? 0;
        const compressed = Buffer.from(entry.compressed ?? (method === 8 ? deflateRawSync(data) : data));
        const flags = entry.flags ?? 0x800;
        const checksum = entry.crc ?? crc32(data);
        const size = entry.size ?? data.length;
        const extra = Buffer.from(entry.extra ?? []);
        const localExtra = Buffer.from(entry.localExtra ?? []);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(entry.localFlags ?? flags, 6);
        header.writeUInt16LE(entry.localMethod ?? method, 8);
        header.writeUInt32LE(flags & 8 ? 0 : (entry.localCrc ?? checksum), 14);
        header.writeUInt32LE(flags & 8 ? 0 : compressed.length, 18);
        header.writeUInt32LE(flags & 8 ? 0 : size, 22);
        header.writeUInt16LE(localName.length, 26);
        header.writeUInt16LE(localExtra.length, 28);
        const descriptor = flags & 8 ? Buffer.alloc(entry.signedDescriptor === false ? 12 : 16) : Buffer.alloc(0);
        if (descriptor.length) {
            const offset = descriptor.length === 16 ? 4 : 0;
            if (offset) descriptor.writeUInt32LE(0x08074b50);
            descriptor.writeUInt32LE(entry.descriptorCrc ?? checksum, offset);
            descriptor.writeUInt32LE(compressed.length, offset + 4);
            descriptor.writeUInt32LE(size, offset + 8);
        }
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50);
        record.writeUInt16LE(0x0314, 4);
        record.writeUInt16LE(20, 6);
        record.writeUInt16LE(flags, 8);
        record.writeUInt16LE(method, 10);
        record.writeUInt32LE(checksum, 16);
        record.writeUInt32LE(compressed.length, 20);
        record.writeUInt32LE(size, 24);
        record.writeUInt16LE(name.length, 28);
        record.writeUInt16LE(extra.length, 30);
        record.writeUInt16LE(entry.disk ?? 0, 34);
        record.writeUInt32LE(entry.attributes ?? 0, 38);
        record.writeUInt32LE(entry.localOffset ?? position, 42);
        central.push(record, name, extra);
        local.push(header, localName, localExtra, compressed, descriptor);
        position += header.length + localName.length + localExtra.length + compressed.length + descriptor.length;
    }
    const directory = Buffer.concat(central);
    const comment = Buffer.from(options.comment ?? '');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(options.disk ?? 0, 4);
    end.writeUInt16LE(options.directoryDisk ?? 0, 6);
    end.writeUInt16LE(options.diskEntries ?? entries.length, 8);
    end.writeUInt16LE(options.entries ?? entries.length, 10);
    end.writeUInt32LE(options.directorySize ?? directory.length, 12);
    end.writeUInt32LE(options.directoryOffset ?? position, 16);
    end.writeUInt16LE(comment.length, 20);
    return Buffer.concat([...local, directory, end, comment]);
}

function file(path, data) {
    const result = new File([bytes(data)], path.split('/').at(-1));
    Object.defineProperty(result, 'webkitRelativePath', { value: path });
    return result;
}

const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);
const throws = (fn, code) => assert.throws(fn, error => error.code === code);

test('stored ZIP and Blob import preserve nested bytes and normalize root metadata', async () => {
    const source = packageFiles({ author: 'Author', permissions: ['host.chat.read', 'host.chat.read'], dependencies: ['provider'] });
    const files = await readZip(new Blob([makeZip(source)], { type: 'application/zip' }));
    const result = normalizePackage(files);
    assert.equal(result.manifest.id, 'local-test');
    assert.deepEqual(result.manifest.permissions, ['host.chat.read']);
    assert.deepEqual(result.manifest.dependencies, ['provider']);
    assert.equal(result.manifest.author, 'Author');
    assert.equal(result.byteLength, source.reduce((sum, file) => sum + file.data.length, 0));
    assert.deepEqual(result.files.map(file => file.path), ['index.js', 'manifest.json', 'utils/math.js']);
    assert.deepEqual(result.files.find(file => file.path === 'utils/math.js').data, source[2].data);
    result.files[0].data[0] = 0;
    assert.notEqual(files.find(file => file.path === 'index.js').data[0], 0);
});

test('real deflate with signed and unsigned data descriptors is supported', async () => {
    for (const signedDescriptor of [true, false]) {
        const zip = makeZip(packageFiles({}, 'wrapped/').map(entry => ({ ...entry, method: 8, flags: 0x808, signedDescriptor })), { comment: 'archive comment' });
        assert.equal(normalizePackage(await readZip(zip)).manifest.entry, 'index.js');
    }
});

test('directory FileList reader and ZIP normalize the same enclosing package', async () => {
    const source = packageFiles({}, 'wrapped/');
    const fromDirectory = normalizePackage(await readDirectory(source.map(entry => file(entry.path, entry.data))));
    const fromZip = normalizePackage(await readZip(makeZip(source)));
    assert.deepEqual(fromDirectory, fromZip);
    assert.equal(fromDirectory.files[0].path, 'index.js');
});

test('UTF-8 package names and NFC paths are preserved', async () => {
    const source = [...packageFiles(), { path: '内容/é.txt', data: bytes('素材') }];
    const result = normalizePackage(await readZip(makeZip(source)));
    assert.equal(new TextDecoder().decode(result.files.find(file => file.path === '内容/é.txt').data), '素材');
    throws(() => normalizePackage([...source, { path: '内容/e\u0301.txt', data: bytes('duplicate') }]), 'DUPLICATE_PATH');
});

test('Finder and git metadata are ignored but node_modules is rejected', async () => {
    const metadata = ['__MACOSX/._index.js', '.DS_Store', '.git/config'];
    const source = [...packageFiles(), ...metadata.map(path => ({ path, data: bytes('metadata') }))];
    assert.equal(normalizePackage(source).files.length, 3);
    assert.equal((await readZip(makeZip(source))).length, 3);
    assert.equal((await readDirectory(source.map(entry => file(entry.path, entry.data)))).length, 3);
    await rejects(readZip(makeZip([...packageFiles(), { path: 'node_modules/pkg/index.js', data: 'code' }])), 'UNBUNDLED_DEPENDENCY');
    throws(() => normalizePackage([...packageFiles(), { path: 'a/node_modules/pkg/index.js', data: bytes('code') }]), 'UNBUNDLED_DEPENDENCY');
});

test('empty directory entries are accepted without exposing phantom files', async () => {
    const result = await readZip(makeZip([{ path: 'assets/' }, ...packageFiles()]));
    assert.equal(result.length, 3);
});

for (const path of ['../evil.js', 'a/../evil.js', '/evil.js', 'C:/evil.js', 'a\\evil.js', '//share/evil.js', 'a//b.js', 'a\u0000.js', 'a%2fb.js', 'a?b.js', 'a#b.js']) {
    test(`unsafe path is rejected before accepting bytes: ${JSON.stringify(path)}`, async () => {
        await rejects(readZip(makeZip([{ path, data: 'code' }])), 'INVALID_PATH');
        await rejects(readDirectory([file(path, 'code')]), 'INVALID_PATH');
        throws(() => normalizePackage([{ path, data: bytes('code') }]), 'INVALID_PATH');
    });
}

test('duplicate canonical paths and file/directory collisions are refused', async () => {
    for (const entries of [
        [{ path: 'a.js' }, { path: './a.js' }],
        [{ path: 'x/' }, { path: 'x' }],
    ]) await rejects(readZip(makeZip(entries)), 'DUPLICATE_PATH');
    await rejects(readDirectory([file('a.js', ''), file('./a.js', '')]), 'DUPLICATE_PATH');
});

test('ZIP metadata rejects encryption, symlinks, special files and unsupported compression', async () => {
    for (const entry of [
        { path: 'x', flags: 0x801 },
        { path: 'x', flags: 0x840 },
        { path: 'x', attributes: 0xa1ff0000 },
        { path: 'x', attributes: 0x21ff0000 },
        { path: 'x', method: 12 },
        { path: 'x', flags: 0x810 },
    ]) await rejects(readZip(makeZip([entry])), 'UNSUPPORTED_ZIP');
});

test('ZIP64 and multidisk metadata are refused', async () => {
    for (const options of [{ entries: 0xffff }, { directoryOffset: 0xffffffff }, { directorySize: 0xffffffff }, { disk: 1 }, { directoryDisk: 1 }, { diskEntries: 2 }]) {
        await rejects(readZip(makeZip([{ path: 'x' }], options)), 'UNSUPPORTED_ZIP');
    }
    await rejects(readZip(makeZip([{ path: 'x', disk: 1 }])), 'UNSUPPORTED_ZIP');
    await rejects(readZip(makeZip([{ path: 'x', localOffset: 0xffffffff }])), 'UNSUPPORTED_ZIP');
    await rejects(readZip(makeZip([{ path: 'x', extra: [1, 0, 0, 0] }])), 'UNSUPPORTED_ZIP');
    await rejects(readZip(makeZip([{ path: 'x', localExtra: [1, 0, 0, 0] }])), 'UNSUPPORTED_ZIP');
});

test('ZIP headers, central bounds, data descriptors, CRC and truncation are checked', async () => {
    for (const entry of [
        { path: 'x', localName: 'y' },
        { path: 'x', localFlags: 0 },
        { path: 'x', localMethod: 8 },
        { path: 'x', localCrc: 42 },
        { path: 'x', data: 'data', crc: 42 },
        { path: 'x', flags: 0x808, descriptorCrc: 42 },
        { path: 'x', extra: [0, 0, 5, 0] },
        { path: 'x', extra: [0] },
        { path: 'x', localOffset: 999999 },
        { path: 'x', method: 8, compressed: [255] },
    ]) await rejects(readZip(makeZip([entry])), 'INVALID_ZIP');
    const zip = makeZip([{ path: 'x', data: 'data' }]);
    await rejects(readZip(zip.subarray(0, zip.length - 1)), 'INVALID_ZIP');
    await rejects(readZip(new Uint8Array()), 'INVALID_ZIP');
    await rejects(readZip(makeZip([{ path: 'x' }], { directoryOffset: 1 })), 'INVALID_ZIP');
});

test('ZIP entry count and declared expansion are limited before decompression', async () => {
    await rejects(readZip(makeZip([{ path: 'x' }], { entries: 513, diskEntries: 513 })), 'PACKAGE_LIMIT');
    await rejects(readZip(makeZip([{ path: 'x', size: PACKAGE_LIMITS.fileBytes + 1, method: 8 }])), 'PACKAGE_LIMIT');
    await rejects(readZip(makeZip(Array.from({ length: 5 }, (_, index) => ({ path: `${index}`, size: PACKAGE_LIMITS.fileBytes, method: 8 })))), 'PACKAGE_LIMIT');
    await rejects(readZip(new Uint8Array(PACKAGE_LIMITS.archiveBytes + 1)), 'PACKAGE_LIMIT');
    let read = false;
    const blob = new Blob([new Uint8Array(PACKAGE_LIMITS.archiveBytes + 1)]);
    blob.arrayBuffer = () => { read = true; throw new Error('must not read'); };
    await rejects(readZip(blob), 'PACKAGE_LIMIT');
    assert.equal(read, false);
});

test('actual deflate expansion cannot exceed a dishonest declared size', async () => {
    const zip = makeZip([{ path: 'bomb.txt', data: 'x'.repeat(1024 * 1024), method: 8, size: 8 }]);
    await rejects(readZip(zip), 'PACKAGE_LIMIT');
    await rejects(readZip(makeZip([{ path: 'short.txt', data: 'x', method: 8, size: 8 }])), 'INVALID_ZIP');
});

test('native deflate support has an explicit fallback error and stored ZIP stays usable', async t => {
    const original = globalThis.DecompressionStream;
    t.after(() => { globalThis.DecompressionStream = original; });
    globalThis.DecompressionStream = undefined;
    await rejects(readZip(makeZip([{ path: 'x', data: 'x', method: 8 }])), 'DECOMPRESSION_UNAVAILABLE');
    assert.equal((await readZip(makeZip([{ path: 'x', data: 'x' }])))[0].data[0], 120);
});

test('directory limits are preflighted before any file read', async () => {
    let reads = 0;
    const fake = (path, size) => ({ name: path, webkitRelativePath: `root/${path}`, size, arrayBuffer: () => { reads++; return Promise.resolve(new ArrayBuffer(0)); } });
    await rejects(readDirectory([fake('a', 1), fake('large', PACKAGE_LIMITS.fileBytes + 1)]), 'PACKAGE_LIMIT');
    await rejects(readDirectory(Array.from({ length: 513 }, (_, index) => fake(String(index), 0))), 'PACKAGE_LIMIT');
    await rejects(readDirectory(Array.from({ length: 5 }, (_, index) => fake(String(index), PACKAGE_LIMITS.fileBytes))), 'PACKAGE_LIMIT');
    assert.equal(reads, 0);
    await rejects(readDirectory([fake('x', 1)]), 'INVALID_PACKAGE');
    await rejects(readDirectory([{}]), 'INVALID_PACKAGE');
});

test('normalization rejects missing/ambiguous manifests and outside sibling packages', () => {
    throws(() => normalizePackage([{ path: 'x.js', data: bytes('code') }]), 'INVALID_PACKAGE');
    throws(() => normalizePackage([...packageFiles({}, 'one/'), ...packageFiles({}, 'two/')]), 'INVALID_PACKAGE');
    throws(() => normalizePackage([...packageFiles({}, 'one/'), { path: 'outside.txt', data: bytes('outside') }]), 'INVALID_PACKAGE');
    throws(() => normalizePackage([{ path: 'manifest.json', data: bytes('{') }, { path: 'index.js', data: bytes('code') }]), 'INVALID_MANIFEST');
    throws(() => normalizePackage([{ path: 'manifest.json', data: new Uint8Array([255]) }]), 'INVALID_ENCODING');
});

test('normalization copies Node Buffer bytes and root manifest wins over nested resource manifests', async () => {
    const source = packageFiles();
    source[1].data = Buffer.from(source[1].data);
    source.push({ path: 'resources/sample/manifest.json', data: bytes('{"example":true}') });
    const result = normalizePackage(source);
    const entry = result.files.find(file => file.path === 'index.js');
    assert.equal(entry.data.constructor, Uint8Array);
    entry.data[0] = 0;
    assert.notEqual(source[1].data[0], 0);
    assert.equal(result.manifest.id, 'local-test');
    const parsed = await readZip(makeZip([{ path: 'x', data: 'unchanged' }]));
    assert.equal(parsed[0].data.constructor, Uint8Array);
});

test('overlapping local-file ranges and dishonest stored sizes are refused before copying', async () => {
    const inner = makeZip([{ path: 'inner', data: 'x' }]);
    // Keep just the inner local header + bytes; it sits inside the outer data range.
    const innerLocal = inner.subarray(0, 30 + Buffer.byteLength('inner') + 1);
    const zip = makeZip([
        { path: 'outer', data: innerLocal },
        { path: 'inner', data: 'x', localOffset: 30 + Buffer.byteLength('outer') },
    ]);
    await rejects(readZip(zip), 'INVALID_ZIP');
    await rejects(readZip(makeZip([{ path: 'x', data: 'many bytes', size: 1 }])), 'INVALID_ZIP');
});

test('directory selection rejects absent or mixed relative paths before reading files', async () => {
    let reads = 0;
    const tracked = (name, relativePath) => ({ name, size: 1, webkitRelativePath: relativePath, arrayBuffer: async () => { reads++; return new ArrayBuffer(1); } });
    for (const selection of [
        [tracked('index.js', undefined)],
        [tracked('index.js', '')],
        [tracked('manifest.json', 'root/manifest.json'), tracked('index.js', '')],
        [tracked('manifest.json', 'root/manifest.json'), tracked('index.js', undefined)],
    ]) await assert.rejects(readDirectory(selection), error => error.code === 'DIRECTORY_PATH_UNAVAILABLE'
        && error.message.includes('相对路径') && error.message.includes('ZIP') && error.message.includes('多选根目录文件'));
    assert.equal(reads, 0, 'missing relative paths never fall back to names or read preceding files');
});

test('explicit files mode imports a complete root-only package without invented directories', async () => {
    const source = packageFiles().slice(0, 2);
    const selected = source.map(entry => new File([entry.data], entry.path));
    const result = normalizePackage(await readDirectory(selected, { mode: 'files' }));
    assert.equal(result.manifest.id, 'local-test');
    assert.deepEqual(result.files.map(file => file.path), ['index.js', 'manifest.json']);
    assert.deepEqual(result.files.find(file => file.path === 'index.js').data, source[1].data);
    await rejects(readDirectory(selected), 'DIRECTORY_PATH_UNAVAILABLE');
});

test('files mode rejects all relative-path selections and mixed directory/file inputs', async () => {
    let reads = 0;
    const plain = { name: 'manifest.json', size: 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(1); } };
    const relative = { name: 'index.js', webkitRelativePath: 'root/index.js', size: 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(1); } };
    for (const selection of [[relative], [plain, relative], [relative, plain]]) {
        await assert.rejects(readDirectory(selection, { mode: 'files' }), error => error.code === 'INVALID_SELECTION'
            && error.message.includes('文件夹路径') && error.message.includes('ZIP'));
    }
    assert.equal(reads, 0);
});

test('files mode retains filename safety, duplicate NFC detection and all preflight budgets', async () => {
    let reads = 0;
    const fake = (name, size = 0) => ({ name, size, arrayBuffer: async () => { reads++; return new ArrayBuffer(size); } });
    for (const name of ['../index.js', 'nested/index.js', './index.js', 'a\\b.js', '/index.js', 'a%2fb.js']) {
        await rejects(readDirectory([fake(name)], { mode: 'files' }), 'INVALID_PATH');
    }
    await rejects(readDirectory([fake('é.js'), fake('e\u0301.js')], { mode: 'files' }), 'DUPLICATE_PATH');
    await rejects(readDirectory([fake('x'), fake('x')], { mode: 'files' }), 'DUPLICATE_PATH');
    await rejects(readDirectory([fake('x', PACKAGE_LIMITS.fileBytes + 1)], { mode: 'files' }), 'PACKAGE_LIMIT');
    await rejects(readDirectory(Array.from({ length: 513 }, (_, index) => fake(String(index))), { mode: 'files' }), 'PACKAGE_LIMIT');
    await rejects(readDirectory(Array.from({ length: 5 }, (_, index) => fake(String(index), PACKAGE_LIMITS.fileBytes)), { mode: 'files' }), 'PACKAGE_LIMIT');
    assert.equal(reads, 0);
});

test('root-file selection reports missing manifest or entry as a package problem', async () => {
    const index = new File(['export default {};'], 'index.js');
    const meta = new File([manifest()], 'manifest.json');
    const filesOnly = await readDirectory([index], { mode: 'files' });
    assert.throws(() => normalizePackage(filesOnly), error => error.code === 'INVALID_PACKAGE'
        && error.message.startsWith('所选扩展包') && error.message.includes('manifest.json')
        && error.message.includes('不会自动读取') && !error.message.startsWith('ZIP'));
    const manifestOnly = await readDirectory([meta], { mode: 'files' });
    assert.throws(() => normalizePackage(manifestOnly), error => error.code === 'INVALID_MANIFEST'
        && error.message.startsWith('所选扩展包') && error.message.includes('index.js')
        && error.message.includes('补选') && !error.message.startsWith('ZIP'));
});

test('invalid modes and empty selections are explicit errors without reading files', async () => {
    await rejects(readDirectory([], { mode: 'flatten' }), 'INVALID_SELECTION');
    await rejects(readDirectory([]), 'INVALID_PACKAGE');
    await rejects(readDirectory([], { mode: 'files' }), 'INVALID_PACKAGE');
});

test('manifest requires Core-compatible identity, dependency, permission and existing module entry', () => {
    for (const overrides of [
        { id: 'invalid id' }, { name: ' ' }, { version: '' }, { entry: 'missing.js' },
        { entry: '../index.js' }, { entry: 'https://x/a.js' }, { entry: 'manifest.json' },
        { dependencies: ['local-test'] }, { dependencies: ['invalid id'] }, { dependencies: 'x' },
        { permissions: ['invalid permission'] }, { permissions: 'x' }, { author: 42 }, { author: 'invalid author' }, { declaredId: 'invalid/id' },
        { activate: 'x' }, { deactivate: null }, { hooks: {} },
    ]) assert.throws(() => normalizePackage(packageFiles(overrides)), error => ['INVALID_MANIFEST', 'INVALID_PATH'].includes(error.code));
    const result = normalizePackage(packageFiles({ version: undefined, entry: undefined, contentHash: 'forged', content: { forged: true }, unknown: 1 }));
    assert.equal(result.manifest.version, '0.1.0');
    assert.equal(result.manifest.entry, 'index.js');
    for (const key of ['contentHash', 'content', 'unknown', 'activate', 'deactivate', 'hooks']) assert.equal(Object.hasOwn(result.manifest, key), false);
});
