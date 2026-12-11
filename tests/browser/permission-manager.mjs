const TIMEOUT = 20_000;
const PANEL = '#loom_panel';

/**
 * Permission management through the real panel and compact consent surface.
 * Operator grant decisions use hit-tested CDP clicks; the manifest fixture seeds
 * one existing grant to verify retained permissions. Fixtures only register pure
 * capabilities: no host capability, model call, permission-store replacement or
 * settings overwrite is used. The enclosing acceptance owns the settings backup.
 */
export async function probePermissionManager(cdp, assertThat, runId) {
    const suffix = String(runId).replace(/[^a-z0-9-]/gi, '').toLowerCase();
    if (!suffix) throw new Error('A non-empty browser run ID is required.');
    const manifestId = `verify-permissions-manifest-${suffix}`;
    const scriptName = `000 Permission lifecycle ${suffix}`;
    const manifestName = `000 Permission manifest ${suffix}`;
    const marker = `__loomPermissionProbe_${suffix}`;
    const permissions = {
        declared: `verify.${suffix}.manifest`,
        requested: `verify.${suffix}.requested`,
        retained: `verify.${suffix}.retained`,
        advanced: `verify.${suffix}.catalog-only`,
        old: `verify.${suffix}.old`,
        peer: `verify.${suffix}.peer`,
        added: `verify.${suffix}.new`,
    };
    const checks = [];
    let scriptId = null, ownsManifest = false, ownedNames = false, metricsChanged = false;
    let failure = null;
    const group = id => `#loom_permissions [data-permission-extension=${JSON.stringify(id)}]`;
    const advancedToggle = (id, permission) => `${group(id)} > .loom_permission_advanced button[data-permission=${JSON.stringify(permission)}]`;
    const mainToggle = (id, permission) => `${group(id)} > .loom_permission_list button[data-permission=${JSON.stringify(permission)}]`;
    const batch = (id, action) => `${group(id)} > .loom_permission_batch [data-permission-batch=${JSON.stringify(action)}]`;
    const page = (fn, argument = {}) => cdp.evaluate(`return (${fn.toString()})(${JSON.stringify(argument)});`, TIMEOUT);
    function check(name, ok, detail = '') {
        const item = { name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) };
        checks.push(item);
        assertThat('permission manager: ' + name, item.ok, item.detail);
        if (!item.ok) throw new Error('Permission manager assertion failed: ' + name + '\n' + item.detail);
        return item;
    }
    async function ready(label) {
        await cdp.waitFor('return window.LoomUI?.isReady?.() === true && Boolean(window.Loom?.listPermissionRequests);',
            90_000, 'Loom ready: ' + label);
        await cdp.waitFor(`const visible = element => {
                const style = getComputedStyle(element), rect = element.getBoundingClientRect();
                return !element.hidden && style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
            };
            return ![...document.querySelectorAll('#loader, .loader, dialog[open], [class*="dialogue_popup"]')].some(visible);`,
        150_000, 'SillyTavern loader/dialog naturally completes: ' + label);
    }
    /** Find by selector, or by exact consent button text in this fixture's group. */
    async function click(target) {
        const query = typeof target === 'string' ? { selector: target } : target;
        const point = await cdp.waitFor(`const query = ${JSON.stringify(query)};
            const target = query.selector ? document.querySelector(query.selector) :
                [...document.querySelectorAll('#loom_consent button')].find(button =>
                    button.textContent.trim() === query.text
                    && button.closest('.loom-column')?.textContent.includes(query.name));
            target?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const rect = target?.getBoundingClientRect();
            const x = rect ? rect.x + rect.width / 2 : null, y = rect ? rect.y + rect.height / 2 : null;
            const hit = rect ? document.elementFromPoint(x, y) : null;
            if (target && !target.disabled && rect.width > 0 && rect.height > 0 && hit && target.contains(hit)) return { x, y };
            const describe = element => element ? { tag: element.tagName, id: element.id,
                class: String(element.className), hidden: element.hidden,
                rect: (() => { const r = element.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height }; })(),
                text: element.textContent.slice(0, 250) } : null;
            throw new Error('Permission click blocked: ' + JSON.stringify({ query,
                viewport: { width: innerWidth, height: innerHeight }, target: describe(target), hit: describe(hit),
                consent: describe(document.getElementById('loom_consent')),
                requests: window.Loom?.listPermissionRequests?.() }));`,
        8000, 'coordinate click reaches permission target ' + JSON.stringify(query));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    }
    async function closePanel() {
        if (await page(() => document.getElementById('loom_panel')?.classList.contains('open'))) {
            await click('#loom_close');
            await cdp.waitFor(`return !document.querySelector('${PANEL}.open');`, 5000, 'Loom panel closes normally');
        }
    }
    async function readGroup(id) {
        return page(({ id }) => {
            const element = [...document.querySelectorAll('#loom_permissions [data-permission-extension]')]
                .find(node => node.dataset.permissionExtension === id);
            if (!element) return null;
            const rows = selector => [...element.querySelectorAll(selector)].map(button => ({
                permission: button.dataset.permission, granted: button.dataset.granted === 'true',
                pressed: button.getAttribute('aria-pressed'), label: button.getAttribute('aria-label'),
            }));
            const advanced = element.querySelector('[data-permission-advanced]');
            const focused = document.activeElement;
            return { open: element.open, summary: element.querySelector('summary')?.textContent,
                primary: rows(':scope > .loom_permission_list button[data-permission]'),
                advanced: rows(':scope > .loom_permission_advanced button[data-permission]'),
                advancedOpen: advanced?.open ?? null,
                focus: { extensionId: focused?.dataset?.extension, permission: focused?.dataset?.permission,
                    batch: focused?.dataset?.permissionBatch, tag: focused?.tagName },
                text: element.textContent,
            };
        }, { id });
    }
    async function queueAndGrants(id) {
        return page(({ id }) => {
            const runtime = window.Loom;
            const root = window.SillyTavern.getContext().extensionSettings.__loom ?? {};
            const state = runtime.getExtensionState(id);
            return {
                requests: runtime.listPermissionRequests().filter(request => request.extensionId === id),
                grants: runtime.listPermissions().find(entry => entry.extensionId === id)?.permissions ?? [],
                persisted: JSON.parse(JSON.stringify(root.grants ?? [])).find(entry => entry.extensionId === id)?.permissions ?? [],
                state,
                contentHash: runtime.listExtensions().find(extension => extension.id === id)?.contentHash ?? null,
                version: state ? runtime.getState(id, 'permissionFixtureVersion') : root.state?.[id]?.permissionFixtureVersion,
                scripts: window.LoomUI.listScripts().filter(script => script.id === id),
                source: (root.state?.['loom-ui']?.scripts ?? []).find(script => script.id === id)?.source ?? null,
            };
        }, { id });
    }
    async function call(id, capability) {
        return page(async ({ id, capability }) => window.Loom.createCapabilityClient(id)
            .call(id, capability, null, { contractVersion: 1 }), { id, capability });
    }
    async function flush(before, label) {
        const saved = await cdp.waitForSettingsSave(before, 12_000);
        check(label, saved === true);
    }
    function source(version) {
        const requested = version === 1 ? [permissions.old, permissions.peer] : [permissions.old, permissions.peer, permissions.added];
        // runScript's explicit manifest intentionally owns identity and permissions.
        // Active requests, not this source metadata, populate the script's main rows.
        return `export default {
    version: ${JSON.stringify(version + '.0.0')},
    permissions: ${JSON.stringify(requested)},
    activate({ id }) {
        const runtime = globalThis.Loom;
        runtime.setState(id, 'permissionFixtureVersion', ${version});
        for (const permission of ${JSON.stringify(requested)}) {
            runtime.requestPermission(id, permission, { reason: 'Pure permission browser fixture ${suffix}, version ${version}' });
        }
        runtime.registerCapability(id, {
            id: 'old', name: 'Old pure protected capability', effects: ['pure'], contractVersion: 1,
            permissions: [${JSON.stringify(permissions.old)}], input: { type: 'null' }, output: { type: 'integer' },
            execute: () => ${version},
        });
        ${version === 2 ? `runtime.registerCapability(id, {
            id: 'new', name: 'New pure protected capability', effects: ['pure'], contractVersion: 1,
            permissions: [${JSON.stringify(permissions.added)}], input: { type: 'null' }, output: { type: 'integer' },
            execute: () => 2,
        });` : ''}
    },
};`;
    }

    try {
        await ready('before permission fixtures');
        const collision = await page(({ manifestId, scriptName, marker }) => ({
            runtime: Boolean(window.Loom.getExtensionState(manifestId)),
            script: window.LoomUI.listScripts().some(script => script.name === scriptName),
            marker: Object.hasOwn(globalThis, marker),
        }), { manifestId, scriptName, marker });
        check('run-owned extension and script names are unused', !collision.runtime && !collision.script && !collision.marker, collision);
        ownedNames = true;
        ownsManifest = true;
        await page(({ manifestId, manifestName, permissions }) => {
            const runtime = window.Loom;
            runtime.loadExtension({ id: manifestId, name: manifestName, permissions: [permissions.declared],
                activate({ id }) {
                    runtime.registerCapability(id, { id: 'catalog-only', name: 'Catalog-only permission', effects: ['pure'],
                        permissions: [permissions.advanced], input: { type: 'null' }, output: { type: 'null' }, execute: () => null });
                    runtime.requestPermission(id, permissions.requested, { reason: 'Explicit request, absent from manifest' });
                } });
            runtime.grantPermission(manifestId, permissions.retained);
            runtime.activateExtension(manifestId);
            return true;
        }, { manifestId, manifestName, permissions });
        await cdp.waitFor(`return Boolean(document.querySelector(${JSON.stringify(group(manifestId))}));`, TIMEOUT,
            'manifest group appears from lifecycle event without panel refresh');
        const folded = await readGroup(manifestId);
        check('new extension groups default to folded and join manifest, requests and retained grants', folded?.open === false
            && JSON.stringify(folded.primary.map(row => row.permission).sort())
                === JSON.stringify([permissions.declared, permissions.requested, permissions.retained].sort()), folded);
        check('capability permissions remain separately folded under advanced', folded.advancedOpen === false
            && folded.advanced.some(row => row.permission === permissions.advanced)
            && !folded.primary.some(row => row.permission === permissions.advanced),
        { advancedOpen: folded.advancedOpen, catalogPermission: permissions.advanced });

        await closePanel();
        await cdp.waitFor(`const consent = document.getElementById('loom_consent');
            return consent && !consent.hidden && consent.textContent.includes(${JSON.stringify(manifestName)});`, TIMEOUT,
        'compact consent appears when the main panel closes');
        const compact = await page(({ name }) => {
            const root = document.getElementById('loom_consent');
            const buttons = [...root.querySelectorAll('button')].filter(button => button.closest('.loom-column')?.textContent.includes(name));
            return { hidden: root.hidden, labels: buttons.map(button => button.textContent.trim()),
                permissionToggles: root.querySelectorAll('[data-permission], [data-permission-batch]').length,
                text: root.textContent };
        }, { name: manifestName });
        check('compact consent offers management and defer, with no inline grant controls', !compact.hidden
            && JSON.stringify(compact.labels) === JSON.stringify(['管理权限', '暂不授权']) && compact.permissionToggles === 0, compact);
        await click({ text: '管理权限', name: manifestName });
        await cdp.waitFor(`return document.querySelector('${PANEL}.open')
            && document.querySelector(${JSON.stringify(group(manifestId))})?.open
            && document.getElementById('loom_consent')?.hidden === true;`, TIMEOUT,
        'review action opens the extension and hides the overlapping consent surface');
        check('manage opens the matching group and hides consent while the panel is open', true);
        await click(mainToggle(manifestId, permissions.declared));
        const individual = await queueAndGrants(manifestId);
        const focused = await readGroup(manifestId);
        check('one manual grant leaves the other permission unheld and preserves focus and expansion',
            individual.grants.includes(permissions.declared) && !individual.grants.includes(permissions.requested)
            && individual.grants.includes(permissions.retained) && focused.open
            && focused.focus.permission === permissions.declared && focused.focus.extensionId === manifestId,
        { grants: individual.grants, focus: focused.focus, open: focused.open });
        await click(`${group(manifestId)} > [data-permission-advanced] > summary`);
        const beforeBatch = await queueAndGrants(manifestId);
        const requestedId = beforeBatch.requests.find(request => request.permission === permissions.requested)?.id;
        check('pending request is observed unheld immediately before the operator batch', Boolean(requestedId)
            && !beforeBatch.grants.includes(permissions.requested) && !beforeBatch.grants.includes(permissions.advanced), beforeBatch);
        await click(batch(manifestId, 'grant'));
        const grantedBatch = await queueAndGrants(manifestId);
        const batchGroup = await readGroup(manifestId);
        check('batch grants only listed primary permissions and retires their pending requests',
            [permissions.declared, permissions.requested, permissions.retained].every(permission => grantedBatch.grants.includes(permission))
            && !grantedBatch.grants.includes(permissions.advanced) && grantedBatch.requests.length === 0
            && batchGroup.open && batchGroup.advancedOpen && batchGroup.focus.batch === 'grant',
        { grants: grantedBatch.grants, requests: grantedBatch.requests, focus: batchGroup.focus, advancedOpen: batchGroup.advancedOpen });
        await click(mainToggle(manifestId, permissions.requested));
        const replayed = await page(({ manifestId, requestedId, permission }) => ({
            resolution: window.Loom.resolvePermissionRequest(requestedId, { approved: true }),
            held: window.Loom.checkPermission(manifestId, permission),
            pending: window.Loom.listPermissionRequests().filter(request => request.extensionId === manifestId),
        }), { manifestId, requestedId, permission: permissions.requested });
        check('old request IDs cannot resurrect a permission after a later manual revoke', replayed.resolution.status === 'unknown'
            && replayed.held === false && replayed.pending.length === 0, replayed);
        await click(batch(manifestId, 'revoke'));
        const revokedBatch = await queueAndGrants(manifestId);
        check('batch revoke clears listed grants without granting advanced permissions', revokedBatch.grants.length === 0, revokedBatch.grants);
        await click(advancedToggle(manifestId, permissions.advanced));
        const advancedGranted = await queueAndGrants(manifestId);
        check('an advanced capability permission requires its own manual grant', advancedGranted.grants.length === 1
            && advancedGranted.grants[0] === permissions.advanced, advancedGranted.grants);
        await click(mainToggle(manifestId, permissions.advanced));
        await page(({ manifestId }) => { window.Loom.unloadExtension(manifestId); return true; }, { manifestId });
        await cdp.waitFor(`return !document.querySelector(${JSON.stringify(group(manifestId))});`, TIMEOUT,
            'unload removes the extension permission group without reopening the panel');
        check('lifecycle unload removes the group synchronously through normal events', true);

        const v1 = source(1), v2 = source(2);
        scriptId = await page(async ({ scriptName, source }) => window.LoomUI.saveScript(scriptName, source), { scriptName, source: v1 });
        const scriptV1 = await queueAndGrants(scriptId);
        check('saved v1 script requests permissions without implicitly granting them', scriptV1.state?.state === 'active'
            && scriptV1.version === 1 && scriptV1.grants.length === 0
            && [permissions.old, permissions.peer].every(permission => scriptV1.requests.some(request => request.permission === permission))
            && scriptV1.state.permissions.length === 0, scriptV1);
        await closePanel();
        await cdp.waitFor(`const consent = document.getElementById('loom_consent');
            return consent && !consent.hidden && consent.textContent.includes(${JSON.stringify(scriptName)});`, TIMEOUT,
        'script permission reminder becomes visible after the panel closes');
        const deniedIds = scriptV1.requests.map(request => request.id);
        await click({ text: '暂不授权', name: scriptName });
        const deferred = await queueAndGrants(scriptId);
        check('defer resolves only this group and persists no grant', deferred.requests.length === 0
            && deferred.grants.length === 0 && deferred.persisted.length === 0, { ...deferred, deniedIds });
        const deniedReplay = await page(({ ids }) => ids.map(id => window.Loom.resolvePermissionRequest(id, { approved: true })), { ids: deniedIds });
        check('deferred prompts are stale and cannot grant when replayed', deniedReplay.every(result => result.status === 'unknown'), deniedReplay);
        await page(({ id, permissions }) => {
            window.Loom.requestPermission(id, permissions.old, { reason: 'User chooses old permission only' });
            window.Loom.requestPermission(id, permissions.peer, { reason: 'Keep this permission off' });
            return true;
        }, { id: scriptId, permissions });
        await click({ text: '管理权限', name: scriptName });
        await cdp.waitFor(`return document.querySelector(${JSON.stringify(group(scriptId))})?.open
            && document.getElementById('loom_consent')?.hidden;`, TIMEOUT, 'script group is ready for an explicit grant');
        const beforeOld = await queueAndGrants(scriptId);
        check('v1 old permission remains unheld until its own panel action', beforeOld.grants.length === 0
            && beforeOld.requests.some(request => request.permission === permissions.old), beforeOld);
        const savesBeforeOld = cdp.settingsSaves;
        await click(mainToggle(scriptId, permissions.old));
        const oldGranted = await queueAndGrants(scriptId);
        const oldCall = await call(scriptId, 'old');
        check('manual v1 grant enables the pure capability and preserves the unselected permission', oldCall.success && oldCall.data === 1
            && oldGranted.grants.includes(permissions.old) && !oldGranted.grants.includes(permissions.peer)
            && oldGranted.persisted.includes(permissions.old) && !oldGranted.persisted.includes(permissions.peer),
        { call: oldCall, grants: oldGranted.grants, hostSettingsGrants: oldGranted.persisted });
        await flush(savesBeforeOld, 'the manual v1 grant and saved script reach host settings');
        await page(async ({ id }) => { await window.LoomUI.setScriptEnabled(id, false); return true; }, { id: scriptId });
        const stopped = await queueAndGrants(scriptId);
        check('script disable unloads its group while keeping the old grant in host settings', !stopped.state
            && stopped.persisted.includes(permissions.old) && !(await readGroup(scriptId)), stopped);
        const savesBeforeEnabled = cdp.settingsSaves;
        await page(async ({ id }) => { await window.LoomUI.setScriptEnabled(id, true); return true; }, { id: scriptId });
        await cdp.waitFor(`return window.Loom.getExtensionState(${JSON.stringify(scriptId)})?.state === 'active';`, TIMEOUT, 'script re-enabled');
        const enabled = await queueAndGrants(scriptId);
        check('script re-enable retains old approval and keeps the other permission off', enabled.grants.includes(permissions.old)
            && !enabled.grants.includes(permissions.peer) && enabled.version === 1, enabled);
        await flush(savesBeforeEnabled, 'the re-enabled script choice is saved before the full page reload');
        await page(({ marker }) => { globalThis[marker] = true; return true; }, { marker });
        await cdp.send('Page.reload', { ignoreCache: true });
        await cdp.waitFor(`return !Object.hasOwn(globalThis, ${JSON.stringify(marker)}) && window.LoomUI?.isReady?.() === true;`,
            90_000, 'a genuinely new page restores the saved permission script');
        await ready('after permission persistence refresh');
        await cdp.waitFor(`return window.Loom.getExtensionState(${JSON.stringify(scriptId)})?.state === 'active';`, TIMEOUT,
            'saved v1 script active after full refresh');
        const refreshed = await queueAndGrants(scriptId);
        const refreshedCall = await call(scriptId, 'old');
        check('full refresh restores v1 code and old grant without approving its other request', refreshed.source === v1
            && refreshed.version === 1 && refreshed.grants.includes(permissions.old) && refreshed.persisted.includes(permissions.old)
            && !refreshed.grants.includes(permissions.peer) && refreshedCall.success && refreshedCall.data === 1,
        { grants: refreshed.grants, hostSettingsGrants: refreshed.persisted, version: refreshed.version, call: refreshedCall });
        await page(async ({ id, source }) => { await window.LoomUI.updateScript(id, source); return true; }, { id: scriptId, source: v2 });
        // Re-read after update and before touching the UI: no held permission or
        // resolved request from v1 may accidentally turn this into a positive test.
        const beforeNew = await queueAndGrants(scriptId);
        const newRequestId = beforeNew.requests.find(request => request.permission === permissions.added)?.id;
        const blockedNew = await call(scriptId, 'new');
        const updatedOld = await call(scriptId, 'old');
        check('v2 update preserves old approval and leaves the added request unheld', beforeNew.version === 2 && beforeNew.source === v2
            && typeof beforeNew.contentHash === 'string' && beforeNew.contentHash !== refreshed.contentHash
            && beforeNew.grants.includes(permissions.old) && beforeNew.persisted.includes(permissions.old) && !beforeNew.grants.includes(permissions.added)
            && !beforeNew.persisted.includes(permissions.added) && Boolean(newRequestId),
        { version: beforeNew.version, grants: beforeNew.grants, persisted: beforeNew.persisted, requests: beforeNew.requests });
        check('the added pure capability rejects before any manual approval while the old one still works',
            blockedNew.success === false && blockedNew.error?.code === 'PERMISSION_DENIED'
            && updatedOld.success && updatedOld.data === 2, { newCall: blockedNew, oldCall: updatedOld });
        await closePanel();
        await click({ text: '管理权限', name: scriptName });
        await cdp.waitFor(`return document.querySelector(${JSON.stringify(group(scriptId))})?.open;`, TIMEOUT, 'updated script permission group opens');
        const updatedGroup = await readGroup(scriptId);
        check('updated permission rows show old on, new off and the pending request', updatedGroup.primary.find(row => row.permission === permissions.old)?.granted
            && updatedGroup.primary.find(row => row.permission === permissions.added)?.granted === false
            && updatedGroup.text.includes('待处理'), updatedGroup);
        const savesBeforeNew = cdp.settingsSaves;
        await click(mainToggle(scriptId, permissions.added));
        const allowedNew = await call(scriptId, 'new');
        const afterNew = await queueAndGrants(scriptId);
        check('only manual approval enables the v2 protected capability and retires its new request', allowedNew.success && allowedNew.data === 2
            && afterNew.grants.includes(permissions.old) && afterNew.grants.includes(permissions.added)
            && !afterNew.grants.includes(permissions.peer) && !afterNew.requests.some(request => request.id === newRequestId)
            && afterNew.persisted.includes(permissions.added),
        { call: allowedNew, grants: afterNew.grants, requests: afterNew.requests, hostSettingsGrants: afterNew.persisted });
        await flush(savesBeforeNew, 'the separately approved v2 permission reaches host settings');

        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        metricsChanged = true;
        await click(`${group(scriptId)} > summary`);
        const mobileFolded = await page(({ id }) => {
            const group = [...document.querySelectorAll('#loom_permissions [data-permission-extension]')].find(node => node.dataset.permissionExtension === id);
            const panel = document.querySelector('#loom_panel .loom_panel_body');
            const summary = group.querySelector('summary'), rect = summary.getBoundingClientRect();
            if (typeof summary.checkVisibility !== 'function') throw new Error('Browser checkVisibility API is required for the folded permission check.');
            const visibility = { checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true };
            // Closed native details can retain descendant layout boxes. Require
            // that its controls are neither painted nor hit-testable instead.
            const primary = [...group.querySelectorAll(':scope > .loom_permission_list button, :scope > .loom_permission_batch button')].map(button => {
                const bounds = button.getBoundingClientRect();
                const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
                return { visible: button.checkVisibility(visibility), hit: Boolean(hit && button.contains(hit)) };
            });
            return { open: group.open, width: innerWidth, groupRight: group.getBoundingClientRect().right,
                summaryHeight: rect.height, summaryWidth: rect.width, summaryVisible: summary.checkVisibility(visibility),
                summaryFocused: document.activeElement === summary,
                panelClientWidth: panel.clientWidth, panelScrollWidth: panel.scrollWidth,
                primary, primaryVisible: primary.some(item => item.visible || item.hit) };
        }, { id: scriptId });
        check('390px folded summary has a 44px target and no panel overflow', mobileFolded.width === 390 && !mobileFolded.open
            && mobileFolded.summaryVisible && mobileFolded.summaryFocused && mobileFolded.summaryHeight >= 44 && mobileFolded.groupRight <= 391
            && mobileFolded.panelScrollWidth <= mobileFolded.panelClientWidth + 1 && !mobileFolded.primaryVisible, mobileFolded);
        // Dispatch Enter's character with keyDown so Chrome emits the native
        // keypress activation. No synthetic click or scripted .open fallback.
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await cdp.waitFor(`return document.querySelector(${JSON.stringify(group(scriptId))})?.open;`, TIMEOUT,
            'native Enter expands the focused permission summary');
        const mobileExpanded = await page(({ id }) => {
            const group = [...document.querySelectorAll('#loom_permissions [data-permission-extension]')].find(node => node.dataset.permissionExtension === id);
            const summary = group.querySelector('summary'), rect = group.getBoundingClientRect();
            const buttons = [...group.querySelectorAll(':scope > .loom_permission_list button, :scope > .loom_permission_batch button')];
            return { open: group.open, summaryFocused: document.activeElement === summary,
                groupLeft: rect.left, groupRight: rect.right, width: innerWidth,
                targets: buttons.map(button => ({ height: button.getBoundingClientRect().height, width: button.getBoundingClientRect().width })),
                advancedOpen: group.querySelector('[data-permission-advanced]')?.open ?? null };
        }, { id: scriptId });
        check('native keyboard expands the group at 390px and visible action targets remain at least 44px', mobileExpanded.open
            && mobileExpanded.summaryFocused && mobileExpanded.groupLeft >= 0 && mobileExpanded.groupRight <= 391
            && mobileExpanded.targets.length >= 4 && mobileExpanded.targets.every(target => target.height >= 44 && target.width >= 44)
            && mobileExpanded.advancedOpen === false, mobileExpanded);
    } catch (error) {
        failure = error;
    } finally {
        try {
            const cleanup = await page(async ({ id, scriptName, manifestId, ownsManifest, ownedNames, marker }) => {
                const errors = [];
                if (ownedNames) {
                    for (const script of window.LoomUI.listScripts().filter(script => script.id === id || script.name === scriptName)) {
                        try { await window.LoomUI.deleteScript(script.id); } catch (error) { errors.push(String(error)); }
                    }
                }
                if (ownsManifest) {
                    try { window.Loom.unloadExtension(manifestId); } catch (error) { errors.push(String(error)); }
                }
                if (ownedNames) delete globalThis[marker];
                const ids = [id, ownsManifest ? manifestId : null].filter(Boolean);
                const root = window.SillyTavern.getContext().extensionSettings.__loom ?? {};
                return { errors,
                    saved: window.LoomUI.listScripts().filter(script => ownedNames && (script.id === id || script.name === scriptName)),
                    runtime: ids.filter(id => window.Loom.getExtensionState(id)),
                    grants: (root.grants ?? []).filter(entry => ids.includes(entry.extensionId)),
                    state: ids.filter(id => Object.hasOwn(root.state ?? {}, id)),
                    requests: window.Loom.listPermissionRequests().filter(request => ids.includes(request.extensionId)),
                };
            }, { id: scriptId, scriptName, manifestId, ownsManifest, ownedNames, marker });
            check('finally removes only run-owned scripts, runtimes, requests, data and persisted grants', cleanup.errors.length === 0
                && ['saved', 'runtime', 'grants', 'state', 'requests'].every(key => cleanup[key].length === 0), cleanup);
        } catch (error) {
            failure = failure ? new AggregateError([failure, error], 'Permission probe and cleanup failed') : error;
        }
        if (metricsChanged) {
            try { await cdp.send('Emulation.clearDeviceMetricsOverride'); }
            catch (error) { failure = failure ? new AggregateError([failure, error], 'Permission probe viewport restore failed') : error; }
        }
    }
    if (failure) throw failure;
    return { checks, assertions: checks.length };
}
