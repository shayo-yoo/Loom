/** Install independent ordinary modules through the real UI; no model requests. */
export async function probeCapabilityEcosystem(cdp, assertThat, runId) {
    async function pageProbe(runId) {
        const checks = [];
        const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok),
            detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
        const Loom = window.Loom;
        const UI = window.LoomUI;
        const A = 'capability-example-a', B = 'capability-example-b', C = 'capability-example-c';
        const relay = 'verify-capability-' + runId;
        const ids = [A, C, B, relay];
        const owned = new Set();
        const options = { contractVersion: 1 };
        const base = new URL('scripts/extensions/third-party/Loom/examples/capability-ecosystem/', location.href);
        let release, unsubscribe;
        const install = async (file, id) => {
            owned.add(id);
            await UI.installExtension(new URL(file + '.js', base).href);
            return Loom.getExtensionState(id);
        };
        try {
            check('public discovery and bound client APIs exist',
                typeof Loom.inspectCapability === 'function' && typeof Loom.createCapabilityClient === 'function');
            const collision = ids.find(id => Loom.getExtensionState(id)
                || UI.getInstalledExtensions().some(entry => entry.id === id));
            check('sample IDs are unused before this run', !collision, collision ?? '');
            if (collision) return { checks };

            owned.add(C);
            const missingC = await Loom.importExtension(new URL('composer-c.js', base).href);
            check('C hard dependency refuses activation without B',
                missingC.error?.code === 'DEPENDENCY_MISSING', missingC);
            Loom.unloadExtension(C);

            check('A installs independently before B', (await install('caller-a', A))?.state === 'active');
            const a = Loom.createCapabilityClient(A);
            check('discovery explains a missing optional B',
                a.inspect(B, 'double', options).error?.code === 'CAPABILITY_NOT_FOUND');
            const missing = await a.call(A, 'run', { value: 4, via: 'b' }, options);
            check('A degrades predictably when B is missing',
                missing.success && missing.data.status === 'degraded'
                && missing.data.reason === 'CAPABILITY_NOT_FOUND', missing);

            check('B installs as an ordinary provider', (await install('provider-b', B))?.state === 'active');
            const descriptor = a.inspect(B, 'double', options);
            check('B publishes version, schema and effect metadata',
                descriptor.success && descriptor.data.contractVersion === 1
                && descriptor.data.effects.includes('pure') && descriptor.data.input.type === 'object', descriptor);
            const oldB = Loom.createCapabilityClient(B);
            const self = await oldB.call(B, 'self', { value: 4 }, options);
            check('B self-call uses its public contract', self.success && self.data.value === 8, self);
            const direct = await a.call(A, 'run', { value: 4, via: 'b' }, options);
            check('A calls independently installed B', direct.success && direct.data.value === 8, direct);

            check('C installs and composes B', (await install('composer-c', C))?.state === 'active');
            const diagnostics = [];
            unsubscribe = Loom.subscribe(A, 'core:capability:completed', event => diagnostics.push(event));
            const composed = await a.call(A, 'run', { value: 4, via: 'c' }, options);
            await Promise.resolve();
            check('A uses C output produced through B', composed.success && composed.data.value === 9, composed);
            const nested = diagnostics.find(event => event.target === B && event.capabilityId === 'double');
            check('composition retains origin, immediate caller and request ID',
                nested?.origin === A && nested?.caller === C
                && diagnostics.length === 3 && diagnostics.every(event => event.requestId === nested.requestId), diagnostics);
            const fields = ['requestId', 'origin', 'caller', 'target', 'capabilityId', 'contractVersion', 'durationMs', 'success', 'errorCode'];
            check('completion diagnostics contain metadata only',
                diagnostics.every(event => Object.keys(event).length === fields.length
                    && fields.every(field => Object.hasOwn(event, field))
                    && event.durationMs >= 0 && event.errorCode === null));
            unsubscribe(); unsubscribe = null;

            const components = await a.call('loom-ui', 'ui.components', null, options);
            const views = await a.call('loom-ui', 'ui.views', null, options);
            check('UI public component and view catalogs cross the JSON boundary',
                components.success && components.data.length >= 17 && views.success, { components: components.error, views: views.error });

            owned.add(relay);
            let lateError = '', slowSignal;
            const servicePermission = relay + '.use';
            Loom.loadExtension({ id: relay, name: 'Capability relay probe', activate({ id }) {
                Loom.registerCapability(id, { id: 'service', name: 'Service grant probe',
                    input: { type: 'null' }, output: { type: 'null' }, effects: ['pure'],
                    servicePermissions: [servicePermission], execute: () => null });
                Loom.registerCapability(id, { id: 'forward', name: 'Forward host write probe',
                    input: { type: 'null' }, output: { type: 'object' }, effects: ['write'],
                    async execute(input, context) {
                        const result = await context.call('loom-host', 'settings.set',
                            { key: 'blocked-' + runId, value: true }, options);
                        if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
                        return result.data;
                    } });
                Loom.registerCapability(id, { id: 'slow', name: 'Late state probe',
                    input: { type: 'null' }, output: { type: 'null' }, effects: ['write'],
                    async execute(input, context) {
                        slowSignal = context.signal;
                        await new Promise(resolve => { release = resolve; });
                        try { context.setState('late', true); } catch (error) { lateError = error.code; }
                        return null;
                    } });
            } });
            Loom.activateExtension(relay);
            const serviceDenied = await a.call(relay, 'service', null, options);
            check('service permission is checked on the direct caller',
                serviceDenied.error?.code === 'PERMISSION_DENIED');
            Loom.grantPermission(A, servicePermission);
            check('granting service access enables the same explicit call',
                (await a.call(relay, 'service', null, options)).success);
            Loom.grantPermission(relay, 'host.settings.write');
            const denied = await a.call(relay, 'forward', null, options);
            check('A cannot borrow the relay host write grant',
                denied.error?.code === 'PERMISSION_DENIED'
                && denied.error.details?.denied?.some(item => item.extensionId === A), denied);
            check('denied forwarding leaves host settings untouched',
                !Object.hasOwn(window.SillyTavern.getContext().extensionSettings, relay));

            const pending = a.call(relay, 'slow', null, options);
            Loom.deactivateExtension(relay);
            const cancelled = await pending;
            check('provider disable cancels an in-flight request and aborts its signal',
                cancelled.error?.code === 'CALL_CANCELLED' && slowSignal?.aborted, cancelled);
            release(); release = null;
            await new Promise(resolve => setTimeout(resolve, 0));
            check('late handler cannot write owned state',
                lateError === 'CALL_CANCELLED' && Loom.getState(relay, 'late') === undefined, lateError);

            Loom.deactivateExtension(B);
            const disabled = await a.call(A, 'run', { value: 4, via: 'c' }, options);
            check('disabled B closes discovery and degrades its dependent C',
                oldB.signal.aborted && a.inspect(B, 'double', options).error?.code === 'PROVIDER_UNAVAILABLE'
                && disabled.data?.reason === 'PROVIDER_UNAVAILABLE', disabled);
            check('B reactivation preserves the contract', Loom.activateExtension(B).state === 'active');
            check('old B client cannot revive after reactivation',
                (await oldB.call(B, 'double', { value: 4 }, options)).error?.code === 'CALLER_UNAVAILABLE');
            check('A rediscovers the reactivated composition',
                (await a.call(A, 'run', { value: 4, via: 'c' }, options)).data?.value === 9);

            await UI.uninstallExtension(B);
            check('replacement B v2 installs without Core changes',
                (await install('provider-b-v2', B))?.state === 'active');
            check('discovery rejects the old pinned contract before execution',
                a.inspect(B, 'double', options).error?.code === 'CONTRACT_INCOMPATIBLE'
                && a.inspect(B, 'double', { contractVersion: 2 }).success);
            for (const via of ['b', 'c']) {
                const incompatible = await a.call(A, 'run', { value: 4, via }, options);
                check('A degrades on incompatible B through ' + via,
                    incompatible.data?.status === 'degraded'
                    && incompatible.data.reason === 'CONTRACT_INCOMPATIBLE', incompatible);
            }
            await UI.uninstallExtension(B);
            await install('provider-b', B);
            check('installing compatible B restores the full chain',
                (await a.call(A, 'run', { value: 4, via: 'c' }, options)).data?.value === 9);
        } catch (error) {
            check('probe finishes without unexpected exceptions', false, error?.stack ?? String(error));
        } finally {
            release?.();
            unsubscribe?.();
            const cleanupErrors = [];
            for (const id of ids.filter(id => owned.has(id))) {
                try {
                    if (UI.getInstalledExtensions().some(entry => entry.id === id)) await UI.uninstallExtension(id);
                    if (Loom.getExtensionState(id)) Loom.unloadExtension(id);
                } catch (error) { cleanupErrors.push(id + ': ' + error.message); }
            }
            check('all probe-owned providers, clients and install records are removed',
                cleanupErrors.length === 0 && [...owned].every(id => !Loom.getExtensionState(id)
                    && !UI.getInstalledExtensions().some(entry => entry.id === id)), cleanupErrors);
        }
        return { checks };
    }
    const result = await cdp.evaluate('return (' + pageProbe.toString() + ')(' + JSON.stringify(runId) + ');', 30_000);
    assertThat('capability ecosystem probe returns live-browser checks', Array.isArray(result?.checks) && result.checks.length > 0);
    for (const check of result?.checks ?? []) assertThat('capabilities: ' + check.name, check.ok, check.detail);
    return result;
}
