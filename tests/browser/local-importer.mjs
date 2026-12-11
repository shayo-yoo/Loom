import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const PANEL = '.loom-local-importer';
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

function providerFiles(id, marker, permission, asset, version = 1, overrides = {}) {
    const manifest = { id, name: 'Local ZIP provider', version: `${version}.0.0`, author: 'browser-verifier',
        entry: 'index.js', dependencies: [], permissions: [permission], ...overrides };
    return [
        { path: 'manifest.json', data: JSON.stringify(manifest) },
        { path: 'index.js', data: `import * as core from '@loom/core';
import { double } from './helpers/math.js';
import { cycleReady } from './helpers/cycle.js';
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
    });`}
} };
` },
        { path: 'helpers/math.js', data: "import { multiplier } from './cycle.js';\nexport function double(value) { return value * multiplier(); }\n" },
        { path: 'helpers/cycle.js', data: "import { double } from './math.js';\nexport function multiplier() { return 2; }\nexport function cycleReady() { return typeof double === 'function'; }\n" },
        { path: 'assets/message.txt', data: asset },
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

/**
 * Real Chrome acceptance of the bundled ordinary importer. ZIP uses its native
 * input through CDP. Directory selection first tries Chrome's directory support;
 * a clearly reported FileList fallback still traverses the real panel handler.
 * No model requests, host files API, private session hooks or settings overwrite.
 */
export async function probeLocalImporter(cdp, assertThat, runId) {
    const suffix = String(runId).replace(/[^a-z0-9-]/gi, '').toLowerCase();
    if (!suffix) throw new Error('A non-empty browser run ID is required.');
    const B = `verify-local-b-${suffix}`, A = `verify-local-a-${suffix}`;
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
    const row = id => `${PANEL} [data-package-id=${JSON.stringify(id)}]`;
    const deniedPermissions = [];
    let tempRoot, tempParent, interception = false, owned = false;
    let directorySelection = 'not attempted';
    let scope = null;

    async function settlePermissions() {
        const denied = await page(async ({ A, B }) => {
            // This isolated acceptance needs no host grants. Use the public deny
            // path, never CSS/DOM removal, so the real consent UI can close.
            const response = await fetch('/scripts/extensions/third-party/Loom/extensions/index.json');
            if (!response.ok) throw new Error('Cannot identify bundled permission owners');
            const index = await response.json();
            const known = new Set(['loom-ui', 'loom-host', A, B, ...index.extensions.map(entry => entry.id)]);
            return window.Loom.listPermissionRequests().filter(request => known.has(request.extensionId))
                .map(request => window.Loom.resolvePermissionRequest(request.id, { approved: false }));
        }, { A, B });
        deniedPermissions.push(...denied);
        await cdp.waitFor(`const denied = ${JSON.stringify(denied.map(request => request.requestId))};
            return !window.Loom.listPermissionRequests().some(request => denied.includes(request.id));`, 5000,
        'unnecessary known test permission requests resolve through the normal deny API');
    }

    async function ready() {
        await cdp.waitFor(`return window.LoomUI?.isReady?.() === true
            && window.Loom?.getExtensionState('local-importer')?.state === 'active';`, TIMEOUT, 'bundled local importer active');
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
        await click(`${PANEL} [data-action="choose-${kind}"]`);
        const { root } = await cdp.send('DOM.getDocument', {});
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId,
            selector: `${PANEL} input[data-local-import="${kind}"]` });
        if (!nodeId) throw new Error('Native file input not found: ' + kind);
        await cdp.send('DOM.setFileInputFiles', { nodeId, files });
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
            const row = [...document.querySelectorAll('.loom-local-importer [data-package-id]')]
                .find(element => element.dataset.packageId === id);
            return { state: state?.state ?? null, error: state?.error ?? null, row: row?.textContent ?? '',
                expected: row?.textContent.includes(expectedVersion) ?? false };
        }, { id, expectedVersion });
    }
    async function call(id = A) {
        return page(({ id, provider }) => window.Loom.executeCapability(id, id === provider ? 'double' : 'compose',
            { value: 3 }, { contractVersion: 1 }), { id, provider: B });
    }
    async function records() {
        return page(async ({ scope, A, B }) => {
            const { openPackageStore } = await import('/scripts/extensions/third-party/Loom/extensions/local-importer/storage.js');
            const store = await openPackageStore({ scope });
            try {
                const found = (await store.list()).filter(record => record.id === A || record.id === B);
                return found.map(record => ({ id: record.id, version: record.manifest.version, enabled: record.enabled,
                    entry: record.manifest.entry, hash: record.contentHash, fileCount: record.files.length,
                    bytes: record.files.every(file => file.data instanceof Uint8Array),
                    asset: record.files.some(file => file.path === 'assets/message.txt'),
                    byteLength: record.byteLength }));
            } finally { store.close(); }
        }, { scope, A, B });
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
        const archives = { v1: join(tempRoot, 'provider-v1.zip'), v2: join(tempRoot, 'provider-v2.zip'),
            v3: join(tempRoot, 'provider-v3-fails.zip'), malformed: join(tempRoot, 'malformed.zip'),
            crc: join(tempRoot, 'corrupt-crc.zip'), missing: join(tempRoot, 'missing-entry.zip'),
            conflict: join(tempRoot, 'id-conflict.zip') };
        for (const [key, files] of [['v1', b1], ['v2', b2], ['v3', b3]]) await writeFile(archives[key], makeZip(files));
        await writeFile(archives.malformed, Buffer.from('not a ZIP archive'));
        await writeFile(archives.crc, makeZip(b1, { corrupt: true }));
        await writeFile(archives.missing, makeZip(providerFiles(B, marker, permission, asset, 1, { entry: 'missing.js' })));
        await writeFile(archives.conflict, makeZip(providerFiles('hello-loom', marker, permission, asset)));
        const folder = join(tempRoot, 'caller-folder');
        for (const file of aFiles) {
            const path = join(folder, ...file.path.split('/'));
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, bytes(file.data));
        }

        await ready();
        const initial = await page(async ({ A, B, probe }) => {
            const response = await fetch('/api/users/me', { credentials: 'same-origin' });
            if (!response.ok) throw new Error('Account lookup failed: ' + response.status);
            const user = await response.json();
            if (typeof user.handle !== 'string' || user.created === undefined) throw new Error('Account scope unavailable');
            const root = document.querySelector('.loom-local-importer');
            globalThis[probe] = { events: [] };
            for (const kind of ['zip', 'folder']) root.querySelector(`[data-local-import="${kind}"]`)
                .addEventListener('change', event => globalThis[probe].events.push({ kind, trusted: event.isTrusted,
                    count: event.target.files.length, relative: [...event.target.files].map(file => file.webkitRelativePath) }));
            return { scope: JSON.stringify([user.handle, String(user.created)]),
                collision: [A, B].some(id => window.Loom.getExtensionState(id)
                    || [...root.querySelectorAll('[data-package-id]')].some(row => row.dataset.packageId === id)),
                indexed: (await (await fetch('/scripts/extensions/third-party/Loom/extensions/index.json')).json())
                    .extensions.some(entry => entry.id === 'local-importer'),
                zip: root.querySelector('[data-local-import="zip"]').type === 'file',
                folder: root.querySelector('[data-local-import="folder"]').hasAttribute('webkitdirectory'),
                importer: window.Loom.getExtensionState('local-importer')?.state };
        }, { A, B, probe });
        scope = initial.scope;
        check('bundled ordinary importer mounts real ZIP and directory inputs', initial.indexed && initial.importer === 'active'
            && initial.zip && initial.folder, { ...initial, deniedPermissions });
        if (!check('run-owned package IDs do not collide with existing sources', !initial.collision)) return { checks, directorySelection, deniedPermissions };
        owned = true;
        await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
        interception = true;

        for (const [key, expected] of [['malformed', /ZIP/i], ['crc', /CRC|checksum/i],
            ['missing', /entry.*exist|入口/i], ['conflict', /ID|其他安装来源/]]) {
            const result = await selectZip(archives[key]);
            check(`${key} ZIP is rejected in preview without executing code`, result.error && !result.install
                && expected.test(result.status) && Object.keys(result.modules).length === 0, result);
        }
        const preview = await selectZip(archives.v1);
        check('wrapped deflated ZIP previews manifest, files and fingerprint without executing', !preview.error && preview.install
            && preview.preview.includes(B) && preview.preview.includes('helpers/cycle.js')
            && preview.preview.includes('assets/message.txt') && preview.preview.includes('sha256:')
            && Object.keys(preview.modules).length === 0, preview);
        const selected = await page(probe => globalThis[probe].events, probe);
        check('ZIP chooser follows the native input change chain', selected.length >= 5
            && selected.every(event => event.kind === 'zip' && event.trusted && event.count === 1), selected);
        const bInstalled = await install(B, '1.0.0');
        check('explicit ZIP install activates the ordinary provider', bInstalled.state === 'active' && bInstalled.expected, bInstalled);
        const provided = await call(B);
        check('relative cyclic modules and new URL asset execute through the public capability', provided.success
            && provided.data.value === 6 && provided.data.version === 1 && provided.data.asset === asset && provided.data.cycle, provided);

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
        check('real IndexedDB commits complete package bytes and stable entries', persisted.length === 2
            && persisted.every(record => record.enabled && record.bytes && record.entry === 'index.js'
                && /^sha256:[0-9a-f]{64}$/.test(record.hash) && record.byteLength > 0)
            && persisted.find(record => record.id === B)?.fileCount === b1.length, persisted);
        const manual = await page(({ A, B }) => window.LoomUI.getInstalledExtensions().filter(entry => [A, B].includes(entry.id)), { A, B });
        check('temporary blob URLs never enter the URL installer list', manual.length === 0, manual);

        await cdp.send('Page.reload', { ignoreCache: true });
        await cdp.waitFor(`return !Object.hasOwn(globalThis, ${JSON.stringify(probe)})
            && window.LoomUI?.isReady?.() === true;`, TIMEOUT, 'new page context after local package refresh');
        await ready();
        await cdp.waitFor(`return window.Loom?.getExtensionState(${JSON.stringify(A)})?.state === 'active'
            && window.Loom?.getExtensionState(${JSON.stringify(B)})?.state === 'active';`, TIMEOUT, 'both local packages restored after refresh');
        const refreshed = await call();
        check('page refresh restores both IDB packages in dependency order', refreshed.success && refreshed.data.value === 7
            && refreshed.data.asset === asset, refreshed);
        const refreshedRecords = await records();
        check('page refresh retains persisted fingerprints and source bytes', refreshedRecords.length === 2
            && refreshedRecords.every(record => record.hash === persisted.find(before => before.id === record.id)?.hash && record.bytes), refreshedRecords);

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
        await click(`${row(B)} [data-action="reload"]`);
        await idle('saved package reload settles');
        const reloaded = await call();
        check('package reload uses the saved v2 bytes and restores its capability', reloaded.success && reloaded.data.value === 17, reloaded);

        const otherScope = JSON.stringify(['verify-other-account-' + suffix, suffix]);
        const isolation = await page(async ({ scope, otherScope, B, A }) => {
            const { openPackageStore } = await import('/scripts/extensions/third-party/Loom/extensions/local-importer/storage.js');
            let other, empty;
            try {
                other = await openPackageStore({ scope: otherScope });
                empty = (await other.list()).length === 0 && await other.get(B) === undefined && await other.get(A) === undefined;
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
        }, { scope, otherScope, B, A });
        check('a distinct account scope cannot read this account package records', isolation.empty, isolation);
        check('the active importer holds one exclusive account lock and rejects a competing manager', isolation.held.length === 1
            && isolation.held[0] === 'exclusive' && isolation.competing === false, isolation);

        await click(`${row(B)} [data-action="toggle"]`);
        await idle('local provider disable settles');
        const disabledCall = await call();
        const disabled = await page(({ A, B }) => ({ missing: window.Loom.getExtensionState(A)?.missingDependencies,
            provider: window.Loom.getExtensionState(B)?.state ?? null }), { A, B });
        check('disabling a local provider closes dependent capability availability', disabled.provider === null
            && disabled.missing?.includes(B) && !disabledCall.success && disabledCall.error?.code === 'PROVIDER_UNAVAILABLE', { disabled, disabledCall });
        await click(`${row(B)} [data-action="toggle"]`);
        await idle('local provider enable settles');
        const enabledCall = await call();
        check('re-enabling the saved provider restores the dependent chain', enabledCall.success && enabledCall.data.value === 17, enabledCall);

        const beforeDisable = await page(({ B, probe }) => {
            globalThis[probe] = { client: window.Loom.createCapabilityClient(B) };
            return !globalThis[probe].client.signal.aborted;
        }, { B, probe });
        await page(async () => { await window.LoomUI.setExtensionEnabled('local-importer', false); return true; });
        await cdp.waitFor(`return !document.querySelector(${JSON.stringify(PANEL)})
            && !window.Loom.getExtensionState(${JSON.stringify(A)}) && !window.Loom.getExtensionState(${JSON.stringify(B)})
            && !(await navigator.locks.query()).held.some(lock => lock.name === ${JSON.stringify('loom-local-importer:' + scope)});`,
        TIMEOUT, 'disabled importer releases its runtimes, panel and account lock');
        const retained = await records();
        const stoppedClient = await page(async ({ probe, B }) => ({ aborted: globalThis[probe].client.signal.aborted,
            call: await globalThis[probe].client.call(B, 'double', { value: 3 }, { contractVersion: 1 }) }), { probe, B });
        check('importer disable releases the account lock and runtime while retaining packages', beforeDisable && retained.length === 2
            && retained.every(record => record.enabled) && stoppedClient.aborted
            && stoppedClient.call.error?.code === 'CALLER_UNAVAILABLE',
        { retained, stoppedClient });
        await page(async () => { await window.LoomUI.setExtensionEnabled('local-importer', true); return true; });
        await ready();
        await cdp.waitFor(`return window.Loom.getExtensionState(${JSON.stringify(A)})?.state === 'active'
            && window.Loom.getExtensionState(${JSON.stringify(B)})?.state === 'active';`, TIMEOUT, 'importer re-enable restores both runtimes');
        const resumed = await call();
        const resumedState = await keep();
        check('importer re-enable reacquires its session and restores packages, state and grants', resumed.success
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
                    if ((window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('local-importer')) {
                        await window.LoomUI.setExtensionEnabled('local-importer', true);
                    }
                    return true;
                });
                await ready();
                for (const id of [A, B]) {
                    const exists = await page(id => [...document.querySelectorAll('.loom-local-importer [data-package-id]')]
                        .some(row => row.dataset.packageId === id), id);
                    if (exists) {
                        await click(`${row(id)} [data-action="remove"]`);
                        await idle('run-owned package removal settles');
                        const remained = await page(id => Boolean(window.Loom.getExtensionState(id))
                            || [...document.querySelectorAll('.loom-local-importer [data-package-id]')].some(row => row.dataset.packageId === id), id);
                        if (remained) cleanupErrors.push(id + ': panel removal left a package or runtime');
                    }
                }
                const left = scope ? await records() : [];
                const residue = await page(({ A, B, permission }) => {
                    const data = window.SillyTavern.getContext().extensionSettings.__loom ?? {};
                    return { runtime: [A, B].filter(id => window.Loom.getExtensionState(id)),
                        state: [A, B].filter(id => Object.hasOwn(data.state ?? {}, id)),
                        grant: window.Loom.checkPermission(B, permission),
                        manual: window.LoomUI.getInstalledExtensions().filter(entry => [A, B].includes(entry.id)) };
                }, { A, B, permission });
                check('panel removal cleans all run-owned package bytes, runtimes, business state and grants', cleanupErrors.length === 0
                    && left.length === 0 && residue.runtime.length === 0 && residue.state.length === 0
                    && !residue.grant && residue.manual.length === 0, { cleanupErrors, left, residue });
            } catch (error) { check('run-owned local package cleanup completes', false, error?.stack ?? String(error)); }
        }
        try {
            await page(({ marker, probe }) => { delete globalThis[marker]; delete globalThis[probe]; return true; }, { marker, probe });
            if (interception) await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false });
        } catch (error) { check('native chooser interception and probe globals are released', false, error.message); }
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
    return { checks, directorySelection, deniedPermissions };
}
