/** Browser-local package records; the caller supplies an authenticated user scope. */
const DATABASE_PREFIX = 'loom-local-importer-v1';
const STORE_NAME = 'packages';

function storageError(code, message, cause) {
    return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });
}

function invalidRecord(message) {
    throw storageError('INVALID_RECORD', `Invalid local package record: ${message}`);
}

function validateId(id) {
    if (typeof id !== 'string' || id.trim() === '') {
        throw storageError('INVALID_ID', 'A non-empty local package id is required.');
    }
}

function validateRecord(record) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) invalidRecord('expected an object.');
    if (record.schemaVersion !== 1) invalidRecord('schemaVersion must be 1.');
    if (typeof record.id !== 'string' || record.id.trim() === '') invalidRecord('id must be a non-empty string.');
    if (!record.manifest || typeof record.manifest !== 'object' || Array.isArray(record.manifest)
        || record.manifest.id !== record.id) invalidRecord('manifest.id must match the record id.');
    if (!Array.isArray(record.files)) invalidRecord('files must be an array.');
    const paths = new Set();
    let bytes = 0;
    for (const file of record.files) {
        if (!file || typeof file !== 'object' || Array.isArray(file)
            || typeof file.path !== 'string' || file.path.trim() === '' || !(file.data instanceof Uint8Array)) {
            invalidRecord('each file requires a non-empty path and Uint8Array data.');
        }
        if (paths.has(file.path)) invalidRecord('file paths must be unique.');
        paths.add(file.path);
        bytes += file.data.byteLength;
    }
    if (!Number.isSafeInteger(record.byteLength) || record.byteLength < 0 || record.byteLength !== bytes) {
        invalidRecord('byteLength must equal the total file byte length.');
    }
    if (typeof record.contentHash !== 'string' || record.contentHash.trim() === '') {
        invalidRecord('contentHash must be a non-empty string.');
    }
    if (typeof record.enabled !== 'boolean') invalidRecord('enabled must be a boolean.');
    for (const field of ['installedAt', 'updatedAt']) {
        if (!Number.isSafeInteger(record[field]) || record[field] < 0) {
            invalidRecord(`${field} must be a non-negative integer timestamp in milliseconds.`);
        }
    }
    return record;
}

function transactionError(error) {
    const detail = error?.message ? ` ${error.message}` : '';
    return storageError('STORAGE_TRANSACTION_FAILED', `The local package transaction did not commit.${detail}`, error);
}

function packageStore(database) {
    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        database.close();
    }
    database.onversionchange = close;
    database.onclose = () => { closed = true; };

    // Request success only supplies a provisional result. The transaction can
    // still abort (for example on quota failure); only oncomplete is durable.
    function transact(mode, requestFrom, project = () => undefined) {
        return new Promise((resolve, reject) => {
            if (closed) {
                reject(storageError('STORAGE_CLOSED', 'The local package store is closed.'));
                return;
            }
            let transaction;
            let request;
            let result;
            let failure;
            try {
                transaction = database.transaction(STORE_NAME, mode);
                transaction.oncomplete = () => {
                    try { resolve(project(result)); }
                    catch (error) { reject(error); }
                };
                transaction.onabort = () => reject(transactionError(transaction.error ?? failure));
                transaction.onerror = () => { failure ??= transaction.error; };
                request = requestFrom(transaction.objectStore(STORE_NAME));
                request.onsuccess = () => { result = request.result; };
                request.onerror = () => { failure = request.error; };
            } catch (error) {
                // Abort any transaction created before a synchronous clone or
                // object-store error. No queued write should outlive this error.
                try { transaction?.abort(); } catch { /* Already finished. */ }
                reject(transactionError(error));
            }
        });
    }

    return Object.freeze({
        async list() {
            return transact('readonly', store => store.getAll(), records => records.map(validateRecord));
        },
        async get(id) {
            if (closed) throw storageError('STORAGE_CLOSED', 'The local package store is closed.');
            validateId(id);
            return transact('readonly', store => store.get(id), record => record === undefined ? undefined : validateRecord(record));
        },
        async put(record) {
            if (closed) throw storageError('STORAGE_CLOSED', 'The local package store is closed.');
            validateRecord(record);
            return transact('readwrite', store => store.put(record));
        },
        async remove(id) {
            if (closed) throw storageError('STORAGE_CLOSED', 'The local package store is closed.');
            validateId(id);
            return transact('readwrite', store => store.delete(id));
        },
        close,
    });
}

