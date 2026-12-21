/**
 * Local package bytes only: no execution, network requests or host writes.
 * ZIP support deliberately covers single-disk, non-encrypted store/deflate ZIPs.
 * Paths are NFC-normalized; dot segments are removed, traversal is rejected.
 * Finder metadata and .git are ignored. node_modules is refused: ship a bundle.
 */
export const PACKAGE_LIMITS = Object.freeze({
    files: 512,
    archiveBytes: 20 * 1024 * 1024,
    totalBytes: 20 * 1024 * 1024,
    fileBytes: 5 * 1024 * 1024,
});

const utf8 = new TextDecoder('utf-8', { fatal: true });
const idPattern = /^[a-z0-9][a-z0-9._-]*$/i;
const permissionPattern = /^[a-z0-9][a-z0-9._:-]*$/i;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value >>> 0;
});

function fail(code, message) {
    throw Object.assign(new Error(message), { code });
}

function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
}

function decode(bytes, subject) {
    try { return utf8.decode(bytes); }
    catch { fail('INVALID_ENCODING', `${subject} must use UTF-8.`); }
}

function pathName(value, directory = false) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1024
        || /^[\/]/.test(value) || /[\\\x00-\x1f\x7f:%?#]/.test(value)) {
        fail('INVALID_PATH', `Invalid package path: ${String(value)}`);
    }
    const raw = (directory && value.endsWith('/')) ? value.slice(0, -1) : value;
    const parts = raw.normalize('NFC').split('/');
    if (parts.some(part => part === '..' || part === '')) fail('INVALID_PATH', `Invalid package path: ${value}`);
    const canonical = parts.filter(part => part !== '.').join('/');
    if (!canonical) fail('INVALID_PATH', `Invalid package path: ${value}`);
    return canonical;
}

function ignored(path) {
    const parts = path.split('/');
    if (parts.includes('node_modules')) fail('UNBUNDLED_DEPENDENCY', 'node_modules is not supported; import a bundled extension package.');
    return parts.some(part => part === '__MACOSX' || part === '.git' || part === '.DS_Store');
}

function sizeBudget(count, total, size) {
    if (count > PACKAGE_LIMITS.files || size > PACKAGE_LIMITS.fileBytes || total > PACKAGE_LIMITS.totalBytes) {
        fail('PACKAGE_LIMIT', 'Package exceeds 512 files, 5 MiB per file, or 20 MiB in total.');
    }
}

function extraFields(view, start, length) {
    const end = start + length;
    while (start < end) {
        if (start + 4 > end) fail('INVALID_ZIP', 'Truncated ZIP extra field.');
        const id = view.getUint16(start, true);
        const size = view.getUint16(start + 2, true);
        start += 4;
        if (start + size > end) fail('INVALID_ZIP', 'Truncated ZIP extra field.');
        if (id === 0x0001) fail('UNSUPPORTED_ZIP', 'ZIP64 packages are not supported.');
        start += size;
    }
}

