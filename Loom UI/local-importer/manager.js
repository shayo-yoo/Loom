import { normalizePackage } from './archive.js';
import { analyzePackage, fingerprintPackage, materializePackage } from './modules.js';

import { normalizeGitHubRepo } from './github.js';

function sourceOf(value) {
    if (typeof value?.sha !== 'string' || !/^[a-f0-9]{40}$/.test(value.sha)) return null;
    try { return Object.freeze({ repo: normalizeGitHubRepo(value.repo), sha: value.sha }); }
    catch { return null; } // An unreadable optional source must not prevent offline restore.
}
const sameSource = (a, b) => a?.repo === b?.repo && a?.sha === b?.sha;

function issue(message, code = 'LOCAL_IMPORT_FAILED') { return Object.assign(new Error(message), { code }); }
const sameIdentity = (a, b) => a.id === b.id && (a.author ?? null) === (b.author ?? null);

/** Independent source owner: never puts temporary blob URLs in the URL installer. */
export function createPackageManager({ core, store, rescan = async () => {}, onChange = () => {}, isIdReserved = () => false, materialize = materializePackage, analyze = analyzePackage, fingerprint = fingerprintPackage }) {
    let closed = false;
    let tail = Promise.resolve();
    let restoring = true;
    let warning = null;
    let closing = null;
    const records = new Map();
    const attempts = new Map();
    const errors = new Map();
    const pendingWrites = new Set();
    function persist(operation, value) {
        live();
        const work = Promise.resolve().then(() => { live(); return store[operation](value); });
        pendingWrites.add(work);
        void work.finally(() => pendingWrites.delete(work)).catch(() => {});
        return work;
    }
    function live() { if (closed) throw issue('本地导入会话已停止。', 'SESSION_CLOSED'); }
    function changed() { try { onChange(); } catch { /* A view cannot break storage/lifecycle. */ } }
    function state(id) { return core.getExtensionState(id); }
    function owns(attempt) { return Boolean(attempt && typeof attempt.runtime?.entry === 'string' && state(attempt.id)?.entry === attempt.runtime.entry); }
    function drop(attempt, preserveData = true) {
        if (!attempt) return;
        if (owns(attempt)) core.unloadExtension(attempt.id, { preserveData });
        attempt.runtime.release();
        if (attempts.get(attempt.id) === attempt) attempts.delete(attempt.id);
    }
    function foreign(id) { const registered = state(id); return registered && !owns(attempts.get(id) ?? { id, runtime: { entry: Symbol() } }); }
    function checkConflict(manifest, old) {
        if (manifest.id === 'local-importer' || manifest.id === 'loom-core' || manifest.id === 'loom-ui' || manifest.id === 'loom-host') throw issue('该 ID 为 Loom 保留，请修改扩展 ID。', 'ID_CONFLICT');
        if (isIdReserved(manifest.id)) throw issue('该 ID 已被另一个安装来源占用，请修改扩展 ID。', 'ID_CONFLICT');
        if (old && !sameIdentity(old.manifest, manifest)) throw issue('相同 ID 属于另一作者，不能覆盖已有包。', 'IDENTITY_CONFLICT');
        if (foreign(manifest.id)) throw issue('该 ID 已由其他安装来源注册，不能覆盖。', 'ID_CONFLICT');
    }
    async function prepare(files) {
        live();
        const pkg = normalizePackage(files);
        const plan = analyze(pkg);
        const contentHash = await fingerprint(pkg);
        live();
        return { pkg, plan, contentHash };
    }
    async function load(record, prepared = null) {
        live();
        checkConflict(record.manifest, records.get(record.id));
        const checked = prepared ?? await prepare(record.files);
        if (checked.contentHash !== record.contentHash) throw issue('包内容指纹不匹配，未执行此包。', 'CONTENT_CHANGED');
        live();
        const runtime = materialize(checked.pkg, { plan: checked.plan });
        const attempt = { id: record.id, runtime };
        attempts.set(record.id, attempt);
        try {
            const result = await core.importExtension(runtime.entry, {
                activate: false,
                manifest: { ...checked.pkg.manifest, author: checked.pkg.manifest.author ?? null, declaredId: record.id, entry: runtime.entry, content: null, contentHash: record.contentHash },
            });
            // import()/async factories cannot be aborted: a late registration is
            // released only if its unique entry still identifies THIS attempt.
            if (closed) { drop(attempt); live(); }
            if (result.error || !owns(attempt)) throw issue(result.error?.message ?? '包没有注册到预期入口。', result.error?.code);
            return result;
        } catch (error) { drop(attempt); throw error; }
    }
    function startOwned() {
        const ids = [...records.values()].filter(record => record.enabled && owns(attempts.get(record.id) ?? { id: record.id, runtime: { entry: null } })).map(record => record.id);
        const result = core.startExtensions({ ids });
        for (const id of result.activated) errors.delete(id);
        for (const failure of result.failed) errors.set(failure.id, failure.error?.message ?? '激活失败');
        return result;
    }
    function startRecord(id) {
        const failure = startOwned().failed.find(item => item.id === id);
        if (failure && failure.error?.code !== 'DEPENDENCY_MISSING') throw issue(failure.error?.message ?? '扩展激活失败。', failure.error?.code);
        return failure;
    }
    async function notifyInstaller() {
        live();
        try { await rescan(); warning = null; }
        catch (error) { warning = `本地包已处理，原安装器重新扫描失败：${error.message}`; }
        live();
    }
    const ready = (async () => {
        try {
            const saved = await store.list(); live();
            for (const record of saved) records.set(record.id, record);
            for (const record of saved) {
                if (!record.enabled) continue;
                try { await load(record); } catch (error) { if (closed) throw error; errors.set(record.id, error.message); }
            }
            live(); startOwned(); await notifyInstaller();
        } finally { restoring = false; changed(); }
    })();
    // The UI observes ready too; this catch prevents teardown from leaving an
    // otherwise unobserved rejection when a factory completes after disabling.
    void ready.catch(() => {});
    function queue(action) {
        const work = tail.then(() => ready).then(() => { live(); return action(); });
        tail = work.catch(() => {});
        return work.finally(changed);
    }
    async function restorePrevious(old, current) {
        drop(attempts.get(current.id));
        if (old) { await persist('put', old); records.set(old.id, old); }
        else { await persist('remove', current.id); records.delete(current.id); }
        if (!closed && old?.enabled && !foreign(old.id)) {
            await load(old); startOwned();
        }
    }
    return {
        ready,
        get restoring() { return restoring; },
        get warning() { return warning; },
        list() {
            return [...records.values()].map(record => {
                const { id, manifest, enabled, contentHash, byteLength } = record;
                const runtime = enabled && owns(attempts.get(id)) ? state(id) : null;
                return {
                    id, name: manifest.name, version: manifest.version, author: manifest.author ?? null,
                    entry: manifest.entry, permissions: manifest.permissions, dependencies: manifest.dependencies,
                    enabled, contentHash, byteLength, fileCount: record.files.length, github: sourceOf(record.github),
                    state: runtime?.state ?? (enabled ? 'unavailable' : 'disabled'),
                    missingDependencies: runtime?.missingDependencies ?? [],
                    errorCode: runtime?.error?.code ?? null,
                    error: enabled ? errors.get(id) ?? runtime?.error?.message ?? null : null,
                };
            });
        },
        async preview(files, source, expectedId) {
            await ready; live();
            const prepared = await prepare(files);
            const old = await store.get(prepared.pkg.manifest.id); live();
            checkConflict(prepared.pkg.manifest, old);
            const github = sourceOf(source);
            if (source && !github) throw issue('GitHub 来源无效。', 'INVALID_SOURCE');
            const previousGitHub = sourceOf(old?.github);
            if (expectedId && (expectedId !== old?.id || !github || github.repo !== previousGitHub?.repo)) {
                throw issue('更新包 ID 或来源与已安装扩展不一致。', 'SOURCE_MISMATCH');
            }
            let action = old ? 'update' : 'install';
            if (old?.contentHash === prepared.contentHash) {
                action = github && !sameSource(previousGitHub, github) ? 'track' : 'identical';
            }
            return Object.freeze({ ...prepared, action, github, previousGitHub,
                previousHash: old?.contentHash, previousVersion: old?.manifest.version ?? null, previousEnabled: old?.enabled ?? null });
        },
        install(preview) {
            return queue(async () => {
                // Re-validate bytes at the commit boundary, never trust a mutable preview.
                const prepared = await prepare(preview.pkg.files);
                if (prepared.contentHash !== preview.contentHash) throw issue('预览后的包已改变，请重新选择。', 'CONTENT_CHANGED');
                const old = await store.get(prepared.pkg.manifest.id); live();
                checkConflict(prepared.pkg.manifest, old);
                const github = preview.github;
                if (old?.contentHash !== preview.previousHash || !sameSource(sourceOf(old?.github), preview.previousGitHub)) {
                    throw issue('安装记录已改变，请重新预览。', 'STALE_PREVIEW');
                }
                if (old?.contentHash === prepared.contentHash) {
                    if (!github || sameSource(old.github, github)) return { id: old.id, identical: true };
                    const tracked = { ...old, github, updatedAt: Date.now() };
                    await persist('put', tracked); live(); records.set(old.id, tracked);
                    return { id: old.id, tracked: true };
                }
                const now = Date.now();
                const record = { schemaVersion: 1, id: prepared.pkg.manifest.id, manifest: prepared.pkg.manifest, files: prepared.pkg.files, byteLength: prepared.pkg.byteLength, contentHash: prepared.contentHash, enabled: old?.enabled ?? !preview.restoreDisabled, installedAt: old?.installedAt ?? now, updatedAt: now };
                if (github) record.github = github;
                let committed = false;
                drop(attempts.get(record.id));
                try {
                    if (record.enabled) await load(record, prepared);
                    live(); await persist('put', record); committed = true; records.set(record.id, record); live();
                    const started = startOwned();
                    const failure = started.failed.find(item => item.id === record.id);
                    if (failure && failure.error?.code !== 'DEPENDENCY_MISSING') throw issue(failure.error?.message ?? '扩展激活失败。', failure.error?.code);
                    await notifyInstaller();
                    return { id: record.id, identical: false, enabled: record.enabled, pendingDependencies: failure?.error?.code === 'DEPENDENCY_MISSING' };
                } catch (error) {
                    drop(attempts.get(record.id));
                    if (committed && !closed) {
                        try { await restorePrevious(old, record); }
                        catch (rollback) { errors.set(record.id, `${error.message}；恢复失败：${rollback.message}`); throw issue(`${error.message}；旧包恢复失败：${rollback.message}`, 'ROLLBACK_FAILED'); }
                    } else if (!closed && old?.enabled && !foreign(old.id)) {
                        try { await load(old); startOwned(); } catch (rollback) { errors.set(old.id, `旧包仍已保存，运行恢复失败：${rollback.message}`); }
                    }
                    throw error;
                }
            });
        },
        setEnabled(id, enabled) {
            return queue(async () => {
                const old = await store.get(id); live();
                if (!old) throw issue('没有这个本地包。', 'PACKAGE_NOT_FOUND');
                if (Boolean(enabled) === old.enabled && (!enabled || owns(attempts.get(id) ?? { id, runtime: { entry: null } }))) return;
                const record = { ...old, enabled: Boolean(enabled), updatedAt: Date.now() };
                if (enabled) checkConflict(old.manifest, old);
                await persist('put', record); records.set(id, record); live();
                drop(attempts.get(id));
                if (enabled) {
                    try { await load(record); startRecord(id); await notifyInstaller(); }
                    catch (error) { errors.set(id, error.message); throw error; }
                }
            });
        },
        reload(id) {
            return queue(async () => {
                const record = await store.get(id); live();
                if (!record) throw issue('没有这个本地包。', 'PACKAGE_NOT_FOUND');
                if (!record.enabled) throw issue('请先启用这个包。', 'PACKAGE_DISABLED');
                checkConflict(record.manifest, record);
                drop(attempts.get(id));
                try { await load(record); startRecord(id); await notifyInstaller(); }
                catch (error) { errors.set(id, error.message); throw error; }
            });
        },
        remove(id) {
            return queue(async () => {
                const record = await store.get(id); live();
                if (!record) return;
                // A failed delete leaves the original runtime and record intact.
                await persist('remove', id); records.delete(id); errors.delete(id);
                const attempt = attempts.get(id);
                if (attempt) drop(attempt, false);
                else if (!state(id)) {
                    // Disabled packages still have saved state/grants. The public
                    // unregister API can clear it without running their module.
                    core.unregisterExtension(id);
                }
                live(); startOwned();
            });
        },
        close() {
            if (closed) return closing;
            closed = true;
            for (const attempt of [...attempts.values()]) drop(attempt);
            closing = Promise.allSettled([...pendingWrites]).then(() => store.close());
            changed();
            return closing;
        },
    };
}
