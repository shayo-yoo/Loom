/** Generic capability composition. Registries and host operations remain in Core/Host. */
const MAX_CALL_DEPTH = 32;
const EFFECTS = new Set(['pure', 'read', 'write', 'generate', 'unknown']);

export function normalizeCapabilityContract(definition) {
    const contractVersion = definition.contractVersion === undefined ? 1 : definition.contractVersion;
    if (!Number.isSafeInteger(contractVersion) || contractVersion < 1) {
        throw new TypeError('Capability contractVersion must be a positive safe integer.');
    }
    const effects = definition.effects === undefined ? ['unknown'] : definition.effects;
    if (!Array.isArray(effects) || effects.length === 0 || Array.from(effects).some(effect => !EFFECTS.has(effect))) {
        throw new TypeError('Capability effects must contain pure, read, write, generate, or unknown.');
    }
    if (effects.includes('pure') && effects.some(effect => effect !== 'pure')) {
        throw new TypeError('A pure capability cannot declare other effects.');
    }
    const hostCompatibility = definition.hostCompatibility === undefined ? '' : definition.hostCompatibility;
    if (typeof hostCompatibility !== 'string') throw new TypeError('Capability hostCompatibility must be a string.');
    return { contractVersion, effects: Object.freeze([...new Set(effects)]), hostCompatibility };
}

const failure = (code, message, details) => ({
    success: false, error: { code, message, ...(details === undefined ? {} : { details }) },
});
const callError = (code, message) => Object.assign(new Error(message), { code });

/** Copy JSON data without invoking accessors/toJSON or retaining live/shared objects. */
export function cloneData(value, code) {
    const ancestors = new Set();
    function copy(item, depth) {
        if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
        if (typeof item === 'number' && Number.isFinite(item)) return item;
        if (typeof item !== 'object' || depth > 128 || ancestors.has(item)) throw new TypeError('Non-JSON data.');
        const array = Array.isArray(item);
        if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
            throw new TypeError('Non-JSON object.');
        }
        if (Object.getOwnPropertySymbols(item).length) throw new TypeError('Symbol properties.');
        const keys = Object.getOwnPropertyNames(item);
        if (array && (keys.length !== item.length + 1 || keys.some(key => key !== 'length'
            && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)))) {
            throw new TypeError('Sparse arrays or extra array properties.');
        }
        ancestors.add(item);
        const result = array ? [] : {};
        for (const key of keys) {
            if (array && key === 'length') continue;
            const descriptor = Object.getOwnPropertyDescriptor(item, key);
            if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw new TypeError('Non-data properties.');
            Object.defineProperty(result, key, {
                value: copy(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true,
            });
        }
        ancestors.delete(item);
        return result;
    }
    try { return copy(value, 0); }
    catch { throw callError(code, 'Capability data must be finite JSON values, plain objects and dense arrays (maximum data depth 128).'); }
}

function normalizeOptions(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Capability options must be an object.');
    const { caller, contractVersion, signal, timeoutMs } = options;
    if (contractVersion !== undefined && (!Number.isSafeInteger(contractVersion) || contractVersion < 1)) {
        throw new TypeError('contractVersion must be a positive safe integer.');
    }
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal.');
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) {
        throw new TypeError('timeoutMs must be an integer between 1 and 2147483647.');
    }
    return { caller, contractVersion, signal, timeoutMs };
}

