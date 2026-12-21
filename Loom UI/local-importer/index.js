import * as core from '../../Loom%20Core/index.js';
import { readZip, readDirectory } from './archive.js';
import { openPackageStore, findLegacyPackages, previewLegacyPackage } from './storage.js';
import { packageAccount } from './account.js';
import { createPackageManager } from './manager.js';
import { createImporterPanel } from './panel.js';

import { resolveGitHub, downloadGitHub } from './github.js';

let current = null;
const COMPONENT = 'local-importer-panel';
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
        let view = null;
        while (Date.now() < deadline) {
            assertLive(session);
            if (globalThis.LoomUI?.isReady?.()) view = globalThis.LoomUI.mountToSlot(session.id, 'panel', { root: { component: COMPONENT } });
            if (view) break;
            await delay(session, 100);
        }
        if (!view) throw new Error('Loom 面板尚未就绪，请刷新 Loom。');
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
            const manager = createPackageManager({ core, store, rescan: () => globalThis.LoomUI.rescanExtensions(), onChange: () => session.render?.() });
            session.manager = manager;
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
    session.manager?.close();
    session.disposePanel?.();
    globalThis.LoomUI?.unmountFromSlot(session.id, 'panel');
    if (current === session) current = null;
}
const importer = {
    activate({ id }) {
        if (current) stop(current);
        const ui = globalThis.LoomUI;
        if (!ui) throw new Error('Loom UI 不可用。');
        const controller = new AbortController();
        const session = { id, controller, signal: controller.signal, manager: null, ready: false, render: () => {}, setMessage: () => {} };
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
        const registered = ui.listComponents(id).some(component => component.id === COMPONENT);
        if (!registered) ui.registerComponent(id, { id: COMPONENT, name: '本地扩展导入面板', props: {}, mount: () => createImporterPanel(current), unmount: () => current?.disposePanel?.() });
        core.addCleanup(id, () => stop(session));
        // Core lifecycle hooks stay synchronous. Every asynchronous continuation
        // belongs to this session and validates it before registering/mutating.
        void runSession(session);
    },
    deactivate() { stop(current); },
};

// Loom UI owns startup and cleanup; the session lifecycle remains independently verifiable.
export function startInstallationManager() { if (!current) importer.activate({id:'loom-ui'}); }
export function stopInstallationManager() { importer.deactivate(); }
export default importer;
