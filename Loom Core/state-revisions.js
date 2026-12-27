import { cloneData } from './capabilities.js';

const MAX_WAITERS = 32;
const MAX_WRITES = 64;
const MAX_IDS = 1024;
const MAX_KEYS = 256;
const WAIT_MS = 10_000;
const issue = code => Object.assign(new Error(code), { code });
const validRevision = n => Number.isSafeInteger(n) && n >= 0;
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,159}$/.test(id);
const copy = value => cloneData(value, 'INVALID_STATE');

function fields(value, a, b) {
    const object = copy(value);
    if (!object || Array.isArray(object) || typeof object !== 'object' ||
        Object.keys(object).length !== 2 || !Object.hasOwn(object, a) || !Object.hasOwn(object, b)) throw issue('INVALID_STATE');
    return object;
}

function finish(entry, status) {
    entry.status = status;
    // Verification may abort an asynchronous host request. Run callbacks
    // outside the synchronous commit, including for superseded operations.
    for (const notify of entry.waiters) queueMicrotask(notify);
}

// Only explicitly opened keys have a ledger. Their values still live in the
// normal owner map. No caller code runs between the final comparison and swap.
export function createStateRevisions({ states, store, assertAvailable, saveSnapshot }) {
    const owners = new Map();
    // Page revisions are opaque. A large restored revision for one key must
    // not exhaust the counter for every other key in the runtime.
    let clock = Date.now() * 1024;

    function next(previous = 0) {
        const revision = Math.max(clock + 1, previous + 1);
        if (!validRevision(revision)) throw issue('REVISION_EXHAUSTED');
        clock++;
        return revision;
    }

    function ledger(owner) {
        if (!owners.has(owner)) owners.set(owner, { keys: new Map(), ids: new Set(), generation: 0, waiting: 0, saving: 0 });
        return owners.get(owner);
    }

    function remember(book, id) {
        if (id === null) return;
        book.ids.add(id);
        if (book.ids.size > MAX_IDS) book.ids.delete(book.ids.values().next().value);
    }

    function invalidate(owner) {
        const book = owners.get(owner);
        if (!book) return;
        book.generation++;
        for (const entry of book.keys.values()) {
            if (!entry.browser && entry.revision < Number.MAX_SAFE_INTEGER) entry.revision = next(entry.revision);
            entry.operationId = null;
            finish(entry, 'RECEIPT_EXPIRED');
        }
    }

    function forget(owner) {
        invalidate(owner);
        owners.delete(owner);
    }

    // Durable rows take precedence over the compatibility snapshot, including
    // a tombstone when the last key was deleted. Never revive an old receipt.
    function restore(owner) {
        const backend = store()?.versioned;
        if (!backend) return;
        const rows = backend.load(owner);
        if (!Array.isArray(rows) || rows.length > MAX_KEYS) throw issue('STATE_UNAVAILABLE');
        if (!rows.length) return;
        const checked = new Map();
        for (const row of rows) {
            if (row?.owner !== owner || typeof row.key !== 'string' || !row.key.trim() || checked.has(row.key) ||
                !validRevision(row.revision) || typeof row.present !== 'boolean' ||
                (!row.present && row.value !== null) || (row.operationId !== null && !validId(row.operationId))) {
                throw issue('STATE_UNAVAILABLE');
            }
            checked.set(row.key, { ...row, value: copy(row.value) });
        }
        const book = ledger(owner);
        if (new Set([...book.keys.keys(), ...checked.keys()]).size > MAX_KEYS) throw issue('STATE_KEY_LIMIT');
        if (!states.has(owner)) states.set(owner, new Map());
        const values = states.get(owner);
        for (const row of checked.values()) {
            if (book.keys.has(row.key)) continue;
            if (row.present) values.set(row.key, row.value);
            else values.delete(row.key);
            book.keys.set(row.key, { revision: row.revision, browser: true, operationId: null, waiters: new Set() });
            remember(book, row.operationId);
        }
    }

    function persist(owner, key, entry, record) {
        const backend = store().versioned;
        // Coalesce before starting I/O. A failed synchronous activation can
        // still replace this pending row with the restored checkpoint.
        entry.queued = record;
        if (entry.scheduled) return;
        entry.scheduled = true;
        const book = owners.get(owner);
        book.saving++;
        queueMicrotask(async () => {
            entry.scheduled = false;
            const row = entry.queued;
            entry.queued = null;
            const latest = () => owners.get(owner)?.keys.get(key) === entry && entry.revision === row.revision;
            let status = 'SAVE_FAILED';
            try {
                if (!row || !latest()) return;
                const result = await backend.save(structuredClone(row));
                if (result?.owner === owner && result.key === key && result.revision === row.revision &&
                    result.operationId === row.operationId && result.present === row.present &&
                    JSON.stringify(copy(result.value)) === JSON.stringify(row.value)) status = 'verified';
            } catch { /* Backend errors and state contents stay private. */ }
            finally { book.saving--; }
            if (latest()) finish(entry, status);
        });
    }

    function apply(owner, key, entry, generation, present, value, expected, operationId) {
        const book = owners.get(owner);
        if (book?.keys.get(key) !== entry || book.generation !== generation) throw issue('STATE_UNAVAILABLE');
        if (expected !== undefined && expected !== entry.revision) throw issue('HOST_REVISION_CONFLICT');
        if (operationId !== null && (book.ids.has(operationId) ||
            [...book.keys.values()].some(other => other.operationId === operationId))) throw issue('DUPLICATE_OPERATION_ID');
        if (entry.browser && !entry.scheduled && book.saving >= MAX_WRITES) throw issue('STATE_BUSY');
        const revision = next(entry.revision);
        if (!states.has(owner)) states.set(owner, new Map());
        const values = states.get(owner);
        if (present) values.set(key, value);
        else values.delete(key);
        entry.revision = revision;
        entry.operationId = operationId;
        remember(book, operationId);
        finish(entry, 'pending');
        if (entry.browser) persist(owner, key, entry, { owner, key, revision, operationId, present, value });
        saveSnapshot(owner);
        return revision;
    }

    function check(owner, key, browser) {
        assertAvailable(owner, key);
        if (browser) {
            const backend = store()?.versioned;
            if (!backend) throw issue(store()?.browserError ?? 'UNSUPPORTED');
            if (backend.signal?.aborted) throw issue('STATE_UNAVAILABLE');
            backend.assertAvailable();
        }
    }

    function open(owner, key, options, requireCurrent) {
        const browser = options !== undefined;
        if (browser) {
            const config = copy(options);
            if (config?.storage !== 'browser' || Object.keys(config).length !== 1) throw issue('UNSUPPORTED');
        }
        requireCurrent();
        // A restored browser key also needs a live backend when opened with
        // no options. Never advertise v2 after losing the storage connection.
        check(owner, key, browser || owners.get(owner)?.keys.get(key)?.browser);
        const book = ledger(owner);
        const generation = book.generation;
        let entry = book.keys.get(key);
        if (!entry) {
            if (book.keys.size >= MAX_KEYS) throw issue('STATE_KEY_LIMIT');
            const values = states.get(owner);
            const old = values?.get(key);
            const present = values?.has(key);
            const detached = present ? copy(old) : undefined;
            requireCurrent();
            check(owner, key, browser);
            if (owners.get(owner) !== book || book.generation !== generation || book.keys.has(key) ||
                states.get(owner) !== values || values?.has(key) !== present || !Object.is(values?.get(key), old)) {
                throw issue('STATE_UNAVAILABLE');
            }
            entry = { revision: next(), browser, operationId: null, waiters: new Set() };
            if (present) values.set(key, detached);
            book.keys.set(key, entry);
        } else if (browser && !entry.browser) {
            // An existing A handle must not silently acquire receipt authority.
            entry.browser = true;
        }
        const durable = entry.browser;
        const backend = durable ? store().versioned : null;
        function guard() {
            requireCurrent();
            if (owners.get(owner) !== book || book.generation !== generation || book.keys.get(key) !== entry) {
                throw issue('STATE_UNAVAILABLE');
            }
            check(owner, key, entry.browser);
        }
        function read() { guard(); return entry.revision; }
        function commit(expected, payload, operationId = null) {
            guard();
            if (!validRevision(expected)) throw issue('INVALID_REVISION');
            if (operationId !== null && (!durable || !validId(operationId))) throw issue('INVALID_OPERATION_ID');
            const { present, value } = fields(payload, 'present', 'value');
            if (typeof present !== 'boolean' || (!present && value !== null)) throw issue('INVALID_STATE');
            // Proxy traps in input validation may have written or revoked us.
            guard();
            return apply(owner, key, entry, generation, present, value, expected, operationId);
        }
        async function readReceipt(query, signal) {
            guard();
            const { operationId, revision } = fields(query, 'operationId', 'revision');
            if (!validId(operationId) || !validRevision(revision) || !(signal instanceof AbortSignal)) {
                throw issue('INVALID_RECEIPT_QUERY');
            }
            function status() {
                guard();
                if (signal.aborted) throw issue('RECEIPT_CANCELLED');
                if (entry.operationId !== operationId || entry.revision !== revision) throw issue('RECEIPT_EXPIRED');
                if (entry.status === 'pending') return false;
                if (entry.status !== 'verified') throw issue('SAVE_FAILED');
                return true;
            }
            if (!status() || backend.verifyScope) {
                if (book.waiting >= MAX_WAITERS) throw issue('RECEIPT_LIMIT');
                await new Promise((resolve, reject) => {
                    const verification = new AbortController();
                    const timeout = setTimeout(() => done('RECEIPT_TIMEOUT'), WAIT_MS);
                    const cancel = () => done('RECEIPT_CANCELLED');
                    const lost = () => done('STATE_UNAVAILABLE');
                    let verifying = false;
                    function wake() {
                        if (!entry.waiters.has(wake)) return;
                        try {
                            if (!status() || verifying) return;
                            if (!backend.verifyScope) return done();
                            verifying = true;
                            Promise.resolve(backend.verifyScope(verification.signal)).then(
                                valid => done(valid === true ? undefined : 'STATE_UNAVAILABLE'), lost);
                        } catch (error) { done(error?.code || 'STATE_UNAVAILABLE'); }
                    }
                    function done(code) {
                        if (!entry.waiters.delete(wake)) return;
                        book.waiting--;
                        clearTimeout(timeout);
                        signal.removeEventListener('abort', cancel);
                        backend.signal?.removeEventListener('abort', lost);
                        verification.abort();
                        if (code) reject(issue(code));
                        else resolve();
                    }
                    book.waiting++;
                    entry.waiters.add(wake);
                    signal.addEventListener('abort', cancel, { once: true });
                    backend.signal?.addEventListener('abort', lost, { once: true });
                    wake();
                });
                status();
            }
            return Object.freeze({ contractVersion: 1, operationId, revision, readback: true, durable: true });
        }
        return Object.freeze(durable ? { contractVersion: 2, read, commit, readReceipt } : { contractVersion: 1, read, commit });
    }

    function legacy(owner, key, present, value) {
        const book = owners.get(owner);
        const entry = book?.keys.get(key);
        if (!entry) return false;
        // A preserved reload can reuse the same key entry during validation.
        const generation = book.generation;
        const detached = present ? copy(value) : null;
        check(owner, key, entry.browser);
        apply(owner, key, entry, generation, present, detached, undefined, null);
        return true;
    }

    function checkpoint(owner) {
        const modes = new Map();
        for (const [key, entry] of owners.get(owner)?.keys ?? []) modes.set(key, entry.browser);
        return modes;
    }

    function rollback(owner, modes) {
        invalidate(owner);
        const values = states.get(owner);
        const keys = owners.get(owner)?.keys;
        for (const [key, entry] of keys ?? []) {
            // Enrollment itself is part of activation. A legacy checkpoint
            // can contain values the browser JSON store must never receive.
            if (!modes.get(key)) {
                entry.queued = null;
                if (!modes.has(key)) keys.delete(key);
                else entry.browser = false;
                continue;
            }
            // The activation hook and its cleanup are synchronous. Only a
            // queued write can contain transient data from this activation.
            if (!entry.browser || !entry.scheduled) continue;
            // At the final revision the key is already sealed. Replace any
            // queued transient payload without wrapping the revision.
            if (entry.revision < Number.MAX_SAFE_INTEGER) entry.revision = next(entry.revision);
            const present = values.has(key);
            persist(owner, key, entry, { owner, key, revision: entry.revision, operationId: null,
                present, value: present ? values.get(key) : null });
        }
    }

    return { open, legacy, restore, invalidate, forget, checkpoint, rollback,
        tracked: (owner, key) => owners.get(owner)?.keys.has(key),
        changeStore(keep) {
            for (const owner of owners.keys()) {
                if (keep(owner)) invalidate(owner);
                else forget(owner);
            }
        } };
}
