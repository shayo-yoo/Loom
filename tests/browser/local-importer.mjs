import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const PANEL = '#loom_installer_local_tools .loom-import-tools';
const TIMEOUT = 20_000;
const encoder = new TextEncoder();
const bytes = value => typeof value === 'string' ? encoder.encode(value) : value;

/** Real deflated ZIP fixtures, including central/local CRCs and a wrapper folder. */
function makeZip(files, { wrapper = 'downloaded-package/', corrupt = false } = {}) {
    const locals = [], records = [];
    let offset = 0;
    for (const [index, file] of files.entries()) {
        const name = Buffer.from(wrapper + file.path);
        const data = Buffer.from(bytes(file.data));
        const compressed = deflateRawSync(data);
        const checksum = corrupt && index === 1 ? (crc32(data) ^ 1) >>> 0 : crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50);
        central.writeUInt16LE(0x0314, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, compressed);
        records.push(central, name);
        offset += local.length + name.length + compressed.length;
    }
    const directory = Buffer.concat(records);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

async function readParentAssets(name) {
    const path = '../../assets/' + name + '.txt';
    const literal = await fetch(new URL('../../assets/message.txt', import.meta.url));
    const dynamic = await fetch(new URL(path, import.meta.url));
    if (!literal.ok || !dynamic.ok) throw new Error('parent-relative resource unavailable');
    return { parentLiteral: await literal.text(), parentDynamic: await dynamic.text() };
}

// These functions are serialized into the ZIP's real ESM files, never executed
// in the harness. Their import.meta.url must refer to the owning package module.
async function readAssets({ path, name, binaryPath }) {
    const variableUrl = new URL(path, import.meta.url);
    const templateUrl = new URL(`../assets/${name}.txt`, import.meta.url);
    const concatenatedUrl = new URL('../assets/' + name + '.txt', import.meta.url);
    const binaryUrl = new URL(binaryPath, import.meta.url);
    const modulePath = './nested/resource.js';
    const urls = { literal: new URL('../assets/message.txt', import.meta.url),
        variable: variableUrl, template: templateUrl, concatenated: concatenatedUrl,
        rawLiteral: new URL('./nested/resource.js', import.meta.url),
        rawDynamic: new URL(modulePath, import.meta.url) };
    const result = {};
    for (const [key, url] of Object.entries(urls)) {
        const response = await fetch(url);
        if (!response.ok) throw new Error('text resource unavailable: ' + key);
        result[key] = await response.text();
    }
    for (const [key, url] of Object.entries({ binary: binaryUrl,
        binaryLiteral: new URL('../assets/payload.bin', import.meta.url) })) {
        const response = await fetch(url);
        if (!response.ok) throw new Error('binary resource unavailable: ' + key);
        result[key] = [...new Uint8Array(await response.arrayBuffer())];
    }
    return { ...result, ...await readParentAssets(name) };
}

function resourceFiles(asset) {
    const textKeys = ['literal', 'variable', 'template', 'concatenated', 'parentLiteral', 'parentDynamic', 'rawLiteral', 'rawDynamic'];
    const schema = { type: 'object', properties: {
        ...Object.fromEntries(textKeys.map(key => [key, { type: 'string' }])),
        binary: { type: 'array', items: { type: 'integer' } },
        binaryLiteral: { type: 'array', items: { type: 'integer' } },
    }, required: [...textKeys, 'binary', 'binaryLiteral'], additionalProperties: false };
    return [
        { path: 'helpers/assets.js', data: `import { readParentAssets } from './nested/resource.js';
export ${readAssets.toString()}
export const assetSchema = ${JSON.stringify(schema)};
` },
        { path: 'helpers/nested/resource.js', data: `export ${readParentAssets.toString()}
` },
        { path: 'assets/alternate.txt', data: asset + ' alternate' },
        { path: 'assets/payload.bin', data: new Uint8Array([0, 1, 127, 128, 254, 255]) },
        { path: 'assets/alternate.bin', data: new Uint8Array([255, 254, 128, 127, 1, 0]) },
    ];
}

function providerFiles(id, marker, permission, asset, version = 1, overrides = {}) {
    const manifest = { id, name: 'Local ZIP provider', version: `${version}.0.0`, author: 'browser-verifier',
        entry: 'index.js', dependencies: [], permissions: [permission], ...overrides };
    return [
        { path: 'manifest.json', data: JSON.stringify(manifest) },
        { path: 'index.js', data: `import * as core from '@loom/core';
import { double } from './helpers/math.js';
import { cycleReady } from './helpers/cycle.js';
import { readAssets, assetSchema } from './helpers/assets.js';
const assetUrl = new URL('./assets/message.txt', import.meta.url);
const marker = globalThis[${JSON.stringify(marker)}] ??= {};
marker[${JSON.stringify(id + ':v' + version)}] = (marker[${JSON.stringify(id + ':v' + version)}] ?? 0) + 1;
export default { activate({ id }) {
    ${version === 3 ? `core.setState(id, 'kept', { value: 'failed candidate' });
    throw new Error('intentional local-importer v3 activation failure');` : `core.registerCapability(id, {
        id: 'double', name: 'Local double', contractVersion: 1, effects: ['pure'],
        input: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
        output: { type: 'object', properties: { value: { type: 'integer' }, version: { type: 'integer' }, asset: { type: 'string' }, cycle: { type: 'boolean' } }, required: ['value', 'version', 'asset', 'cycle'], additionalProperties: false },
        async execute(input) {
            const response = await fetch(assetUrl);
            if (!response.ok) throw new Error('local asset unavailable');
            return { value: double(input.value) + ${version === 2 ? 10 : 0}, version: ${version}, asset: await response.text(), cycle: cycleReady() };
        }
    });
    core.registerCapability(id, { id: 'assets', name: 'Local resource paths', contractVersion: 1, effects: ['pure'],
        input: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' }, binaryPath: { type: 'string' } },
            required: ['path', 'name', 'binaryPath'], additionalProperties: false },
        output: assetSchema, execute: readAssets,
    });`}
} };
` },
        { path: 'helpers/math.js', data: "import { multiplier } from './cycle.js';\nexport function double(value) { return value * multiplier(); }\n" },
        { path: 'helpers/cycle.js', data: "import { double } from './math.js';\nexport function multiplier() { return 2; }\nexport function cycleReady() { return typeof double === 'function'; }\n" },
        { path: 'assets/message.txt', data: asset },
        ...resourceFiles(asset),
    ];
}