/**
 * Open a v1 IndexedDB package store for one user scope. Scope should be built
 * by packageAccount using the authenticated profile and host mode, never a
 * shared fallback. Missing get() returns undefined; put()/remove() return void.
 * close() rejects new operations while already-started transactions may finish.
 */
export async function openPackageStore({ scope, existingOnly = false, indexedDB = globalThis.indexedDB } = {}) {
    if (typeof scope !== 'string' || scope.trim() === '') {
        throw storageError('INVALID_SCOPE', 'A non-empty authenticated user scope is required for local packages.');
    }
    if (!indexedDB || typeof indexedDB.open !== 'function') {
        throw storageError('STORAGE_UNAVAILABLE', 'IndexedDB is unavailable; local packages cannot be saved in this browser.');
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let request;
        let upgradeError;
        function fail(error) {
            if (settled) return;
            settled = true;
            reject(error);
        }
        try { request = indexedDB.open(`${DATABASE_PREFIX}:${scope}`, 1); }
        catch (error) {
            fail(storageError('STORAGE_OPEN_FAILED', `Cannot open the local package database. ${error.message}`, error));
            return;
        }
        request.onblocked = () => fail(storageError('STORAGE_BLOCKED',
            'Opening the local package database is blocked by another tab. Close other Loom tabs and try again.'));
        request.onupgradeneeded = () => {
            if (settled || existingOnly) {
                // An already-rejected blocked request can become unblocked later.
                // Do not leave a hidden connection or run a late schema upgrade.
                try { request.transaction.abort(); } catch { /* Already finished. */ }
                request.result.close();
                return;
            }
            try {
                if (!request.result.objectStoreNames.contains(STORE_NAME)) {
                    request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
                }
            } catch (error) {
                upgradeError = error;
                try { request.transaction.abort(); } catch { /* Already aborted. */ }
            }
        };
        request.onerror = () => {
            const error = upgradeError ?? request.error;
            fail(storageError('STORAGE_OPEN_FAILED', `Cannot open the local package database.${error?.message ? ` ${error.message}` : ''}`, error));
        };
        request.onsuccess = () => {
            const database = request.result;
            if (settled) {
                database.close();
                return;
            }
            if (!database.objectStoreNames.contains(STORE_NAME)) {
                database.close();
                fail(storageError('STORAGE_OPEN_FAILED', 'The local package database is missing its packages store.'));
                return;
            }
            settled = true;
            resolve(packageStore(database));
        };
    });
}

// Only canonical v1 default-user timestamp databases are candidates. Their
// names cannot prove ownership. Never restore or run them on startup.
function legacyScope(scope) {
    return /^\["default-user","[0-9]{1,16}"\]$/.test(scope);
}

async function readLegacy(scope, read) {
    if (!legacyScope(scope)) throw new Error('旧包库标识无效。');
    const store = await openPackageStore({ scope, existingOnly: true });
    try { return await read(store); } finally { store.close(); }
}

export async function findLegacyPackages(signal) {
    if (!globalThis.indexedDB?.databases) throw new Error('浏览器不支持查找旧库，请重新选择原 ZIP。');
    const prefix = DATABASE_PREFIX + ':';
    const items = [];
    let failed = 0;
    for (const { name } of await indexedDB.databases()) {
        signal.throwIfAborted();
        if (!name?.startsWith(prefix)) continue;
        const scope = name.slice(prefix.length);
        if (!legacyScope(scope)) continue;
        try {
            const records = await readLegacy(scope, store => store.list());
            for (const { id, contentHash, manifest, updatedAt, enabled } of records) {
                items.push({ scope, id, contentHash, version: manifest.version, updatedAt, enabled });
            }
        } catch { failed++; }
    }
    return { items: items.sort((a, b) => b.updatedAt - a.updatedAt), failed };
}

export async function previewLegacyPackage(item, manager) {
    const record = await readLegacy(item.scope, store => store.get(item.id));
    if (!record || record.contentHash !== item.contentHash || record.enabled !== item.enabled) {
        throw new Error('旧包已改变，请重新查找。');
    }
    const preview = await manager.preview(record.files, record.github);
    if (preview.pkg.manifest.id !== item.id || preview.contentHash !== item.contentHash) throw new Error('旧包校验失败。');
    if (preview.action !== 'install') throw new Error('当前库已有此 ID，不能用旧包覆盖。');
    return Object.freeze({ ...preview, restoreDisabled: !record.enabled });
}