function zipDirectory(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
        if (view.getUint32(at, true) === 0x06054b50 && at + 22 + view.getUint16(at + 20, true) === bytes.length) {
            end = at;
            break;
        }
    }
    if (end < 0) fail('INVALID_ZIP', 'ZIP end-of-central-directory record was not found.');
    const entries = view.getUint16(end + 10, true);
    const centralSize = view.getUint32(end + 12, true);
    const centralOffset = view.getUint32(end + 16, true);
    if (entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
        fail('UNSUPPORTED_ZIP', 'ZIP64 packages are not supported.');
    }
    if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0
        || view.getUint16(end + 8, true) !== entries) {
        fail('UNSUPPORTED_ZIP', 'Multi-disk ZIP packages are not supported.');
    }
    if (entries > PACKAGE_LIMITS.files) fail('PACKAGE_LIMIT', 'ZIP contains more than 512 entries.');
    if (centralOffset + centralSize !== end) fail('INVALID_ZIP', 'Invalid ZIP central-directory bounds.');
    const records = [];
    const seen = new Set();
    let total = 0;
    let offset = centralOffset;
    for (let index = 0; index < entries; index++) {
        if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) fail('INVALID_ZIP', 'Truncated ZIP central directory.');
        const flags = view.getUint16(offset + 8, true);
        const method = view.getUint16(offset + 10, true);
        const compressedSize = view.getUint32(offset + 20, true);
        const size = view.getUint32(offset + 24, true);
        const nameLength = view.getUint16(offset + 28, true);
        const extraLength = view.getUint16(offset + 30, true);
        const commentLength = view.getUint16(offset + 32, true);
        const disk = view.getUint16(offset + 34, true);
        const attributes = view.getUint32(offset + 38, true);
        const localOffset = view.getUint32(offset + 42, true);
        const next = offset + 46 + nameLength + extraLength + commentLength;
        if (next > end) fail('INVALID_ZIP', 'Truncated ZIP entry metadata.');
        if (disk !== 0 || localOffset === 0xffffffff || size === 0xffffffff || compressedSize === 0xffffffff) {
            fail('UNSUPPORTED_ZIP', 'ZIP64 or multi-disk entries are not supported.');
        }
        if (flags & 0x2041) fail('UNSUPPORTED_ZIP', 'Encrypted ZIP entries are not supported.');
        if (flags & ~0x080e) fail('UNSUPPORTED_ZIP', 'Unsupported ZIP entry flags.');
        if (method !== 0 && method !== 8) fail('UNSUPPORTED_ZIP', 'Only store and deflate ZIP entries are supported.');
        const unixType = (attributes >>> 16) & 0xf000;
        if (unixType !== 0 && unixType !== 0x8000 && unixType !== 0x4000) {
            fail('UNSUPPORTED_ZIP', 'ZIP links and special files are not supported.');
        }
        const rawName = decode(bytes.subarray(offset + 46, offset + 46 + nameLength), 'ZIP filenames');
        const directory = rawName.endsWith('/') || unixType === 0x4000 || Boolean(attributes & 0x10);
        const path = pathName(rawName, directory);
        if (seen.has(path)) fail('DUPLICATE_PATH', `Duplicate package path: ${path}`);
        seen.add(path);
        extraFields(view, offset + 46 + nameLength, extraLength);
        total += size;
        sizeBudget(index + 1, total, size);
        if (method === 0 && compressedSize !== size) fail('INVALID_ZIP', 'Stored ZIP sizes must match.');
        if (directory && (size !== 0 || compressedSize !== 0)) fail('INVALID_ZIP', 'ZIP directories must be empty.');
        const skip = ignored(path) || directory;
        records.push({ path, flags, method, compressedSize, size, localOffset, directory, skip,
            crc: view.getUint32(offset + 16, true) });
        offset = next;
    }
    if (offset !== end) fail('INVALID_ZIP', 'Unexpected data in ZIP central directory.');

    // Validate every local header and data range before any decompression.
    const ranges = [];
    for (const record of records) {
        const at = record.localOffset;
        if (at + 30 > centralOffset || view.getUint32(at, true) !== 0x04034b50) fail('INVALID_ZIP', 'Missing ZIP local-file header.');
        const flags = view.getUint16(at + 6, true);
        const method = view.getUint16(at + 8, true);
        const nameLength = view.getUint16(at + 26, true);
        const extraLength = view.getUint16(at + 28, true);
        const start = at + 30 + nameLength + extraLength;
        let finish = start + record.compressedSize;
        if (start > centralOffset || finish > centralOffset) fail('INVALID_ZIP', 'ZIP entry data is out of bounds.');
        const rawName = decode(bytes.subarray(at + 30, at + 30 + nameLength), 'ZIP filenames');
        if (pathName(rawName, record.directory) !== record.path || flags !== record.flags || method !== record.method) {
            fail('INVALID_ZIP', 'ZIP local and central entry metadata do not match.');
        }
        extraFields(view, at + 30 + nameLength, extraLength);
        if (flags & 8) {
            if (finish + 12 > centralOffset) fail('INVALID_ZIP', 'Missing ZIP data descriptor.');
            const descriptorStart = finish + (view.getUint32(finish, true) === 0x08074b50 ? 4 : 0);
            if (descriptorStart + 12 > centralOffset
                || view.getUint32(descriptorStart, true) !== record.crc
                || view.getUint32(descriptorStart + 4, true) !== record.compressedSize
                || view.getUint32(descriptorStart + 8, true) !== record.size) {
                fail('INVALID_ZIP', 'ZIP data descriptor does not match central metadata.');
            }
            finish = descriptorStart + 12;
        } else if (view.getUint32(at + 14, true) !== record.crc
            || view.getUint32(at + 18, true) !== record.compressedSize
            || view.getUint32(at + 22, true) !== record.size) {
            fail('INVALID_ZIP', 'ZIP local and central sizes or CRC do not match.');
        }
        record.start = start;
        ranges.push([at, finish]);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++) {
        if (ranges[i][0] < ranges[i - 1][1]) fail('INVALID_ZIP', 'Overlapping ZIP entry data.');
    }
    return records;
}