function callerFiles(id, provider, marker) {
    return [
        { path: 'manifest.json', data: JSON.stringify({ id, name: 'Local folder caller', version: '1.0.0',
            author: 'browser-verifier', entry: 'index.js', dependencies: [provider], permissions: [] }) },
        { path: 'index.js', data: `import * as core from '@loom/core';
import { plusOne } from './helpers/compose.js';
const marker = globalThis[${JSON.stringify(marker)}] ??= {};
marker[${JSON.stringify(id)}] = (marker[${JSON.stringify(id)}] ?? 0) + 1;
export default { activate({ id }) {
    core.registerCapability(id, { id: 'compose', name: 'Local composition', contractVersion: 1, effects: ['pure'],
        input: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'], additionalProperties: false },
        output: { type: 'object', properties: { value: { type: 'integer' }, version: { type: 'integer' }, asset: { type: 'string' }, cycle: { type: 'boolean' } }, required: ['value', 'version', 'asset', 'cycle'], additionalProperties: false },
        async execute(input, context) {
            const result = await context.call(${JSON.stringify(provider)}, 'double', input, { contractVersion: 1 });
            if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
            return { ...result.data, value: plusOne(result.data.value) };
        }
    });
} };
` },
        { path: 'helpers/compose.js', data: 'export const plusOne = value => value + 1;\n' },
    ];
}

function rootFiles(id, marker) {
    return [
        { path: 'manifest.json', data: JSON.stringify({ id, name: 'Local root-file package', version: '1.0.0',
            author: 'browser-verifier', entry: 'index.js', dependencies: [], permissions: [] }) },
        { path: 'index.js', data: `import * as core from '@loom/core';
const marker = globalThis[${JSON.stringify(marker)}] ??= {};
marker[${JSON.stringify(id)}] = (marker[${JSON.stringify(id)}] ?? 0) + 1;
export default { activate({ id }) {
    core.registerCapability(id, { id: 'root', name: 'Root-file proof', contractVersion: 1, effects: ['pure'],
        input: { type: 'null' }, output: { type: 'string' }, execute: () => ${JSON.stringify(id)},
    });
} };
` },
    ];
}

/**
 * Real Chrome acceptance of the built-in installation manager. ZIP uses its native
 * input through CDP, as does root-file multi-selection at a 390px viewport.
 * Directory selection first tries Chrome's directory support; a clearly reported
 * FileList fallback still traverses the real panel handler. Missing directory
 * paths model device output using a FileList, not a real Android OS dialog.
 * No model requests, host files API, private session hooks or settings overwrite.
 */