/** Trusted provenance exists in these closures, never in caller-supplied payloads. */
export function createCapabilityExecutor(core) {
    const lifetimes = new Map();
    const invalidating = new Set();
    const calls = new Set();
    let requestCounter = 0;
    let revalidating = false;
    let revalidationPending = false;

    function lifetime(id) {
        const registration = core.getRegistration(id);
        if (!registration || invalidating.has(registration) || core.isReleasing(registration)) return null;
        let token = lifetimes.get(id);
        if (!token || token.registration !== registration) {
            token = { id, registration, controller: new AbortController() };
            lifetimes.set(id, token);
        }
        return token;
    }

    function current(token) {
        return Boolean(token && !token.controller.signal.aborted && !invalidating.has(token.registration)
            && !core.isReleasing(token.registration) && core.getRegistration(token.id) === token.registration);
    }

    function invalidate(id, registration = core.getRegistration(id)) {
        if (core.getRegistration(id) === registration) core.invalidateState(id);
        const token = lifetimes.get(id);
        const ownsGuard = registration && !invalidating.has(registration);
        if (ownsGuard) invalidating.add(registration);
        // Detach before notifying: a listener may unregister and replace this id.
        if (token?.registration === registration) lifetimes.delete(id);
        try {
            if (token?.registration === registration) token.controller.abort();
            for (const call of [...calls]) {
                if (call.tokens.some(item => item.id === id && item.registration === registration)) call.controller.abort();
            }
        } finally {
            if (ownsGuard) invalidating.delete(registration);
        }
        revalidate();
    }

    function unavailable(id, self = false) {
        const registration = core.getRegistration(id);
        if (!registration || core.isReleasing(registration) || invalidating.has(registration)) {
            return { state: registration ? 'releasing' : 'missing', missingDependencies: [] };
        }
        const status = core.getExtensionState(id);
        if (!status) return { state: 'missing', missingDependencies: [] };
        const missing = status.missingDependencies ?? [];
        if (status.state === 'unmanaged' || (status.state === 'active' && missing.length === 0)
            || (self && status.state === 'activating' && missing.length === 0)) return null;
        return { state: status.state, missingDependencies: [...missing] };
    }

    function permissionFailure(capability, principals, caller, target, capabilityId) {
        const denied = principals.map(id => ({
            extensionId: id,
            missing: capability.permissions.filter(permission => !core.checkPermission(id, permission)),
        })).filter(item => item.missing.length);
        const serviceMissing = capability.servicePermissions.filter(permission => !core.checkPermission(caller, permission));
        if (!denied.length && !serviceMissing.length) return null;
        return failure('PERMISSION_DENIED', 'The call chain lacks permissions required by ' + target + ':' + capabilityId + '.', {
            caller, target, capabilityId,
            missing: [...new Set([...denied.flatMap(item => item.missing), ...serviceMissing])], denied, serviceMissing,
        });
    }

    function resolve(target, capabilityId, options, caller, principals) {
        try {
            core.validateId(target, 'Extension');
            core.validateId(capabilityId, 'Capability');
            core.validateId(caller, 'Caller extension');
        } catch (error) { return failure('INVALID_ID', error.message); }
        const entry = core.getCapability(target, capabilityId);
        if (!entry) return failure('CAPABILITY_NOT_FOUND', 'Capability not found: ' + target + ':' + capabilityId);
        if (!core.getRegistration(caller)) return failure('CALLER_NOT_FOUND', 'Caller extension is not registered: ' + caller);
        const provider = unavailable(target, caller === target);
        if (provider) return failure('PROVIDER_UNAVAILABLE', 'Capability provider is unavailable: ' + target, { target, ...provider });
        const callerState = unavailable(caller, true);
        if (callerState) return failure('CALLER_UNAVAILABLE', 'Caller extension is unavailable: ' + caller, { caller, ...callerState });
        if (options.contractVersion !== undefined && options.contractVersion !== entry.capability.contractVersion) {
            return failure('CONTRACT_INCOMPATIBLE', 'Capability contract version does not match.', {
                target, capabilityId, expected: options.contractVersion, actual: entry.capability.contractVersion,
            });
        }
        const denied = permissionFailure(entry.capability, principals, caller, target, capabilityId);
        return denied ?? { success: true, entry };
    }

    function inspect(target, capabilityId, options = {}, bound = null) {
        let normalized;
        try { normalized = normalizeOptions(options); }
        catch (error) { return failure('INVALID_OPTIONS', error.message); }
        if (bound && !current(bound)) return failure('CALLER_UNAVAILABLE', 'This capability client has expired.');
        const caller = bound?.id ?? normalized.caller ?? target;
        const resolved = resolve(target, capabilityId, normalized, caller, [caller]);
        if (!resolved.success) return resolved;
        if ((bound && !current(bound)) || core.getCapability(target, capabilityId) !== resolved.entry) {
            return failure('CALL_CANCELLED', 'An extension registration changed during inspection.');
        }
        return { success: true, data: { extensionId: target, ...core.snapshotCapability(resolved.entry.capability) } };
    }

    function revalidate() {
        revalidationPending = true;
        if (revalidating) return;
        revalidating = true;
        try {
            do {
                revalidationPending = false;
                for (const call of [...calls]) {
                    if (!call.controller.signal.aborted && !call.authorized()) call.controller.abort();
                }
            } while (revalidationPending);
        } finally { revalidating = false; }
    }

    async function execute(target, capabilityId, input, options = {}, parent = null, bound = null) {
        let normalized;
        try { normalized = normalizeOptions(options); }
        catch (error) { return failure('INVALID_OPTIONS', error.message); }
        if (bound && !current(bound)) return failure('CALLER_UNAVAILABLE', 'This capability client has expired.');
        if (parent && !parent.live()) return failure('CALL_CANCELLED', 'The parent capability call is no longer active.');
        const caller = parent?.target ?? bound?.id ?? normalized.caller ?? target;
        const principals = [...new Set([...(parent?.principals ?? []), caller])];
        const resolved = resolve(target, capabilityId, normalized, caller, principals);
        if (!resolved.success) return resolved;
        const { entry } = resolved;
        const { capability } = entry;
        const chain = parent?.chain ?? [];
        if (chain.some(frame => frame.target === target && frame.capabilityId === capabilityId)) {
            return failure('CALL_CYCLE', 'Capability composition contains a recursive call.', { target, capabilityId });
        }
        if (chain.length >= MAX_CALL_DEPTH) return failure('CALL_DEPTH_EXCEEDED', 'Capability call depth exceeds ' + MAX_CALL_DEPTH + '.');
        let data;
        try { data = cloneData(input === undefined ? null : input, 'INVALID_INPUT'); }
        catch (error) { return failure(error.code, error.message); }
        if (capability.input) {
            const errors = core.validateSchema(data, capability.input);
            if (errors.length) return failure('INVALID_INPUT', 'Capability input did not match its schema.', errors);
        }
        const tokens = [...new Set([...(parent?.tokens ?? []), bound ?? lifetime(caller), lifetime(target)])];
        if (tokens.some(token => !current(token))) return failure('CALL_CANCELLED', 'An extension lifetime changed before execution.');
        const controller = new AbortController();
        const nextChain = Object.freeze([...chain, Object.freeze({
            caller, target, capabilityId, contractVersion: capability.contractVersion,
        })]);
        const requestId = parent?.requestId ?? 'loom-call-' + (++requestCounter);
        const origin = parent?.origin ?? caller;
        let open = true;
        let timeout = null;
        let timedOut = false;
        const links = [];
        function authorized() {
            return tokens.every(current) && core.getCapability(target, capabilityId) === entry
                && principals.every(id => !unavailable(id, true)) && !unavailable(target, caller === target)
                && !permissionFailure(capability, principals, caller, target, capabilityId)
                && (!parent || parent.live());
        }
        function live() { return open && !controller.signal.aborted && authorized(); }
        const state = { target, principals, tokens, chain: nextChain, controller, requestId, origin, live, authorized };
        const requireLive = () => {
            if (!live()) {
                controller.abort();
                throw callError('CALL_CANCELLED', 'The capability call is no longer authorized or active.');
            }
        };
        const listen = signal => {
            if (!signal) return;
            const abort = () => controller.abort();
            links.push(() => signal.removeEventListener('abort', abort));
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
        };
        let cancelListener;
        const cancelled = new Promise(resolveCancelled => {
            cancelListener = () => resolveCancelled(failure(timedOut ? 'CALL_TIMEOUT' : 'CALL_CANCELLED',
                timedOut ? 'Capability call timed out.' : 'Capability call was cancelled or its authority ended.', { requestId }));
            controller.signal.addEventListener('abort', cancelListener, { once: true });
        });
        // Register cancellation before observing user signals or invoking any handler.
        calls.add(state);
        listen(normalized.signal);
        listen(parent?.controller.signal);
        for (const token of tokens) listen(token.controller.signal);
        if (normalized.timeoutMs !== undefined) timeout = setTimeout(() => { timedOut = true; controller.abort(); }, normalized.timeoutMs);
        const context = Object.freeze({
            caller, origin, target, capabilityId, requestId, callChain: nextChain,
            capabilityPermissions: Object.freeze([...capability.permissions]),
            servicePermissions: Object.freeze([...capability.servicePermissions]),
            signal: controller.signal,
            assertActive: requireLive,
            hasPermission: permission => live() && principals.every(id => core.checkPermission(id, permission)),
            call: (nextTarget, nextCapability, nextInput, nextOptions = {}) =>
                execute(nextTarget, nextCapability, nextInput, nextOptions, state),
            getState: key => {
                requireLive();
                const value = core.getState(target, key);
                const copied = value === undefined ? undefined : cloneData(value, 'INVALID_STATE');
                requireLive();
                return copied;
            },
            setState: (key, value) => {
                requireLive();
                const copied = cloneData(value, 'INVALID_STATE');
                requireLive();
                core.setState(target, key, copied);
                return cloneData(copied, 'INVALID_STATE');
            },
            deleteState: key => { requireLive(); return core.deleteState(target, key); },
        });
        let entered = false;
        const startedAt = Date.now();
        const work = async () => {
            try {
                requireLive();
                entered = true;
                const result = await capability.execute(data, context);
                requireLive();
                const output = cloneData(result, 'INVALID_OUTPUT');
                requireLive();
                if (capability.output) {
                    const errors = core.validateSchema(output, capability.output);
                    if (errors.length) return failure('INVALID_OUTPUT', 'Capability output did not match its schema.', errors);
                }
                return { success: true, data: output };
            } catch (error) {
                let details;
                try { if (error?.details !== undefined) details = cloneData(error.details, 'INVALID_OUTPUT'); }
                catch { /* Keep stable errors without live or non-JSON diagnostic references. */ }
                return failure(typeof error?.code === 'string' ? error.code : 'EXECUTION_FAILED',
                    error instanceof Error ? error.message : String(error), details);
            }
        };
        let outcome;
        try {
            outcome = await Promise.race([work(), cancelled]);
            return outcome;
        }
        finally {
            open = false;
            calls.delete(state);
            clearTimeout(timeout);
            for (const remove of links) remove();
            controller.signal.removeEventListener('abort', cancelListener);
            // Unawaited children and saved contexts cannot outlive their parent request.
            controller.abort();
            if (entered && outcome && core.emit) {
                const diagnostic = Object.freeze({
                    requestId, origin, caller, target, capabilityId, contractVersion: capability.contractVersion,
                    durationMs: Math.max(0, Date.now() - startedAt), success: outcome.success,
                    errorCode: outcome.success ? null : outcome.error.code,
                });
                // Notify only after the result and lifetime are final; observers cannot change them.
                void Promise.resolve().then(() => core.emit('core:capability:completed', diagnostic)).catch(() => {});
            }
        }
    }

    function createClient(owner) {
        core.assertRuntimeRegistration(owner);
        const token = lifetime(owner);
        if (!token || unavailable(owner, true)) throw callError('CALLER_UNAVAILABLE', 'Create capability clients during activation or while the extension is available.');
        const requireCurrent = () => {
            if (!current(token) || unavailable(owner, true)) throw callError('CALLER_UNAVAILABLE', 'This capability client is no longer active.');
        };
        return Object.freeze({
            signal: token.controller.signal,
            call: (target, capabilityId, input, options = {}) => execute(target, capabilityId, input, options, null, token),
            inspect: (target, capabilityId, options = {}) => inspect(target, capabilityId, options, token),
            openVersionedState: (key, options) => {
                requireCurrent();
                return core.openVersionedState(owner, key, options, requireCurrent);
            },
            getState: key => {
                requireCurrent();
                const value = core.getState(owner, key);
                const copied = value === undefined ? undefined : cloneData(value, 'INVALID_STATE');
                requireCurrent();
                return copied;
            },
            setState: (key, value) => {
                requireCurrent();
                const copied = cloneData(value, 'INVALID_STATE');
                requireCurrent();
                core.setState(owner, key, copied);
                return cloneData(copied, 'INVALID_STATE');
            },
            deleteState: key => { requireCurrent(); return core.deleteState(owner, key); },
        });
    }

    return { execute, inspect, createClient, invalidate, revalidate };
}