async function inflate(bytes, expected) {
    let stream;
    try { stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')); }
    catch { fail('DECOMPRESSION_UNAVAILABLE', '此浏览器不支持 ZIP deflate 解压。请使用能保留目录结构的文件夹选择；只有根目录文件的小包也可解压后用“多选根目录文件”。'); }
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > expected || total > PACKAGE_LIMITS.fileBytes) {
                await reader.cancel();
                fail('PACKAGE_LIMIT', 'Inflated ZIP entry exceeds its declared size or the 5 MiB limit.');
            }
            chunks.push(value);
        }
    } catch (error) {
        try { await reader.cancel(); } catch { /* Stream may already have errored. */ }
        if (error.code === 'PACKAGE_LIMIT') throw error;
        fail('INVALID_ZIP', 'Invalid deflate ZIP data.');
    } finally { reader.releaseLock(); }
    if (total !== expected) fail('INVALID_ZIP', 'Inflated ZIP entry size does not match metadata.');
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
    return output;
}

/** Read and validate a ZIP into raw files; call normalizePackage() afterwards. */
export async function readZip(input) {
    let bytes;
    if (input instanceof Uint8Array) {
        if (input.byteLength > PACKAGE_LIMITS.archiveBytes) fail('PACKAGE_LIMIT', 'ZIP exceeds the 20 MiB archive limit.');
        bytes = new Uint8Array(input);
    } else if (typeof Blob === 'function' && input instanceof Blob) {
        if (input.size > PACKAGE_LIMITS.archiveBytes) fail('PACKAGE_LIMIT', 'ZIP exceeds the 20 MiB archive limit.');
        bytes = new Uint8Array(await input.arrayBuffer());
    } else fail('INVALID_PACKAGE', 'ZIP input must be a Blob or Uint8Array.');
    const records = zipDirectory(bytes);
    const files = [];
    for (const record of records) {
        const compressed = bytes.subarray(record.start, record.start + record.compressedSize);
        const data = record.method === 0 ? compressed.slice() : await inflate(compressed, record.size);
        if (data.byteLength !== record.size || crc32(data) !== record.crc) fail('INVALID_ZIP', `ZIP size or CRC check failed: ${record.path}`);
        if (!record.skip) files.push({ path: record.path, data });
    }
    return files;
}

/** Read a directory picker with relative paths, or explicit root-file multi-selection. */
export async function readDirectory(fileList, { mode = 'directory' } = {}) {
    if (mode !== 'directory' && mode !== 'files') fail('INVALID_SELECTION', '请选择文件夹或根目录多选文件入口。');
    const input = Array.from(fileList ?? []);
    if (!input.length) fail('INVALID_PACKAGE', '尚未选择扩展包文件。请选择完整 ZIP、文件夹或根目录文件。');
    if (input.length > PACKAGE_LIMITS.files) fail('PACKAGE_LIMIT', 'Package selection contains more than 512 files.');
    const records = [];
    const seen = new Set();
    let total = 0;
    for (const file of input) {
        if (!file || typeof file.arrayBuffer !== 'function' || !Number.isSafeInteger(file.size) || file.size < 0) {
            fail('INVALID_PACKAGE', '扩展包所选条目必须是文件。');
        }
        const relativePath = file.webkitRelativePath;
        let path;
        if (mode === 'directory') {
            if (typeof relativePath !== 'string' || !relativePath) {
                fail('DIRECTORY_PATH_UNAVAILABLE', '此设备的文件夹选择未提供相对路径，无法保留目录结构。请改选完整 ZIP（不用解压），或通过“多选根目录文件”同时选择 manifest.json、入口和所需文件。');
            }
            path = pathName(relativePath);
        } else {
            if (relativePath !== undefined && relativePath !== '') {
                fail('INVALID_SELECTION', '根目录多选不能混入文件夹路径。请重新通过“多选根目录文件”选择同一根目录的文件；含子目录的包请使用完整 ZIP。');
            }
            path = pathName(file.name);
            if (file.name.includes('/')) fail('INVALID_PATH', '根目录多选仅支持文件名；含子目录的包请使用完整 ZIP。');
        }
        if (seen.has(path)) fail('DUPLICATE_PATH', `Duplicate package path: ${path}`);
        seen.add(path);
        total += file.size;
        sizeBudget(records.length + 1, total, file.size);
        const skip = ignored(path);
        records.push({ path, file, skip });
    }
    const files = [];
    for (const { path, file, skip } of records) {
        if (skip) continue;
        const data = new Uint8Array(await file.arrayBuffer());
        if (data.byteLength !== file.size) fail('INVALID_PACKAGE', `File size changed while reading: ${path}`);
        files.push({ path, data });
    }
    return files;
}