export async function probeLocalImporter(cdp, assertThat, runId) {
    const suffix = String(runId).replace(/[^a-z0-9-]/gi, '').toLowerCase();
    if (!suffix) throw new Error('A non-empty browser run ID is required.');
    const B = `verify-local-b-${suffix}`, A = `verify-local-a-${suffix}`, F = `verify-local-files-${suffix}`;
    const ids = [A, B, F];
    const marker = `__loomLocalModules_${suffix}`, probe = `__loomLocalProbe_${suffix}`;
    const permission = `local.verify.${suffix}`, asset = `local asset ${suffix}`;
    const checks = [];
    const check = (name, ok, detail = '') => {
        const item = { name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) };
        checks.push(item);
        assertThat('local importer: ' + item.name, item.ok, item.detail);
        return item.ok;
    };
    const page = (fn, argument = {}) => cdp.evaluate(`return (${fn.toString()})(${JSON.stringify(argument)});`, TIMEOUT);
    const row = id => `#loom_installer_list [data-package-id=${JSON.stringify(id)}]`;
    const deniedPermissions = [];
    let tempRoot, tempParent, interception = false, owned = false, metricsChanged = false;
    let missingDirectorySelection = 'not attempted';
    let directorySelection = 'not attempted';
    let scope = null;

    async function settlePermissions() {
        const denied = await page(async ({ ids }) => {
            // This isolated acceptance needs no host grants. Use the public deny
            // path, never CSS/DOM removal, so the real consent UI can close.
            const response = await fetch('/scripts/extensions/third-party/Loom/extensions/index.json');
            if (!response.ok) throw new Error('Cannot identify bundled permission owners');
            const index = await response.json();
            const known = new Set(['loom-ui', 'loom-host', ...ids, ...index.extensions.map(entry => entry.id)]);
            return window.Loom.listPermissionRequests().filter(request => known.has(request.extensionId))
                .map(request => window.Loom.resolvePermissionRequest(request.id, { approved: false }));
        }, { ids });
        deniedPermissions.push(...denied);
        await cdp.waitFor(`const denied = ${JSON.stringify(denied.map(request => request.requestId))};
            return !window.Loom.listPermissionRequests().some(request => denied.includes(request.id));`, 5000,
        'unnecessary known test permission requests resolve through the normal deny API');
    }

    async function ready() {
        await cdp.waitFor(`return window.LoomUI?.isReady?.() === true
            && !window.Loom?.getExtensionState('local-importer');`, TIMEOUT, 'built-in installation manager ready');
        await cdp.waitFor(`const popup = [...document.querySelectorAll('[class*="dialogue_popup"]')]
            .find(element => getComputedStyle(element).display !== 'none' && element.getBoundingClientRect().height > 0);
            const loader = document.querySelector('#loader, .loader');
            const loaderVisible = loader ? getComputedStyle(loader).display !== 'none'
                && loader.getBoundingClientRect().height > 0 : false;
            return !popup && !loaderVisible;`, 150_000, 'SillyTavern init overlay naturally completes before importer interaction');
        await cdp.evaluate(`if (!document.querySelector('.loom_panel.open')) document.getElementById('loom_extension_button')?.click();
            return true;`, TIMEOUT);
        await cdp.waitFor(`const root = document.querySelector(${JSON.stringify(PANEL)});
            return root?.getAttribute('aria-busy') === 'false'
                && root.querySelector('[data-action="choose-zip"]')?.disabled === false;`, TIMEOUT, 'account importer ready and inputs enabled');
        await settlePermissions();
    }
    async function idle(label) {
        await cdp.waitFor(`const root = document.querySelector(${JSON.stringify(PANEL)});
            return root?.getAttribute('aria-busy') === 'false'
                && root.querySelector('[data-action="choose-zip"]')?.disabled === false;`, TIMEOUT, label);
        await settlePermissions();
    }
    async function click(selector) {
        const point = await cdp.waitFor(`const selector = ${JSON.stringify(selector)};
            const target = document.querySelector(selector);
            target?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const rectOf = element => {
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return { x: rect.x, y: rect.y, width: rect.width, height: rect.height,
                    top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
            };
            const describe = element => {
                if (!element) return null;
                const style = getComputedStyle(element);
                return { tag: element.tagName, id: element.id, class: String(element.className),
                    rect: rectOf(element), display: style.display, visibility: style.visibility,
                    opacity: style.opacity, pointerEvents: style.pointerEvents, zIndex: style.zIndex,
                    position: style.position, hidden: element.hidden, inert: element.inert };
            };
            const rect = rectOf(target);
            const x = rect ? rect.x + rect.width / 2 : null;
            const y = rect ? rect.y + rect.height / 2 : null;
            const hit = rect ? document.elementFromPoint(x, y) : null;
            if (target && !target.disabled && rect.width && rect.height && hit && target.contains(hit)) return { x, y };
            const parents = [];
            for (let element = target?.parentElement; element; element = element.parentElement) {
                const style = getComputedStyle(element);
                parents.push({ ...describe(element), overflowX: style.overflowX, overflowY: style.overflowY,
                    scrollTop: element.scrollTop, scrollLeft: element.scrollLeft,
                    scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth,
                    clientHeight: element.clientHeight, clientWidth: element.clientWidth,
                    detailsOpen: element.tagName === 'DETAILS' ? element.open : null });
            }
            const consent = document.getElementById('loom_consent');
            throw new Error('Blocked coordinate click: ' + JSON.stringify({ selector,
                viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
                target: describe(target), disabled: target?.disabled, rect, center: { x, y },
                topElement: describe(hit), topElementHTML: hit?.outerHTML.slice(0, 1200),
                activeElement: describe(document.activeElement), scrollParents: parents,
                consent: { ...describe(consent), text: consent?.textContent.slice(0, 1600),
                    requests: window.Loom?.listPermissionRequests?.() },
                details: [...document.querySelectorAll('.loom-local-importer details, details.loom-local-importer')]
                    .map(element => ({ ...describe(element), open: element.open, summary: element.querySelector('summary')?.textContent })),
                dialogs: [...document.querySelectorAll('dialog, [class*="dialogue_popup"], #loader, .loader')]
                    .map(describe).filter(element => element.display !== 'none' && element.rect.height > 0)
            }));`, 5000, 'coordinate click reaches the intended button: ' + selector);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    }
    async function setFiles(kind, files) {
        if (kind !== 'zip') await expandImportOptions();
        await click(`${PANEL} [data-action="choose-${kind}"]`);
        const { root } = await cdp.send('DOM.getDocument', {});
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId,
            selector: `${PANEL} input[data-local-import="${kind}"]` });
        if (!nodeId) throw new Error('Native file input not found: ' + kind);
        await cdp.send('DOM.setFileInputFiles', { nodeId, files });
    }
    async function expandImportOptions() {
        const closed = await page(selector => !document.querySelector(selector)?.open, `${PANEL} details.li-more`);
        if (closed) await click(`${PANEL} details.li-more > summary`);
    }
    async function panel() {
        return page(({ selector, marker }) => {
            const root = document.querySelector(selector);
            return { error: root?.querySelector('[data-local-import="status"]')?.classList.contains('li-error') ?? false,
                status: root?.querySelector('[data-local-import="status"]')?.textContent ?? '',
                preview: root?.querySelector('[data-local-import="preview"]')?.textContent ?? '',
                install: Boolean(root?.querySelector('[data-action="install"]')),
                modules: globalThis[marker] ?? {} };
        }, { selector: PANEL, marker });
    }
    async function selectZip(path) {
        await setFiles('zip', [path]);
        await idle('ZIP validation settles');
        return panel();
    }
    async function install(id, expectedVersion) {
        await click(`${PANEL} [data-action="install"]`);
        await idle('package install settles');
        return page(({ id, expectedVersion }) => {
            const state = window.Loom.getExtensionState(id);
            const tools = document.querySelector('.loom-import-tools');
            const row = [...document.querySelectorAll('.loom-local-importer [data-package-id]')]
                .find(element => element.dataset.packageId === id);
            return { state: state?.state ?? null, error: state?.error ?? null, row: row?.textContent ?? '',
                expected: row?.textContent.includes(expectedVersion) ?? false,
                sharedList: row?.closest('#loom_installer_list') === document.getElementById('loom_installer_list'),
                commonActions: ['toggle', 'reload', 'remove'].every(action => Boolean(row?.querySelector(`[data-action="${action}"]`))),
                batchActions: ['retry-failed', 'check-all'].every(action => Boolean(tools?.querySelector(`[data-action="${action}"]`))) };
        }, { id, expectedVersion });
    }
    async function call(id = A) {
        return page(({ id, provider }) => window.Loom.executeCapability(id, id === provider ? 'double' : 'compose',
            { value: 3 }, { contractVersion: 1 }), { id, provider: B });
    }
    async function callAssets(name = 'message', binaryName = 'payload') {
        return page(({ B, name, binaryName }) => window.Loom.executeCapability(B, 'assets',
            { path: '../assets/' + name + '.txt', name, binaryPath: '../assets/' + binaryName + '.bin' },
            { contractVersion: 1 }), { B, name, binaryName });
    }
    async function callRoot() {
        return page(id => window.Loom.executeCapability(id, 'root', null, { contractVersion: 1 }), F);
    }
    async function mobileLayout() {
        return page(selector => {
            const root = document.querySelector(selector), bounds = root.getBoundingClientRect();
            const body = document.querySelector('#loom_panel .loom_panel_body');
            return { width: innerWidth, left: bounds.left, right: bounds.right,
                clientWidth: root.clientWidth, scrollWidth: root.scrollWidth,
                bodyClient: body?.clientWidth, bodyScroll: body?.scrollWidth,
                disclosures: [...root.querySelectorAll('summary')].map(summary => ({
                    height: summary.getBoundingClientRect().height, text: summary.textContent,
                })),
                targets: [...root.querySelectorAll('[data-action^="choose-"]')].map(button => {
                    const rect = button.getBoundingClientRect();
                    return { action: button.dataset.action, width: rect.width, height: rect.height,
                        left: rect.left, right: rect.right, disabled: button.disabled };
                }) };
        }, PANEL);
    }
    async function records() {
        return page(async ({ scope, ids }) => {
            const { openPackageStore } = await import('/scripts/extensions/third-party/Loom/Loom%20UI/local-importer/storage.js');
            const store = await openPackageStore({ scope });
            try {
                const found = (await store.list()).filter(record => ids.includes(record.id));
                return found.map(record => ({ id: record.id, version: record.manifest.version, enabled: record.enabled,
                    entry: record.manifest.entry, hash: record.contentHash, fileCount: record.files.length,
                    bytes: record.files.every(file => file.data instanceof Uint8Array),
                    asset: record.files.some(file => file.path === 'assets/message.txt'),
                    byteLength: record.byteLength }));
            } finally { store.close(); }
        }, { scope, ids });
    }
    async function keep() {
        return page(({ B, permission }) => ({ state: window.Loom.getState(B, 'kept'),
            grant: window.Loom.checkPermission(B, permission) }), { B, permission });
    }

    try {
        tempParent = await realpath(tmpdir());
        tempRoot = await realpath(await mkdtemp(join(tempParent, `loom-local-importer-${suffix}-`)));
        const b1 = providerFiles(B, marker, permission, asset);
        const b2 = providerFiles(B, marker, permission, asset, 2);
        const b3 = providerFiles(B, marker, permission, asset, 3);
        const aFiles = callerFiles(A, B, marker);
        const fFiles = rootFiles(F, marker);
        const rawResource = b1.find(file => file.path === 'helpers/nested/resource.js').data;
        const archives = { v1: join(tempRoot, 'provider-v1.zip'), v2: join(tempRoot, 'provider-v2.zip'),
            v3: join(tempRoot, 'provider-v3-fails.zip'), malformed: join(tempRoot, 'malformed.zip'),
            crc: join(tempRoot, 'corrupt-crc.zip'), missing: join(tempRoot, 'missing-entry.zip'),
            conflict: join(tempRoot, 'id-conflict.zip'), computed: join(tempRoot, 'computed-import.zip') };
        for (const [key, files] of [['v1', b1], ['v2', b2], ['v3', b3]]) await writeFile(archives[key], makeZip(files));
        await writeFile(archives.malformed, Buffer.from('not a ZIP archive'));
        await writeFile(archives.crc, makeZip(b1, { corrupt: true }));
        await writeFile(archives.missing, makeZip(providerFiles(B, marker, permission, asset, 1, { entry: 'missing.js' })));
        await writeFile(archives.conflict, makeZip(providerFiles('hello-loom', marker, permission, asset)));
        await writeFile(archives.computed, makeZip(b1.map(file => file.path === 'index.js'
            ? { ...file, data: file.data + "\nconst modulePath = './helpers/math.js'; import(modulePath);\n" } : file)));
        const rootFolder = join(tempRoot, 'root-files');
        await mkdir(rootFolder);
        const rootPaths = [];
        for (const file of fFiles) {
            const path = join(rootFolder, file.path);
            await writeFile(path, bytes(file.data));
            rootPaths.push(path);
        }
        const folder = join(tempRoot, 'caller-folder');
        for (const file of aFiles) {
            const path = join(folder, ...file.path.split('/'));
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, bytes(file.data));
        }

        await ready();
        const initial = await page(async ({ ids, probe }) => {
            const response = await fetch('/api/users/me', { credentials: 'same-origin' });
            if (!response.ok) throw new Error('Account lookup failed: ' + response.status);
            const user = await response.json();
            if (typeof user.handle !== 'string' || user.created === undefined) throw new Error('Account scope unavailable');
            const root = document.querySelector('.loom-local-importer');
            globalThis[probe] = { events: [] };
            for (const kind of ['zip', 'folder', 'files']) root.querySelector(`[data-local-import="${kind}"]`)
                .addEventListener('change', event => globalThis[probe].events.push({ kind, trusted: event.isTrusted,
                    count: event.target.files.length, relative: [...event.target.files].map(file => file.webkitRelativePath) }));
            const { accountsEnabled } = await import('/scripts/user.js');
            const single = accountsEnabled === false && user.handle === 'default-user';
            return { scope: JSON.stringify(single ? [user.handle] : [user.handle, String(user.created)]),
                collision: ids.some(id => window.Loom.getExtensionState(id)
                    || [...root.querySelectorAll('[data-package-id]')].some(row => row.dataset.packageId === id)),
                indexed: (await (await fetch('/scripts/extensions/third-party/Loom/extensions/index.json')).json())
                    .extensions.some(entry => entry.id === 'local-importer'),
                zip: root.querySelector('[data-local-import="zip"]').type === 'file',
                folder: root.querySelector('[data-local-import="folder"]').hasAttribute('webkitdirectory'),
                files: { type: root.querySelector('[data-local-import="files"]')?.type,
                    multiple: root.querySelector('[data-local-import="files"]')?.multiple,
                    directory: root.querySelector('[data-local-import="files"]')?.hasAttribute('webkitdirectory') },
                fileButton: Boolean(root.querySelector('[data-action="choose-files"]')),
                hint: root.querySelector('[data-action="help"]')?.textContent,
                importer: window.Loom.getExtensionState('local-importer')?.state };
        }, { ids, probe });
        scope = initial.scope;
        await click(PANEL + ' [data-action="help"]');
        const help = await page(() => {
            const dialog = document.querySelector('.loom-local-importer dialog');
            return {open:dialog.open,text:dialog.textContent,focus:dialog.contains(document.activeElement)};
        });
        check('help button opens a focused instruction dialog', help.open && help.focus && /manifest.json/.test(help.text),help);
        await page(() => {document.querySelector('.loom-local-importer dialog').click(); return true;});
        check('help backdrop closes and restores focus', await page(() => !document.querySelector('.loom-local-importer dialog').open
            && document.activeElement?.dataset.action === 'help'));

        check('built-in manager mounts inputs without an optional extension', !initial.indexed && !initial.importer
            && initial.zip && initial.folder, { ...initial, deniedPermissions });
        check('root-file chooser is a separate native multiple input with package guidance', initial.files.type === 'file'
            && initial.files.multiple && initial.files.directory === false && initial.fileButton
            && initial.hint === '使用说明', initial);
        if (!check('run-owned package IDs do not collide with existing sources', !initial.collision)) return { checks, directorySelection, missingDirectorySelection, deniedPermissions };
        owned = true;
        const compact = await page(selector => {
            const root = document.querySelector(selector);
            const more = root.querySelector('details.li-more');
            const zip = root.querySelector('[data-action="choose-zip"]');
            return { moreOpen: more?.open, zipHeight: zip.getBoundingClientRect().height,
                height: root.getBoundingClientRect().height, width: innerWidth };
        }, PANEL);
        check('import options start collapsed while the ZIP shortcut stays compact on desktop', compact.moreOpen === false
            && compact.zipHeight >= 32 && compact.zipHeight <= 44 && compact.height < 420, compact);
        await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
        interception = true;

        for (const [key, expected] of [['malformed', /ZIP/i], ['crc', /CRC|checksum/i],
            ['missing', /entry.*exist|入口/i], ['conflict', /ID|其他安装来源/], ['computed', /计算式 import|computed import/i]]) {
            const result = await selectZip(archives[key]);
            check(`${key} ZIP is rejected in preview without executing code`, result.error && !result.install
                && expected.test(result.status) && Object.keys(result.modules).length === 0, result);
        }
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        metricsChanged = true;
        await cdp.waitFor('return innerWidth === 390;', 5000, '390px importer viewport applied');
        await expandImportOptions();
        const mobilePickers = await mobileLayout();
        check('390px importer fits the viewport and all three chooser targets are at least 44px', mobilePickers.width === 390
            && mobilePickers.left >= 0 && mobilePickers.right <= 391
            && mobilePickers.scrollWidth <= mobilePickers.clientWidth + 1
            && mobilePickers.bodyScroll <= mobilePickers.bodyClient + 1
            && mobilePickers.targets.length === 3 && mobilePickers.targets.every(target => !target.disabled
                && target.width >= 44 && target.height >= 44 && target.left >= 0 && target.right <= 391)
            && mobilePickers.disclosures.every(summary => summary.height >= 44), mobilePickers);
        const preview = await selectZip(archives.v1);
        check('wrapped deflated ZIP previews manifest, files and fingerprint without executing', !preview.error && preview.install
            && preview.preview.includes(B) && preview.preview.includes('helpers/cycle.js')
            && preview.preview.includes('helpers/assets.js') && preview.preview.includes('helpers/nested/resource.js')
            && preview.preview.includes('assets/message.txt') && preview.preview.includes('assets/payload.bin')
            && preview.preview.includes('sha256:')
            && Object.keys(preview.modules).length === 0, preview);
        const selected = await page(probe => globalThis[probe].events, probe);
        check('ZIP chooser follows the native input change chain', selected.length >= 6
            && selected.every(event => event.kind === 'zip' && event.trusted && event.count === 1), selected);
        const bInstalled = await install(B, '1.0.0');
        check('explicit ZIP install appears in the shared extension manager with common and batch actions', bInstalled.state === 'active'
            && bInstalled.expected && bInstalled.sharedList && bInstalled.commonActions && bInstalled.batchActions, bInstalled);
        const provided = await call(B);
        check('relative cyclic modules and new URL asset execute through the public capability', provided.success
            && provided.data.value === 6 && provided.data.version === 1 && provided.data.asset === asset && provided.data.cycle, provided);

        const resource = await callAssets();
        check('ZIP variable paths fetch from the owning module at runtime', resource.success
            && resource.data.literal === asset && resource.data.variable === asset, resource);
        check('ZIP template and concatenated new URL paths are fetchable', resource.success
            && resource.data.template === asset && resource.data.concatenated === asset, resource);
        check('nested submodule literal and computed parent paths fetch package resources', resource.success
            && resource.data.parentLiteral === asset && resource.data.parentDynamic === asset, resource);
        check('literal and computed binary URLs preserve exact non-text bytes', resource.success
            && resource.data.binary.join(',') === '0,1,127,128,254,255'
            && resource.data.binaryLiteral.join(',') === '0,1,127,128,254,255', resource);
        check('literal and computed JavaScript resource URLs expose the original module bytes', resource.success
            && resource.data.rawLiteral === rawResource && resource.data.rawDynamic === rawResource, resource);
        const alternate = await callAssets('alternate', 'alternate');
        check('a second call resolves changed runtime paths without replacing static assets', alternate.success
            && ['variable', 'template', 'concatenated', 'parentDynamic'].every(key => alternate.data[key] === asset + ' alternate')
            && alternate.data.literal === asset && alternate.data.parentLiteral === asset
            && alternate.data.binary.join(',') === '255,254,128,127,1,0'
            && alternate.data.binaryLiteral.join(',') === '0,1,127,128,254,255', alternate);

        // The manifest exists next to index.js on disk. Selecting only index.js
        // must not implicitly read that sibling or execute the selected module.
        await setFiles('files', [rootPaths.find(path => basename(path) === 'index.js')]);
        await idle('entry-only native file selection settles');
        const entryOnly = await panel();
        const entryOnlyRecords = await records();
        check('390px entry-only selection explains the missing manifest without executing or installing', entryOnly.error
            && !entryOnly.install && /manifest\.json/i.test(entryOnly.status)
            && /入口/.test(entryOnly.status) && /完整|同时选择|补选/.test(entryOnly.status)
            && !Object.hasOwn(entryOnly.modules, F) && !entryOnlyRecords.some(record => record.id === F), entryOnly);
        const entryEvent = await page(probe => globalThis[probe].events.at(-1), probe);
        check('entry-only rejection follows a trusted native file-input change', entryEvent?.kind === 'files'
            && entryEvent.trusted && entryEvent.count === 1 && entryEvent.relative.every(path => path === ''), entryEvent);

        await setFiles('files', rootPaths);
        await idle('native root-file multi-selection preview settles');
        const rootPreview = await panel();
        check('390px native root-file selection previews manifest and entry without running them', !rootPreview.error
            && rootPreview.install && rootPreview.preview.includes(F) && rootPreview.preview.includes('manifest.json')
            && rootPreview.preview.includes('index.js') && rootPreview.preview.includes('sha256:')
            && !Object.hasOwn(rootPreview.modules, F), rootPreview);

        // Model a device that supplies File objects but loses directory paths.
        // The files originate from CDP's real native multi-file input above; only
        // their delivery through the directory handler is synthetic and untrusted.
        await click(`${PANEL} [data-action="choose-folder"]`);
        const missingPaths = await page(({ probe }) => {
            const source = document.querySelector('.loom-local-importer [data-local-import="files"]');
            const transfer = new DataTransfer();
            for (const file of source.files) transfer.items.add(file);
            const input = document.querySelector('.loom-local-importer [data-local-import="folder"]');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return { files: [...input.files].map(file => ({ name: file.name, relative: file.webkitRelativePath })),
                event: globalThis[probe].events.at(-1) };
        }, { probe });
        missingDirectorySelection = '390px browser FileList from native root input, synthetic directory change; no Android OS dialog';
        await idle('directory input without relative paths settles');
        const missingPathsPanel = await panel();
        const missingPathsRecords = await records();
        check('390px directory input with lost relative paths gives actionable ZIP guidance without execution', missingPaths.files.length === 2
            && missingPaths.files.every(file => file.relative === '')
            && missingPaths.event.kind === 'folder' && !missingPaths.event.trusted
            && missingPathsPanel.error && !missingPathsPanel.install && /相对路径/.test(missingPathsPanel.status)
            && /目录/.test(missingPathsPanel.status) && /ZIP/i.test(missingPathsPanel.status)
            && !Object.hasOwn(missingPathsPanel.modules, F) && !missingPathsRecords.some(record => record.id === F),
        { ...missingPathsPanel, selection: missingPaths, mode: missingDirectorySelection });
        const mobileError = await mobileLayout();
        check('390px recovery guidance and chooser controls stay within the importer', mobileError.width === 390
            && mobileError.left >= 0 && mobileError.right <= 391
            && mobileError.scrollWidth <= mobileError.clientWidth + 1
            && mobileError.targets.every(target => !target.disabled && target.height >= 44), mobileError);

        await setFiles('files', rootPaths);
        await idle('root-file re-selection recovers from the rejected directory input');
        const recoveredPreview = await panel();
        check('root-file re-selection clears the directory error and still awaits explicit install', !recoveredPreview.error
            && recoveredPreview.install && recoveredPreview.preview.includes(F)
            && !Object.hasOwn(recoveredPreview.modules, F), recoveredPreview);
        const rootEvents = await page(probe => globalThis[probe].events.filter(event => event.kind === 'files'), probe);
        check('root-file multi-selection uses trusted CDP inputs with no directory paths', rootEvents.length === 3
            && rootEvents.every(event => event.trusted && event.relative.every(path => path === ''))
            && rootEvents.map(event => event.count).join(',') === '1,2,2', rootEvents);
        const rootInstalled = await install(F, '1.0.0');
        const rootCall = await callRoot();
        const rootModules = await panel();
        check('390px explicit manifest-plus-entry install activates the root-file package exactly once', rootInstalled.state === 'active'
            && rootInstalled.expected && rootCall.success && rootCall.data === F && rootModules.modules[F] === 1,
        { rootInstalled, rootCall, modules: rootModules.modules });
        const rootRecord = (await records()).find(record => record.id === F);
        check('root-file installation persists both selected files as complete bytes', rootRecord?.enabled && rootRecord.bytes
            && rootRecord.fileCount === 2 && rootRecord.entry === 'index.js' && /^sha256:[0-9a-f]{64}$/.test(rootRecord.hash), rootRecord);

        // Chromium accepts an actual directory path here on supported versions.
        // If its CDP directory selection is unavailable, do not pretend a real OS
        // chooser was tested: use browser File objects with explicit relative paths.
        let selectionError = '';
        try {
            await setFiles('folder', [folder]);
            await cdp.waitFor(`const input = document.querySelector('${PANEL} [data-local-import="folder"]');
                return input.files.length > 0;`, 4000, 'native directory file enumeration');
            const selectedFolder = await page(selector => [...document.querySelector(selector).files]
                .map(file => ({ path: file.webkitRelativePath, name: file.name })), `${PANEL} [data-local-import="folder"]`);
            if (selectedFolder.length === aFiles.length && selectedFolder.every(file => file.path.includes('/'))) {
                directorySelection = 'native CDP directory selection (webkitRelativePath retained)';
            } else selectionError = JSON.stringify(selectedFolder);
        } catch (error) { selectionError = error.message; }
        if (directorySelection === 'not attempted') {
            await idle('directory picker settles before FileList fallback');
            await page(({ files, wrapper }) => {
                const transfer = new DataTransfer();
                for (const source of files) {
                    const file = new File([source.data], source.path.split('/').at(-1), { type: /\.js$/.test(source.path) ? 'text/javascript' : 'application/json' });
                    Object.defineProperty(file, 'webkitRelativePath', { value: wrapper + '/' + source.path });
                    transfer.items.add(file);
                }
                const input = document.querySelector('.loom-local-importer [data-local-import="folder"]');
                input.files = transfer.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }, { files: aFiles, wrapper: 'caller-folder' });
            directorySelection = 'browser FileList/DataTransfer fallback; CDP directory unavailable: ' + selectionError;
        }
        await idle('directory package validation settles');
        const folderPreview = await panel();
        check('directory input previews a dependent package without executing it', !folderPreview.error && folderPreview.install
            && folderPreview.preview.includes(A) && folderPreview.preview.includes(B)
            && !Object.hasOwn(folderPreview.modules, A), { ...folderPreview, directorySelection });
        const aInstalled = await install(A, '1.0.0');
        check('explicit folder install activates the dependent caller', aInstalled.state === 'active' && aInstalled.expected, aInstalled);
        const composed = await call();
        check('folder caller composes the ZIP provider using context.call', composed.success && composed.data.value === 7
            && composed.data.asset === asset && composed.data.cycle, composed);
        const persisted = await records();
        check('real IndexedDB commits complete package bytes and stable entries', persisted.length === 3
            && persisted.every(record => record.enabled && record.bytes && record.entry === 'index.js'
                && /^sha256:[0-9a-f]{64}$/.test(record.hash) && record.byteLength > 0)
            && persisted.find(record => record.id === B)?.fileCount === b1.length, persisted);
        const sources = await page(ids => ({
            manual: (window.Loom.getState('loom-ui', 'installedExtensions') ?? [])
                .filter(entry => ids.includes(entry.id) || String(entry.entry).startsWith('blob:')),
            shared: window.LoomUI.getInstalledExtensions().filter(entry => ids.includes(entry.id))
                .map(({ id, entry, providerId }) => ({ id, entry, providerId })),
        }), ids);
        check('temporary blob URLs never enter the URL installer list', sources.manual.length === 0
            && sources.shared.length === ids.length && ids.every(id => sources.shared.some(entry =>
                entry.id === id && entry.providerId === 'local-package' && entry.entry === 'index.js')), sources);

        await cdp.send('Page.reload', { ignoreCache: true });
        await cdp.waitFor(`return !Object.hasOwn(globalThis, ${JSON.stringify(probe)})
            && window.LoomUI?.isReady?.() === true;`, TIMEOUT, 'new page context after local package refresh');
        await ready();
        await cdp.waitFor(`return ${JSON.stringify(ids)}.every(id => window.Loom?.getExtensionState(id)?.state === 'active');`,
            TIMEOUT, 'all three local packages restored after refresh');
        const refreshed = await call();
        check('page refresh restores dependent ZIP and folder packages in dependency order', refreshed.success && refreshed.data.value === 7
            && refreshed.data.asset === asset, refreshed);
        const refreshedRecords = await records();
        check('page refresh retains persisted fingerprints and source bytes', refreshedRecords.length === 3
            && refreshedRecords.every(record => record.hash === persisted.find(before => before.id === record.id)?.hash && record.bytes), refreshedRecords);

        const refreshedAssets = await callAssets();
        check('390px refresh restores variable, template, concatenated and parent-relative resources', refreshedAssets.success
            && ['literal', 'variable', 'template', 'concatenated', 'parentLiteral', 'parentDynamic']
                .every(key => refreshedAssets.data[key] === asset), refreshedAssets);
        check('refresh restores exact static and dynamic binary and JavaScript resource bytes', refreshedAssets.success
            && refreshedAssets.data.binary.join(',') === '0,1,127,128,254,255'
            && refreshedAssets.data.binaryLiteral.join(',') === '0,1,127,128,254,255'
            && refreshedAssets.data.rawLiteral === rawResource && refreshedAssets.data.rawDynamic === rawResource, refreshedAssets);
        const refreshedAlternate = await callAssets('alternate', 'alternate');
        check('restored modules still resolve different resource paths on each runtime call', refreshedAlternate.success
            && ['variable', 'template', 'concatenated', 'parentDynamic'].every(key => refreshedAlternate.data[key] === asset + ' alternate')
            && refreshedAlternate.data.binary.join(',') === '255,254,128,127,1,0', refreshedAlternate);
        const refreshedRoot = await callRoot();
        const refreshedModules = await panel();
        check('390px refresh restores the native root-file package once from its saved bytes', refreshedRoot.success
            && refreshedRoot.data === F && refreshedModules.modules[F] === 1
            && refreshedRecords.find(record => record.id === F)?.hash === rootRecord?.hash, refreshedRoot);
        await cdp.send('Emulation.clearDeviceMetricsOverride');
        metricsChanged = false;

        await page(({ B, probe, permission }) => {
            globalThis[probe] = { client: window.Loom.createCapabilityClient(B) };
            window.Loom.setState(B, 'kept', { value: 'saved by user' });
            window.Loom.grantPermission(B, permission);
            return true;
        }, { B, probe, permission });
        const updatePreview = await selectZip(archives.v2);
        check('same-ID update preview is explicit and has not evaluated v2', !updatePreview.error && updatePreview.install
            && updatePreview.preview.includes('1.0.0 → 2.0.0') && !Object.hasOwn(updatePreview.modules, B + ':v2'), updatePreview);
        const updated = await install(B, '2.0.0');
        const updatedCall = await call();
        const updatedState = await keep();
        const replacedClient = await page(async ({ probe, B }) => ({ aborted: globalThis[probe].client.signal.aborted,
            call: await globalThis[probe].client.call(B, 'double', { value: 3 }, { contractVersion: 1 }) }), { probe, B });
        check('successful update replaces code and keeps business state and grants', updated.state === 'active' && updated.expected
            && updatedCall.success && updatedCall.data.value === 17 && updatedCall.data.version === 2
            && updatedState.state?.value === 'saved by user' && updatedState.grant, { updated, updatedCall, updatedState });
        check('update permanently invalidates the previous provider client', replacedClient.aborted
            && replacedClient.call.error?.code === 'CALLER_UNAVAILABLE', replacedClient);
        const failedPreview = await selectZip(archives.v3);
        check('failed candidate is still unevaluated during preview', !failedPreview.error && failedPreview.install
            && !Object.hasOwn(failedPreview.modules, B + ':v3'), failedPreview);
        await click(`${PANEL} [data-action="install"]`);
        await idle('failed activation rollback settles');
        const failed = await panel();
        const restored = await call();
        const restoredRecords = await records();
        const restoredState = await keep();
        check('failed v3 activation restores the v2 runtime, record, state and grants', failed.error
            && /intentional local-importer v3/.test(failed.status) && failed.modules[B + ':v3'] === 1
            && restored.success && restored.data.value === 17 && restored.data.version === 2
            && restoredRecords.find(record => record.id === B)?.version === '2.0.0'
            && restoredState.state?.value === 'saved by user' && restoredState.grant,
        { failed, restored, restoredRecords, restoredState });
        await click(`${PANEL} [data-action="cancel-preview"]`);
        const previousEntry = await page(id => window.Loom.getExtensionState(id)?.entry, B);
        await click(`${row(B)} [data-action="reload"]`);
        // The import tools' busy flag does not cover the shared list's actions.
        await cdp.waitFor(`const state = window.Loom.getExtensionState(${JSON.stringify(B)});
            return state?.state === 'active' && state.entry !== ${JSON.stringify(previousEntry)};`,
        TIMEOUT, 'saved package reload settles');
        const reloaded = await call();
        check('package reload uses the saved v2 bytes and restores its capability', reloaded.success && reloaded.data.value === 17, reloaded);

        const otherScope = JSON.stringify(['verify-other-account-' + suffix, suffix]);
        const isolation = await page(async ({ scope, otherScope, ids }) => {
            const { openPackageStore } = await import('/scripts/extensions/third-party/Loom/Loom%20UI/local-importer/storage.js');
            let other, empty;
            try {
                other = await openPackageStore({ scope: otherScope });
                empty = (await other.list()).length === 0;
                for (const id of ids) empty = empty && await other.get(id) === undefined;
            } finally {
                other?.close();
                await new Promise((resolve, reject) => {
                    const request = indexedDB.deleteDatabase('loom-local-importer-v1:' + otherScope);
                    request.onsuccess = resolve;
                    request.onerror = () => reject(request.error);
                    request.onblocked = () => reject(new Error('Temporary account database stayed open'));
                });
            }
            const key = 'loom-local-importer:' + scope;
            const locks = await navigator.locks.query();
            const competing = await navigator.locks.request(key, { mode: 'exclusive', ifAvailable: true }, lock => Boolean(lock));
            return { empty, held: locks.held.filter(lock => lock.name === key).map(lock => lock.mode), competing };
        }, { scope, otherScope, ids });
        check('a distinct account scope cannot read this account package records', isolation.empty, isolation);
        check('the active importer holds one exclusive account lock and rejects a competing manager', isolation.held.length === 1
            && isolation.held[0] === 'exclusive' && isolation.competing === false, isolation);

        await click(`${row(B)} [data-action="toggle"]`);
        await cdp.waitFor(`return !window.Loom.getExtensionState(${JSON.stringify(B)})
            && document.querySelector(${JSON.stringify(row(B) + ' [data-action="toggle"]')})?.dataset.enabled === 'false';`,
        TIMEOUT, 'local provider disable settles');
        const disabledCall = await call();
        const disabled = await page(({ A, B }) => ({ missing: window.Loom.getExtensionState(A)?.missingDependencies,
            provider: window.Loom.getExtensionState(B)?.state ?? null }), { A, B });
        check('disabling a local provider closes dependent capability availability', disabled.provider === null
            && disabled.missing?.includes(B) && !disabledCall.success && disabledCall.error?.code === 'PROVIDER_UNAVAILABLE', { disabled, disabledCall });
        await click(`${row(B)} [data-action="toggle"]`);
        await cdp.waitFor(`return window.Loom.getExtensionState(${JSON.stringify(B)})?.state === 'active'
            && document.querySelector(${JSON.stringify(row(B) + ' [data-action="toggle"]')})?.dataset.enabled === 'true';`,
        TIMEOUT, 'local provider enable settles');
        const enabledCall = await call();
        check('re-enabling the saved provider restores the dependent chain', enabledCall.success && enabledCall.data.value === 17, enabledCall);

        const beforeDisable = await page(({ B, probe }) => {
            globalThis[probe] = { client: window.Loom.createCapabilityClient(B) };
            return !globalThis[probe].client.signal.aborted;
        }, { B, probe });
        await page(async () => {
            const service = await import('/scripts/extensions/third-party/Loom/Loom%20UI/local-importer/index.js');
            service.stopInstallationManager(); return true;
        });
        await cdp.waitFor(`return !document.querySelector(${JSON.stringify(PANEL)})
            && ${JSON.stringify(ids)}.every(id => !window.Loom.getExtensionState(id))
            && !(await navigator.locks.query()).held.some(lock => lock.name === ${JSON.stringify('loom-local-importer:' + scope)});`,
        TIMEOUT, 'disabled importer releases its runtimes, panel and account lock');
        const retained = await records();
        const stoppedClient = await page(async ({ probe, B }) => ({ aborted: globalThis[probe].client.signal.aborted,
            call: await globalThis[probe].client.call(B, 'double', { value: 3 }, { contractVersion: 1 }) }), { probe, B });
        check('UI service shutdown releases the account lock and runtimes while retaining packages', beforeDisable && retained.length === 3
            && retained.every(record => record.enabled) && stoppedClient.aborted
            && stoppedClient.call.error?.code === 'CALLER_UNAVAILABLE',
        { retained, stoppedClient });
        await page(async () => {
            const service = await import('/scripts/extensions/third-party/Loom/Loom%20UI/local-importer/index.js');
            service.startInstallationManager({ getToolsTarget: () => document.getElementById('loom_installer_local_tools') });
            return true;
        });
        await ready();
        await cdp.waitFor(`return ${JSON.stringify(ids)}.every(id => window.Loom.getExtensionState(id)?.state === 'active');`,
            TIMEOUT, 'importer re-enable restores all three runtimes');
        const resumed = await call();
        const resumedState = await keep();
        check('UI service restart restores packages, state and grants', resumed.success
            && resumed.data.value === 17 && resumedState.state?.value === 'saved by user' && resumedState.grant,
        { resumed, resumedState });
    } catch (error) {
        check('probe completes without unexpected exceptions', false, error?.stack ?? String(error));
    } finally {
        if (owned) {
            const cleanupErrors = [];
            try {
                await cdp.waitFor('return Boolean(window.Loom && window.LoomUI?.isReady?.());', TIMEOUT, 'runtime available for local package cleanup');
                await page(async () => {
                    const service = await import('/scripts/extensions/third-party/Loom/Loom%20UI/local-importer/index.js');
                    service.startInstallationManager({ getToolsTarget: () => document.getElementById('loom_installer_local_tools') });
                    return true;
                });
                await ready();
                for (const id of ids) {
                    const exists = await page(id => [...document.querySelectorAll('.loom-local-importer [data-package-id]')]
                        .some(row => row.dataset.packageId === id), id);
                    if (exists) {
                        await click(`${row(id)} [data-action="remove"]`);
                        await cdp.waitFor(`return !document.querySelector(${JSON.stringify(row(id))});`,
                            TIMEOUT, 'run-owned package removal settles');
                        const remained = await page(id => Boolean(window.Loom.getExtensionState(id))
                            || [...document.querySelectorAll('.loom-local-importer [data-package-id]')].some(row => row.dataset.packageId === id), id);
                        if (remained) cleanupErrors.push(id + ': panel removal left a package or runtime');
                    }
                }
                const left = scope ? await records() : [];
                const residue = await page(({ ids, B, permission }) => {
                    const data = window.SillyTavern.getContext().extensionSettings.__loom ?? {};
                    return { runtime: ids.filter(id => window.Loom.getExtensionState(id)),
                        state: ids.filter(id => Object.hasOwn(data.state ?? {}, id)),
                        grant: window.Loom.checkPermission(B, permission),
                        manual: window.LoomUI.getInstalledExtensions().filter(entry => ids.includes(entry.id)) };
                }, { ids, B, permission });
                check('panel removal cleans all run-owned package bytes, runtimes, business state and grants', cleanupErrors.length === 0
                    && left.length === 0 && residue.runtime.length === 0 && residue.state.length === 0
                    && !residue.grant && residue.manual.length === 0, { cleanupErrors, left, residue });
            } catch (error) { check('run-owned local package cleanup completes', false, error?.stack ?? String(error)); }
        }
        try {
            await page(({ marker, probe }) => { delete globalThis[marker]; delete globalThis[probe]; return true; }, { marker, probe });
            if (interception) await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false });
        } catch (error) { check('native chooser interception and probe globals are released', false, error.message); }
        if (metricsChanged) {
            try { await cdp.send('Emulation.clearDeviceMetricsOverride'); }
            catch (error) { check('mobile viewport override is released', false, error.message); }
        }
        if (tempRoot) {
            try {
                // Resolve and verify the exact run-created directory before deletion.
                const actual = await realpath(tempRoot);
                if (resolve(actual) !== resolve(tempRoot) || dirname(actual) !== tempParent
                    || !basename(actual).startsWith(`loom-local-importer-${suffix}-`)) {
                    throw new Error('Refusing to remove a path outside the run-created fixture directory');
                }
                await rm(actual, { recursive: true, force: true });
                check('only the verified run-owned temporary fixtures are removed', true);
            } catch (error) { check('run-owned temporary fixture cleanup completes', false, error.message); }
        }
    }
    return { checks, directorySelection, missingDirectorySelection, deniedPermissions };
}
