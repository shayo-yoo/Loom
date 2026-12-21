import * as core from '../../Loom%20Core/index.js';
import { readZip, readDirectory } from './archive.js';
import { openPackageStore, findLegacyPackages, previewLegacyPackage } from './storage.js';
import { packageAccount } from './account.js';
import { createPackageManager } from './manager.js';
import { createImporterTools } from './panel.js';
import { notifyInstallationProviderChanged, registerInstallationProvider } from '../installer.js';

import { resolveGitHub, downloadGitHub } from './github.js';

let current = null;
const PROVIDER_ID = 'local-package';
function stopped() { return Object.assign(new Error('本地导入会话已停止。'), { code: 'SESSION_CLOSED' }); }
function assertLive(session) { if (session.signal.aborted || current !== session) throw stopped(); }
function delay(session, ms) {
    return new Promise((resolve, reject) => {
        if (session.signal.aborted) { reject(stopped()); return; }
        const timer = setTimeout(() => { session.signal.removeEventListener('abort', abort); resolve(); }, ms);
        function abort() { clearTimeout(timer); reject(stopped()); }
        session.signal.addEventListener('abort', abort, { once: true });
    });
}
async function accountScope(session) {
    const response = await fetch('/api/users/me', { credentials: 'same-origin', signal: session.signal });
    assertLive(session);
    if (!response.ok) throw new Error('无法识别当前酒馆账户，已停止本地包恢复。');
    const user = await response.json(); assertLive(session);
    let accountsEnabled;
    if (user?.handle === 'default-user') {
        const host = await import('/scripts/user.js');
        assertLive(session);
        accountsEnabled = host.accountsEnabled;
    }
    return packageAccount(user, accountsEnabled);
}
async function runSession(session) {
    try {
        const deadline = Date.now() + 60_000;
        let target = null;
        while (Date.now() < deadline) {
            assertLive(session);
            if (globalThis.LoomUI?.isReady?.()) target = session.getToolsTarget?.();
            if (target) break;
            await delay(session, 100);
        }
        if (!target) throw new Error('Loom 扩展管理器尚未就绪，请刷新 Loom。');
        session.toolsRoot = createImporterTools(session);
        target.append(session.toolsRoot);
        const { scope, single } = await accountScope(session);
        assertLive(session);
        if (!navigator.locks?.request) throw new Error('此浏览器不支持账户包管理锁，请更新浏览器后重试。');
        // A whole-session account lock avoids stale package lists in other tabs.
        // It is cooperative coordination, not a sandbox for same-page code.
        await navigator.locks.request(`loom-local-importer:${scope}`, { mode: 'exclusive', ifAvailable: true }, async lock => {
            assertLive(session);
            if (!lock) throw new Error('此账户已有另一个页面在管理本地包。请关闭另一页后刷新 Loom。');
            const store = await openPackageStore({ scope });
            if (session.signal.aborted) { store.close(); throw stopped(); }
            const manager = createPackageManager({ core, store, rescan: () => globalThis.LoomUI.rescanExtensions(),
                isIdReserved: id => (globalThis.LoomUI.getInstalledExtensions?.() ?? [])
                    .some(entry => entry.id === id && entry.providerId !== PROVIDER_ID),
                onChange: () => {
                session.githubChecks?.clear();
                session.render?.();
                notifyInstallationProviderChanged(PROVIDER_ID);
            } });
            session.manager = manager;
            session.githubChecks = new Map();
            const checkUpdate = async id => {
                const entry = manager.list().find(item => item.id === id);
                if (!entry?.github) throw new Error('此本地包没有 GitHub 来源。');
                try {
                    const head = await session.checkGitHub(entry.github.repo);
                    session.githubChecks.set(id, { head });
                    notifyInstallationProviderChanged(PROVIDER_ID);
                    return head;
                } catch (error) {
                    session.githubChecks.set(id, { error: error.message || String(error) });
                    notifyInstallationProviderChanged(PROVIDER_ID);
                    throw error;
                }
            };
            const previewUpdate = async id => {
                const entry = manager.list().find(item => item.id === id);
                if (!entry?.github) throw new Error('此本地包没有 GitHub 来源。');
                let check = session.githubChecks.get(id);
                if (!check?.head) check = { head: await checkUpdate(id) };
                if (check.head.sha === entry.github.sha) throw new Error('此扩展已是 GitHub 最新提交。');
                const preview = await session.previewGitHub(check.head, id);
                session.showPreview?.(preview, 'GitHub 更新已校验，请检查扩展清单中的预览后确认。');
                return preview;
            };
            session.checkUpdate = checkUpdate;
            session.previewUpdate = previewUpdate;
            session.unregisterProvider = registerInstallationProvider({
                id: PROVIDER_ID, label: '本地包', list: () => manager.list().map(entry => ({
                    ...entry, githubCheck: session.githubChecks.get(entry.id) ?? null,
                })),
                setEnabled: (id, enabled) => manager.setEnabled(id, enabled),
                reload: id => manager.reload(id), remove: id => manager.remove(id),
                checkUpdate, previewUpdate,
            });
            if (single) {
                session.findLegacy = () => findLegacyPackages(session.signal);
                session.previewLegacy = item => previewLegacyPackage(item, manager);
            }
            try {
                await Promise.race([manager.ready, new Promise((_, reject) => {
                    if (session.signal.aborted) { reject(stopped()); return; }
                    session.signal.addEventListener('abort', () => reject(stopped()), { once: true });
                })]);
                assertLive(session);
                session.ready = true; session.setMessage?.('本地扩展导入已就绪。');
                await new Promise(resolve => {
                    if (session.signal.aborted) { resolve(); return; }
                    session.signal.addEventListener('abort', resolve, { once: true });
                });
            } finally { await manager.close(); }
        });
    } catch (error) {
        if (!session.signal.aborted) { session.setMessage?.(error.message, true); console.warn('[Loom local-importer]', error); }
    }
}
function stop(session) {
    if (!session || session.signal.aborted) return;
    session.controller.abort();
    session.ready = false;
    session.unregisterProvider?.();
    session.manager?.close();
    session.disposePanel?.();
    session.toolsRoot?.remove();
    if (current === session) current = null;
}
const importer = {
    activate({ id, getToolsTarget }) {
        if (current) stop(current);
        const ui = globalThis.LoomUI;
        if (!ui) throw new Error('Loom UI 不可用。');
        const controller = new AbortController();
        const session = { id, controller, signal: controller.signal, manager: null, ready: false, getToolsTarget, render: () => {}, setMessage: () => {} };
        current = session;
        session.previewZip = async file => { assertLive(session); const files = await readZip(file); assertLive(session); return session.manager.preview(files); };
        session.previewDirectory = async files => { assertLive(session); const data = await readDirectory(files); assertLive(session); return session.manager.preview(data); };
        session.previewFiles = async files => { assertLive(session); const data = await readDirectory(files, { mode: 'files' }); assertLive(session); return session.manager.preview(data); };
        session.checkGitHub = async repo => {
            assertLive(session);
            const source = await resolveGitHub(repo, session.signal);
            assertLive(session);
            return source;
        };
        session.previewGitHub = async (input, expectedId) => {
            assertLive(session);
            const source = typeof input === 'string' ? await session.checkGitHub(input) : input;
            const files = await downloadGitHub(source, session.signal);
            assertLive(session);
            return session.manager.preview(files, source, expectedId);
        };
        core.addCleanup(id, () => stop(session));
        // Core lifecycle hooks stay synchronous. Every asynchronous continuation
        // belongs to this session and validates it before registering/mutating.
        void runSession(session);
    },
    deactivate() { stop(current); },
};

// Loom UI owns startup and cleanup; the provider and tools share this session lifecycle.
export function startInstallationManager({ getToolsTarget } = {}) {
    if (current) return;
    importer.activate({ id: 'loom-ui', getToolsTarget });
}
export function stopInstallationManager() { importer.deactivate(); }
export default importer;
