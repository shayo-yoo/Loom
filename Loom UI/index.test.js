import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { installDomFixture } from './dom-fixture.js';

const WRITE_PERMISSION = 'host.settings.write';
const TEMP_PREFIX = 'loom-ui-retention-';

/** Real modules run through Core's loader; only browser/host I/O is substituted. */
function moduleSource(revision = 'original', metadata = {}) {
    return `export default {
        ...${JSON.stringify(metadata)},
        activate({ id }) {
            const runtime = globalThis.Loom;
            runtime.setState(id, 'activations', (runtime.getState(id, 'activations') ?? 0) + 1);
            runtime.setState(id, 'revision', ${JSON.stringify(revision)});
            runtime.registerCapability(id, {
                id: 'read-activations', name: 'Read activation count',
                input: { type: 'null' }, output: { type: 'integer' },
                execute: () => runtime.getState(id, 'activations'),
            });
            runtime.subscribe(id, id + ':tick', () => {
                runtime.setState(id, 'ticks', (runtime.getState(id, 'ticks') ?? 0) + 1);
            });
            runtime.requestPermission(id, ${JSON.stringify(WRITE_PERMISSION)});
        },
    };`;
}

describe('UI facade with real Core and Host persistence', { concurrency: false }, () => {
    let dom;
    let runtime;
    let ui;
    let directory;
    let context;
    let saves = 0;
    let indexEntries = [];
    let objectUrlCounter = 0;
    const manifests = new Map();
    const managedIds = new Set();
    const activeObjectUrls = new Set();
    const previousGlobals = new Map();
    const previousUrlMethods = new Map();

    const persistedState = id => context.extensionSettings.__loom?.state?.[id];
    const persistedGrants = id => context.extensionSettings.__loom?.grants
        ?.find(entry => entry.extensionId === id)?.permissions ?? [];
    const requestsFor = id => runtime.listPermissionRequests().filter(request => request.extensionId === id);

    async function makePackage(id, { bundled = false } = {}) {
        managedIds.add(id);
        const metadata = {
            id, name: id, version: '1.0.0', content: `${id}:original`,
            permissions: [WRITE_PERMISSION],
        };
        const entry = pathToFileURL(join(directory, `${id}.mjs`)).href;
        await writeFile(new URL(entry), moduleSource('original', metadata));
        if (bundled) {
            const manifest = `https://loom.test/${id}/manifest.json`;
            manifests.set(manifest, metadata);
            indexEntries.push({ id, name: id, entry, manifest });
        } else {
            assert.equal(await ui.installExtension(entry), entry);
        }
        return entry;
    }

    function approveWrite(id) {
        const requests = requestsFor(id);
        assert.equal(requests.length, 1, 'first activation asks for explicit approval');
        assert.equal(requests[0].permission, WRITE_PERMISSION);
        assert.equal(runtime.resolvePermissionRequest(requests[0].id, { approved: true }).status, 'granted');
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);
    }

    async function assertAuthorized(id) {
        assert.equal(runtime.checkPermission(id, WRITE_PERMISSION), true);
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);
        assert.deepEqual(requestsFor(id), [], 'unchanged content does not prompt again');
        const result = await runtime.executeCapability('loom-host', 'settings.set', {
            key: 'integration-check', value: runtime.getState(id, 'activations'),
        }, { caller: id });
        assert.equal(result.success, true, JSON.stringify(result));
        assert.equal(context.extensionSettings[id]['integration-check'], runtime.getState(id, 'activations'));
    }

    async function assertActive(id, activations, savedValue) {
        assert.equal(runtime.getExtensionState(id)?.state, 'active');
        assert.equal(runtime.getState(id, 'activations'), activations);
        assert.deepEqual(runtime.getState(id, 'saved'), savedValue);
        assert.deepEqual(persistedState(id).saved, savedValue);
        const result = await runtime.executeCapability(id, 'read-activations');
        assert.equal(result.success, true, JSON.stringify(result));
        assert.equal(result.data, activations);
        assert.equal(runtime.listEvents().find(event => event.name === `${id}:tick`)?.count, 1,
            'temporary unloading must release the previous listener before reactivation');
        await assertAuthorized(id);
    }

    async function assertUnregistered(id, expectedSnapshot) {
        assert.equal(runtime.getExtensionState(id), null);
        assert.deepEqual(runtime.listCapabilities(id), []);
        assert.equal(runtime.listEvents().some(event => event.name === `${id}:tick`), false);
        assert.deepEqual(requestsFor(id), []);
        assert.equal(runtime.checkPermission(id, WRITE_PERMISSION), false, 'retained grants are not live access');
        assert.deepEqual(persistedState(id), expectedSnapshot);
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);
        const result = await runtime.executeCapability('loom-host', 'settings.set', {
            key: 'disabled-write', value: true,
        }, { caller: id });
        assert.equal(result.error?.code, 'CALLER_NOT_FOUND');
        assert.equal(context.extensionSettings[id]?.['disabled-write'], undefined);
    }

    async function assertFresh(id) {
        assert.equal(runtime.getExtensionState(id)?.state, 'active');
        assert.equal(runtime.getState(id, 'activations'), 1);
        assert.equal(runtime.getState(id, 'saved'), undefined, 'deleted state must not return from retention');
        assert.equal(persistedState(id).saved, undefined);
        assert.deepEqual(runtime.listPermissions(id), []);
        assert.deepEqual(persistedGrants(id), []);
        assert.equal(requestsFor(id).length, 1, 'a fresh install needs approval again');
        const result = await runtime.executeCapability('loom-host', 'settings.set', {
            key: 'unapproved-write', value: true,
        }, { caller: id });
        assert.equal(result.error?.code, 'PERMISSION_DENIED');
        assert.equal(context.extensionSettings[id]?.['unapproved-write'], undefined);
    }

    before(async () => {
        for (const key of ['Loom', 'LoomUI', 'SillyTavern', 'jQuery', 'fetch', 'Blob']) {
            previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        }
        for (const key of ['createObjectURL', 'revokeObjectURL']) {
            previousUrlMethods.set(key, Object.getOwnPropertyDescriptor(URL, key));
        }
        dom = installDomFixture();
        document.getElementById = id => document.querySelector(`#${id}`);
        for (const id of ['loom_extension_button', 'loom_settings_entry']) {
            const placeholder = document.createElement('div');
            placeholder.id = id;
            document.body.append(placeholder);
        }

        context = { extensionSettings: {}, saveSettingsDebounced() { saves += 1; } };
        globalThis.SillyTavern = { getContext: () => context };
        const ready = [];
        globalThis.jQuery = callback => ready.push(callback);
        globalThis.fetch = async input => {
            const url = String(input);
            if (url === new URL('../extensions/index.json', import.meta.url).href) {
                return { ok: true, json: async () => ({ extensions: structuredClone(indexEntries) }) };
            }
            if (manifests.has(url)) {
                return { ok: true, json: async () => structuredClone(manifests.get(url)) };
            }
            throw new Error(`Unexpected integration-test fetch: ${url}`);
        };

        // Node imports data: modules but not browser blob: URLs. Preserve the
        // actual source and give every run a fresh module URL, like the browser.
        const NativeBlob = globalThis.Blob;
        globalThis.Blob = class ModuleBlob extends NativeBlob {
            constructor(parts, options) {
                super(parts, options);
                this.moduleSource = parts.join('');
            }
        };
        URL.createObjectURL = blob => {
            const url = `data:text/javascript;base64,${Buffer.from(blob.moduleSource).toString('base64')}#run-${++objectUrlCounter}`;
            activeObjectUrls.add(url);
            return url;
        };
        URL.revokeObjectURL = url => activeObjectUrls.delete(url);

        directory = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
        await import('./index.js');
        runtime = globalThis.Loom;
        assert.equal(runtime.getExtensionState('loom-host')?.state, 'unmanaged');
        assert.equal(runtime.getRuntimeInfo().stateStoreAttached, true);
        assert.equal(runtime.getRuntimeInfo().permissionStoreAttached, true);
        // Host also registers a ready callback. Only initialize the UI entry.
        assert.equal(ready.at(-1)?.name, 'initialize');
        ready.at(-1)();
        ui = globalThis.LoomUI;
        await setImmediate();
        assert.equal(ui.isReady(), true);
        assert.deepEqual(ui.getInstallProblems(), []);
    });

    afterEach(async () => {
        if (!ui) return;
        for (const script of ui.listScripts()) await ui.deleteScript(script.id);
        for (const entry of ui.getInstalledExtensions().filter(entry => !entry.bundled)) {
            await ui.uninstallExtension(entry.id || entry.entry);
        }
        indexEntries = [];
        for (const id of managedIds) runtime.unloadExtension(id);
        managedIds.clear();
        manifests.clear();
        await ui.rescanExtensions();
        assert.deepEqual(ui.getInstallProblems(), []);
        assert.equal(activeObjectUrls.size, 0, 'every script import revokes its object URL');
    });

    after(async () => {
        try {
            if (runtime) {
                for (const extension of runtime.listExtensions()) runtime.unloadExtension(extension.id);
                runtime.setStateStore(null);
                runtime.setPermissionStore(null);
            }
            if (directory) {
                assert.equal(dirname(directory), resolve(tmpdir()));
                assert.equal(basename(directory).startsWith(TEMP_PREFIX), true);
                await rm(directory, { recursive: true, force: true });
            }
            assert.ok(saves > 0, 'the real Host adapter must flush settings during these operations');
        } finally {
            dom?.uninstall();
            for (const [key, descriptor] of previousGlobals) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else delete globalThis[key];
            }
            for (const [key, descriptor] of previousUrlMethods) {
                if (descriptor) Object.defineProperty(URL, key, descriptor);
                else delete URL[key];
            }
        }
    });

    test('package disable, repeated disable, enable and reload retain data without another consent', async () => {
        const id = 'ui-retention-package';
        await makePackage(id);
        approveWrite(id);
        const saved = { selection: ['one', 'two'], page: 3 };
        runtime.setState(id, 'saved', saved);
        await runtime.emit(`${id}:tick`);
        const snapshot = structuredClone(persistedState(id));

        assert.equal(await ui.setExtensionEnabled(id, false), false);
        await assertUnregistered(id, snapshot);
        assert.equal(await ui.setExtensionEnabled(id, false), false);
        await ui.rescanExtensions();
        await assertUnregistered(id, snapshot);
        assert.equal(runtime.getState('loom-ui', 'disabledExtensions').includes(id), true);

        // An unrelated grant save must include the disabled package's pending grants.
        runtime.grantPermission('loom-ui', 'integration.unrelated');
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);
        runtime.revokePermission('loom-ui', 'integration.unrelated');
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);

        assert.equal(await ui.setExtensionEnabled(id, true), true);
        await assertActive(id, 2, saved);
        assert.equal(runtime.getState(id, 'ticks'), 1);
        assert.equal(runtime.getState('loom-ui', 'disabledExtensions').includes(id), false);
        await ui.reloadExtension(id);
        await assertActive(id, 3, saved);
        assert.equal(runtime.getState(id, 'ticks'), 1);
        assert.deepEqual(ui.getInstallProblems(), []);
    });

    test('rescanning an inactive bundled package preserves state and approvals during re-import', async () => {
        const id = 'ui-retention-bundled';
        await makePackage(id, { bundled: true });
        assert.deepEqual(await ui.rescanExtensions(), [id]);
        approveWrite(id);
        const saved = { filter: 'retained' };
        runtime.setState(id, 'saved', saved);
        assert.equal(runtime.deactivateExtension(id).state, 'inactive');
        const activations = runtime.getState(id, 'activations');

        assert.deepEqual(await ui.rescanExtensions(), [id]);
        await assertActive(id, activations + 1, saved);
        // A second scan skips an active package instead of activating it twice.
        await ui.rescanExtensions();
        await assertActive(id, activations + 1, saved);
        assert.deepEqual(ui.getInstallProblems(), []);
    });

    test('uninstalling a disabled package clears retained state and grants before reinstall', async () => {
        const id = 'ui-retention-uninstall';
        const entry = await makePackage(id);
        approveWrite(id);
        runtime.setState(id, 'saved', { remove: 'this' });
        await ui.setExtensionEnabled(id, false);
        assert.equal(runtime.getExtensionState(id), null);
        assert.ok(persistedState(id));
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);

        assert.equal(await ui.uninstallExtension(id), entry);
        assert.equal(persistedState(id), undefined);
        assert.deepEqual(persistedGrants(id), []);
        assert.equal(ui.getInstalledExtensions().some(extension => extension.id === id), false);
        assert.equal(runtime.getState('loom-ui', 'disabledExtensions').includes(id), false);
        assert.equal(await ui.installExtension(entry), entry);
        await assertFresh(id);
        await ui.uninstallExtension(id);
        assert.equal(persistedState(id), undefined);
        assert.deepEqual(requestsFor(id), []);
    });

    test('script enable and same or changed source updates retain state and ID-scoped grants', async () => {
        const source = moduleSource();
        const id = await ui.saveScript('Retention script', source);
        approveWrite(id);
        const saved = { draft: 'keep me' };
        runtime.setState(id, 'saved', saved);
        const originalHash = runtime.listExtensions().find(extension => extension.id === id).contentHash;
        const snapshot = structuredClone(persistedState(id));

        assert.equal(await ui.setScriptEnabled(id, false), false);
        await assertUnregistered(id, snapshot);
        assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).enabled, false);
        assert.equal(await ui.setScriptEnabled(id, true), true);
        await assertActive(id, 2, saved);
        assert.equal(await ui.updateScript(id, source), id);
        await assertActive(id, 3, saved);
        assert.equal(runtime.listExtensions().find(extension => extension.id === id).contentHash, originalHash);

        const changedSource = moduleSource('edited');
        assert.equal(await ui.updateScript(id, changedSource), id);
        assert.notEqual(runtime.listExtensions().find(extension => extension.id === id).contentHash, originalHash);
        assert.equal(runtime.getState(id, 'revision'), 'edited');
        // Existing grants are keyed by extension ID; this change does not add
        // fingerprint-bound authorization or revoke approvals when source changes.
        await assertActive(id, 4, saved);
        assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).source, changedSource);
    });

    test('deleting a disabled script clears retained data even though its runtime ID is unknown', async () => {
        const name = 'Delete retention script';
        const source = moduleSource();
        const id = await ui.saveScript(name, source);
        approveWrite(id);
        runtime.setState(id, 'saved', { remove: 'script data' });
        await ui.setScriptEnabled(id, false);
        assert.equal(runtime.getExtensionState(id), null);
        assert.ok(persistedState(id));

        assert.equal(await ui.deleteScript(id), id);
        assert.equal(persistedState(id), undefined);
        assert.deepEqual(persistedGrants(id), []);
        assert.equal(ui.listScripts().some(script => script.id === id), false);
        assert.equal(runtime.getState('loom-ui', 'scripts').some(script => script.id === id), false);
        assert.equal(await ui.saveScript(name, source), id, 'reuse the deleted ID to detect stale retained data');
        await assertFresh(id);
        assert.deepEqual(ui.getInstallProblems(), []);
    });
});
