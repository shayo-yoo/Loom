import { storageAccount } from './account.js';

const TABLE = 'keys';
const failure = code => Object.assign(new Error(code), { code });

function openDatabase(name, signal) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const request = indexedDB.open(name, 1);
        let stopped = false;
        function fail() {
            stopped = true;
            signal.removeEventListener('abort', fail);
            reject(failure('STATE_UNAVAILABLE'));
        }
        signal.addEventListener('abort', fail, { once: true });
        request.onblocked = request.onerror = fail;
        request.onupgradeneeded = () => {
            if (stopped) request.transaction.abort();
            else request.result.createObjectStore(TABLE, { keyPath: ['owner', 'key'] });
        };
        request.onsuccess = () => {
            signal.removeEventListener('abort', fail);
            if (stopped) request.result.close();
            else resolve(request.result);
        };
    });
}

// A successful put request is still provisional. In particular, quota failures
// can abort the entire transaction. Require strict durability for this backend.
function transact(db, mode, run) {
    return new Promise((resolve, reject) => {
        const write = mode === 'readwrite';
        const tx = db.transaction(TABLE, mode, write ? { durability: 'strict' } : {});
        let request;
        tx.oncomplete = () => resolve(request?.result);
        tx.onabort = () => reject(failure('SAVE_FAILED'));
        try {
            if (write && tx.durability !== 'strict') throw failure('UNSUPPORTED');
            request = run(tx.objectStore(TABLE), tx);
        } catch (error) {
            tx.abort();
            reject(error);
        }
    });
}

async function openRecords(name, controller, current) {
    const db = await openDatabase(name, controller.signal);
    const close = () => controller.abort();
    db.onversionchange = db.onclose = close;
    controller.signal.addEventListener('abort', () => db.close(), { once: true });
    if (controller.signal.aborted) { db.close(); throw failure('STATE_UNAVAILABLE'); }
    const assertAvailable = () => {
        if (controller.signal.aborted || !current()) throw failure('STATE_UNAVAILABLE');
    };
    await transact(db, 'readwrite', () => {});
    const cache = new Map();
    for (const row of await transact(db, 'readonly', table => table.getAll())) {
        if (!cache.has(row.owner)) cache.set(row.owner, new Map());
        cache.get(row.owner).set(row.key, row);
    }
    assertAvailable();
    return Object.freeze({
        assertAvailable,
        signal: controller.signal,
        load(owner) {
            assertAvailable();
            return [...(cache.get(owner)?.values() ?? [])];
        },
        async save(row) {
            assertAvailable();
            const { owner, key } = row;
            const address = [owner, key];
            if (!cache.has(owner)) cache.set(owner, new Map());
            const records = cache.get(owner);
            await transact(db, 'readwrite', (table, tx) => {
                const previous = table.get(address);
                previous.onsuccess = () => {
                    const prior = previous.result;
                    if (prior && (!Number.isSafeInteger(prior.revision) || prior.revision >= row.revision)) tx.abort();
                    else table.put(row);
                };
            });
            if (cache.get(owner) !== records) throw failure('RECEIPT_EXPIRED');
            records.set(key, row);
            // A new transaction reads storage, never the startup cache or ST's
            // mutable settings. Core checks the exact payload and identity.
            const result = await transact(db, 'readonly', table => table.get(address));
            assertAvailable();
            return result;
        },
        removeOwner(owner) {
            assertAvailable();
            if (!cache.delete(owner)) return;
            // An array sorts after every string key. Include tombstones too.
            const range = IDBKeyRange.bound([owner], [owner, []]);
            void transact(db, 'readwrite', table => table.delete(range)).catch(() => {
                close();
                console.warn('[Loom] Failed to remove local extension state. Reload and verify the account.');
            });
        },
    });
}

// The lock covers hydration as well as every subsequent write. Another page
// still has the ordinary ST adapter, but cannot obtain a local receipt provider.
async function lockRecords(scope, controller, current) {
    if (!navigator.locks?.request || !globalThis.indexedDB) throw failure('UNSUPPORTED');
    const name = 'loom-owned-state-v1:' + scope;
    return new Promise((resolve, reject) => {
        controller.signal.throwIfAborted();
        const stopped = () => reject(failure('STATE_UNAVAILABLE'));
        controller.signal.addEventListener('abort', stopped, { once: true });
        navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, async lock => {
            if (!lock) throw failure('STATE_BUSY');
            const records = await openRecords(name, controller, current);
            if (controller.signal.aborted) throw failure('STATE_UNAVAILABLE');
            const held = new Promise(release => controller.signal.addEventListener('abort', release, { once: true }));
            controller.signal.removeEventListener('abort', stopped);
            resolve(records);
            await held;
        }).catch(reject);
    });
}

// Called before Host attaches the synchronous state store. No network or disk
// reads on getState, read or commit. Node and non-ST embeddings use their own store.
export async function openPageState() {
    if (!globalThis.window || !globalThis.SillyTavern?.getContext || !/^https?:$/.test(globalThis.location?.protocol)) return null;
    const controller = new AbortController();
    const settings = SillyTavern.getContext().extensionSettings;
    const timeout = setTimeout(() => controller.abort(), 5000);
    const stop = () => controller.abort();
    window.addEventListener('pagehide', stop, { once: true, signal: controller.signal });
    // The ordinary ST adapter can still serve this settings object if
    // the optional browser backend or initial account lookup is unavailable.
    const sameSettings = () => settings === SillyTavern.getContext()?.extensionSettings;
    let current = sameSettings;
    let denied = false;
    try {
        const users = await Promise.race([import('/scripts/user.js'), new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(failure('STATE_UNAVAILABLE')), { once: true });
        })]);
        const account = async signal => {
            const response = await fetch('/api/users/me', { credentials: 'same-origin', signal, cache: 'no-store' });
            if (response.status === 401 || response.status === 403) {
                denied = true;
                stop();
            }
            if (!response.ok) throw failure('STATE_UNAVAILABLE');
            return storageAccount(await response.json(), users.accountsEnabled).scope;
        };
        const scope = await account(controller.signal);
        current = () => {
            if (!sameSettings()) return false;
            const user = users.accountsEnabled ? users.currentUser : { handle: 'default-user', created: 0 };
            try { return storageAccount(user, users.accountsEnabled).scope === scope; }
            catch { return false; }
        };
        if (!current()) throw failure('STATE_UNAVAILABLE');
        const records = await lockRecords(scope, controller, current);
        // A different tab can change the shared login while this page is
        // waiting. Only the query is cancelled, never the committed write.
        const verifyScope = async signal => {
            if (await account(signal) !== scope) stop();
            return !controller.signal.aborted && current();
        };
        return { current: () => !controller.signal.aborted && current(), versioned: { ...records, verifyScope } };
    } catch (error) {
        stop();
        return { current: () => !denied && current(), error: error?.code === 'STATE_BUSY' ? 'STATE_BUSY' : 'UNSUPPORTED' };
    } finally {
        clearTimeout(timeout);
    }
}
