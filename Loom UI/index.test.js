import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { installDomFixture } from './dom-fixture.js';
import { registerInstallationProvider } from './installer.js';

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

    async function makePackage(id, { bundled = false, dependencies = [] } = {}) {
        managedIds.add(id);
        const metadata = {
            id, name: id, version: '1.0.0', content: `${id}:original`,
            permissions: [WRITE_PERMISSION], dependencies,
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
        context.extensionSettings.__loom = { state: { 'loom-ui': {
            scripts: [{ id: 'script-boot-provider', name: 'Boot provider', enabled: true, source: moduleSource('boot-script') }],
            disabledExtensions: ['ui-boot-disabled'],
        } } };
        await makePackage('ui-boot-consumer', { bundled: true, dependencies: ['ui-boot-provider'] });
        await makePackage('ui-boot-provider', { bundled: true, dependencies: ['script-boot-provider'] });
        await makePackage('ui-boot-disabled', { bundled: true });
        await import('./index.js');
        runtime = globalThis.Loom;
        assert.equal(runtime.getExtensionState('loom-host')?.state, 'unmanaged');
        assert.equal(runtime.getRuntimeInfo().stateStoreAttached, true);
        assert.equal(runtime.getRuntimeInfo().permissionStoreAttached, true);
        managedIds.add('ui-boot-unselected');
        runtime.loadExtension({ id: 'ui-boot-unselected', name: 'Unselected', version: '1.0.0',
            activate: () => { throw new Error('a selected boot must not start unrelated records'); } });
        // Host also registers a ready callback. Only initialize the UI entry.
        assert.equal(ready.at(-1)?.name, 'initialize');
        ready.at(-1)();
        ui = globalThis.LoomUI;
        const deadline = Date.now() + 5000;
        while (!ui.isReady() && Date.now() < deadline) {
            await new Promise(resolveReady => setTimeout(resolveReady, 5));
        }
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

    test('default boot registers script and package providers before dependency activation and respects selection', () => {
        for (const id of ['script-boot-provider', 'ui-boot-provider', 'ui-boot-consumer']) {
            assert.equal(runtime.getExtensionState(id)?.state, 'active', id);
            assert.equal(runtime.getState(id, 'activations'), 1, id);
            assert.deepEqual(runtime.getExtensionState(id).missingDependencies, []);
        }
        assert.equal(runtime.getExtensionState('ui-boot-disabled'), null);
        assert.equal(runtime.getExtensionState('ui-boot-unselected').state, 'loaded');
        assert.deepEqual(ui.getInstallProblems(), []);
        for (const method of ['describeCompositeComponent', 'updateCompositeComponent',
            'exportCompositeComponent', 'importCompositeComponent']) assert.equal(typeof ui[method], 'function', method);
    });

    test('local package entries join the shared installer list and use its lifecycle actions', async () => {
        const id = 'ui-local-provider-row';
        const calls = [];
        let enabled = true;
        const entry = { id, name: 'Local package row', version: '2.0.0', enabled, state: 'active',
            fileCount: 3, contentHash: 'sha256:example', permissions: ['host.chat.read'], dependencies: [] };
        const unregister = registerInstallationProvider({
            id: 'local-package-test', label: '离线包', list: () => [{ ...entry, enabled }],
            setEnabled: async (target, value) => { calls.push(['toggle', target, value]); enabled = value; },
            reload: async target => { calls.push(['reload', target]); },
            remove: async target => { calls.push(['remove', target]); },
        });
        try {
            const row = ui.getInstalledExtensions().find(item => item.id === id);
            assert.equal(row.providerId, 'local-package-test');
            assert.equal(row.fileCount, 3);
            assert.equal(row.contentHash, 'sha256:example');
            await ui.setExtensionEnabled(id, false);
            await ui.reloadExtension(id);
            await ui.uninstallExtension(id);
            assert.deepEqual(calls, [['toggle', id, false], ['reload', id], ['remove', id]]);
        } finally { unregister(); }
    });

    test('public UI directories omit local live metadata and return detached JSON data', async () => {
        const id = 'ui-public-catalog';
        managedIds.add(id);
        runtime.registerExtension({ id, name: 'Public catalog test' });
        ui.registerComponent(id, {
            id, name: 'Local builder component',
            props: {
                optional: 'string',
                plain: { type: 'object', default: { values: [1, 2] } },
                payload: { type: 'object', default: { callback: () => 42 } },
                stamp: { type: 'object', default: new Date(0) },
            },
            events: ['click'],
            mount: () => document.createElement('div'),
        });
        const view = ui.createView(id, {
            id, root: { component: id, on: { click: () => {} } },
        });
        const options = { caller: id, contractVersion: 1 };
        const components = await runtime.executeCapability('loom-ui', 'ui.components', null, options);
        assert.equal(components.success, true, JSON.stringify(components));
        assert.deepEqual(JSON.parse(JSON.stringify(components.data)), components.data);
        const publicProps = components.data.find(component => component.id === id).props;
        assert.equal(Object.hasOwn(publicProps.find(prop => prop.name === 'optional'), 'default'), false);
        assert.equal(publicProps.find(prop => prop.name === 'payload').defaultOmitted, true);
        assert.equal(publicProps.find(prop => prop.name === 'stamp').defaultOmitted, true);
        publicProps.find(prop => prop.name === 'plain').default.values.push(3);
        assert.deepEqual(ui.listComponents(id)[0].props.find(prop => prop.name === 'plain').default.values, [1, 2]);
        assert.equal(typeof ui.listComponents(id)[0].props.find(prop => prop.name === 'payload').default.callback, 'function');

        const views = await runtime.executeCapability('loom-ui', 'ui.views', null, options);
        assert.equal(views.success, true, JSON.stringify(views));
        assert.deepEqual(JSON.parse(JSON.stringify(views.data)), views.data);
        const root = views.data.find(entry => entry.id === id).root;
        assert.equal(Object.hasOwn(root, 'on'), false);
        assert.deepEqual(root.omittedProps, ['payload', 'stamp']);
        root.props.plain.values.push(9);
        assert.deepEqual(view.describe().props.plain.values, [1, 2]);
        assert.equal(typeof view.describe().props.payload.callback, 'function');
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

    test('package updates retain old grants but newly declared permissions stay closed across re-enable', async () => {
        const id = 'ui-permission-update';
        const added = 'integration.new-permission';
        const entry = await makePackage(id);
        approveWrite(id);
        const oldHash = runtime.listExtensions().find(extension => extension.id === id).contentHash;
        await writeFile(new URL(entry), moduleSource('updated', {
            id, name: id, version: '2.0.0', content: `${id}:updated`,
            permissions: [WRITE_PERMISSION, added],
        }));
        await ui.reloadExtension(id);
        assert.notEqual(runtime.listExtensions().find(extension => extension.id === id).contentHash, oldHash);
        assert.equal(runtime.checkPermission(id, WRITE_PERMISSION), true);
        assert.equal(runtime.checkPermission(id, added), false);
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION]);
        assert.deepEqual(requestsFor(id).map(request => request.permission), [added]);
        await ui.setExtensionEnabled(id, false);
        await ui.setExtensionEnabled(id, true);
        assert.equal(runtime.checkPermission(id, WRITE_PERMISSION), true);
        assert.equal(runtime.checkPermission(id, added), false);
        assert.deepEqual(requestsFor(id).map(request => request.permission), [added]);
        runtime.registerCapability(id, {
            id: 'new-permission', name: 'New gated calculation', permissions: [added],
            input: { type: 'null' }, output: { type: 'number' }, execute: () => 42,
        });
        assert.equal((await runtime.executeCapability(id, 'new-permission', null, { caller: id })).error?.code,
            'PERMISSION_DENIED');
        runtime.resolvePermissionRequest(requestsFor(id)[0].id, { approved: true });
        assert.deepEqual(await runtime.executeCapability(id, 'new-permission', null, { caller: id }),
            { success: true, data: 42 });
        assert.deepEqual(persistedGrants(id), [WRITE_PERMISSION, added].sort());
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

    test('saved scripts appear in the shared installed list and use its lifecycle actions', async () => {
        const id = await ui.saveScript('Shared script row', moduleSource());
        const row = ui.getInstalledExtensions().find(extension => extension.id === id);
        assert.equal(row.providerId, 'loom-script');
        assert.equal(row.originLabel, '脚本');
        assert.equal(row.enabled, true);
        assert.equal(row.state, 'active');

        assert.equal(await ui.setExtensionEnabled(id, false), false);
        assert.equal(ui.getInstalledExtensions().find(extension => extension.id === id).enabled, false);
        await ui.reloadExtension(id);
        assert.equal(runtime.getExtensionState(id).state, 'active');
        assert.equal(await ui.uninstallExtension(id), id);
        assert.equal(ui.getInstalledExtensions().some(extension => extension.id === id), false);
        assert.equal(ui.listScripts().some(script => script.id === id), false);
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
    test('rescans start reverse-ordered packages and recover only dependency failures', async () => {
        const consumer = 'ui-order-consumer';
        const provider = 'ui-order-provider';
        await makePackage(consumer, { bundled: true, dependencies: [provider] });
        await ui.rescanExtensions();
        assert.equal(runtime.getExtensionState(consumer).error.code, 'DEPENDENCY_MISSING');
        assert.equal(runtime.getState(consumer, 'activations'), undefined);
        await makePackage(provider, { bundled: true });
        await ui.rescanExtensions();
        assert.equal(runtime.getExtensionState(provider).state, 'active');
        assert.equal(runtime.getExtensionState(consumer).state, 'active');
        assert.equal(runtime.getState(consumer, 'activations'), 1);
        assert.deepEqual(ui.getInstallProblems(), []);

        const panel = document.createElement('div');
        panel.id = 'loom_extensions';
        document.body.append(panel);
        try {
            await ui.setExtensionEnabled(provider, false);
            await setImmediate();
            const degraded = runtime.getExtensionState(consumer);
            assert.equal(degraded.state, 'active');
            assert.deepEqual(degraded.missingDependencies, [provider]);
            assert.ok(panel.innerHTML.includes('依赖异常'));
            assert.ok(panel.innerHTML.includes(provider));
            await ui.setExtensionEnabled(provider, true);
            await setImmediate();
            assert.deepEqual(runtime.getExtensionState(consumer).missingDependencies, []);
            assert.equal(runtime.getState(consumer, 'activations'), 1, 'healthy active consumers are not rerun');
            assert.equal(panel.innerHTML.includes('依赖异常'), false);
        } finally {
            panel.remove();
        }
    });

    test('editing disabled script saves source without evaluating its top level or activation', async () => {
        const id = await ui.saveScript('Disabled edit', moduleSource());
        approveWrite(id);
        runtime.setState(id, 'saved', { draft: 'retained while disabled' });
        await ui.setScriptEnabled(id, false);
        const source = "globalThis.Loom.setState('loom-ui', 'disabled-evaluations', 1);\n" + moduleSource('disabled-edited');
        assert.equal(await ui.updateScript(id, source), id);
        assert.equal(runtime.getExtensionState(id), null);
        assert.equal(runtime.getState('loom-ui', 'disabled-evaluations'), undefined);
        const stored = runtime.getState('loom-ui', 'scripts').find(script => script.id === id);
        assert.equal(stored.enabled, false);
        assert.equal(stored.source, source);
        await ui.rescanExtensions();
        assert.equal(runtime.getExtensionState(id), null);
        assert.equal(runtime.getState('loom-ui', 'disabled-evaluations'), undefined);
        await ui.setScriptEnabled(id, true);
        assert.equal(runtime.getState('loom-ui', 'disabled-evaluations'), 1);
        assert.equal(runtime.getState(id, 'revision'), 'disabled-edited');
        await assertActive(id, 2, { draft: 'retained while disabled' });
    });

    test('failed script replacement releases its failed ID and restores old source, state, grants and resources', async () => {
        const source = moduleSource('known-good');
        const id = await ui.saveScript('Restore script', source);
        approveWrite(id);
        const saved = { draft: 'must survive failed replacement' };
        runtime.setState(id, 'saved', saved);
        const broken = "export default { activate({id}) { const r=globalThis.Loom; r.setState(id,'revision','broken'); r.registerCapability(id,{id:'bad-cap',name:'Bad',input:{type:'null'},output:{type:'null'},execute:()=>null}); throw new Error('new source exploded'); } };";
        await assert.rejects(ui.updateScript(id, broken), /new source exploded.*已恢复旧版本/);
        assert.equal(runtime.getState(id, 'revision'), 'known-good');
        assert.equal(runtime.listCapabilities(id).some(capability => capability.id === 'bad-cap'), false);
        await assertActive(id, 2, saved);
        assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).source, source);
        assert.deepEqual(ui.getInstallProblems(), []);
    });

    test('replacement reports old-source restoration failure and retains the saved source for retry', async () => {
        const source = "export default { activate({id}) { if(globalThis.Loom.getState('loom-ui','break-old')) throw new Error('old source unavailable'); globalThis.Loom.setState(id,'revision','old'); } };";
        const id = await ui.saveScript('Failed restoration', source);
        runtime.setState('loom-ui', 'break-old', true);
        try {
            await assert.rejects(ui.updateScript(id,
                "export default { activate() { throw new Error('new source unavailable'); } };"),
            /new source unavailable.*旧版本恢复失败.*old source unavailable/);
            assert.equal(runtime.getExtensionState(id).state, 'failed');
            assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).source, source);
            assert.equal(runtime.getState(id, 'revision'), 'old');
        } finally {
            runtime.setState('loom-ui', 'break-old', false);
        }
        await ui.setScriptEnabled(id, true);
        assert.equal(runtime.getExtensionState(id).state, 'active');
    });

    test('script IDs avoid existing registrations and concurrent saves keep both instances', async () => {
        const occupied = 'script-collision';
        managedIds.add(occupied);
        let cleanups = 0;
        runtime.loadExtension({ id: occupied, name: 'Existing package', activate({ id }) {
            runtime.registerCapability(id, { id: 'existing', name: 'Existing', execute: () => 1 });
            runtime.addCleanup(id, () => { cleanups += 1; });
        } });
        runtime.activateExtension(occupied);
        const id = await ui.saveScript('Collision', moduleSource('new-script'));
        assert.notEqual(id, occupied);
        assert.equal(runtime.getExtensionState(occupied).state, 'active');
        assert.equal((await runtime.executeCapability(occupied, 'existing')).data, 1);
        assert.equal(cleanups, 0, 'saving a colliding name must not unload the existing package');

        const ids = await Promise.all([
            ui.saveScript('Double', moduleSource('first')),
            ui.saveScript('Double', moduleSource('second')),
        ]);
        assert.notEqual(ids[0], ids[1]);
        for (const [index, scriptId] of ids.entries()) {
            assert.equal(runtime.getExtensionState(scriptId).state, 'active');
            assert.equal(runtime.getState(scriptId, 'revision'), index === 0 ? 'first' : 'second');
            assert.equal(ui.listScripts().some(script => script.id === scriptId), true);
        }
    });

    test('a module-side ID collision does not clean up the independent registration', async () => {
        const id = 'script-import-collision';
        managedIds.add(id);
        const source = "globalThis.Loom.loadExtension({ id: 'script-import-collision', name: 'Independent registration' });\nexport default { activate() {} };";
        await assert.rejects(ui.saveScript('Import collision', source), /already loaded/);
        assert.equal(runtime.getExtensionState(id).name, 'Independent registration');
        assert.equal(runtime.getExtensionState(id).state, 'loaded');
        assert.equal(ui.listScripts().some(script => script.id === id), false);
    });

    test('concurrent edits and toggles keep the saved source and running version consistent', async () => {
        const id = await ui.saveScript('Concurrent edit', moduleSource('old'));
        const newest = moduleSource('newest');
        const results = await Promise.allSettled([
            ui.updateScript(id, newest),
            ui.updateScript(id, "export default { activate() { throw new Error('later edit failed'); } };"),
        ]);
        assert.equal(results[0].status, 'fulfilled');
        assert.equal(results[1].status, 'rejected');
        assert.match(results[1].reason.message, /later edit failed.*已恢复旧版本/);
        assert.equal(runtime.getState(id, 'revision'), 'newest');
        assert.equal(runtime.getExtensionState(id).state, 'active');
        assert.equal(ui.listScripts().find(script => script.id === id).length, newest.length);
        assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).source, newest);

        await Promise.all([ui.updateScript(id, moduleSource('before-disable')), ui.setScriptEnabled(id, false)]);
        assert.equal(runtime.getExtensionState(id), null);
        assert.equal(runtime.getState('loom-ui', 'scripts').find(script => script.id === id).enabled, false);
        await ui.setScriptEnabled(id, true);
        assert.equal(runtime.getState(id, 'revision'), 'before-disable');
    });

    test('failed new script does not reserve an unsaved ID against a later corrected save', async () => {
        await assert.rejects(ui.saveScript('Retry new',
            "export default { activate() { throw new Error('first save fails'); } };"), /first save fails/);
        const id = await ui.saveScript('Retry new', moduleSource('corrected'));
        assert.equal(runtime.getExtensionState(id).state, 'active');
        assert.equal(runtime.getState(id, 'revision'), 'corrected');
        assert.deepEqual(ui.getInstallProblems(), []);
    });

});