function idList(value, field, pattern) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !pattern.test(id))) {
        fail('INVALID_MANIFEST', `Manifest ${field} must be an array of valid names.`);
    }
    return [...new Set(value)];
}

/** Select root manifest.json, or strip one unique enclosing package directory. */
export function normalizePackage(input) {
    if (!Array.isArray(input)) fail('INVALID_PACKAGE', 'Package files must be an array.');
    const files = [];
    const seen = new Set();
    let total = 0;
    for (const file of input) {
        if (!file || !(file.data instanceof Uint8Array)) fail('INVALID_PACKAGE', 'Every package file requires Uint8Array data.');
        const path = pathName(file.path);
        if (seen.has(path)) fail('DUPLICATE_PATH', `Duplicate package path: ${path}`);
        seen.add(path);
        total += file.data.byteLength;
        sizeBudget(seen.size, total, file.data.byteLength);
        if (!ignored(path)) files.push({ path, data: new Uint8Array(file.data) });
    }
    const manifests = files.filter(file => file.path === 'manifest.json' || file.path.endsWith('/manifest.json'));
    let selected = files.find(file => file.path === 'manifest.json');
    if (!selected) {
        if (!manifests.length) fail('INVALID_PACKAGE', '所选扩展包缺少 manifest.json。请选择完整 ZIP 或文件夹；根目录多选需同时选择 manifest.json、JavaScript 入口和全部依赖文件，仅选择入口不会自动读取旁边文件。');
        if (manifests.length !== 1) fail('INVALID_PACKAGE', '所选扩展包有多个 manifest.json，无法确定安装入口。请只选择一个完整扩展包。');
        selected = manifests[0];
        const prefix = selected.path.slice(0, -'manifest.json'.length);
        if (files.some(file => !file.path.startsWith(prefix))) fail('INVALID_PACKAGE', 'Files outside the enclosing package directory are not supported.');
        for (const file of files) file.path = file.path.slice(prefix.length);
    }
    let raw;
    try { raw = JSON.parse(decode(selected.data, 'Manifest')); }
    catch (error) {
        if (error.code === 'INVALID_ENCODING') throw error;
        fail('INVALID_MANIFEST', 'manifest.json must contain valid JSON.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.id !== 'string' || !idPattern.test(raw.id)
        || typeof raw.name !== 'string' || raw.name.trim() === '') {
        fail('INVALID_MANIFEST', 'Manifest requires a valid id and non-empty name.');
    }
    if (raw.version !== undefined && (typeof raw.version !== 'string' || raw.version.trim() === '')) {
        fail('INVALID_MANIFEST', 'Manifest version must be a non-empty string.');
    }
    if (['activate', 'deactivate', 'hooks'].some(key => Object.hasOwn(raw, key))) {
        fail('INVALID_MANIFEST', 'JSON manifests must not declare code hooks; export them from the entry module.');
    }
    const entry = pathName(raw.entry === undefined ? 'index.js' : raw.entry);
    if (!/\.(?:js|mjs)$/i.test(entry)) fail('INVALID_MANIFEST', 'Manifest entry must be a .js or .mjs module.');
    if (!files.some(file => file.path === entry)) fail('INVALID_MANIFEST', `所选扩展包缺少 manifest.json 声明的入口：${entry}。请选择包含该入口的完整 ZIP/文件夹，或在根目录多选中补选它；不会自动读取未选择的文件。`);
    const dependencies = idList(raw.dependencies, 'dependencies', idPattern);
    if (dependencies.includes(raw.id)) fail('INVALID_MANIFEST', 'Manifest dependencies must not include the extension itself.');
    const manifest = {
        id: raw.id,
        name: raw.name.trim(),
        version: raw.version ?? '0.1.0',
        entry,
        dependencies,
        permissions: idList(raw.permissions, 'permissions', permissionPattern),
    };
    for (const key of ['author', 'declaredId', 'description']) {
        if (raw[key] !== undefined) {
            if (typeof raw[key] !== 'string' || (key !== 'description' && !idPattern.test(raw[key]))) {
                fail('INVALID_MANIFEST', `Manifest ${key} must be ${key === 'description' ? 'a string' : 'a valid identifier'}.`);
            }
            manifest[key] = raw[key];
        }
    }
    files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return { manifest, files, byteLength: files.reduce((sum, file) => sum + file.data.byteLength, 0) };
}
