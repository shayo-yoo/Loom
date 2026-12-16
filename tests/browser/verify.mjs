/**
 * Live browser verification for the Loom SillyTavern extension.
 *
 * Starts headless Chrome with the DevTools protocol, loads the running
 * SillyTavern, and drives the real extension: panel entries, permission grants,
 * grant persistence across a reload, and the host read/write capabilities
 * against live data.
 *
 * This is intentionally NOT part of `npm test`: it needs a running SillyTavern
 * and a Chrome installation. Run it explicitly after the selected user has initialized:
 *
 *   LOOM_ST_ROOT=/absolute/ST LOOM_ST_USER=acceptance-user npm run verify:browser
 *   LOOM_ST_DATA_ROOT=/absolute/isolated-data LOOM_ST_URL=http://127.0.0.1:8100/ ...
 *
 * Without LOOM_ST_DATA_ROOT, a simple top-level config.yaml dataRoot scalar is
 * resolved relative to LOOM_ST_ROOT. URL/CHROME/CDP/MANIFEST overrides are retained.
 * Run-owned fixtures are removed; previous Loom settings, world selections, persona
 * binding and active character/group are restored through the host and checked on disk.
 *
 * Set LOOM_DEBUG=1 to print the grant table around the permission probes; that
 * is how a stale-toggle bug was found, so the hooks are kept.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadBrowserPaths, createBrowserDataAccess } from './config.mjs';
import { probeCompositions } from './compositions.mjs';
import { probeCapabilityEcosystem } from './capability-ecosystem.mjs';
import { probeLocalImporter } from './local-importer.mjs';
import { probePermissionManager } from './permission-manager.mjs';
import { probeUiAuthoring } from './ui-authoring.mjs';
import { probeUiStyling } from './ui-styling.mjs';
import { probeWorldBookGroups } from './world-book-manager.mjs';

const RUN_ID = randomUUID().replaceAll('-', '').slice(0, 12);
const fixtureName = label => '__loom_verify_' + RUN_ID + '_' + label + '__';
let browserPaths;
let dataAccess;
let settingsBaseline;
let runPrepared = false;
const CONTEXT_CHAR = fixtureName('context');
const TARGET_BOOK = fixtureName('target');

const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CHROME_PATH = process.env.LOOM_CHROME || DEFAULT_CHROME;
const ST_URL = process.env.LOOM_ST_URL || 'http://127.0.0.1:8100/';
const CDP_PORT = Number(process.env.LOOM_CDP_PORT ?? 0);
const READY_TIMEOUT_MS = 30_000;
// SillyTavern's own init can be held up by an unrelated third-party extension doing a
// network call, so it gets a longer budget than the Loom handshake.
const INIT_TIMEOUT_MS = 150_000;
const SETTLE_TIMEOUT_MS = 20_000;

const results = [];
const consoleErrors = [];
let expectedVersion = null;
let cdpPort = CDP_PORT;

function record(name, ok, detail = '') {
    results.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function assertThat(name, condition, detail = '') {
    record(name, Boolean(condition), detail);
    return Boolean(condition);
}

/** Run one probe group; a thrown error becomes a failed check, not a dead run. */
async function runProbe(name, probe, cdp) {
    try {
        await probe(cdp);
    } catch (error) {
        record(`${name} probe`, false, error.message);
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForHttp(url, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url);
            if (response.ok) return true;
        } catch {
            // Chrome is still starting.
        }
        await sleep(150);
    }
    throw new Error(`CDP endpoint did not become ready: ${url}`);
}

class Cdp {
    #ws;
    #nextId = 1;
    #pending = new Map();
    #settingsSaves = 0;
    #settingsSaveRequests = new Map();

    constructor(ws) {
        this.#ws = ws;
        ws.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            if (message.id) {
                const entry = this.#pending.get(message.id);
                if (!entry) return;
                this.#pending.delete(message.id);
                if (message.error) entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
                else entry.resolve(message.result);
                return;
            }
            if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
                consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' '));
            }
            if (message.method === 'Runtime.exceptionThrown') {
                consoleErrors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
            }
            // Count completed successful responses, rather than request starts.
            if (message.method === 'Network.requestWillBeSent'
                && String(message.params.request?.url ?? '').includes('/api/settings/save')) {
                this.#settingsSaveRequests.set(message.params.requestId, false);
            }
            if (message.method === 'Network.responseReceived' && this.#settingsSaveRequests.has(message.params.requestId)) {
                const status = message.params.response?.status ?? 0;
                this.#settingsSaveRequests.set(message.params.requestId, status >= 200 && status < 300);
            }
            if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
                if (message.method === 'Network.loadingFinished' && this.#settingsSaveRequests.get(message.params.requestId)) {
                    this.#settingsSaves += 1;
                }
                this.#settingsSaveRequests.delete(message.params.requestId);
            }
        });
    }

    /** How many settings saves the page has issued since this session started. */
    get settingsSaves() {
        return this.#settingsSaves;
    }

    /** Wait for a settings save that started after `previousCount`. */
    async waitForSettingsSave(previousCount, timeoutMs = 10_000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (this.#settingsSaves > previousCount) return true;
            await sleep(100);
        }
        return false;
    }

    static async connect(wsUrl) {
        const ws = new WebSocket(wsUrl);
        await new Promise((resolve, reject) => {
            ws.addEventListener('open', resolve, { once: true });
            ws.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true });
        });
        return new Cdp(ws);
    }

    send(method, params = {}) {
        const id = this.#nextId++;
        const promise = new Promise((resolve, reject) => {
            this.#pending.set(id, { resolve, reject });
        });
        this.#ws.send(JSON.stringify({ id, method, params }));
        return promise;
    }

    close() {
        this.#ws.close();
    }

    /**
     * Evaluate an expression in the page and return its JSON value. Async
     * expressions are awaited, so `await` inside the expression works. A
     * timeout keeps a wedged page call (e.g. an awaited host dialog) from
     * hanging the whole run.
     */
    async evaluate(expression, timeoutMs = 0) {
        const evaluation = this.send('Runtime.evaluate', {
            expression: `(async () => { ${expression} })()`,
            awaitPromise: true,
            returnByValue: true,
        }).then(response => {
            if (response.exceptionDetails) {
                const detail = response.exceptionDetails.exception?.description ?? response.exceptionDetails.text;
                throw new Error(`Page evaluation failed: ${detail}`);
            }
            return response.result.value;
        });
        if (timeoutMs === 0) {
            return evaluation;
        }
        let timer = null;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Page evaluation timed out after ${timeoutMs}ms`)), timeoutMs);
        });
        try {
            return await Promise.race([evaluation, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    /** Poll an expression until it returns a truthy value. */
    async waitFor(expression, timeoutMs = SETTLE_TIMEOUT_MS, label = expression) {
        const deadline = Date.now() + timeoutMs;
        let lastError = null;
        while (Date.now() < deadline) {
            try {
                const value = await this.evaluate(expression);
                if (value) return value;
            } catch (error) {
                lastError = error;
            }
            await sleep(200);
        }
        throw new Error(`Timed out waiting for: ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
    }
}

async function launchChrome(profileDir) {
    const args = [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--window-size=1280,900',
        `--user-data-dir=${profileDir}`,
        // Port 0 lets Chrome pick a free port and write it to DevToolsActivePort:
        // the host reserves dynamic port ranges, so a fixed port can be unbindable.
        `--remote-debugging-port=${CDP_PORT}`,
        'about:blank',
    ];
    const child = spawn(CHROME_PATH, args, { stdio: 'ignore', windowsHide: true });
    cdpPort = CDP_PORT === 0 ? await readDevToolsPort(profileDir) : CDP_PORT;
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, READY_TIMEOUT_MS);
    return child;
}

async function readDevToolsPort(profileDir) {
    const file = path.join(profileDir, 'DevToolsActivePort');
    for (let attempt = 0; attempt < 150; attempt += 1) {
        if (existsSync(file)) {
            const [port] = readFileSync(file, 'utf8').trim().split('\n');
            if (port) return Number(port);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Chrome did not write ${file}`);
}

async function openPageTarget() {
    // Reuse the initial about:blank target; create one if the browser started without it.
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const page = targets.find(target => target.type === 'page');
    if (page) return page;
    const created = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' })).json();
    return created;
}

/** Probe the live page. Each probe is one verifiable claim. */
/**
 * Wait for SillyTavern's own init to finish.
 *
 * Its "Initializing…" overlay makes the page inert: clicks land on the dialog and the
 * debounced settings save is deferred, so probes that run under it fail for reasons
 * that have nothing to do with Loom. A slow third-party extension can hold the overlay
 * for a long time, which is why this gets its own budget.
 */
async function waitForHostReady(cdp, label = 'SillyTavern init') {
    await cdp.waitFor(`const popup = [...document.querySelectorAll('[class*="dialogue_popup"]')]
        .find(element => getComputedStyle(element).display !== 'none' && element.getBoundingClientRect().height > 0);
        const loader = document.querySelector('#loader, .loader');
        const loaderVisible = loader ? getComputedStyle(loader).display !== 'none' && loader.getBoundingClientRect().height > 0 : false;
        // Loom loads early; an absent overlay alone can precede ST module init.
        // A thrown TDZ here is retried by waitFor until the host is usable.
        return window.LoomUI?.isReady?.() === true && Boolean(window.Loom?.getRuntimeInfo)
            && Array.isArray(window.SillyTavern?.getContext?.()?.chat) && !popup && !loaderVisible;`, INIT_TIMEOUT_MS, label);
}

async function probeRuntime(cdp) {
    const info = await cdp.evaluate('return window.Loom ? window.Loom.getRuntimeInfo() : null;');
    if (!assertThat('runtime is installed on the page', info, info ? `version ${info.version}` : 'window.Loom missing')) return;

    assertThat('runtime version matches the manifest', info.version === expectedVersion,
        `runtime ${info.version}, manifest ${expectedVersion}`);
    assertThat('capabilities registered', info.capabilityCount >= 12, `capabilityCount=${info.capabilityCount}`);
    assertThat('extensions registered', info.extensionCount >= 2, `extensionCount=${info.extensionCount}`);

    const ids = await cdp.evaluate('return window.Loom.listExtensions().map(entry => entry.id).sort();');
    assertThat('core extensions present', ['loom-host', 'loom-ui'].every(id => ids.includes(id)), ids.join(', '));
}

async function probeEntries(cdp) {
    const entries = await cdp.evaluate(`return {
        launcher: Boolean(document.getElementById('loom_extension_button')),
        drawer: Boolean(document.getElementById('loom_settings_entry')),
        settingsHost: Boolean(document.getElementById('extensions_settings')),
        menu: Boolean(document.getElementById('extensionsMenu')),
    };`);
    assertThat('wand-menu launcher installed', entries.launcher);
    assertThat('settings drawer installed', entries.drawer);
    assertThat('host containers exist', entries.settingsHost && entries.menu);
}

async function probePanel(cdp) {
    await cdp.evaluate("document.getElementById('loom_extension_button').click(); return true;");
    const opened = await cdp.waitFor("return Boolean(document.querySelector('.loom_panel.open'));", 5000, 'panel open');
    assertThat('panel opens from the launcher', opened);

    const view = await cdp.evaluate(`return {
        host: document.getElementById('loom_host_status')?.textContent?.trim() ?? '',
        viewport: document.getElementById('loom_viewport')?.textContent?.trim() ?? '',
        capabilityCount: document.querySelectorAll('#loom_capabilities details').length,
        capabilities: [...document.querySelectorAll('.loom_capability_id')].map(node => node.textContent.trim()),
        permissions: [...document.querySelectorAll('.loom_permission_name')].map(node => node.textContent.trim()),
        grantedCount: document.getElementById('loom_permission_count')?.textContent?.trim() ?? '',
        writeCapabilityShown: Boolean([...document.querySelectorAll('.loom_capability_id')].find(node => node.textContent.includes('worlds.entry.update'))),
        writePermissionShown: Boolean([...document.querySelectorAll('.loom_permission_name')].find(node => node.textContent.includes('host.worldinfo.write'))),
    };`);

    assertThat('panel reports a live host', view.host.includes('已连接'), `host="${view.host}"`);
    assertThat('panel shows viewport metrics', /\d+×\d+/.test(view.viewport), `viewport="${view.viewport}"`);
    assertThat('capability contracts listed', view.capabilityCount >= 12, `details=${view.capabilityCount}`);
    assertThat('world write capability appears in the panel', view.writeCapabilityShown);
    assertThat('world write permission appears in the panel', view.writePermissionShown);
    assertThat('permission section lists settings/chat/world writes',
        ['host.settings.write', 'host.chat.read', 'host.worldinfo.write'].every(name => view.permissions.includes(name)),
        view.permissions.join(', '));
    assertThat('granted counter is rendered', /^\d+$/.test(view.grantedCount), `count="${view.grantedCount}"`);
}

async function probeLiveReads(cdp) {
    const worlds = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'worlds.list', null);");
    assertThat('worlds.list works against live data', worlds.success && Array.isArray(worlds.data), `${worlds.data?.length ?? 'n/a'} worlds`);

    // The host library loads asynchronously after the page, so wait for it before
    // asserting on characters; otherwise an early probe reads an empty array.
    await cdp.waitFor("return window.SillyTavern.getContext().characters?.length > 0;", READY_TIMEOUT_MS, 'character library load');
    const characters = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'characters.list', null);");
    assertThat('characters.list works against live data', characters.success && characters.data?.length > 0,
        `${characters.data?.length ?? 'n/a'} characters`);
    assertThat('characters.list maps names and avatars only',
        characters.data.every(entry => Object.keys(entry).sort().join(',') === 'avatar,name'),
        JSON.stringify(characters.data?.[0] ?? null));

    const firstName = characters.data[0].name;
    const card = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'characters.get', { name: ${JSON.stringify(firstName)} });`);
    const cardOk = card.success && card.data && typeof card.data.description === 'string' && card.data.name === firstName;
    assertThat('characters.get reads a live card', cardOk, cardOk ? card.data.name : JSON.stringify(card.error ?? card.data ?? null));
    assertThat('characters.get does not leak card internals',
        cardOk && !('data' in card.data) && !('extensions' in card.data),
        Object.keys(card.data ?? {}).join(','));

    const snapshot = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'context.snapshot', null);");
    assertThat('context.snapshot reports the live session', snapshot.success && typeof snapshot.data?.messageCount === 'number',
        `messages=${snapshot.data?.messageCount}, char=${snapshot.data?.characterName}`);

    const viewport = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'viewport.get', null);");
    assertThat('viewport.get reports real dimensions', viewport.success && viewport.data?.width > 0, `${viewport.data?.width}×${viewport.data?.height}`);

    const omitted = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'worlds.list');");
    assertThat('omitted input is treated as null', omitted.success === true, omitted.error?.code ?? 'ok');

    const worldName = worlds.data[0];
    const entries = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entries', { name: ${JSON.stringify(worldName)} });`);
    assertThat('worlds.entries reads a live world book',
        entries.success && Array.isArray(entries.data?.entries),
        `${worldName}: ${entries.data?.total ?? entries.error?.code} entries`);
    if (entries.success && entries.data.entries.length > 0) {
        const entry = entries.data.entries[0];
        assertThat('world entry mapping keeps identity and content',
            typeof entry.uid === 'string' && typeof entry.content === 'string' && Array.isArray(entry.keys),
            `uid=${entry.uid}, keys=${entry.keys.length}, content=${entry.content.length}`);
    }
}

async function probePermissionFlow(cdp) {
    // A probe extension stands in for a third-party consumer.
    await cdp.evaluate(`if (!window.Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
        window.Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
    } return true;`);

    // Start from a known state: the run must not depend on what a previous run
    // (or the user) left granted, or the denial checks silently become no-ops.
    await cdp.evaluate(`const Loom = window.Loom;
        for (const [extensionId, permission] of [
            ['verify-probe', 'host.chat.read'],
            ['verify-probe', 'host.worldinfo.write'],
            ['loom-ui', 'host.settings.write'],
        ]) {
            if (Loom.checkPermission(extensionId, permission)) Loom.revokePermission(extensionId, permission);
        }
        return true;`);
    // Re-render the panel so the toggle attributes match the state we just reset;
    // clicking the launcher again is the same refresh path a user has.
    await cdp.evaluate("document.getElementById('loom_extension_button').click(); return true;");
    await sleep(200);
    if (process.env.LOOM_DEBUG) {
        console.log('[debug] grants after reset:', JSON.stringify(await cdp.evaluate('return window.Loom.listPermissions();')));
    }

    const denied = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'chat.messages', { limit: 3 }, { caller: 'verify-probe' });`);
    assertThat('chat.messages is denied without a grant', denied.success === false && denied.error.code === 'PERMISSION_DENIED',
        denied.error?.code ?? 'no error');

    const deniedWrite = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entry.update',
        { name: '__loom_verify_missing__', uid: '1', patch: { content: 'x' } }, { caller: 'verify-probe' });`);
    assertThat('world write is denied without a grant', deniedWrite.success === false && deniedWrite.error.code === 'PERMISSION_DENIED',
        deniedWrite.error?.code ?? 'no error');

    // Grant through the real panel toggle, which is the user-facing path. The
    // toggle flips whatever the current state is, so assert the flip, not a
    // hard-coded direction.
    const toggled = await cdp.evaluate(`const button = [...document.querySelectorAll('.loom_permission_toggle')]
        .find(node => node.dataset.permission === 'host.settings.write' && node.dataset.extension === 'loom-ui');
        if (!button) return { found: false };
        const before = button.dataset.granted === 'true';
        button.click();
        return { found: true, before, after: window.Loom.checkPermission('loom-ui', 'host.settings.write') };`);
    assertThat('panel toggle flips the grant', toggled.found && toggled.after === !toggled.before, JSON.stringify(toggled));
    if (!toggled.after) {
        // Leave it granted so the persistence and reload checks stay meaningful.
        await cdp.evaluate("window.Loom.grantPermission('loom-ui', 'host.settings.write'); return true;");
    }

    if (process.env.LOOM_DEBUG) {
        console.log('[debug] toggle result:', JSON.stringify(toggled));
        console.log('[debug] grants after toggle:', JSON.stringify(await cdp.evaluate('return window.Loom.listPermissions();')));
    }

    const persisted = await cdp.evaluate(`const root = window.SillyTavern.getContext().extensionSettings.__loom;
        return Array.isArray(root?.grants) ? root.grants : null;`);
    const persistedEntry = persisted?.find(entry => entry.extensionId === 'loom-ui');
    assertThat('grant is persisted to SillyTavern settings',
        Array.isArray(persistedEntry?.permissions) && persistedEntry.permissions.includes('host.settings.write'),
        JSON.stringify(persisted));

    // After a grant the gated capability actually runs.
    await cdp.evaluate("window.Loom.grantPermission('verify-probe', 'host.chat.read'); return true;");
    const allowed = await cdp.evaluate("return await window.Loom.executeCapability('loom-host', 'chat.messages', { limit: 3 }, { caller: 'verify-probe' });");
    assertThat('chat.messages runs once granted',
        allowed.success === true && Array.isArray(allowed.data?.messages)
        && allowed.data.messages.length <= 3,
        allowed.success ? `${allowed.data.total} messages, page ${allowed.data.messages.length}` : allowed.error?.code);

    // Missing world is a real write path probe that cannot mutate user data.
    await cdp.evaluate("window.Loom.grantPermission('verify-probe', 'host.worldinfo.write'); return true;");
    const missingWorld = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entry.update',
        { name: '__loom_verify_missing__', uid: '1', patch: { content: 'x' } }, { caller: 'verify-probe' });`);
    assertThat('granted world write reaches the host and reports a missing world',
        missingWorld.success === false && missingWorld.error.code === 'WORLD_NOT_FOUND',
        missingWorld.error?.code ?? 'no error');
}

async function probeConsent(cdp) {
    await cdp.evaluate(`document.getElementById('loom_close')?.click();
        const Loom = window.Loom;
        Loom.revokePermission('verify-probe', 'host.worldinfo.write');
        Loom.requestPermission('verify-probe', 'host.worldinfo.write', { reason: '验证用请求' });
        return true;`);
    const cardText = await cdp.waitFor(`const root = document.getElementById('loom_consent');
        if (!root || root.hidden) return false;
        return root.textContent.includes('Verify Probe') ? root.textContent : false;`,
    8_000, 'compact management reminder for a pending request');
    assertThat('compact permission reminder appears without granting',
        cardText.includes('管理权限') && cardText.includes('暂不授权'));
    const opened = await cdp.evaluate(`const root = document.getElementById('loom_consent');
        const block = [...root.querySelectorAll('section, div')]
            .find(node => node.textContent.includes('Verify Probe') && node.querySelectorAll('button').length === 2);
        const button = [...(block?.querySelectorAll('button') ?? [])].find(node => node.textContent.trim() === '管理权限');
        button?.click();
        const group = document.querySelector('[data-permission-extension="verify-probe"]');
        return { found: Boolean(button), open: group?.open, text: group?.textContent,
            overlayHidden: document.getElementById('loom_consent')?.hidden };`);
    assertThat('management reminder opens the requesting extension and stops overlaying the panel',
        opened.found && opened.open && opened.overlayHidden, JSON.stringify(opened));
    assertThat('permission group explains the reason', opened.text?.includes('验证用请求'));
    assertThat('permission group names the declaring capability', opened.text?.includes('loom-host:worlds.entry.update'));
    const approved = await cdp.evaluate(`const group = document.querySelector('[data-permission-extension="verify-probe"]');
        const button = [...group.querySelectorAll('.loom_permission_toggle')]
            .find(node => node.dataset.permission === 'host.worldinfo.write');
        button?.click();
        return { found: Boolean(button), granted: window.Loom.checkPermission('verify-probe', 'host.worldinfo.write'),
            requests: window.Loom.listPermissionRequests().filter(entry => entry.extensionId === 'verify-probe').length };`);
    assertThat('approval through the extension group grants and retires the pending request',
        approved.found && approved.granted && approved.requests === 0, JSON.stringify(approved));
    await cdp.evaluate(`document.getElementById('loom_close')?.click();
        const Loom = window.Loom;
        Loom.revokePermission('verify-probe', 'host.chat.read');
        Loom.requestPermission('verify-probe', 'host.chat.read', { reason: '应被拒绝' });
        return true;`);
    await cdp.waitFor(`const root = document.getElementById('loom_consent');
        return Boolean(root && !root.hidden && root.textContent.includes('Verify Probe'));`, 8_000, 'group denial reminder');
    const denied = await cdp.evaluate(`const root = document.getElementById('loom_consent');
        const block = [...root.querySelectorAll('section, div')]
            .find(node => node.textContent.includes('Verify Probe') && node.querySelectorAll('button').length === 2);
        const button = [...(block?.querySelectorAll('button') ?? [])].find(node => node.textContent.trim() === '暂不授权');
        button?.click();
        return { found: Boolean(button), granted: window.Loom.checkPermission('verify-probe', 'host.chat.read') };`);
    assertThat('denying a grouped reminder leaves the permission unheld', denied.found && !denied.granted, JSON.stringify(denied));
    const probeRequests = await cdp.evaluate("return window.Loom.listPermissionRequests().filter(entry => entry.extensionId === 'verify-probe').length;");
    assertThat('denial leaves no open probe request', probeRequests === 0, `probe requests=${probeRequests}`);
}

const SCRATCH_CHAR = fixtureName('char');
const SCRATCH_BOOK = fixtureName('scratch');
const SCRATCH_CHAT_CHAR = fixtureName('chat');

/**
 * Read the TavernCard JSON embedded in a character PNG's `chara` tEXt chunk.
 *
 * SillyTavern stores the card as base64-encoded UTF-8 JSON, so the chunk value
 * has to be decoded before it can be parsed.
 */
function readCardFromPng(file) {
    const buffer = readFileSync(dataAccess.guardFile(file));
    let offset = 8; // PNG signature
    while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        const dataStart = offset + 8;
        if (type === 'tEXt') {
            const payload = buffer.subarray(dataStart, dataStart + length);
            const separator = payload.indexOf(0);
            if (payload.toString('latin1', 0, separator) === 'chara') {
                const text = payload.toString('latin1', separator + 1);
                return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
            }
        } else if (type === 'iTXt') {
            const payload = buffer.subarray(dataStart, dataStart + length);
            const separator = payload.indexOf(0);
            if (payload.toString('latin1', 0, separator) === 'chara') {
                const rest = payload.subarray(separator + 1);
                const textStart = rest.indexOf(Buffer.from([0, 0])) + 2;
                const afterLang = rest.subarray(textStart);
                const langEnd = afterLang.indexOf(0);
                const translatedEnd = afterLang.indexOf(0, langEnd + 1);
                return JSON.parse(Buffer.from(afterLang.toString('utf8', translatedEnd + 1), 'base64').toString('utf8'));
            }
        }
        offset = dataStart + length + 4; // + CRC
    }
    throw new Error(`No chara chunk in ${file}`);
}
const SCRATCH_COPY = fixtureName('copy');
const RENAME_SRC = fixtureName('rename_src');
const RENAME_DST = fixtureName('rename_dst');

async function scratchBookExists(cdp, name = SCRATCH_BOOK) {
    return Boolean(await cdp.evaluate(`return (window.SillyTavern.getContext().getWorldInfoNames?.() ?? []).includes(${JSON.stringify(name)});`));
}

async function deleteScratchBook(cdp, name = SCRATCH_BOOK) {
    try {
        await cdp.evaluate(`const context = window.SillyTavern.getContext();
            const headers = { 'Content-Type': 'application/json', ...(context.getRequestHeaders?.() ?? {}) };
            await fetch('/api/worldinfo/delete', { method: 'POST', headers, body: JSON.stringify({ name: ${JSON.stringify(name)} }) });
            await context.updateWorldInfoList?.();
            return true;`);
    } catch (error) {
        console.error('scratch book cleanup failed:', error.message);
    }
}

/** Export/import round-trip: a book is rebuilt from its own exported payload. */
async function probeWorldExportImport(cdp) {
    await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) Loom.loadExtension({ id: 'verify-probe', name: 'Verify Probe' });
        for (const permission of ['host.worldinfo.write', 'host.worldinfo.manage']) {
            if (!Loom.checkPermission('verify-probe', permission)) Loom.grantPermission('verify-probe', permission);
        }
        return true;`);

    const created = await cdp.evaluate(`const Loom = window.Loom;
        const book = await Loom.executeCapability('loom-host', 'worlds.create', { name: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });
        const entry = await Loom.executeCapability('loom-host', 'worlds.entry.create',
            { name: ${JSON.stringify(SCRATCH_BOOK)}, entry: { content: 'exported content', comment: 'src', keys: ['k1'], order: 42 } },
            { caller: 'verify-probe' });
        return { book: book.success, entry: entry.success, uid: entry.data?.uid };`);
    assertThat('source book with one entry is ready for export',
        created.book === true && created.entry === true, JSON.stringify(created));

    const exported = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.export',
        { name: ${JSON.stringify(SCRATCH_BOOK)} });`);
    assertThat('worlds.export returns the full book data',
        exported.success === true && exported.data?.entries === 1 && typeof exported.data?.data?.entries === 'object',
        JSON.stringify({ entries: exported.data?.entries, error: exported.error?.code }));

    const imported = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.import',
        { name: ${JSON.stringify(SCRATCH_COPY)}, data: ${JSON.stringify(exported.data?.data ?? {})} }, { caller: 'verify-probe' });`);
    assertThat('worlds.import creates the copy',
        imported.success === true && imported.data?.created === true && imported.data?.entries === 1,
        JSON.stringify(imported.data ?? imported.error));

    const roundTrip = await cdp.evaluate(`const entries = await window.Loom.executeCapability('loom-host', 'worlds.entries',
        { name: ${JSON.stringify(SCRATCH_COPY)} });
        const entry = entries.data?.entries?.[0] ?? null;
        return { entry, sameUid: String(entry?.uid) === ${JSON.stringify(String(created.uid ?? ''))} };`);
    assertThat('the imported copy carries the same entry content',
        roundTrip.entry?.content === 'exported content'
        && JSON.stringify(roundTrip.entry?.keys) === '["k1"]'
        && roundTrip.entry?.order === 42,
        JSON.stringify(roundTrip.entry ?? null).slice(0, 110));

    const removed = await cdp.evaluate(`const Loom = window.Loom;
        const copy = await Loom.executeCapability('loom-host', 'worlds.remove',
            { name: ${JSON.stringify(SCRATCH_COPY)}, confirm: ${JSON.stringify(SCRATCH_COPY)} }, { caller: 'verify-probe' });
        const source = await Loom.executeCapability('loom-host', 'worlds.remove',
            { name: ${JSON.stringify(SCRATCH_BOOK)}, confirm: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });
        return { copy: copy.success, source: source.success };`);
    assertThat('the export/import probe cleans up both books',
        removed.copy === true && removed.source === true, JSON.stringify(removed));

    // Recreating a removed name must produce a genuinely empty book, not resurrect
    // the previous content.
    const reused = await cdp.evaluate(`const Loom = window.Loom;
        const created = await Loom.executeCapability('loom-host', 'worlds.create', { name: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });
        const entries = await Loom.executeCapability('loom-host', 'worlds.entries', { name: ${JSON.stringify(SCRATCH_BOOK)} });
        const removed = await Loom.executeCapability('loom-host', 'worlds.remove',
            { name: ${JSON.stringify(SCRATCH_BOOK)}, confirm: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });
        return { created: created.success, entries: entries.data?.total ?? 0, removed: removed.success };`);
    assertThat('a recreated book starts empty and is removed again',
        reused.created === true && reused.entries === 0 && reused.removed === true, JSON.stringify(reused));
}

/**
 * Real write path against a throw-away world book created for this run. The
 * user's own books are never touched; the scratch book is deleted afterwards
 * (and the earlier probe groups already cover the permission gate).
 */
async function probeWorldWrite(cdp) {
    await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) Loom.loadExtension({ id: 'verify-probe', name: 'Verify Probe' });
        for (const permission of ['host.worldinfo.write', 'host.worldinfo.manage']) {
            if (!Loom.checkPermission('verify-probe', permission)) Loom.grantPermission('verify-probe', permission);
        }
        return true;`);

    // Destructive operations require the name to be echoed back.
    const unconfirmed = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.remove',
        { name: ${JSON.stringify(SCRATCH_BOOK)}, confirm: 'not-the-name' }, { caller: 'verify-probe' });`);
    assertThat('worlds.remove refuses without an exact confirmation',
        unconfirmed.success === false && unconfirmed.error.code === 'CONFIRMATION_REQUIRED',
        unconfirmed.error?.code ?? 'no error');

    const createdBook = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.create',
        { name: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });`);
    assertThat('worlds.create makes a real world book', createdBook.success === true && createdBook.data?.created === true,
        JSON.stringify(createdBook.data ?? createdBook.error));
    assertThat('the created book is listed by the host', await scratchBookExists(cdp), SCRATCH_BOOK);

    const created = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entry.create',
        { name: ${JSON.stringify(SCRATCH_BOOK)}, entry: { content: '第一版', comment: '验证条目', keys: ['验证'] } },
        { caller: 'verify-probe' });`);
    assertThat('worlds.entry.create writes a real entry', created.success === true && Number.isInteger(created.data?.uid),
        created.success ? `uid=${created.data.uid}` : created.error?.code);

    const uid = String(created.data?.uid);
    const readBack = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entries',
        { name: ${JSON.stringify(SCRATCH_BOOK)} });`);
    const written = readBack.data?.entries?.find(entry => entry.uid === uid);
    assertThat('the created entry is readable back from the host', Boolean(written) && written.content === '第一版',
        JSON.stringify(written ?? null).slice(0, 90));

    const updated = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entry.update',
        { name: ${JSON.stringify(SCRATCH_BOOK)}, uid: ${JSON.stringify(uid)}, patch: { content: '第二版', enabled: false } },
        { caller: 'verify-probe' });`);
    assertThat('worlds.entry.update writes through', updated.success === true && updated.data?.updated.includes('content'),
        JSON.stringify(updated.data ?? updated.error));

    const afterUpdate = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entries',
        { name: ${JSON.stringify(SCRATCH_BOOK)} });`);
    const changed = afterUpdate.data?.entries?.find(entry => entry.uid === uid);
    assertThat('the update is persisted and enabled maps to disable',
        Boolean(changed) && changed.content === '第二版' && changed.enabled === false,
        JSON.stringify(changed ?? null).slice(0, 90));

    const removed = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entry.remove',
        { name: ${JSON.stringify(SCRATCH_BOOK)}, uid: ${JSON.stringify(uid)} }, { caller: 'verify-probe' });`);
    assertThat('worlds.entry.remove deletes the entry', removed.success === true && removed.data?.removed === true,
        JSON.stringify(removed.data ?? removed.error));

    const afterRemove = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entries',
        { name: ${JSON.stringify(SCRATCH_BOOK)} });`);
    assertThat('the removed entry is gone from the book',
        afterRemove.success === true && !afterRemove.data?.entries?.some(entry => entry.uid === uid));

    // The whole book is deleted through Loom, closing the lifecycle end to end.
    const removedBook = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.remove',
        { name: ${JSON.stringify(SCRATCH_BOOK)}, confirm: ${JSON.stringify(SCRATCH_BOOK)} }, { caller: 'verify-probe' });`);
    assertThat('worlds.remove deletes the whole book',
        removedBook.success === true && removedBook.data?.removed === true,
        JSON.stringify(removedBook.data ?? removedBook.error));
    assertThat('the deleted book is gone from the host list', (await scratchBookExists(cdp)) === false);
}

async function probeExtensionLifecycle(cdp) {
    const states = await cdp.evaluate(`const Loom = window.Loom;
        Loom.loadExtension({
            id: 'verify-lifecycle',
            name: 'Verify Lifecycle',
            version: '9.9.9',
            dependencies: ['loom-host'],
            permissions: ['host.chat.read'],
            activate: () => { window.__verifyActivated = true; },
            deactivate: () => { window.__verifyActivated = false; },
        });
        return Loom.listExtensionStates().find(state => state.id === 'verify-lifecycle');`);
    assertThat('loadExtension registers without activating', states?.state === 'loaded', JSON.stringify(states));

    const activated = await cdp.evaluate(`const Loom = window.Loom;
        const state = Loom.activateExtension('verify-lifecycle');
        return { state, activated: window.__verifyActivated === true };`);
    assertThat('activateExtension runs the hook and becomes active',
        activated.state?.state === 'active' && activated.activated === true, JSON.stringify(activated.state?.state));

    const panelShows = await cdp.waitFor(`const panel = document.getElementById('loom_panel');
        if (!panel || !panel.classList.contains('open')) document.getElementById('loom_extension_button').click();
        const node = [...document.querySelectorAll('.loom_extension_state')]
            .find(item => item.textContent.includes('verify-lifecycle'));
        return node ? node.textContent : false;`, 5_000, 'extension state in the panel');
    assertThat('panel lists the loaded extension with its state', String(panelShows).includes('已激活'));

    const request = await cdp.evaluate(`return window.Loom.listPermissionRequests()
        .filter(item => item.extensionId === 'verify-lifecycle');`);
    assertThat('declared manifest permission raised a consent request',
        request.length === 1 && request[0].permission === 'host.chat.read', JSON.stringify(request));

    const blocked = await cdp.evaluate(`const Loom = window.Loom;
        Loom.loadExtension({ id: 'verify-dependent', name: 'Dependent', dependencies: ['verify-lifecycle'] });
        Loom.deactivateExtension('verify-lifecycle');
        return Loom.activateExtension('verify-dependent');`);
    assertThat('activation is blocked when a dependency is inactive',
        blocked.state === 'failed' && blocked.error?.code === 'DEPENDENCY_MISSING', blocked.error?.code ?? 'no error');

    const unloaded = await cdp.evaluate(`const Loom = window.Loom;
        Loom.unloadExtension('verify-dependent');
        Loom.unloadExtension('verify-lifecycle');
        return { registered: Loom.listExtensions().some(entry => entry.id === 'verify-lifecycle'), activated: window.__verifyActivated };`);
    assertThat('unloadExtension deactivates and unregisters',
        unloaded.registered === false && unloaded.activated === false, JSON.stringify(unloaded));
}

async function probeUiComponents(cdp) {
    const mounted = await cdp.evaluate(`const host = document.createElement('div');
        host.id = 'loom_verify_ui';
        document.body.append(host);
        const view = window.LoomUI.createView('loom-ui', {
            id: 'verify-ui-view',
            target: host,
            root: {
                component: 'column',
                props: { gap: 6 },
                children: [
                    { component: 'text', props: { text: 'verify-ui' } },
                    { component: 'tabs', props: { labels: ['A', 'B'] }, children: [
                        { component: 'text', props: { text: 'panel-a' } },
                        { component: 'text', props: { text: 'panel-b' } },
                    ] },
                    { component: 'image', props: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', alt: 'dot' } },
                    { component: 'modal', props: { open: true, title: 'confirm' }, children: [
                        { component: 'text', props: { text: 'body' } },
                    ] },
                    { component: 'menu', props: { items: [{ id: 'one', label: 'One' }] } },
                ],
            },
        });
        return { text: host.textContent, hasTabs: Boolean(host.querySelector('.loom-tabs')), hasModal: Boolean(host.querySelector('[role="dialog"], .loom-modal')) };`);
    assertThat('new components mount in a real browser',
        mounted.text.includes('verify-ui') && mounted.text.includes('panel-a') && mounted.hasTabs,
        JSON.stringify({ hasTabs: mounted.hasTabs, hasModal: mounted.hasModal }));

    const unsafe = await cdp.evaluate(`try {
        window.LoomUI.createView('loom-ui', { id: 'verify-unsafe', target: '#loom_verify_ui',
            root: { component: 'image', props: { src: 'javascript:alert(1)', alt: 'x' } } });
        return 'accepted';
    } catch (error) { return 'rejected'; }`);
    assertThat('image component rejects unsafe protocols', unsafe === 'rejected', unsafe);

    const roundTrip = await cdp.evaluate(`const serialized = window.LoomUI.serializeView('verify-ui-view');
        const json = JSON.parse(JSON.stringify(serialized));
        const clone = window.LoomUI.createViewFromSerialized('loom-ui', json, { id: 'verify-ui-clone', target: '#loom_verify_ui' });
        const result = { hasOn: JSON.stringify(serialized).includes('"on"'), cloneText: clone.element.textContent, same: JSON.stringify(serialized) === JSON.stringify(clone.serialize()) };
        clone.destroy();
        return result;`);
    assertThat('serializeView round-trips without handlers',
        roundTrip.hasOn === false && roundTrip.cloneText.includes('panel-a') && roundTrip.same === true,
        JSON.stringify(roundTrip));

    // Tabs are controlled: a click reports intent, the caller selects.
    const tabs = await cdp.evaluate(`const view = window.LoomUI.getView('verify-ui-view');
        const root = view.element;
        const tabButtons = root.querySelectorAll('.loom-tabs-tab');
        const panels = root.querySelectorAll('.loom-tabs-panel');
        tabButtons[1].click();
        const afterClick = { selected: tabButtons[1].getAttribute('aria-selected'), visible: !panels[1].hidden };
        view.setProps([1], { active: 1 });
        const afterProps = { selected: tabButtons[1].getAttribute('aria-selected'), visible: !panels[1].hidden };
        return { afterClick, afterProps, sameElements: tabButtons[1] === root.querySelectorAll('.loom-tabs-tab')[1] };`);
    assertThat('tabs click reports intent without selecting',
        tabs.afterClick.selected === 'false' && tabs.afterClick.visible === false, JSON.stringify(tabs.afterClick));
    assertThat('tabs selection follows the declared active prop',
        tabs.afterProps.selected === 'true' && tabs.afterProps.visible === true, JSON.stringify(tabs.afterProps));
    assertThat('tabs update keeps the same DOM nodes', tabs.sameElements === true);

    // In-place prop update keeps the same DOM node (the reason partial updates exist).
    const inPlace = await cdp.evaluate(`const view = window.LoomUI.getView('verify-ui-view');
        const before = view.element.querySelector('.loom-text');
        view.setProps([0], { text: 'verify-ui-updated' });
        const after = view.element.querySelector('.loom-text');
        return { same: before === after, text: after.textContent };`);
    assertThat('setProps updates the same DOM node without a rebuild',
        inPlace.same === true && inPlace.text === 'verify-ui-updated', JSON.stringify(inPlace));

    const cleaned = await cdp.evaluate(`window.LoomUI.getView('verify-ui-view').destroy();
        window.LoomUI.destroyAllViews?.('loom-ui');
        document.getElementById('loom_verify_ui')?.remove();
        return window.LoomUI.listViews().every(view => !view.id.startsWith('verify-'));`);
    assertThat('verification views cleaned up', cleaned === true);
}

async function probeComponentLifecycle(cdp) {
    // Register a probe component that owns a document-level listener through the
    // engine's onCleanup contract; the listener must disappear with the view.
    const mounted = await cdp.evaluate(`window.__verifyCleanupCount = 0;
        window.LoomUI.registerComponent('loom-ui', {
            id: 'verify-listener',
            name: 'Verify Listener',
            props: {},
            mount: (props, context) => {
                const element = document.createElement('div');
                element.textContent = 'listener-mounted';
                const listener = () => { window.__verifyCleanupCount += 1; };
                document.addEventListener('verify-ping', listener);
                context.onCleanup(() => document.removeEventListener('verify-ping', listener));
                return element;
            },
        });
        const host = document.createElement('div');
        host.id = 'loom_verify_lifecycle';
        document.body.append(host);
        const view = window.LoomUI.createView('loom-ui', {
            id: 'verify-lifecycle-view',
            target: host,
            root: { component: 'verify-listener', props: {} },
        });
        document.dispatchEvent(new Event('verify-ping'));
        const before = window.__verifyCleanupCount;
        view.destroy();
        document.dispatchEvent(new Event('verify-ping'));
        return { before, after: window.__verifyCleanupCount, host: Boolean(host.isConnected) };`);
    assertThat('component listeners work while mounted', mounted.before === 1, `before=${mounted.before}`);
    assertThat('onCleanup releases document listeners on destroy', mounted.after === 1, `after=${mounted.after}`);

    const modal = await cdp.evaluate(`let closed = 0;
        const opener = document.createElement('button');
        opener.id = 'loom_verify_opener';
        document.body.append(opener);
        opener.focus();
        const host = document.getElementById('loom_verify_lifecycle');
        const view = window.LoomUI.createView('loom-ui', {
            id: 'verify-modal-view',
            target: host,
            root: {
                component: 'modal',
                props: { open: true, title: 'Verify modal' },
                on: { close: () => { closed += 1; } },
                children: [{ component: 'button', props: { label: 'Confirm' } }],
            },
        });
        const dialog = view.element.querySelector('.loom-modal-dialog');
        const focusedInside = dialog.contains(document.activeElement);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        const closedByEscape = closed;
        view.setProps([], { open: false });
        const restored = document.activeElement === opener;
        view.destroy();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        return { focusedInside, closedByEscape, closedAfterDestroy: closed, restored, stillClosed: closed === closedByEscape };`);
    assertThat('modal moves focus into the dialog on open', modal.focusedInside === true);
    assertThat('modal closes on a document-level Escape', modal.closedByEscape === 1, `closed=${modal.closedByEscape}`);
    assertThat('closing the modal restores focus to the opener', modal.restored === true);
    assertThat('destroying the modal removes its document listener',
        modal.stillClosed === true && modal.closedAfterDestroy === 1, JSON.stringify(modal));

    await cdp.evaluate(`window.LoomUI.getView('verify-modal-view')?.destroy();
        document.getElementById('loom_verify_opener')?.remove();
        document.getElementById('loom_verify_lifecycle')?.remove();
        return true;`);
}

async function probeKeyedReconciliation(cdp) {
    const result = await cdp.evaluate(`const UI = window.LoomUI;
        const host = document.createElement('div');
        host.id = 'loom_verify_keyed';
        document.body.append(host);
        const items = [
            { component: 'input', key: 'a', props: { value: 'A' } },
            { component: 'input', key: 'b', props: { value: 'B' } },
            { component: 'input', key: 'c', props: { value: 'C' } },
        ];
        const view = UI.createView('loom-ui', {
            id: 'verify-keyed',
            target: host,
            root: { component: 'column', children: items },
        });
        const [a, b, c] = [...view.element.children];
        a.focus();

        view.setChildren([], [items[2], items[0], items[1]]);
        const reordered = [...view.element.children];
        const identity = reordered[0] === c && reordered[1] === a && reordered[2] === b;
        const focusKept = document.activeElement === a;
        const values = reordered.map(node => node.value).join('');

        view.setChildren([], [items[0], { component: 'text', key: 'x', props: { text: 'X' } }, items[1]]);
        const inserted = view.element.children.length === 3
            && view.element.children[0] === a
            && view.element.children[2] === b;

        view.destroy();
        document.getElementById('loom_verify_keyed')?.remove();
        return { identity, focusKept, values, inserted };`);

    assertThat('keyed reorder reuses the same elements', result.identity === true, JSON.stringify(result));
    assertThat('keyed reorder keeps focus in the moved element', result.focusKept === true);
    assertThat('keyed reorder applies the new order', result.values === 'CAB', `values=${result.values}`);
    assertThat('keyed insert leaves neighbours untouched', result.inserted === true);
}

async function probeManifestLoading(cdp) {
    const imported = await cdp.evaluate(`const source = "export default { id: 'verify-imported', name: 'Imported Extension', version: '3.2.1', activate: () => { window.__verifyImported = true; } };";
        const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        try {
            const result = await window.Loom.importExtension(url);
            return {
                state: result.state,
                id: result.id,
                activated: window.__verifyImported === true,
                listed: window.Loom.listExtensionStates().some(state => state.id === 'verify-imported'),
                version: window.Loom.getExtensionState('verify-imported')?.version,
            };
        } finally {
            URL.revokeObjectURL(url);
        }`);
    assertThat('importExtension loads and activates a module manifest',
        imported.state === 'active' && imported.activated === true, JSON.stringify(imported));
    assertThat('imported extension appears in the state list with its version',
        imported.listed === true && imported.version === '3.2.1');

    const brokenImport = await cdp.evaluate(`const url = URL.createObjectURL(new Blob(['export default {'], { type: 'text/javascript' }));
        try {
            const result = await window.Loom.importExtension(url);
            return { state: result.state, code: result.error?.code };
        } finally {
            URL.revokeObjectURL(url);
        }`);
    assertThat('a broken module is reported, not thrown',
        brokenImport.state === 'failed' && brokenImport.code === 'IMPORT_FAILED', JSON.stringify(brokenImport));

    const started = await cdp.evaluate(`const Loom = window.Loom;
        const order = [];
        Loom.loadExtension({ id: 'verify-start-dependent', name: 'Start Dependent',
            dependencies: ['verify-start-base'], activate: () => order.push('dependent') });
        Loom.loadExtension({ id: 'verify-start-base', name: 'Start Base', activate: () => order.push('base') });
        Loom.loadExtension({ id: 'verify-start-broken', name: 'Start Broken',
            activate: () => { throw new Error('start boom'); } });
        const result = Loom.startExtensions();
        return { order, failed: result.failed.map(entry => entry.id).sort(), activated: result.activated.length };`);
    assertThat('startExtensions runs dependencies first', started.order.indexOf('base') < started.order.indexOf('dependent'),
        JSON.stringify(started.order));
    assertThat('startExtensions reports failures without aborting',
        started.failed.includes('verify-start-broken') && started.activated >= 2, JSON.stringify(started));

    await cdp.evaluate(`for (const id of ['verify-imported', 'verify-start-dependent', 'verify-start-base', 'verify-start-broken']) {
            window.Loom.unloadExtension(id);
        }
        return true;`);
}

async function probeStatePersistence(cdp) {
    const written = await cdp.evaluate(`const Loom = window.Loom;
        const settings = window.SillyTavern.getContext().extensionSettings;
        // Start from a clean probe namespace so a previous run cannot make the
        // "namespace disappears" assertion pass for the wrong reason.
        if (settings.__loom?.state && Object.hasOwn(settings.__loom.state, 'verify-state')) {
            delete settings.__loom.state['verify-state'];
        }
        Loom.registerExtension({ id: 'verify-state', name: 'State Probe' });
        Loom.setState('verify-state', 'counter', 5);
        Loom.setState('verify-state', 'nested', { list: [1, 2] });
        Loom.setState('verify-state', 'callback', () => {});
        const store = window.SillyTavern.getContext().extensionSettings.__loom?.state?.['verify-state'] ?? null;
        return {
            store,
            memory: { counter: Loom.getState('verify-state', 'counter'), fn: typeof Loom.getState('verify-state', 'callback') },
        };`);
    assertThat('extension state is written into the reserved store',
        written.store?.counter === 5 && JSON.stringify(written.store?.nested) === '{"list":[1,2]}',
        JSON.stringify(written.store));
    assertThat('non-cloneable state stays in memory but is not persisted',
        !Object.hasOwn(written.store ?? {}, 'callback') && written.memory.fn === 'function',
        JSON.stringify(written.memory));

    const removed = await cdp.evaluate(`const Loom = window.Loom;
        Loom.deleteState('verify-state', 'counter');
        Loom.deleteState('verify-state', 'nested');
        const afterDelete = window.SillyTavern.getContext().extensionSettings.__loom?.state?.['verify-state'] ?? 'missing';
        // Re-seed for the reload check.
        Loom.setState('verify-state', 'counter', 9);
        Loom.deleteState('verify-state', 'counter');
        Loom.setState('verify-state', 'persisted', 'survives-reload');
        return afterDelete;`);
    assertThat('deleting the last state key drops the persisted namespace', removed === 'missing', JSON.stringify(removed));
}

async function probeChatWrite(cdp) {
    // Gate checks only. A real append is destructive to whichever chat is open,
    // and this harness must never write into the user's chat: the real write path
    // is exercised on a scratch character's chat in `probeChatMutation`.
    const denied = await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
            Loom.loadExtension({ id: 'verify-probe', name: 'Verify Probe' });
        }
        if (Loom.checkPermission('verify-probe', 'host.chat.write')) Loom.revokePermission('verify-probe', 'host.chat.write');
        const context = window.SillyTavern.getContext();
        const lengthBefore = Array.isArray(context.chat) ? context.chat.length : -1;
        const result = await Loom.executeCapability('loom-host', 'chat.append', { text: 'blocked' }, { caller: 'verify-probe' });
        const lengthAfter = Array.isArray(context.chat) ? context.chat.length : -1;
        return { result, lengthBefore, lengthAfter, hasWriter: typeof context.sendSystemMessage === 'function' };`);
    assertThat('chat.append is denied without host.chat.write',
        denied.result.success === false && denied.result.error.code === 'PERMISSION_DENIED',
        denied.result.error?.code ?? 'no error');
    assertThat('a denied chat.append leaves the open chat untouched',
        denied.lengthAfter === denied.lengthBefore,
        `before=${denied.lengthBefore}, after=${denied.lengthAfter}`);
    assertThat('the host exposes a system-message writer', denied.hasWriter === true);
    record('chat.append real write path', true,
        'verified on the scratch chat in the chat-mutation probe (the user chat is never written)');
}

const CARD_SCRATCH = fixtureName('card_create');
let CARD_CHATS_DIR;

async function probeCardLifecycle(cdp) {
    let created = null;
    try {
        const setup = await cdp.evaluate(`const Loom = window.Loom;
            if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
                Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
            }
            if (!Loom.checkPermission('verify-probe', 'host.characters.manage')) {
                Loom.grantPermission('verify-probe', 'host.characters.manage');
            }
            const result = await Loom.executeCapability('loom-host', 'characters.create', {
                name: ${JSON.stringify(CARD_SCRATCH)},
                fields: { description: 'created by the harness', firstMessage: 'hello there' },
            }, { caller: 'verify-probe' });
            const duplicate = await Loom.executeCapability('loom-host', 'characters.create', {
                name: ${JSON.stringify(CARD_SCRATCH)},
            }, { caller: 'verify-probe' });
            return { result, duplicate };`);
        assertThat('characters.create writes a new card',
            setup.result.success === true && setup.result.data.created === true
            && typeof setup.result.data.avatar === 'string',
            JSON.stringify(setup.result));
        assertThat('a duplicate card name is refused',
            setup.duplicate.success === false && setup.duplicate.error.code === 'CHARACTER_EXISTS',
            JSON.stringify(setup.duplicate.error));
        if (setup.result.success !== true) return;
        created = setup.result.data.avatar;

        const filePath = dataAccess.characterFile(created);
        assertThat('the new card exists as a PNG on disk', existsSync(filePath), filePath);
        const listed = await cdp.evaluate(`const Loom = window.Loom;
            const result = await Loom.executeCapability('loom-host', 'characters.list', null, { caller: 'verify-probe' });
            return result.data.some(item => item.avatar === ${JSON.stringify(created)});`);
        assertThat('the new card is listed by the host', listed === true);

        const guarded = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'characters.remove',
            { avatar: ${JSON.stringify(created)}, confirm: 'not the name' }, { caller: 'verify-probe' });`);
        assertThat('deleting a card requires the avatar echo',
            guarded.success === false && guarded.error.code === 'CONFIRMATION_REQUIRED',
            JSON.stringify(guarded.error));

        const removed = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'characters.remove',
            { avatar: ${JSON.stringify(created)}, confirm: ${JSON.stringify(created)} }, { caller: 'verify-probe' });`);
        assertThat('characters.remove deletes the card',
            removed.success === true && removed.data.removed === true, JSON.stringify(removed));
        assertThat('the card file is gone', existsSync(filePath) === false, filePath);
        // Deleting a card keeps its conversation directory: the capability sends
        // delete_chats: false, so the user's chats survive a library cleanup.
        assertThat('the card deletion keeps its chat directory', existsSync(CARD_CHATS_DIR), CARD_CHATS_DIR);
        created = null;
    } finally {
        await dataAccess.removeChat(CARD_SCRATCH);
        if (created) {
            await cdp.evaluate(`const context = window.SillyTavern.getContext();
                await fetch('/api/characters/delete', {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: ${JSON.stringify(created)}, delete_chats: false }),
                });
                return true;`);
        }
    }
}

async function probeChatMutation(cdp) {
    // Edits and deletes are destructive, so they run on a scratch character's own
    // chat: create the card, select it, edit its greeting, check the chat file on
    // disk, delete the greeting, and remove the scratch card (with its chat)
    // afterwards. The user's chats are never opened.
    let created = null;
    let chatsDir = null;
    try {
        await cdp.evaluate(`const Loom = window.Loom;
            if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
                Loom.loadExtension({ id: 'verify-probe', name: 'Verify Probe' });
            }
            if (!Loom.checkPermission('verify-probe', 'host.chat.write')) {
                Loom.grantPermission('verify-probe', 'host.chat.write');
            }
            return true;`);
        created = await cdp.evaluate(`const context = window.SillyTavern.getContext();
            const response = await fetch('/api/characters/create', {
                method: 'POST',
                headers: context.getRequestHeaders(),
                body: JSON.stringify({
                    ch_name: ${JSON.stringify(SCRATCH_CHAT_CHAR)},
                    file_name: ${JSON.stringify(SCRATCH_CHAT_CHAR)},
                    description: 'scratch',
                    first_mes: 'hello from scratch',
                }),
            });
            return { ok: response.ok, avatar: response.ok ? await response.text() : null };`, 20_000);
        if (created.ok !== true) {
            record('chat mutation real path', false, 'scratch character could not be created');
            return;
        }

        const selected = await cdp.evaluate(`const context = window.SillyTavern.getContext();
            await context.getCharacters();
            const index = (context.characters ?? []).findIndex(item => item.avatar === ${JSON.stringify(created.avatar)});
            if (index < 0) return { selected: false };
            await context.selectCharacterById(index);
            await new Promise(resolve => setTimeout(resolve, 500));
            return {
                selected: true,
                length: context.chat.length,
                greeting: String(context.chat[0]?.mes ?? ''),
                chatId: context.getCurrentChatId?.() ?? null,
            };`, 20_000);
        assertThat('the scratch chat is open before mutating it',
            selected.selected === true && selected.length === 1, JSON.stringify(selected));
        if (selected.selected !== true) return;

        chatsDir = dataAccess.chatDirectory(SCRATCH_CHAT_CHAR);

        const mutated = await cdp.evaluate(`const Loom = window.Loom;
            const context = window.SillyTavern.getContext();
            // Append with the default type first: this is the path that used to be
            // broken because the default type had no host template.
            const appended = await Loom.executeCapability('loom-host', 'chat.append',
                { text: 'append probe' }, { caller: 'verify-probe' });
            const appendedIndex = appended.data?.index ?? -1;
            const appendedText = String(context.chat[appendedIndex]?.mes ?? '');
            const editedAppended = appended.success
                ? await Loom.executeCapability('loom-host', 'chat.edit',
                    { index: appendedIndex, text: 'edited append' }, { caller: 'verify-probe' })
                : null;
            const deletedAppended = appended.success
                ? await Loom.executeCapability('loom-host', 'chat.delete',
                    { index: appendedIndex, expect: 'edited append' }, { caller: 'verify-probe' })
                : null;
            const lengthAfterAppendCycle = context.chat.length;

            const edited = await Loom.executeCapability('loom-host', 'chat.edit',
                { index: 0, text: 'edited greeting' }, { caller: 'verify-probe' });
            const afterEdit = String(context.chat[0]?.mes ?? '');
            const outOfRange = await Loom.executeCapability('loom-host', 'chat.edit',
                { index: 9, text: 'nope' }, { caller: 'verify-probe' });
            const refused = await Loom.executeCapability('loom-host', 'chat.delete',
                { index: 0, expect: 'stale text' }, { caller: 'verify-probe' });
            const deleted = await Loom.executeCapability('loom-host', 'chat.delete',
                { index: 0, expect: 'edited greeting' }, { caller: 'verify-probe' });
            return {
                appended, appendedText, editedAppended, deletedAppended, lengthAfterAppendCycle,
                edited, afterEdit, outOfRange, refused, deleted, lengthAfter: context.chat.length,
            };`, 30_000);
        assertThat('chat.append writes a system message with its default type',
            mutated.appended.success === true
            && mutated.appended.data.type === 'generic'
            && mutated.appendedText === 'append probe',
            JSON.stringify({ appended: mutated.appended, text: mutated.appendedText }));
        assertThat('the appended message can be edited and deleted again',
            mutated.editedAppended?.success === true
            && mutated.deletedAppended?.success === true
            && mutated.lengthAfterAppendCycle === 1,
            JSON.stringify({ edited: mutated.editedAppended, deleted: mutated.deletedAppended, length: mutated.lengthAfterAppendCycle }));
        assertThat('chat.edit rewrites the message text',
            mutated.edited.success === true && mutated.afterEdit === 'edited greeting',
            JSON.stringify({ edited: mutated.edited, afterEdit: mutated.afterEdit }));
        assertThat('chat.edit reports an out-of-range index',
            mutated.outOfRange.success === false && mutated.outOfRange.error?.code === 'MESSAGE_NOT_FOUND',
            JSON.stringify(mutated.outOfRange));
        assertThat('chat.delete refuses a stale expect',
            mutated.refused?.success === false && mutated.refused.error?.code === 'CONFIRMATION_REQUIRED',
            JSON.stringify(mutated.refused));
        assertThat('chat.delete removes the message again',
            mutated.deleted?.success === true && mutated.deleted.data.removed === 1
            && mutated.lengthAfter === 0,
            JSON.stringify({ deleted: mutated.deleted, after: mutated.lengthAfter }));

        // The on-disk chat file is the proof the edit was persisted, not just
        // rendered. Deletion saves through a debounced writer, so both checks
        // poll the file briefly.
        const chatFile = readChatFile(chatsDir, selected.chatId);
        const editedOnDisk = chatFile !== null && await waitForFile(chatFile, text => text.includes('edited greeting'), 5_000);
        assertThat('the edit was persisted to the scratch chat file', editedOnDisk,
            `file=${chatFile ?? 'not found'}`);
        const deletedOnDisk = chatFile !== null && await waitForFile(chatFile, text => !text.includes('edited greeting'), 5_000);
        assertThat('the deleted message is gone from the chat file', deletedOnDisk,
            `file=${chatFile ?? 'not found'}`);

        // chat.send writes a real user turn; it stays inside this scratch chat. Generation is
        // deliberately NOT exercised here: it would reach a real model API (cost, credentials)
        // and the harness cannot stub it, because getContext() hands out a fresh object each
        // call. The generate/wait wiring is covered by unit tests with a stubbed host.
        if (!await cdp.evaluate(`return window.Loom.checkPermission('verify-probe', 'host.chat.send');`)) {
            await cdp.evaluate("window.Loom.grantPermission('verify-probe', 'host.chat.send'); return true;");
        }
        const sent = await cdp.evaluate(`const Loom = window.Loom;
            const context = window.SillyTavern.getContext();
            const before = context.chat.length;
            const plain = await Loom.executeCapability('loom-host', 'chat.send',
                { text: '我选择 {{user}} 的选项' }, { caller: 'verify-probe' });
            await new Promise(resolve => setTimeout(resolve, 300));
            const entry = context.chat[context.chat.length - 1];
            return {
                plain: plain.data,
                isUser: entry?.is_user === true,
                entryText: entry?.mes ?? null,
                userName: context.name1,
                messagesAdded: context.chat.length - before,
                rendered: document.querySelectorAll('#chat .mes').length,
            };`);
        assertThat('chat.send appends a user turn with macros expanded',
            sent.plain?.index >= 0 && sent.isUser === true
            && sent.entryText === `我选择 ${sent.userName} 的选项`
            && sent.plain?.generationStarted === false && sent.messagesAdded === 1,
            JSON.stringify(sent));
        const sentOnDisk = chatFile !== null && await waitForFile(chatFile, text => text.includes('我选择'), 5_000);
        assertThat('the sent message is persisted to the scratch chat file', sentOnDisk,
            `file=${chatFile ?? 'not found'}`);

        // The composer is not chat data: set, append, then restore what was there.
        const composer = await cdp.evaluate(`const Loom = window.Loom;
            const box = document.getElementById('send_textarea');
            const original = box?.value ?? null;
            try {
                if (!box) return { available: false };
                const replaced = await Loom.executeCapability('loom-host', 'chat.input.set',
                    { text: '快捷回复草稿' }, { caller: 'verify-probe' });
                const appended = await Loom.executeCapability('loom-host', 'chat.input.set',
                    { text: '，续写', mode: 'append' }, { caller: 'verify-probe' });
                return {
                    available: true,
                    replaced: replaced.data,
                    appended: appended.data,
                    value: box.value,
                };
            } finally {
                if (box && original !== null) box.value = original;
            }`);
        assertThat('chat.input.set fills the composer without sending',
            composer.available === true
            && composer.replaced?.text === '快捷回复草稿'
            && composer.appended?.text === '快捷回复草稿，续写'
            && composer.value === '快捷回复草稿，续写',
            JSON.stringify(composer));
    } finally {
        if (created?.ok === true) {
            try {
                // Select the surviving fixture before deleting the active card.
                // ST 1.18 can otherwise wait on saving a now-missing character.
                await selectScratchContext(cdp);
                await cdp.evaluate(`const context = window.SillyTavern.getContext();
                    await fetch('/api/characters/delete', {
                        method: 'POST',
                        headers: context.getRequestHeaders(),
                        body: JSON.stringify({ avatar_url: ${JSON.stringify(created.avatar)}, delete_chats: true }),
                    });
                    return true;`, 20_000);
            } catch (error) {
                record('scratch chat cleanup request', false, error.message);
            }
            assertThat('the scratch chat card is gone',
                existsSync(dataAccess.characterFile(created.avatar)) === false);
            // SillyTavern removes the chat file but leaves the character's chat
            // directory behind; clear it so a run leaves no trace.
            await dataAccess.removeChat(SCRATCH_CHAT_CHAR);
            assertThat('the scratch chat directory is gone',
                existsSync(dataAccess.chatDirectory(SCRATCH_CHAT_CHAR)) === false);
        }
    }
}

/** Newest JSONL chat file for a character, plus the expected chat-id match. */
function readChatFile(directory, chatId) {
    if (!existsSync(directory)) return null;
    const files = readdirSync(dataAccess.guardFile(directory)).filter(name => name.endsWith('.jsonl'));
    if (files.length === 0) return null;
    if (chatId) {
        const named = files.find(name => name.includes(chatId));
        if (named) return dataAccess.chatFile(directory, named);
    }
    return dataAccess.chatFile(directory, files[0]);
}

/** Poll a file until `predicate` holds for its contents. */
async function waitForFile(file, predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (existsSync(file) && predicate(readFileSync(dataAccess.guardFile(file), 'utf8'))) return true;
        await sleep(100);
    }
    return false;
}

async function probeCharacterWrite(cdp) {
    const cardPath = dataAccess.characterFile(`${SCRATCH_CHAR}.png`);
    let created = null;
    try {
        // Create a real PNG card through the host API: the write under test only
        // proves something if it lands in the `chara` tEXt chunk on disk.
        created = await cdp.evaluate(`const context = window.SillyTavern.getContext();
            const response = await fetch('/api/characters/create', {
                method: 'POST',
                headers: context.getRequestHeaders(),
                body: JSON.stringify({
                    ch_name: ${JSON.stringify(SCRATCH_CHAR)},
                    file_name: ${JSON.stringify(SCRATCH_CHAR)},
                    description: 'original text',
                    personality: '',
                    scenario: '',
                    first_mes: 'hello',
                    mes_example: '',
                    creator_notes: '',
                }),
            });
            return { ok: response.ok, avatar: response.ok ? await response.text() : null };`);
        assertThat('character scratch card created',
            created.ok === true && created.avatar === `${SCRATCH_CHAR}.png`, JSON.stringify(created));
        if (created.ok !== true) return;

        // The host's in-memory character list does not include a card until it
        // reloads, and `characters.update` resolves against that list.
        await cdp.evaluate(`await window.SillyTavern.getContext().getCharacters();
            return true;`);

        const original = readCardFromPng(cardPath);
        assertThat('the scratch card starts with the original text',
            original.description === 'original text' && original.first_mes === 'hello',
            JSON.stringify({ description: original.description, first_mes: original.first_mes }));

        await cdp.evaluate(`const Loom = window.Loom;
            if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
                Loom.loadExtension({ id: 'verify-probe', name: 'Browser verification probe' });
            }
            if (!Loom.checkPermission('verify-probe', 'host.characters.write')) {
                Loom.grantPermission('verify-probe', 'host.characters.write');
            }
            return true;`);

        const updated = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'characters.update', {
            name: ${JSON.stringify(SCRATCH_CHAR)},
            patch: { description: 'edited by Loom', firstMessage: 'edited first', tags: ['loom', 'verified'] },
        }, { caller: 'verify-probe' });`);
        assertThat('characters.update writes the card',
            updated.success === true && updated.data.refreshed === true,
            JSON.stringify(updated.data ?? updated.error));

        // `merge-attributes` deep-merges into the card's V2 `data` block (the
        // canonical store); SillyTavern normalises that block over the legacy
        // top-level copy whenever it reads the card.
        const written = readCardFromPng(cardPath);
        assertThat('the PNG now carries the edited text',
            written.data?.description === 'edited by Loom'
            && written.data?.first_mes === 'edited first'
            && written.data?.mes_example === ''
            && Array.isArray(written.data?.tags)
            && written.data.tags.includes('verified'),
            JSON.stringify({ description: written.data?.description, first_mes: written.data?.first_mes, tags: written.data?.tags }));

        const memory = await cdp.evaluate(`const context = window.SillyTavern.getContext();
            const character = (context.characters ?? []).find(item => item.avatar === ${JSON.stringify(created.avatar)});
            return character ? { description: character.description, tags: character.tags } : null;`);
        assertThat('the in-memory copy is refreshed after the write',
            memory?.description === 'edited by Loom' && (memory.tags ?? []).includes('verified'),
            JSON.stringify(memory));
    } finally {
        if (created?.ok === true) {
            await cdp.evaluate(`const context = window.SillyTavern.getContext();
                await fetch('/api/characters/delete', {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: ${JSON.stringify(created.avatar)}, delete_chats: false }),
                });
                return true;`);
            await dataAccess.removeChat(SCRATCH_CHAR);
            await cdp.evaluate(`return await window.Loom.revokePermission('verify-probe', 'host.characters.write');`);
            assertThat('the scratch character is deleted', existsSync(cardPath) === false, cardPath);
        }
    }
}

const RENAME_CARD_SRC = fixtureName('rename_link_src');
const RENAME_CARD_DST = fixtureName('rename_link_dst');
const RENAME_CARD_AVATAR = fixtureName('rename_link_card');

async function probeRenameCardLinks(cdp) {
    // A book bound to a card is migrated only on request, with the card-write
    // grant: prove both the refusal by default and the real link rewrite.
    let cardCreated = false;
    try {
        const setup = await cdp.evaluate(`const Loom = window.Loom;
            if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
                Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
            }
            for (const permission of ['host.worldinfo.manage', 'host.characters.manage', 'host.characters.write']) {
                if (!Loom.checkPermission('verify-probe', permission)) Loom.grantPermission('verify-probe', permission);
            }
            const book = await Loom.executeCapability('loom-host', 'worlds.create', { name: ${JSON.stringify(RENAME_CARD_SRC)} }, { caller: 'verify-probe' });
            await Loom.executeCapability('loom-host', 'worlds.entry.create',
                { name: ${JSON.stringify(RENAME_CARD_SRC)}, entry: { comment: 'link probe', content: 'linked content', keys: ['link'] } },
                { caller: 'verify-probe' });
            const card = await Loom.executeCapability('loom-host', 'characters.create',
                { name: ${JSON.stringify(RENAME_CARD_AVATAR)} }, { caller: 'verify-probe' });
            const context = window.SillyTavern.getContext();
            const link = card.success
                ? await fetch('/api/characters/merge-attributes', {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    body: JSON.stringify({ avatar: card.data.avatar, data: { extensions: { world: ${JSON.stringify(RENAME_CARD_SRC)} } } }),
                })
                : null;
            await context.getCharacters();
            return {
                book: book.success,
                card: card.success,
                link: link ? link.ok : false,
                avatar: card.success ? card.data.avatar : null,
                bound: (context.characters ?? []).some(item => item.avatar === (card.data?.avatar) && item.data?.extensions?.world === ${JSON.stringify(RENAME_CARD_SRC)}),
            };`);
        assertThat('the linked scratch book and card are ready',
            setup.book === true && setup.card === true && setup.link === true && setup.bound === true,
            JSON.stringify(setup));
        if (setup.card !== true) return;
        cardCreated = true;

        const refused = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.rename',
            { name: ${JSON.stringify(RENAME_CARD_SRC)}, to: ${JSON.stringify(RENAME_CARD_DST)}, confirm: ${JSON.stringify(RENAME_CARD_SRC)} },
            { caller: 'verify-probe' });`);
        assertThat('a bound card blocks the rename by default',
            refused.success === false && refused.error.code === 'WORLD_IN_USE'
            && Array.isArray(refused.error.details.characters),
            JSON.stringify(refused.error));

        const migrated = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.rename',
            { name: ${JSON.stringify(RENAME_CARD_SRC)}, to: ${JSON.stringify(RENAME_CARD_DST)}, confirm: ${JSON.stringify(RENAME_CARD_SRC)}, migrateCards: true },
            { caller: 'verify-probe' });`);
        assertThat('migrateCards rewrites the card link and renames the book',
            migrated.success === true && migrated.data.migrated.includes('cards'),
            JSON.stringify(migrated.data ?? migrated.error));

        const state = await cdp.evaluate(`const context = window.SillyTavern.getContext();
            await context.getCharacters();
            const list = await window.Loom.executeCapability('loom-host', 'worlds.list', null, { caller: 'verify-probe' });
            const card = (context.characters ?? []).find(item => item.avatar === ${JSON.stringify(setup.avatar)});
            return {
                cardWorld: card?.data?.extensions?.world ?? card?.world ?? null,
                oldListed: list.data.includes(${JSON.stringify(RENAME_CARD_SRC)}),
                newListed: list.data.includes(${JSON.stringify(RENAME_CARD_DST)}),
            };`);
        assertThat('the card now points at the new name',
            state.cardWorld === RENAME_CARD_DST, JSON.stringify(state));
        assertThat('the old book is gone and the new one listed',
            state.oldListed === false && state.newListed === true, JSON.stringify(state));
    } finally {
        if (cardCreated) {
            await cdp.evaluate(`const Loom = window.Loom;
                const context = window.SillyTavern.getContext();
                await fetch('/api/characters/delete', {
                    method: 'POST',
                    headers: context.getRequestHeaders(),
                    body: JSON.stringify({ avatar_url: ${JSON.stringify(RENAME_CARD_AVATAR)} + '.png', delete_chats: false }),
                });
                await context.getCharacters();
                for (const name of [${JSON.stringify(RENAME_CARD_SRC)}, ${JSON.stringify(RENAME_CARD_DST)}]) {
                    if (Loom.listExtensions().length) {
                        await Loom.executeCapability('loom-host', 'worlds.remove', { name, confirm: name }, { caller: 'verify-probe' });
                    }
                }
                return true;`);
            await dataAccess.removeChat(RENAME_CARD_AVATAR);
        }
    }
}

async function probeExtensionInstall(cdp) {
    // Preserve installed extensions, disabled choices and user scripts.
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer ready');
    // Bundled discovery: hello-loom ships with Loom and must be indexed and active.
    const bundled = await cdp.evaluate(`const Loom = window.Loom;
        const response = await fetch('/scripts/extensions/third-party/Loom/extensions/index.json');
        const index = response.ok ? await response.json() : null;
        const state = Loom.getExtensionState('hello-loom');
        const call = await Loom.executeCapability('hello-loom', 'hello.greet', { name: 'Loom' });
        return { indexed: index?.extensions?.some(entry => entry.id === 'hello-loom') ?? false, state: state?.state ?? null, call };`);
    assertThat('the bundled index is served and lists hello-loom',
        bundled.indexed === true, JSON.stringify({ indexed: bundled.indexed }));
    assertThat('the bundled extension is active and its capability runs',
        bundled.state === 'active' && bundled.call.success === true
        && bundled.call.data?.message === 'Hello, Loom!',
        JSON.stringify({ state: bundled.state, call: bundled.call }));
    const listed = await cdp.waitFor(
        "return document.getElementById('loom_installer')?.textContent.includes('Hello Loom') ? true : false;",
        SETTLE_TIMEOUT_MS, 'installer listing the bundled extension',
    );
    assertThat('the panel has an install section listing the bundled extension', listed === true);

    // User install: a module URL is imported and remembered; a reload restores it.
    const savesBeforeInstall = cdp.settingsSaves;
    const installed = await cdp.evaluate(`const source = 'data:text/javascript,${encodeURIComponent(
        'export default { id: "verify-installed", name: "Installed Probe" };',
    )}';
        const entry = await window.LoomUI.installExtension(source);
        const stored = window.Loom.getState('loom-ui', 'installedExtensions') ?? [];
        const state = window.Loom.getExtensionState('verify-installed');
        return { entry, stored, state: state?.state ?? null };`);
    assertThat('a user-installed module loads and is remembered',
        installed.state === 'active'
        && (installed.stored ?? []).some(item => item.id === 'verify-installed'),
        JSON.stringify(installed));

    // The install record is state: wait for the settings save before reloading.
    const flushedInstall = await cdp.waitForSettingsSave(savesBeforeInstall, 10_000);
    assertThat('the install record is flushed to host settings', flushedInstall === true);
    await cdp.send('Page.navigate', { url: ST_URL });
    await cdp.waitFor("return Boolean(document.getElementById('loom_installer'));", READY_TIMEOUT_MS, 'installer after reload');
    await waitForHostReady(cdp, 'after install reload');
    const restored = await cdp.waitFor(
        `return window.Loom?.getExtensionState('verify-installed')?.state ?? false;`,
        SETTLE_TIMEOUT_MS, 'installed module restored after reload',
    );
    assertThat('the installed module is restored after a reload', restored === 'active', `state=${restored}`);

    const removed = await cdp.evaluate(`await window.LoomUI.uninstallExtension('verify-installed');
        const stored = window.Loom.getState('loom-ui', 'installedExtensions') ?? [];
        return {
            stored,
            stillRegistered: window.Loom.listExtensions().some(entry => entry.id === 'verify-installed'),
        };`);
    assertThat('uninstalling removes the module and forgets it',
        removed.stillRegistered === false
        && !(removed.stored ?? []).some(item => item.id === 'verify-installed'),
        JSON.stringify(removed));
}

const WBM_BOOK = fixtureName('wbm');
const WBM_GROUP_BOOK = fixtureName('wbm_group');
const WBM_OUTSIDE_BOOK = fixtureName('wbm_outside');

async function probeWorldBookManager(cdp) {
    // The bundled manager ships with Loom and is user-visible: it must be active,
    // open from its launcher, list a real book, and save an edit through its UI.
    const ready = await cdp.waitFor(
        "return window.Loom?.getExtensionState('world-book-manager')?.state === 'active' ? true : false;",
        SETTLE_TIMEOUT_MS, 'world-book-manager active',
    );
    assertThat('the bundled world-book manager activates', ready === true);

    const launcher = await cdp.evaluate(`return {
        button: Boolean(document.getElementById('loom_wbm_button')),
        panel: Boolean(document.getElementById('loom_wbm_panel')),
        hidden: document.getElementById('loom_wbm_panel')?.style.display === 'none',
    };`);
    assertThat('the manager launcher and panel are mounted',
        launcher.button === true && launcher.panel === true && launcher.hidden === true,
        JSON.stringify(launcher));

    // Twelve entries so the manager's page size (8) produces a second page.
    const scratch = await cdp.evaluate(`const Loom = window.Loom;
        // The install probe reloads the page, which drops dynamically registered
        // extensions; the harness registers its probe again where needed.
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
            Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
        }
        if (!Loom.checkPermission('verify-probe', 'host.worldinfo.manage')) Loom.grantPermission('verify-probe', 'host.worldinfo.manage');
        const created = await Loom.executeCapability('loom-host', 'worlds.create', { name: ${JSON.stringify(WBM_BOOK)} }, { caller: 'verify-probe' });
        let entriesOk = true;
        for (let index = 0; index < 12; index += 1) {
            const entry = await Loom.executeCapability('loom-host', 'worlds.entry.create',
                { name: ${JSON.stringify(WBM_BOOK)}, entry: { comment: 'probe entry ' + index, content: 'content ' + index, keys: ['probe'], order: index } },
                { caller: 'verify-probe' });
            entriesOk = entriesOk && entry.success === true;
        }
        // A declared permission is requested at activation; granting it here is
        // what the user does in the consent prompt.
        Loom.grantPermission('world-book-manager', 'host.worldinfo.write');
        document.getElementById('loom_wbm_button').click();
        return { created: created.success === true, entry: entriesOk, error: created.error?.code ?? null };`);
    assertThat('the scratch book for the manager is ready', scratch.created === true && scratch.entry === true, JSON.stringify(scratch));

    await probeWorldBookGroups(cdp, assertThat, {
        books: [WBM_BOOK, WBM_GROUP_BOOK, WBM_OUTSIDE_BOOK], runId: RUN_ID,
        url: ST_URL, hostReady: waitForHostReady,
    });
    await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
            Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
        }
        if (Loom.getExtensionState('verify-probe')?.state === 'loaded') Loom.activateExtension('verify-probe');
        const panel = document.getElementById('loom_wbm_panel');
        if (panel.style.display === 'none') document.getElementById('loom_wbm_button').click();`);
    await cdp.waitFor(
        `const panel = document.getElementById('loom_wbm_panel');
        const edit = [...(panel?.querySelectorAll('button') ?? [])].find(button => button.textContent === '条目编辑');
        return edit && !edit.disabled && panel.querySelector('.wbm-book-row');`,
        SETTLE_TIMEOUT_MS, 'manager listing loaded after group probe',
    );
    await cdp.evaluate(`const panel = document.getElementById('loom_wbm_panel');
        [...panel.querySelectorAll('button')].find(button => button.textContent === '条目编辑')?.click();`);

    let opened = false;
    let listingDiagnostic = null;
    try {
        opened = await cdp.waitFor(
            `const panel = document.getElementById('loom_wbm_panel');
            if (!panel) return false;
            const select = panel.querySelector('select');
            return select && [...select.options].some(option => option.value === ${JSON.stringify(WBM_BOOK)})
                ? { options: [...select.options].length } : false;`,
            SETTLE_TIMEOUT_MS, 'manager listing the scratch book',
        );
    } catch (error) {
        listingDiagnostic = await cdp.evaluate(`const panel = document.getElementById('loom_wbm_panel');
            const listed = await window.Loom.executeCapability('loom-host', 'worlds.list', null, { caller: 'verify-probe' });
            return {
                error: ${JSON.stringify(error.message)},
                manager: window.Loom.getExtensionState('world-book-manager'),
                probe: window.Loom.getExtensionState('verify-probe'),
                managerGrants: window.Loom.getGrantedPermissions?.('world-book-manager') ?? null,
                listed: listed.success ? listed.data : listed.error,
                panel: panel ? { display: panel.style.display, text: panel.textContent, selects: [...panel.querySelectorAll('select')].map(select => [...select.options].map(option => option.value)) } : null,
            };`);
    }
    assertThat('the manager lists the scratch book', Boolean(opened) && opened.options >= 1,
        JSON.stringify({ opened, listingDiagnostic }));

    const paged = await cdp.evaluate(`const panel = document.getElementById('loom_wbm_panel');
        const bookSelect = panel.querySelectorAll('select')[0];
        bookSelect.value = ${JSON.stringify(WBM_BOOK)};
        bookSelect.dispatchEvent(new Event('change'));
        await new Promise(resolve => setTimeout(resolve, 600));
        const uids = () => [...panel.querySelectorAll('select')[1].options].map(option => option.value).filter(Boolean);
        const firstPage = uids();
        const firstRange = panel.textContent.includes('1–8 / 12');
        [...panel.querySelectorAll('button')].find(button => button.textContent === '下一页')?.click();
        await new Promise(resolve => setTimeout(resolve, 600));
        const secondPage = uids();
        return { firstPage, firstRange, secondPage, secondRange: panel.textContent.includes('9–12 / 12') };`);
    assertThat('the manager pages a twelve-entry book',
        paged.firstPage.length === 8 && paged.firstRange === true
        && paged.secondPage.length === 4 && paged.secondRange === true,
        JSON.stringify(paged));

    const searched = await cdp.evaluate(`const panel = document.getElementById('loom_wbm_panel');
        const search = [...panel.querySelectorAll('input')].find(input => input.placeholder.includes('搜索'));
        search.value = 'probe entry 1';
        search.dispatchEvent(new Event('change'));
        await new Promise(resolve => setTimeout(resolve, 600));
        return {
            uids: [...panel.querySelectorAll('select')[1].options].map(option => option.value).filter(Boolean),
            text: panel.textContent.includes('3 条'),
        };`);
    assertThat('the manager searches entries and reports the match count',
        searched.uids.length === 3 && searched.text === true, JSON.stringify(searched));

    const edited = await cdp.evaluate(`const panel = document.getElementById('loom_wbm_panel');
        const search = [...panel.querySelectorAll('input')].find(input => input.placeholder.includes('搜索'));
        search.value = '';
        search.dispatchEvent(new Event('change'));
        await new Promise(resolve => setTimeout(resolve, 500));
        [...panel.querySelectorAll('button')].find(button => button.textContent === '上一页')?.click();
        await new Promise(resolve => setTimeout(resolve, 500));
        const entrySelect = panel.querySelectorAll('select')[1];
        if (!entrySelect || entrySelect.options.length === 0) return { ok: false, reason: 'no entries listed' };
        entrySelect.value = [...entrySelect.options].find(option => option.value !== '')?.value ?? '';
        entrySelect.dispatchEvent(new Event('change'));
        await new Promise(resolve => setTimeout(resolve, 400));
        const textarea = panel.querySelector('textarea');
        if (!textarea) return { ok: false, reason: 'no textarea' };
        textarea.value = 'edited through the manager';
        textarea.dispatchEvent(new Event('change'));
        const save = [...panel.querySelectorAll('button')].find(button => button.textContent === '保存');
        if (!save) return { ok: false, reason: 'no save button' };
        save.click();
        await new Promise(resolve => setTimeout(resolve, 800));
        return { ok: true, status: panel.textContent.includes('已保存'), text: panel.textContent.slice(-200) };`);
    assertThat('the manager drives a real save through its UI',
        edited.ok === true && edited.status === true, JSON.stringify(edited));

    const persisted = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.entries',
        { name: ${JSON.stringify(WBM_BOOK)} }, { caller: 'verify-probe' });`);
    assertThat('the manager edit reached the world book',
        persisted.success === true
        && (persisted.data?.entries ?? []).some(entry => entry.content === 'edited through the manager'),
        JSON.stringify(persisted.data ?? persisted.error));

    const closed = await cdp.evaluate(`document.getElementById('loom_wbm_button').click();
        return document.getElementById('loom_wbm_panel').style.display === 'none';`);
    assertThat('the manager panel closes from its launcher', closed === true);
}

async function probeButtonLayout(cdp) {
    // SillyTavern's global `.menu_button { width: min-content }` used to collapse
    // Loom's labels to one word and wrap the rest vertically. These checks pin
    // the layout: a button must be wider than its font size and shorter than a
    // wrapped column.
    const layout = await cdp.evaluate(`const reveal = element => {
        const saved = [];
        for (let node = element; node; node = node.parentElement) {
            if (getComputedStyle(node).display === 'none') {
                saved.push([node, node.style.display]);
                node.style.display = 'block';
            }
        }
        return () => { for (const [node, value] of saved) node.style.display = value; };
    };
    const box = element => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { w: Math.round(rect.width), h: Math.round(rect.height), ws: style.whiteSpace };
    };

    document.getElementById('loom_settings_entry')?.classList?.add('open');
    document.querySelector('#loom_settings_entry .inline-drawer-toggle')?.click();
    const settingsButton = document.getElementById('loom_settings_open');
    const restoreSettings = settingsButton ? reveal(settingsButton) : () => {};
    const settings = box(settingsButton);
    restoreSettings();

    document.getElementById('loom_settings_open')?.click();
    await new Promise(resolve => setTimeout(resolve, 300));
    const panel = document.getElementById('loom_panel');
    const result = {
        settings,
        permission: box(document.querySelector('#loom_permissions button')),
        install: box(document.getElementById('loom_installer_button')),
        header: box(document.querySelector('#loom_panel_actions, .loom_panel_actions button')),
    };
    document.getElementById('loom_close')?.click();
    return result;`);
    const ok = entry => Boolean(entry) && entry.w >= 36 && entry.h <= 60;
    assertThat('the settings entry button keeps an intrinsic width',
        ok(layout.settings) && layout.settings.ws === 'nowrap',
        JSON.stringify(layout.settings));
    assertThat('panel action buttons do not collapse vertically',
        ok(layout.permission) && ok(layout.install),
        JSON.stringify({ permission: layout.permission, install: layout.install }));
}

async function probePanelSections(cdp) {
    const sections = await cdp.evaluate(`document.getElementById('loom_extension_button')?.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        const list = [...document.querySelectorAll('#loom_panel details.loom_section')];
        return list.map(section => ({
            id: section.dataset.section,
            open: section.open,
            hasSummary: Boolean(section.querySelector('summary')),
        }));`);
    const byId = new Map((sections ?? []).map(section => [section.id, section]));
    assertThat('the panel is split into collapsible sections',
        byId.size >= 7 && [...byId.values()].every(section => section.hasSummary === true),
        JSON.stringify(sections));
    assertThat('installing and scripting stay open, long registries start collapsed',
        byId.get('installer')?.open === true && byId.get('scripts')?.open === true
        && byId.get('capabilities')?.open === false && byId.get('events')?.open === false,
        JSON.stringify(sections));

    const toggled = await cdp.evaluate(`const section = [...document.querySelectorAll('#loom_panel details.loom_section')]
            .find(item => item.dataset.section === 'permissions');
        section.querySelector('summary').click();
        await new Promise(resolve => setTimeout(resolve, 200));
        const stored = window.Loom.getState('loom-ui', 'panelSections') ?? {};
        const opened = section.open;
        section.querySelector('summary').click();
        await new Promise(resolve => setTimeout(resolve, 200));
        return { opened, stored, closed: section.open, storedAfter: window.Loom.getState('loom-ui', 'panelSections') ?? {} };`);
    assertThat('a section toggle is persisted',
        toggled.opened === true && toggled.stored.permissions === true
        && toggled.closed === false && toggled.storedAfter.permissions === false,
        JSON.stringify(toggled));

    const rescanned = await cdp.evaluate(`return { ids: await window.LoomUI.rescanExtensions(), problems: window.LoomUI.getInstallProblems() };`);
    assertThat('rescan re-reads the index without a reload',
        Array.isArray(rescanned.ids) && rescanned.ids.includes('hello-loom')
        && rescanned.ids.includes('world-book-manager') && rescanned.problems.length === 0,
        JSON.stringify(rescanned));

    // Script editing through the real buttons: load, change, save, observe new behaviour.
    const EDITED_SOURCE = SCRIPT_SOURCE.replace(
        "execute: input => input.value.toUpperCase(),",
        "execute: input => input.value.toLowerCase() + '?',",
    );
    const edited = await cdp.evaluate(`const id = await window.LoomUI.saveScript(${JSON.stringify(fixtureName('edit_script'))}, ${JSON.stringify(SCRIPT_SOURCE)});
        const loadRow = () => [...document.querySelectorAll('#loom_scripts_list .loom_install_row')]
            .find(row => row.textContent.includes(id));
        const button = label => [...(loadRow()?.querySelectorAll('button') ?? [])].find(item => item.textContent === label);
        button('编辑')?.click();
        await new Promise(resolve => setTimeout(resolve, 200));
        const sourceField = document.querySelector('#loom_scripts_source');
        const filled = sourceField?.value ?? '';
        sourceField.value = ${JSON.stringify(EDITED_SOURCE)};
        const saveButton = document.querySelector('#loom_scripts_save');
        const saveLabel = saveButton?.textContent ?? '';
        saveButton?.click();
        await new Promise(resolve => setTimeout(resolve, 600));
        const call = await window.Loom.executeCapability(id, 'verify.echo', { value: 'MiXeD' });
        return {
            id, filledMatches: filled.includes('toUpperCase'),
            saveLabel, call,
            count: (window.LoomUI.listScripts() ?? []).filter(script => script.name === ${JSON.stringify(fixtureName('edit_script'))}).length,
        };`);
    assertThat('editing a script loads its source into the form',
        edited.filledMatches === true && edited.saveLabel === '保存修改', JSON.stringify(edited));
    assertThat('saving the edit replaces the running script',
        edited.call.success === true && edited.call.data === 'mixed?' && edited.count === 1,
        JSON.stringify(edited));
    await cdp.evaluate(`await window.LoomUI.deleteScript(${JSON.stringify(edited.id)});`);
}

async function probeIdentityAndMetadata(cdp) {
    // Package identity: author + id + content hash from the generated index.
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer boot before identity');
    await cdp.waitFor(
        "return window.Loom?.listExtensions().some(entry => entry.id === 'hello-loom') ? true : false;",
        SETTLE_TIMEOUT_MS, 'bundled package registered',
    );
    const identity = await cdp.evaluate(`const entry = window.Loom.listExtensions().find(item => item.id === 'hello-loom');
        return entry ? { author: entry.author, identityKey: entry.identityKey, contentHash: entry.contentHash } : null;`);
    assertThat('a bundled package registers author, identity and content hash',
        identity?.author === 'loom' && identity.identityKey === 'loom:hello-loom'
        && /^fnv1a64:[0-9a-f]{16}$/.test(identity.contentHash ?? ''),
        JSON.stringify(identity));

    const metadata = await cdp.evaluate(`const Loom = window.Loom;
        if (Loom.listExtensions().some(entry => entry.id === 'verify-metadata')) Loom.unregisterExtension('verify-metadata');
        Loom.registerExtension({ id: 'verify-metadata', name: 'Verify Metadata' });
        const capability = Loom.registerCapability('verify-metadata', {
            id: 'verify.declared',
            name: 'Declared errors',
            errors: [{ code: 'PERMISSION_DENIED', description: 'needs a grant' }],
            compatibility: { since: '0.34.0', deprecated: false, notes: 'probe' },
            execute: () => null,
        });
        const listed = Loom.listCapabilities('verify-metadata').find(item => item.id === 'verify.declared');
        const type = Loom.registerType('verify-metadata', {
            id: 'verify.note',
            name: 'Verify note',
            schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
        });
        const typeGet = Loom.getType('verify-metadata', 'verify.note');
        const typeCount = Loom.getRuntimeInfo().typeCount;
        Loom.unregisterExtension('verify-metadata');
        return {
            capability,
            listed: { errors: listed?.errors, compatibility: listed?.compatibility },
            type,
            typeGet,
            typeCount,
            removed: Loom.getType('verify-metadata', 'verify.note'),
        };`);
    assertThat('a capability can declare error codes and compatibility',
        metadata.listed.errors?.[0]?.code === 'PERMISSION_DENIED'
        && metadata.listed.compatibility?.since === '0.34.0',
        JSON.stringify(metadata));
    assertThat('a data type registers with a stable identity and is removed with its owner',
        metadata.typeGet?.extensionId === 'verify-metadata' && metadata.typeGet?.id === 'verify.note'
        && metadata.typeGet?.schema?.required?.[0] === 'text' && metadata.typeCount >= 1
        && metadata.removed === null,
        JSON.stringify(metadata));
}

async function probePromptInjection(cdp) {
    // A throwaway owner with the injection grant. The real host map is inspected
    // directly, so this proves the injection reached SillyTavern, not just Loom.
    const denied = await cdp.evaluate(`const Loom = window.Loom;
        if (Loom.listExtensions().some(entry => entry.id === 'verify-noperm')) Loom.unregisterExtension('verify-noperm');
        Loom.registerExtension({ id: 'verify-noperm', name: 'No Permission' });
        const result = await Loom.executeCapability('loom-host', 'prompt.set', { text: 'x' }, { caller: 'verify-noperm' });
        Loom.unregisterExtension('verify-noperm');
        return result;`);
    assertThat('prompt.set is denied without host.prompt.inject',
        denied.success === false && denied.error?.code === 'PERMISSION_DENIED'
        && denied.error.details?.missing?.[0] === 'host.prompt.inject',
        JSON.stringify(denied));

    const injected = await cdp.evaluate(`const Loom = window.Loom;
        if (Loom.listExtensions().some(entry => entry.id === 'verify-prompt')) Loom.unregisterExtension('verify-prompt');
        Loom.registerExtension({ id: 'verify-prompt', name: 'Prompt Probe' });
        Loom.grantPermission('verify-prompt', 'host.prompt.inject');
        const set = await Loom.executeCapability('loom-host', 'prompt.set',
            { text: 'probe injection', key: 'main', depth: 3, role: 'user' }, { caller: 'verify-prompt' });
        const context = window.SillyTavern.getContext();
        const stored = context.extensionPrompts?.['loom:verify-prompt:main'] ?? null;
        const listed = await Loom.executeCapability('loom-host', 'prompt.list', null, { caller: 'verify-prompt' });
        return { set, stored, listed };`);
    assertThat('prompt.set stores the injection in the host prompt map',
        injected.set.success === true
        && injected.stored?.value === 'probe injection'
        && injected.stored?.position === 1 && injected.stored?.depth === 3 && injected.stored?.role === 1,
        JSON.stringify(injected));
    assertThat('prompt.list reports only the caller\'s injections',
        Array.isArray(injected.listed?.data) && injected.listed.data.length === 1
        && injected.listed.data[0].key === 'main' && injected.listed.data[0].position === 'in_chat'
        && injected.listed.data[0].role === 'user',
        JSON.stringify(injected.listed));

    const cleared = await cdp.evaluate(`const Loom = window.Loom;
        const context = window.SillyTavern.getContext();
        const cleared = await Loom.executeCapability('loom-host', 'prompt.clear', { all: true }, { caller: 'verify-prompt' });
        const afterClear = context.extensionPrompts?.['loom:verify-prompt:main'] ?? null;
        // Re-inject, then unregister: the cleanup must remove it.
        await Loom.executeCapability('loom-host', 'prompt.set', { text: 'left behind', key: 'stale' }, { caller: 'verify-prompt' });
        Loom.unregisterExtension('verify-prompt');
        return {
            cleared,
            afterClear,
            afterUnregister: context.extensionPrompts?.['loom:verify-prompt:stale'] ?? null,
            remaining: Object.keys(context.extensionPrompts ?? {}).filter(key => key.includes('verify-prompt')),
        };`);
    assertThat('prompt.clear removes the caller\'s injections',
        cleared.cleared?.data?.cleared?.[0] === 'main' && cleared.afterClear === null,
        JSON.stringify(cleared));
    assertThat('unregistering the owner removes its injections',
        cleared.afterUnregister === null && cleared.remaining.length === 0, JSON.stringify(cleared));
}

async function probeNativeSlot(cdp) {
    // A view mounted into SillyTavern's own settings column, not a floating panel.
    const mounted = await cdp.evaluate(`const Loom = window.Loom;
        Loom.registerExtension({ id: 'verify-slot', name: 'Slot Probe' });
        const view = window.LoomUI.mountToSlot('verify-slot', 'settings', {
            root: { component: 'text', props: { text: 'loom slot probe' } },
        });
        const host = document.querySelector('#extensions_settings .loom-slot');
        return {
            mounted: Boolean(view),
            inHost: Boolean(host),
            hostExtension: host?.dataset.extension ?? null,
            text: host?.textContent ?? '',
            listed: window.LoomUI.listSlotMounts('verify-slot'),
        };`);
    assertThat('a view mounts into a native SillyTavern panel slot',
        mounted.mounted === true && mounted.inHost === true && mounted.hostExtension === 'verify-slot'
        && mounted.text.includes('loom slot probe')
        && mounted.listed?.[0]?.slot === 'settings',
        JSON.stringify(mounted));

    const removed = await cdp.evaluate(`const removed = window.LoomUI.unmountFromSlot('verify-slot', 'settings');
        const afterUnmount = document.querySelectorAll('#extensions_settings .loom-slot[data-extension="verify-slot"]').length;
        window.LoomUI.mountToSlot('verify-slot', 'settings', { root: { component: 'text', props: { text: 'again' } } });
        window.Loom.unregisterExtension('verify-slot');
        const afterUnregister = document.querySelectorAll('#extensions_settings .loom-slot[data-extension="verify-slot"]').length;
        return { removed, afterUnmount, afterUnregister };`);
    assertThat('slot views are removed on unmount and on unregister',
        removed.removed === true && removed.afterUnmount === 0 && removed.afterUnregister === 0,
        JSON.stringify(removed));

    const unknown = await cdp.evaluate(`try {
        window.LoomUI.mountToSlot('loom-ui', 'not-a-slot', { root: { component: 'text', props: { text: 'x' } } });
        return { threw: false };
    } catch (error) { return { threw: true, message: String(error.message) }; }`);
    assertThat('an unknown slot is rejected', unknown.threw === true && /Unknown UI slot/.test(unknown.message),
        JSON.stringify(unknown));
}

async function probeExternalExtensions(cdp) {
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer ready before external');
    // Clear leftovers from an interrupted run so the probe starts from "unknown".
    await cdp.evaluate(`for (const row of window.LoomUI.listExternalExtensions()) window.LoomUI.removeExternal(row.id);`);

    const requested = await cdp.evaluate(`const Loom = window.Loom;
        const result = window.LoomUI.registerExternal({
            id: 'verify-external',
            name: 'External Probe',
            version: '2.0.0',
            author: 'third-party',
            description: 'self-registered',
            permissions: ['host.chat.read'],
        });
        return {
            result,
            registered: Loom.listExtensions().some(entry => entry.id === 'verify-external'),
            listed: window.LoomUI.listExternalExtensions(),
            promptVisible: !document.getElementById('loom_external_consent')?.hidden,
        };`);
    assertThat('an external registration waits for the user',
        requested.result?.status === 'pending' && requested.registered === false
        && requested.promptVisible === true
        && requested.listed?.[0]?.status === 'pending',
        JSON.stringify(requested));

    const approved = await cdp.evaluate(`const Loom = window.Loom;
        const button = document.querySelector('#loom_external_consent [data-external-approve="verify-external"]');
        button?.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        return {
            wasFound: Boolean(button),
            registered: Loom.listExtensions().some(entry => entry.id === 'verify-external'),
            origin: Loom.listExtensions().find(entry => entry.id === 'verify-external')?.origin ?? null,
            status: window.LoomUI.listExternalExtensions()[0]?.status ?? null,
            pendingPermission: Loom.listPermissionRequests().some(entry => entry.extensionId === 'verify-external'),
            promptHidden: document.getElementById('loom_external_consent')?.hidden ?? null,
        };`);
    assertThat('approving registers the external extension and asks for its permissions',
        approved.wasFound === true && approved.registered === true && approved.origin === 'external'
        && approved.status === 'approved' && approved.pendingPermission === true && approved.promptHidden === true,
        JSON.stringify(approved));

    // A denied extension must never be registered, and the decision must stick.
    const denied = await cdp.evaluate(`const Loom = window.Loom;
        window.LoomUI.removeExternal('verify-external');
        window.LoomUI.registerExternal({ id: 'verify-external', name: 'External Probe', permissions: [] });
        const button = document.querySelector('#loom_external_consent [data-external-deny="verify-external"]');
        button?.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        const deniedStatus = window.LoomUI.listExternalExtensions()[0]?.status ?? null;
        let threw = false;
        try { window.LoomUI.registerExternal({ id: 'verify-external', name: 'Again' }); } catch { threw = true; }
        return {
            wasFound: Boolean(button),
            status: deniedStatus,
            registered: Loom.listExtensions().some(entry => entry.id === 'verify-external'),
            threw,
        };`);
    assertThat('denying keeps the extension out and blocks a re-request',
        denied.wasFound === true && denied.status === 'denied' && denied.registered === false && denied.threw === true,
        JSON.stringify(denied));

    const cleaned = await cdp.evaluate(`window.LoomUI.removeExternal('verify-external');
        return {
            listed: window.LoomUI.listExternalExtensions().length,
            registered: window.Loom.listExtensions().some(entry => entry.id === 'verify-external'),
        };`);
    assertThat('clearing the record forgets the external extension',
        cleaned.listed === 0 && cleaned.registered === false, JSON.stringify(cleaned));
}

async function probePromptFilter(cdp) {
    // The filter is attached to SillyTavern's own prompt events, so emitting them
    // with a synthetic payload proves the listener runs and rewrites the payload in
    // place — the same object the host would send to the model.
    const result = await cdp.evaluate(`const context = window.SillyTavern.getContext();
        const events = context.eventTypes;
        const before = window.Loom.executeCapability
            ? await window.Loom.executeCapability('loom-host', 'prompt.filterStats', null, { caller: 'loom-ui' })
            : null;
        const chatPayload = { chat: [
            { role: 'system', content: 'plain instructions' },
            { role: 'assistant', content: 'look at this \\u27E6loom:hud\\u27E7hp=5\\u27E6/loom\\u27E7 done' },
            { role: 'user', content: 'pointer \\u27E6loom:widget\\u27E7 here' },
        ], dryRun: false };
        await context.eventSource.emit(events.CHAT_COMPLETION_PROMPT_READY, chatPayload);
        const textPayload = { prompt: 'prefix \\u27E6loom:hud\\u27E7{\\"a\\":1}\\u27E6/loom\\u27E7 suffix' };
        await context.eventSource.emit(events.GENERATE_AFTER_COMBINE_PROMPTS, textPayload);
        const after = await window.Loom.executeCapability('loom-host', 'prompt.filterStats', null, { caller: 'loom-ui' });
        return {
            chat: chatPayload.chat.map(message => message.content),
            text: textPayload.prompt,
            before: before?.data ?? null,
            after: after?.data ?? null,
        };`);
    assertThat('the prompt filter strips blocks from a chat-completion prompt',
        result.chat?.[1] === 'look at this  done' && result.chat?.[2] === 'pointer  here'
        && result.chat?.[0] === 'plain instructions',
        JSON.stringify(result.chat));
    assertThat('the prompt filter strips blocks from a text-completion prompt',
        result.text === 'prefix  suffix', JSON.stringify(result.text));
    assertThat('the filter counts what it did',
        (result.after?.stripped ?? 0) > (result.before?.stripped ?? 0)
        && (result.after?.scanned ?? 0) >= 2,
        JSON.stringify({ before: result.before, after: result.after }));

    // A block that an extension writes into a real message must not survive into the
    // prompt while the stored message keeps it for the UI to render later. The probe
    // writes to the in-memory chat only and removes the entry afterwards, so no
    // registration or grant is needed.
    const roundTrip = await cdp.evaluate(`const context = window.SillyTavern.getContext();
        const chat = context.chat ?? [];
        chat.push({ name: 'System', is_system: true, is_user: false, mes: 'hud \\u27E6loom:hud\\u27E7v=1\\u27E6/loom\\u27E7 tail' });
        const stored = chat[chat.length - 1].mes;
        const payload = { chat: [{ role: 'assistant', content: stored }] };
        await context.eventSource.emit(context.eventTypes.CHAT_COMPLETION_PROMPT_READY, payload);
        chat.pop();
        return { stored, forwarded: payload.chat[0].content };`);
    assertThat('a stored block stays in the message but never reaches the prompt',
        roundTrip.stored.includes('\u27E6loom:hud\u27E7') && roundTrip.forwarded === 'hud  tail',
        JSON.stringify(roundTrip));
}

async function probeBlockRendering(cdp) {
    // Renders into a detached fixture, never into the user's chat: the renderer is
    // given a root element, so a synthetic `.mes` proves the whole path without
    // touching real messages.
    const rendered = await cdp.evaluate(`const Loom = window.Loom;
        if (Loom.listExtensions().some(entry => entry.id === 'verify-blocks')) Loom.unregisterExtension('verify-blocks');
        Loom.registerExtension({ id: 'verify-blocks', name: 'Block Probe' });
        window.LoomUI.registerBlock('verify-blocks', {
            id: 'probe.hud',
            name: 'Probe HUD',
            build: ({ inner }) => ({ component: 'text', props: { text: 'HUD ' + inner } }),
        });
        const host = document.createElement('div');
        host.id = 'loom_block_probe';
        host.innerHTML = '<div class="mes" mesid="42"><div class="mes_text">prefix \\u27E6loom:probe.hud\\u27E7hp=7\\u27E6/loom\\u27E7 suffix</div></div>'
            + '<div class="mes" mesid="43"><div class="mes_text">plain message</div></div>';
        document.body.append(host);
        const count = window.LoomUI.refreshBlocks(host);
        const widget = host.querySelector('.loom-block[data-loom-block="probe.hud"]');
        return {
            count,
            markerGone: !host.textContent.includes('\\u27E6loom:'),
            widgetText: widget?.textContent ?? null,
            mounted: (window.LoomUI.listBlockMounts?.() ?? []).length,
            listBlocks: window.LoomUI.listBlocks('verify-blocks').map(entry => entry.id),
            plainUntouched: host.querySelector('.mes[mesid="43"] .mes_text').textContent === 'plain message',
        };`);
    assertThat('a registered block renders as a live view inside the message',
        rendered.count === 1 && rendered.markerGone === true && rendered.widgetText === 'HUD hp=7'
        && rendered.listBlocks?.[0] === 'probe.hud' && rendered.plainUntouched === true,
        JSON.stringify(rendered));

    const rebuilt = await cdp.evaluate(`const host = document.getElementById('loom_block_probe');
        const body = host.querySelector('.mes[mesid="42"] .mes_text');
        // SillyTavern rebuilding the body from stored text must not double the widget.
        body.textContent = 'prefix \\u27E6loom:probe.hud\\u27E7hp=8\\u27E6/loom\\u27E7 suffix';
        window.LoomUI.refreshBlocks(host);
        return {
            widgets: host.querySelectorAll('.mes[mesid="42"] .loom-block').length,
            text: host.querySelector('.mes[mesid="42"] .loom-block').textContent,
        };`);
    assertThat('re-rendering a message keeps exactly one widget',
        rebuilt.widgets === 1 && rebuilt.text === 'HUD hp=8', JSON.stringify(rebuilt));

    const unknown = await cdp.evaluate(`const host = document.getElementById('loom_block_probe');
        const body = host.querySelector('.mes[mesid="42"] .mes_text');
        body.textContent = 'x \\u27E6loom:no.renderer\\u27E7 y';
        window.LoomUI.refreshBlocks(host);
        const placeholder = body.querySelector('.loom-block');
        return {
            markerGone: !body.textContent.includes('\\u27E6loom:'),
            hidden: placeholder?.hidden ?? null,
        };`);
    assertThat('an unknown kind is hidden rather than shown as raw syntax',
        unknown.markerGone === true && unknown.hidden === true, JSON.stringify(unknown));

    const cleaned = await cdp.evaluate(`window.Loom.unregisterExtension('verify-blocks');
        const host = document.getElementById('loom_block_probe');
        // Count rendered widgets only: the last step left a hidden placeholder for an
        // unknown kind, which is not owned by the extension.
        const widgets = host.querySelectorAll('.loom-block:not([hidden])').length;
        host.remove();
        return { widgets, blocks: window.LoomUI.listBlocks('verify-blocks').length };`);
    assertThat('unregistering the block owner removes its widgets',
        cleaned.widgets === 0 && cleaned.blocks === 0, JSON.stringify(cleaned));
}

async function probeCharacterPanel(cdp) {
    await cdp.waitFor(
        "return window.Loom?.getExtensionState('character-panel')?.state === 'active' ? true : false;",
        SETTLE_TIMEOUT_MS, 'character panel active',
    );
    // Start from a known state so the probe does not depend on earlier runs.
    const baseline = await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) {
            Loom.registerExtension({ id: 'verify-probe', name: 'Verify Probe' });
        }
        // The manifest declares these, so activation raises consent requests; approving
        // them here is what the user does in the prompt.
        for (const permission of ['host.prompt.inject', 'host.chat.read', 'host.chat.write']) {
            if (!Loom.checkPermission('character-panel', permission)) {
                Loom.grantPermission('character-panel', permission);
            }
        }
        const reset = await Loom.executeCapability('character-panel', 'panel.reset', null, { caller: 'verify-probe' });
        const state = await Loom.executeCapability('character-panel', 'panel.get', null, { caller: 'verify-probe' });
        const marker = await Loom.executeCapability('character-panel', 'panel.block', null, { caller: 'verify-probe' });
        return { reset: reset.success, state: state.data, marker: marker.data };`);
    assertThat('the demo extension resets to a known state',
        baseline.reset === true && baseline.state?.level === 1 && baseline.state?.gold === 10,
        JSON.stringify(baseline.state));
    assertThat('the extension exposes the marker to embed',
        typeof baseline.marker === 'string' && baseline.marker.includes('\u27E6loom:character.panel\u27E7'),
        JSON.stringify(baseline.marker));

    // A marker already in a loaded message renders on its own at boot. The harness can
    // never assert that in the user's chat, so it drives the same code path through a
    // synthetic message: refreshBlocks walks `.mes[mesid]`, so this is the real renderer.
    const rendered = await cdp.evaluate(`const host = document.createElement('div');
        host.id = 'loom_panel_probe';
        host.innerHTML = '<div class="mes" mesid="900"><div class="mes_text">角色 '
            + '\\u27E6loom:character.panel\\u27E7\\u27E6/loom\\u27E7 结束</div></div>';
        document.body.append(host);
        window.LoomUI.refreshBlocks(host);
        const widget = host.querySelector('.loom-block[data-loom-block="character.panel"]');
        return {
            text: widget?.textContent ?? null,
            hidden: widget?.hidden ?? null,
            markerGone: !host.textContent.includes('\\u27E6loom:'),
        };`);
    assertThat('the panel renders level, gold and an empty bag',
        rendered.hidden === false && rendered.markerGone === true
        && /Lv\.1/.test(rendered.text ?? '') && /金币 10/.test(rendered.text ?? '')
        && /背包是空的/.test(rendered.text ?? ''),
        JSON.stringify(rendered));

    // A change must update state, re-render the mounted widget and rewrite the injection.
    const applied = await cdp.evaluate(`const Loom = window.Loom;
        const result = await Loom.executeCapability('character-panel', 'panel.apply',
            { op: 'item', name: '药水', delta: 2 }, { caller: 'verify-probe' });
        const context = window.SillyTavern.getContext();
        const injected = context.extensionPrompts?.['loom:character-panel:status']?.value ?? null;
        const widget = document.querySelector('#loom_panel_probe .loom-block[data-loom-block="character.panel"]');
        return { result, injected, text: widget?.textContent ?? null };`);
    assertThat('applying a change updates the state and the panel',
        applied.result.success === true && applied.result.data?.state?.items?.药水 === 2
        && /药水 ×2/.test(applied.text ?? ''),
        JSON.stringify({ data: applied.result.data, text: applied.text }));
    assertThat('the change is compiled into natural-language prompt text',
        typeof applied.injected === 'string'
        && /【角色状态】/.test(applied.injected) && /药水×2/.test(applied.injected)
        && /【回执规则】/.test(applied.injected) && /\[\[item:物品名:\+1\]\]/.test(applied.injected)
        && /【最近变化】/.test(applied.injected),
        JSON.stringify(applied.injected));

    // A receipt from the assistant must apply exactly once. The message is pushed into
    // the in-memory conversation and popped again: nothing is written to disk.
    const receipt = await cdp.evaluate(`const Loom = window.Loom;
        const context = window.SillyTavern.getContext();
        // Restart the receipt scope first: the persisted "already processed" indexes
        // belong to earlier chats, and a stale index would swallow a fresh receipt.
        context.eventSource.emit(context.eventTypes.CHAT_CHANGED);
        await new Promise(resolve => setTimeout(resolve, 500));
        const chat = context.chat ?? [];
        chat.push({ name: 'AI', is_user: false, is_system: false, mes: '你捡到了东西 [[item:火把:+1]] [[gold:+5]] [[exp:+150]]' });
        await Loom.emit('host:message:received', { source: 'sillytavern', event: 'MESSAGE_RECEIVED' });
        await new Promise(resolve => setTimeout(resolve, 400));
        const afterFirst = await Loom.executeCapability('character-panel', 'panel.get', null, { caller: 'verify-probe' });
        await Loom.emit('host:message:received', { source: 'sillytavern', event: 'MESSAGE_RECEIVED' });
        await new Promise(resolve => setTimeout(resolve, 400));
        const afterSecond = await Loom.executeCapability('character-panel', 'panel.get', null, { caller: 'verify-probe' });
        chat.pop();
        return { first: afterFirst.data, second: afterSecond.data };`);
    assertThat('an assistant receipt changes items, gold and experience',
        receipt.first?.items?.火把 === 1 && receipt.first?.gold === 15
        && receipt.first?.level === 2 && receipt.first?.exp === 50,
        JSON.stringify(receipt.first));
    assertThat('the same receipt is never applied twice',
        receipt.second?.items?.火把 === 1 && receipt.second?.gold === 15 && receipt.second?.level === 2,
        JSON.stringify(receipt.second));

    const finalPrompt = await cdp.evaluate(`const context = window.SillyTavern.getContext();
        return context.extensionPrompts?.['loom:character-panel:status']?.value ?? null;`);
    assertThat('the injected prompt reflects the post-receipt state',
        /Lv\.2/.test(finalPrompt ?? '') && /金币 15/.test(finalPrompt ?? '') && /火把×1/.test(finalPrompt ?? ''),
        JSON.stringify(finalPrompt));

    // The append path is deliberately not exercised here: it writes a message into a
    // chat, and the harness may not create a chat it can safely delete afterwards (the
    // safety screen blocks selection after a character is removed). `panel.show`'s
    // decision logic is unit-tested in state.test.js; the send path is verified by hand.
    const surface = await cdp.evaluate(`const Loom = window.Loom;
        return {
            capabilities: Loom.listCapabilities('character-panel').map(entry => entry.id),
            blockKinds: window.LoomUI.listBlocks('character-panel').map(entry => entry.id),
        };`);
    assertThat('the extension exposes the full surface',
        surface.capabilities?.includes('panel.show') && surface.capabilities?.includes('panel.apply')
        && surface.blockKinds?.[0] === 'character.panel', JSON.stringify(surface));

    const cleaned = await cdp.evaluate(`await window.Loom.executeCapability('character-panel', 'panel.reset', null, { caller: 'verify-probe' });
        document.getElementById('loom_panel_probe')?.remove();
        return true;`);
    assertThat('the panel probe cleans up after itself', cleaned === true);
}

async function probeWorldRename(cdp) {
    await cdp.evaluate(`const Loom = window.Loom;
        if (!Loom.listExtensions().some(entry => entry.id === 'verify-probe')) Loom.loadExtension({ id: 'verify-probe', name: 'Verify Probe' });
        if (!Loom.checkPermission('verify-probe', 'host.worldinfo.manage')) Loom.grantPermission('verify-probe', 'host.worldinfo.manage');
        for (const name of [${JSON.stringify(RENAME_SRC)}, ${JSON.stringify(RENAME_DST)}]) {
            if (Loom.listExtensions().length && (window.SillyTavern.getContext().getWorldInfoNames?.() ?? []).includes(name)) {
                await Loom.executeCapability('loom-host', 'worlds.remove', { name, confirm: name }, { caller: 'verify-probe' });
            }
        }
        return true;`);

    const prepared = await cdp.evaluate(`const Loom = window.Loom;
        const created = await Loom.executeCapability('loom-host', 'worlds.create', { name: ${JSON.stringify(RENAME_SRC)} }, { caller: 'verify-probe' });
        const entry = await Loom.executeCapability('loom-host', 'worlds.entry.create',
            { name: ${JSON.stringify(RENAME_SRC)}, entry: { content: 'rename me', keys: ['r'] } }, { caller: 'verify-probe' });
        const context = window.SillyTavern.getContext();
        context.chatMetadata.world_info = ${JSON.stringify(RENAME_SRC)};
        context.powerUserSettings.persona_description_lorebook = ${JSON.stringify(RENAME_SRC)};

        // Also activate the book globally, so the selection-migration path is real.
        // The host populates #world_info from its own list; a freshly created book
        // may not be an option yet, so add it to model an activated book.
        const select = document.querySelector('#world_info');
        let selectionReady = false;
        if (select) {
            let option = [...select.options].find(item => item.value === ${JSON.stringify(RENAME_SRC)});
            if (!option) {
                option = document.createElement('option');
                option.value = ${JSON.stringify(RENAME_SRC)};
                option.textContent = ${JSON.stringify(RENAME_SRC)};
                select.append(option);
            }
            for (const item of select.options) item.selected = item === option;
            if (typeof window.jQuery === 'function') window.jQuery(select).trigger('change');
            else select.dispatchEvent(new Event('change'));
            selectionReady = [...select.options].some(item => item.selected && item.value === ${JSON.stringify(RENAME_SRC)});
        }
        return { created: created.success, entry: entry.success, entryError: entry.error?.code ?? null, selectionReady };`);
    assertThat('rename probe book is ready', prepared.created === true && prepared.entry === true, JSON.stringify(prepared));

    // A globally activated book must be refused, not renamed with a broken dropdown.
    const refused = await cdp.evaluate(`const Loom = window.Loom;
        const context = window.SillyTavern.getContext();
        const select = document.querySelector('#world_info');
        let option = select ? [...select.options].find(item => item.value === ${JSON.stringify(RENAME_SRC)}) : null;
        if (select && !option) {
            option = document.createElement('option');
            option.value = ${JSON.stringify(RENAME_SRC)};
            option.textContent = ${JSON.stringify(RENAME_SRC)};
            select.append(option);
        }
        if (select) {
            for (const item of select.options) item.selected = item === option;
            if (typeof window.jQuery === 'function') window.jQuery(select).trigger('change');
        }
        const result = await Loom.executeCapability('loom-host', 'worlds.rename',
            { name: ${JSON.stringify(RENAME_SRC)}, to: ${JSON.stringify(RENAME_DST)}, confirm: ${JSON.stringify(RENAME_SRC)} },
            { caller: 'verify-probe' });
        // Deactivate again so the rename itself can be exercised.
        if (select) {
            for (const item of select.options) item.selected = false;
            if (typeof window.jQuery === 'function') window.jQuery(select).trigger('change');
        }
        return { code: result.error?.code ?? null, selection: result.error?.details?.selection ?? null };`);
    assertThat('a globally activated book is refused instead of renamed',
        refused.code === 'WORLD_IN_USE' && refused.selection === true, JSON.stringify(refused));

    const renamed = await cdp.evaluate(`return await window.Loom.executeCapability('loom-host', 'worlds.rename',
        { name: ${JSON.stringify(RENAME_SRC)}, to: ${JSON.stringify(RENAME_DST)}, confirm: ${JSON.stringify(RENAME_SRC)} },
        { caller: 'verify-probe' });`);
    assertThat('worlds.rename renames the book and migrates bindings',
        renamed.success === true
        && renamed.data?.to === RENAME_DST
        && renamed.data?.migrated.includes('chat')
        && renamed.data?.migrated.includes('persona'),
        JSON.stringify(renamed.data ?? renamed.error));

    const state = await cdp.evaluate(`const context = window.SillyTavern.getContext();
        const names = context.getWorldInfoNames?.() ?? [];
        const entries = await window.Loom.executeCapability('loom-host', 'worlds.entries', { name: ${JSON.stringify(RENAME_DST)} });
        const select = document.querySelector('#world_info');
        return {
            oldGone: !names.includes(${JSON.stringify(RENAME_SRC)}),
            newListed: names.includes(${JSON.stringify(RENAME_DST)}),
            contents: (entries.data?.entries ?? []).map(entry => entry.content),
            chatBinding: context.chatMetadata?.world_info ?? null,
            personaBinding: context.powerUserSettings?.persona_description_lorebook ?? null,
            selected: select ? [...select.options].filter(option => option.selected).map(option => option.value) : null,
        };`);
    assertThat('the old name is gone and the new one is listed',
        state.oldGone === true && state.newListed === true, JSON.stringify(state));
    assertThat('the entry content survived the rename',
        state.contents.length === 1 && state.contents[0] === 'rename me', JSON.stringify(state.contents));
    assertThat('bindings point at the new name',
        state.chatBinding === RENAME_DST && state.personaBinding === RENAME_DST,
        JSON.stringify({ chat: state.chatBinding, persona: state.personaBinding }));

    // Leave the host as it was and remove the renamed book.
    const cleaned = await cdp.evaluate(`const context = window.SillyTavern.getContext();
        const select = document.querySelector('#world_info');
        if (select) {
            for (const option of select.options) option.selected = false;
            if (typeof window.jQuery === 'function') window.jQuery(select).trigger('change');
        }
        context.chatMetadata.world_info = '';
        context.powerUserSettings.persona_description_lorebook = '';
        context.saveSettingsDebounced?.();
        const removed = await window.Loom.executeCapability('loom-host', 'worlds.remove',
            { name: ${JSON.stringify(RENAME_DST)}, confirm: ${JSON.stringify(RENAME_DST)} }, { caller: 'verify-probe' });
        return { removed: removed.success, stillListed: (context.getWorldInfoNames?.() ?? []).includes(${JSON.stringify(RENAME_DST)}) };`);
    assertThat('rename probe cleans up after itself', cleaned.removed === true && cleaned.stillListed === false, JSON.stringify(cleaned));
}

async function probeExtensionManagement(cdp) {
    // Boot loads the index, imports packages and runs scripts asynchronously.
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer boot');
    // A previous failed run may have left hello-loom disabled; start from enabled so
    // this probe tests its own behaviour instead of the leftovers.
    await cdp.evaluate(`if ((window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom')) {
        await window.LoomUI.setExtensionEnabled('hello-loom', true);
    }`);
    await cdp.waitFor(
        "return window.Loom?.getExtensionState('hello-loom')?.state === 'active' ? true : false;",
        SETTLE_TIMEOUT_MS, 'hello-loom active',
    );
    const active = await cdp.evaluate(`return {
        state: window.Loom.getExtensionState('hello-loom')?.state ?? null,
        capabilities: window.Loom.listCapabilities('hello-loom').length,
    };`);
    assertThat('the bundled extension starts active', active.state === 'active' && active.capabilities === 1,
        JSON.stringify(active));

    await cdp.evaluate(`window.Loom.setState('hello-loom', 'verifyRetained', { draft: 'keep across unload', count: 7 });
        window.Loom.grantPermission('hello-loom', 'verify.retained'); return true;`);
    const savesBeforeDisable = cdp.settingsSaves;
    const disabled = await cdp.evaluate(`await window.LoomUI.setExtensionEnabled('hello-loom', false);
        window.Loom.grantPermission('loom-ui', 'verify.unrelated');
        window.Loom.revokePermission('loom-ui', 'verify.unrelated');
        await new Promise(resolve => setTimeout(resolve, 200));
        return {
            registered: window.Loom.listExtensions().some(entry => entry.id === 'hello-loom'),
            capabilities: window.Loom.listCapabilities('hello-loom').length,
            persisted: (window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom'),
            listed: document.getElementById('loom_installer')?.textContent.includes('已停用') ?? false,
            retained: window.SillyTavern.getContext().extensionSettings.__loom?.state?.['hello-loom']?.verifyRetained,
            grants: window.SillyTavern.getContext().extensionSettings.__loom?.grants?.find(entry => entry.extensionId === 'hello-loom')?.permissions ?? [],
        };`);
    assertThat('disabling unregisters the extension and persists the choice',
        disabled.registered === false && disabled.capabilities === 0
        && disabled.persisted === true && disabled.listed === true,
        JSON.stringify(disabled));

    assertThat('disabled state and grants survive an unrelated permission save',
        disabled.retained?.draft === 'keep across unload' && disabled.retained?.count === 7
        && disabled.grants.includes('verify.retained'), JSON.stringify(disabled));

    // The disabled choice must survive a page reload: the installer skips it on
    // boot. Wait for the debounced settings save to actually happen.
    const savedDisabled = await cdp.waitForSettingsSave(savesBeforeDisable, 10_000);
    assertThat('the disabled choice is flushed to host settings', savedDisabled === true);
    await cdp.send('Page.navigate', { url: ST_URL });
    await cdp.waitFor("return Boolean(window.Loom && window.LoomUI);", READY_TIMEOUT_MS, 'boot after disable');
    await waitForHostReady(cdp, 'after disable reload');
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer boot after reload');
    const afterReload = await cdp.evaluate(`return {
        registered: window.Loom.listExtensions().some(entry => entry.id === 'hello-loom'),
        persisted: (window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom'),
    };`);
    assertThat('a disabled extension stays disabled after a reload',
        afterReload.registered === false && afterReload.persisted === true,
        JSON.stringify(afterReload));

    const reenabled = await cdp.evaluate(`await window.LoomUI.setExtensionEnabled('hello-loom', true);
        await new Promise(resolve => setTimeout(resolve, 300));
        const call = await window.Loom.executeCapability('hello-loom', 'hello.greet', { name: 'Reload' });
        return {
            state: window.Loom.getExtensionState('hello-loom')?.state ?? null,
            persisted: (window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom'),
            call: call.success,
            retained: window.Loom.getState('hello-loom', 'verifyRetained'),
            granted: window.Loom.checkPermission('hello-loom', 'verify.retained'),
        };`);
    assertThat('enabling restores state and approval after a full page reload',
        reenabled.retained?.count === 7 && reenabled.retained?.draft === 'keep across unload'
        && reenabled.granted === true, JSON.stringify(reenabled));
    assertThat('enabling brings the extension back and it works',
        reenabled.state === 'active' && reenabled.persisted === false && reenabled.call === true,
        JSON.stringify(reenabled));

    const reloaded = await cdp.evaluate(`await window.LoomUI.reloadExtension('hello-loom');
        await new Promise(resolve => setTimeout(resolve, 300));
        return {
            state: window.Loom.getExtensionState('hello-loom')?.state ?? null,
            calls: window.Loom.listCapabilities('hello-loom').length,
            retained: window.Loom.getState('hello-loom', 'verifyRetained'),
            granted: window.Loom.checkPermission('hello-loom', 'verify.retained'),
        };`);
    assertThat('package reload preserves state and approval',
        reloaded.retained?.count === 7 && reloaded.granted === true, JSON.stringify(reloaded));
    assertThat('reloading re-registers the extension', reloaded.state === 'active' && reloaded.calls === 1,
        JSON.stringify(reloaded));

    // The real click path: the row's 停用 button must disable, and its 启用 button
    // must enable — an inverted attribute once made 停用 re-import the package and
    // report "Extension is already loaded".
    const problemsBefore = await cdp.evaluate('return window.LoomUI.getInstallProblems().length;');
    const clickedDisable = await cdp.evaluate(`const row = () => [...document.querySelectorAll('#loom_installer_list .loom_install_row')]
            .find(element => element.textContent.includes('Hello Loom'));
        const button = label => [...(row()?.querySelectorAll('button') ?? [])].find(element => element.textContent === label);
        button('停用')?.click();
        await new Promise(resolve => setTimeout(resolve, 500));
        return {
            registered: window.Loom.listExtensions().some(entry => entry.id === 'hello-loom'),
            disabled: (window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom'),
            nextLabel: Boolean(button('启用')),
            statusText: row()?.textContent.includes('已停用') ?? false,
            // The row keeps its display name from the package, not the id.
            nameKept: row()?.textContent.includes('Hello Loom') ?? false,
            newProblems: window.LoomUI.getInstallProblems().slice(${problemsBefore}),
        };`);
    assertThat('clicking 停用 disables the row without an import error',
        clickedDisable.registered === false && clickedDisable.disabled === true
        && clickedDisable.nextLabel === true && clickedDisable.statusText === true
        && clickedDisable.nameKept === true
        && !clickedDisable.newProblems.some(problem => /already loaded/.test(problem)),
        JSON.stringify(clickedDisable));

    const clickedEnable = await cdp.evaluate(`const row = () => [...document.querySelectorAll('#loom_installer_list .loom_install_row')]
            .find(element => element.textContent.includes('Hello Loom'));
        const button = label => [...(row()?.querySelectorAll('button') ?? [])].find(element => element.textContent === label);
        button('启用')?.click();
        await new Promise(resolve => setTimeout(resolve, 800));
        return {
            state: window.Loom.getExtensionState('hello-loom')?.state ?? null,
            disabled: (window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes('hello-loom'),
            newProblems: window.LoomUI.getInstallProblems().slice(${problemsBefore}),
        };`);
    assertThat('clicking 启用 restores the row without an import error',
        clickedEnable.state === 'active' && clickedEnable.disabled === false
        && !clickedEnable.newProblems.some(problem => /already loaded/.test(problem)),
        JSON.stringify(clickedEnable));
}

const SCRIPT_SOURCE = `export default {
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'verify.echo',
            name: 'Echo',
            input: { type: 'object', required: ['value'], properties: { value: { type: 'string', minLength: 1 } }, additionalProperties: false },
            output: { type: 'string' },
            execute: input => input.value.toUpperCase(),
        });
    },
};`;

async function probeScripts(cdp) {
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer boot before scripts');
    const savesBeforeScript = cdp.settingsSaves;
    const saved = await cdp.evaluate(`const id = await window.LoomUI.saveScript(${JSON.stringify(fixtureName('script'))}, ${JSON.stringify(SCRIPT_SOURCE)});
        const call = await window.Loom.executeCapability(id, 'verify.echo', { value: 'hi' });
        return { id, call, list: window.LoomUI.listScripts() };`);
    assertThat('a pasted script runs and registers a capability',
        typeof saved.id === 'string' && saved.call.success === true && saved.call.data === 'HI'
        && saved.list.some(script => script.id === saved.id),
        JSON.stringify(saved));

    // The script source is state: wait for the settings save before reloading.
    const flushedScript = await cdp.waitForSettingsSave(savesBeforeScript, 10_000);
    assertThat('the script source is flushed to host settings', flushedScript === true);
    await cdp.send('Page.navigate', { url: ST_URL });
    await cdp.waitFor("return Boolean(window.Loom && window.LoomUI);", READY_TIMEOUT_MS, 'boot after script save');
    await waitForHostReady(cdp, 'after script reload');
    // Boot re-runs saved scripts after loading the package index; wait for it.
    const scriptBoot = await (async () => {
        const deadline = Date.now() + SETTLE_TIMEOUT_MS;
        while (Date.now() < deadline) {
            const state = await cdp.evaluate(`const script = window.LoomUI.listScripts().find(item => item.id === ${JSON.stringify(saved.id)});
                const current = window.Loom?.getExtensionState(${JSON.stringify(saved.id)});
                return {
                    listed: Boolean(script),
                    state: current?.state ?? null,
                    problems: window.LoomUI.getInstallProblems(),
                    scripts: (window.Loom.getState('loom-ui', 'scripts') ?? []).map(item => item.id),
                };`);
            if (state?.state === 'active') return state;
            await sleep(300);
        }
        return null;
    })();
    assertThat('the script is still remembered after a reload',
        Boolean(scriptBoot) && scriptBoot.listed === true, JSON.stringify(scriptBoot));
    const restored = scriptBoot?.state === 'active'
        ? await cdp.evaluate(`return await window.Loom.executeCapability(${JSON.stringify(saved.id)}, 'verify.echo', { value: 'again' });`)
        : { success: false };
    assertThat('a saved script runs again after a reload',
        scriptBoot?.state === 'active' && restored.success === true && restored.data === 'AGAIN',
        JSON.stringify({ scriptBoot, restored }));

    const savesBeforeDisable = cdp.settingsSaves;
    const disabled = await cdp.evaluate(`await window.LoomUI.setScriptEnabled(${JSON.stringify(saved.id)}, false);
        return {
            listed: window.LoomUI.listScripts().some(script => script.id === ${JSON.stringify(saved.id)}),
            registered: window.Loom.listExtensions().some(entry => entry.id === ${JSON.stringify(saved.id)}),
            enabled: (window.Loom.getState('loom-ui', 'scripts') ?? []).find(script => script.id === ${JSON.stringify(saved.id)})?.enabled ?? null,
        };`);
    assertThat('a disabled script is unloaded but remembered',
        disabled.listed === true && disabled.registered === false && disabled.enabled === false,
        JSON.stringify(disabled));

    assertThat('the disabled flag is flushed to host settings',
        (await cdp.waitForSettingsSave(savesBeforeDisable, 10_000)) === true);
    // A save response can belong to a request that started before the disable, so also
    // confirm the stored value itself before relying on it across a reload.
    const storedFlag = await cdp.waitFor(`const stored = window.SillyTavern.getContext().extensionSettings.__loom?.state?.['loom-ui']?.scripts
        ?? window.Loom.getState('loom-ui', 'scripts') ?? [];
        return stored.find(script => script.id === ${JSON.stringify(saved.id)})?.enabled === false;`,
        5_000, 'disabled flag stored');
    assertThat('the disabled flag is stored before the reload', storedFlag === true);
    await cdp.send('Page.navigate', { url: ST_URL });
    await cdp.waitFor("return Boolean(window.Loom && window.LoomUI);", READY_TIMEOUT_MS, 'boot after script disable');
    await waitForHostReady(cdp, 'after script disable reload');
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'boot after script disable');
    const stillDisabled = await cdp.evaluate(`return {
        listed: window.LoomUI.listScripts().some(script => script.id === ${JSON.stringify(saved.id)}),
        registered: window.Loom.listExtensions().some(entry => entry.id === ${JSON.stringify(saved.id)}),
    };`);
    assertThat('a disabled script stays off after a reload',
        stillDisabled.listed === true && stillDisabled.registered === false, JSON.stringify(stillDisabled));

    const reenabled = await cdp.evaluate(`await window.LoomUI.setScriptEnabled(${JSON.stringify(saved.id)}, true);
        const call = await window.Loom.executeCapability(${JSON.stringify(saved.id)}, 'verify.echo', { value: 'on' });
        return { call };`);
    assertThat('enabling a script runs it again',
        reenabled.call.success === true && reenabled.call.data === 'ON', JSON.stringify(reenabled));

    const removed = await cdp.evaluate(`await window.LoomUI.deleteScript(${JSON.stringify(saved.id)});
        return {
            listed: window.LoomUI.listScripts().some(script => script.id === ${JSON.stringify(saved.id)}),
            registered: window.Loom.listExtensions().some(entry => entry.id === ${JSON.stringify(saved.id)}),
        };`);
    assertThat('deleting a script unloads it and forgets it',
        removed.listed === false && removed.registered === false, JSON.stringify(removed));
}

async function probeMobileLayout(cdp) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    try {
        // A modal from an earlier probe (SillyTavern's own dialog) can leave the
        // page inert, which makes every element miss elementFromPoint. Close any
        // dialog before measuring instead of hiding it.
        await cdp.evaluate(`for (const popup of [...document.querySelectorAll('#dialogs .popup, body > .popup')]) {
            const button = [...popup.querySelectorAll('button, .popup-button')]
                .find(candidate => /取消|cancel|关闭|close|确定|ok/i.test(candidate.textContent ?? ''));
            button?.click();
        }
        await new Promise(resolve => setTimeout(resolve, 350));
        return true;`);
        await cdp.evaluate('await new Promise(resolve => setTimeout(resolve, 400)); return true;');
        const baseline = await cdp.evaluate('return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };');
        const mobile = await cdp.evaluate(`document.getElementById('loom_extension_button')?.click();
            await new Promise(resolve => setTimeout(resolve, 400));
            const viewport = await window.Loom.executeCapability('loom-host', 'viewport.get', null, { caller: 'loom-ui' });
            const panel = document.getElementById('loom_panel');
            const toggle = document.querySelector('#loom_permissions button');
            const rect = element => element ? element.getBoundingClientRect() : null;
            const panelRect = rect(panel);
            const toggleRect = rect(toggle);
            // The consent prompt is a separate overlay and may sit above the panel
            // (pending requests are common during a full run). Hide it for the
            // hit-test only — the question is whether the panel itself is visible.
            const consent = document.getElementById('loom_consent');
            const hiddenNow = () => [...document.querySelectorAll(
                '#dialogs, body > .popup, body > .loader, [class*="dialogue_popup"], .popup',
            )].filter(element => element && getComputedStyle(element).display !== 'none'
                && element.getBoundingClientRect().height > 0);
            const blockers = [];
            let center = null;
            let fallback = null;
            // SillyTavern may open its own modal at any moment (toasts, a dialog from
            // an earlier probe). An open modal makes the page inert and every
            // elementFromPoint returns HTML, so retry a few times hiding overlays;
            // a genuinely zero-height panel still fails every attempt.
            for (let attempt = 0; attempt < 3 && !(center && panel?.contains(center)) && !(fallback && panel?.contains(fallback)); attempt += 1) {
                const roots = hiddenNow();
                for (const name of roots.map(element => element.id || element.className)) {
                    if (!blockers.includes(name)) blockers.push(name);
                }
                const styles = roots.map(element => [element, element.style.display]);
                for (const element of roots) element.style.display = 'none';
                const consentVisible = Boolean(consent && !consent.hidden
                    && getComputedStyle(consent).display !== 'none'
                    && consent.getBoundingClientRect().height > 0);
                if (consentVisible) consent.style.visibility = 'hidden';
                center = document.elementFromPoint(Math.round(window.innerWidth / 2), Math.round(window.innerHeight / 2));
                fallback = document.elementFromPoint(
                    Math.round((panelRect?.left ?? 0) + 8),
                    Math.round((panelRect?.top ?? 0) + 120),
                );
                for (const [element, display] of styles) element.style.display = display;
                if (consentVisible) consent.style.visibility = '';
            }
            const overlayNames = blockers;
            const insidePanel = Boolean(center && panel && panel.contains(center))
                || Boolean(fallback && panel && panel.contains(fallback));
            const topAtCenter = center ? (center.id || center.className || center.tagName) : null;
            const topAtFallback = fallback ? (fallback.id || fallback.className || fallback.tagName) : null;
            document.getElementById('loom_wbm_button')?.click();
            await new Promise(resolve => setTimeout(resolve, 500));
            const manager = document.getElementById('loom_wbm_panel');
            const managerButton = document.getElementById('loom_wbm_button');
            const managerRect = rect(manager);
            const managerButtonRect = rect(managerButton);
            const offenders = [...document.querySelectorAll('#loom_panel *, #loom_wbm_panel *, #loom_consent *')]
                .filter(node => rect(node) && rect(node).right > window.innerWidth + 1)
                .slice(0, 3)
                .map(node => (node.id || node.className || node.tagName) + '@' + Math.round(rect(node).right));
            return {
                isMobile: viewport.data?.isMobile ?? null,
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                panelWidth: Math.round(panelRect?.width ?? 0),
                panelHeight: Math.round(panelRect?.height ?? 0),
                panelTop: Math.round(panelRect?.top ?? -1),
                panelInteractive: insidePanel,
                topAtCenter,
                topAtFallback,
                blockedBy: overlayNames,
                managerWidth: Math.round(managerRect?.width ?? 0),
                managerTop: Math.round(managerRect?.top ?? -1),
                managerBottom: Math.round(managerRect?.bottom ?? -1),
                managerLeft: Math.round(managerRect?.left ?? 0),
                managerButtonTop: Math.round(managerButtonRect?.top ?? -1),
                managerButtonBottom: Math.round(managerButtonRect?.bottom ?? -1),
                toggleHeight: Math.round(toggleRect?.height ?? 0),
                offenders,
            };`);
        assertThat('the viewport reports a mobile width', mobile.isMobile === true, JSON.stringify(mobile));
        assertThat('Loom does not add horizontal overflow at 390px',
            mobile.scrollWidth <= Math.max(baseline.scrollWidth, mobile.innerWidth)
            && mobile.panelWidth <= mobile.innerWidth && (mobile.offenders ?? []).length === 0,
            JSON.stringify({ mobile, baseline }));
        assertThat('the Loom panel fills the phone viewport and is hit-testable',
            mobile.panelHeight >= Math.round(mobile.innerHeight * 0.8) && mobile.panelTop === 0
            && mobile.panelInteractive === true,
            JSON.stringify(mobile));        assertThat('the manager panel and launcher fit the phone viewport',
            mobile.managerWidth > 0 && mobile.managerWidth <= 390 && mobile.managerLeft >= 0
            && mobile.managerTop >= 0 && mobile.managerBottom <= mobile.innerHeight
            && mobile.managerButtonTop >= 0 && mobile.managerButtonBottom <= mobile.innerHeight,
            JSON.stringify(mobile));
        assertThat('tap targets stay usable on a narrow screen', mobile.toggleHeight <= 60, JSON.stringify(mobile));
    } finally {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
}

async function probeReloadRestore(cdp) {
    const before = await cdp.evaluate(`return {
        loomUi: window.Loom.checkPermission('loom-ui', 'host.settings.write'),
        probeChat: window.Loom.checkPermission('verify-probe', 'host.chat.read'),
    };`);

    // SillyTavern persists settings through a debounced save; wait for the flush
    // before navigating or the grant never reaches the server.
    await cdp.evaluate('await new Promise(resolve => setTimeout(resolve, 2000)); return true;');

    await cdp.send('Page.navigate', { url: ST_URL });
    await cdp.waitFor("return Boolean(document.getElementById('loom_extension_button'));", READY_TIMEOUT_MS, 'panel reinstall after reload');
    await waitForHostReady(cdp, 'after panel reload');

    const restored = await cdp.waitFor(`return window.Loom && window.Loom.checkPermission('loom-ui', 'host.settings.write') ? 'restored' : false;`,
        SETTLE_TIMEOUT_MS, 'persisted grant restore');
    assertThat('grant survives a page reload', restored === 'restored' && before.loomUi === true);

    const attached = await cdp.evaluate('return window.Loom.getRuntimeInfo().permissionStoreAttached;');
    assertThat('permission store is attached after reload', attached === true);

    const storeGrants = await cdp.evaluate("return window.SillyTavern.getContext().extensionSettings.__loom?.grants?.length ?? -1;");
    assertThat('store contents survive the reload', storeGrants >= 1, `entries=${storeGrants}`);

    const restoredState = await cdp.evaluate(`const settings = window.SillyTavern.getContext().extensionSettings;
        const stored = settings.__loom?.state?.['verify-state']?.persisted ?? null;
        window.Loom.registerExtension({ id: 'verify-state', name: 'State Probe' });
        return { stored, restored: window.Loom.getState('verify-state', 'persisted') };`);
    assertThat('extension state survives a page reload',
        restoredState.stored === 'survives-reload' && restoredState.restored === 'survives-reload',
        JSON.stringify(restoredState));

    // A grant restored while its extension is absent stays pending: after the
    // reload the probe is gone, so it must not appear as granted.
    const probeAfterReload = await cdp.evaluate("return window.Loom.listExtensions().some(entry => entry.id === 'verify-probe');");
    assertThat('unregistered extension grants are not applied', probeAfterReload === false, 'probe extension gone after reload');
}

const fixtureCharacters = () => [CONTEXT_CHAR, SCRATCH_CHAR, SCRATCH_CHAT_CHAR, CARD_SCRATCH, RENAME_CARD_AVATAR];
const fixtureWorlds = () => [TARGET_BOOK, SCRATCH_BOOK, SCRATCH_COPY, RENAME_SRC, RENAME_DST, WBM_BOOK, WBM_GROUP_BOOK, WBM_OUTSIDE_BOOK, RENAME_CARD_SRC, RENAME_CARD_DST];

async function selectScratchContext(cdp) {
    const selected = await cdp.evaluate(
        'const context = window.SillyTavern.getContext(); await context.getCharacters();'
        + 'const index = context.characters.findIndex(card => card.avatar === ' + JSON.stringify(CONTEXT_CHAR + '.png') + ');'
        + 'if (index < 0) return false; await context.selectCharacterById(index);'
        + 'return true;', 20_000);
    if (selected) await cdp.waitFor(
        'const context = window.SillyTavern.getContext();'
        + 'return context.characters?.[context.characterId]?.avatar === ' + JSON.stringify(CONTEXT_CHAR + '.png') + ';',
        SETTLE_TIMEOUT_MS, 'run-owned conversation selection');
    assertThat('mutating probes use the run-owned conversation', selected === true);
    if (!selected) throw new Error('Could not select the run-owned conversation.');
}

async function prepareRun(cdp) {
    const identity = await cdp.evaluate(
        'const response = await fetch("/api/users/me");'
        + 'if (!response.ok) throw new Error("Cannot verify the active ST user: " + response.status);'
        + 'return (await response.json()).handle;');
    if (identity !== browserPaths.user) throw new Error('Active ST user does not match LOOM_ST_USER: ' + identity);
    const collisions = await cdp.evaluate(
        'const root = window.SillyTavern.getContext().extensionSettings.__loom ?? {};'
        + 'return [...window.Loom.listExtensions().map(entry => entry.id), ...Object.keys(root.state ?? {}),'
        + '...(root.grants ?? []).map(entry => entry.extensionId),'
        + '...(root.state?.["loom-ui"]?.installedExtensions ?? []).map(entry => entry.id)]'
        + '.filter(id => /^verify-/.test(id));');
    if (collisions.length) throw new Error('Existing probe namespaces are preserved; use an isolated user/dataRoot: ' + collisions.join(', '));
    const fixtureCollision = await cdp.evaluate(
        'const context = window.SillyTavern.getContext();'
        + 'return ' + JSON.stringify(fixtureWorlds()) + '.some(name => (context.getWorldInfoNames?.() ?? []).includes(name))'
        + ' || ' + JSON.stringify(fixtureCharacters().map(name => name + '.png')) + '.some(avatar => context.characters.some(card => card.avatar === avatar));');
    if (fixtureCollision) throw new Error('A browser fixture name is already occupied; no fixture writes performed.');
    const mapped = await cdp.evaluate(
        'const context = window.SillyTavern.getContext();'
        + 'const response = await fetch("/api/worldinfo/edit", { method: "POST", headers: context.getRequestHeaders(),'
        + 'body: JSON.stringify({ name: ' + JSON.stringify(TARGET_BOOK) + ', data: { entries: {} } }) }); return response.ok;');
    if (!mapped || !existsSync(dataAccess.worldFile(TARGET_BOOK))) {
        if (mapped) await cdp.evaluate(
            'const context = window.SillyTavern.getContext();'
            + 'const response = await fetch("/api/worldinfo/delete", { method: "POST", headers: context.getRequestHeaders(),'
            + 'body: JSON.stringify({ name: ' + JSON.stringify(TARGET_BOOK) + ' }) });'
            + 'if (!response.ok) throw new Error("Mismatched-target marker cleanup failed: " + response.status);');
        throw new Error('LOOM_ST_DATA_ROOT does not match the running ST data root; target marker not found.');
    }
    runPrepared = true;
    await cdp.waitFor("return window.LoomUI?.isReady?.() === true;", SETTLE_TIMEOUT_MS, 'installer before fixtures');
    await cdp.evaluate("for (const id of ['hello-loom', 'world-book-manager', 'character-panel']) {"
        + "if ((window.Loom.getState('loom-ui', 'disabledExtensions') ?? []).includes(id)) await window.LoomUI.setExtensionEnabled(id, true); }");
    const created = await cdp.evaluate(
        'const context = window.SillyTavern.getContext();'
        + 'const response = await fetch("/api/characters/create", { method: "POST", headers: context.getRequestHeaders(),'
        + 'body: JSON.stringify({ ch_name: ' + JSON.stringify(CONTEXT_CHAR) + ', file_name: ' + JSON.stringify(CONTEXT_CHAR)
        + ', first_mes: "acceptance context", description: "run-owned browser fixture" }) });'
        + 'return { ok: response.ok, avatar: response.ok ? await response.text() : null };', 20_000);
    assertThat('the isolated acceptance conversation is created', created.ok === true && created.avatar === CONTEXT_CHAR + '.png');
    if (!created.ok || created.avatar !== CONTEXT_CHAR + '.png') throw new Error('Cannot create the run-owned conversation.');
    await selectScratchContext(cdp);
}

function restoreProperty(target, source, key) {
    if (Object.hasOwn(source, key)) target[key] = structuredClone(source[key]);
    else delete target[key];
}

function restoredSettings(latest) {
    latest.extension_settings ??= {};
    restoreProperty(latest.extension_settings, settingsBaseline.extension_settings ?? {}, '__loom');
    latest.power_user ??= {};
    restoreProperty(latest.power_user, settingsBaseline.power_user ?? {}, 'persona_description_lorebook');
    for (const key of ['world_info_settings', 'active_character', 'active_group']) restoreProperty(latest, settingsBaseline, key);
    return latest;
}

async function cleanup(cdp) {
    // Each attempt is independent so a failed fixture removal cannot skip restoring settings.
    const attempt = async (name, operation) => {
        try { await operation(); record(name, true); }
        catch (error) { record(name, false, error.message); }
    };
    for (const name of fixtureWorlds()) await attempt('cleanup world ' + name, async () => {
        // The marker also needs remote cleanup when a mismatched dataRoot was rejected.
        if (name !== TARGET_BOOK && !existsSync(dataAccess.worldFile(name))) return;
        const status = await cdp.evaluate(
            'const context = window.SillyTavern.getContext();'
            + 'const response = await fetch("/api/worldinfo/delete", { method: "POST", headers: context.getRequestHeaders(),'
            + 'body: JSON.stringify({ name: ' + JSON.stringify(name) + ' }) }); return response.status;');
        if (status !== 404 && (status < 200 || status >= 300)) throw new Error('World delete returned HTTP ' + status);
        if (existsSync(dataAccess.worldFile(name))) throw new Error('Run-owned world file remains.');
    });
    for (const name of fixtureCharacters()) await attempt('cleanup card ' + name, async () => {
        if (!existsSync(dataAccess.characterFile(name + '.png'))) return;
        const status = await cdp.evaluate(
            'const context = window.SillyTavern.getContext();'
            + 'const response = await fetch("/api/characters/delete", { method: "POST", headers: context.getRequestHeaders(),'
            + 'body: JSON.stringify({ avatar_url: ' + JSON.stringify(name + '.png') + ', delete_chats: true }) }); return response.status;');
        if (status < 200 || status >= 300) throw new Error('Character delete returned HTTP ' + status);
        if (existsSync(dataAccess.characterFile(name + '.png'))) throw new Error('Run-owned character file remains.');
    });
    await attempt('cleanup removes only run-owned scripts', async () => {
        await cdp.evaluate('const names = ' + JSON.stringify([fixtureName('edit_script'), fixtureName('script')]) + ';'
            + 'for (const script of (window.LoomUI.listScripts() ?? [])) {'
            + 'if (names.includes(script.name)) await window.LoomUI.deleteScript(script.id); }');
    });
    await attempt('cleanup restores original settings and confirms disk save', async () => {
        const root = settingsBaseline.extension_settings ?? {};
        await cdp.evaluate(
            'for (const entry of [...window.Loom.listExtensions()]) {'
            + 'if (/^verify-/.test(entry.id)) window.Loom.unregisterExtension(entry.id); }'
            + 'const settings = window.SillyTavern.getContext().extensionSettings;'
            + (Object.hasOwn(root, '__loom') ? 'settings.__loom = ' + JSON.stringify(root.__loom) + ';' : 'delete settings.__loom;')
            + 'return true;');
        // Let previously queued host debounces finish before the final explicit save.
        await sleep(2000);
        const latest = JSON.parse(readFileSync(dataAccess.guardFile(browserPaths.settingsFile), 'utf8'));
        const restored = restoredSettings(latest);
        const saved = await cdp.evaluate(
            'const context = window.SillyTavern.getContext();'
            + 'const response = await fetch("/api/settings/save", { method: "POST", headers: context.getRequestHeaders(),'
            + 'body: JSON.stringify(' + JSON.stringify(restored) + ') }); return response.ok;', 20_000);
        if (!saved) throw new Error('Host rejected restored settings.');
        const confirmed = await waitForFile(browserPaths.settingsFile, text => isDeepStrictEqual(JSON.parse(text), restored), 10_000);
        if (!confirmed) throw new Error('Restored settings were not confirmed on disk.');
    });
    for (const name of fixtureCharacters()) await attempt('cleanup chat ' + name, async () => {
        await dataAccess.removeChat(name);
        if (existsSync(dataAccess.chatDirectory(name))) throw new Error('Run-owned chat directory remains.');
    });
}

async function main() {
    try {
        browserPaths = loadBrowserPaths();
        dataAccess = createBrowserDataAccess(browserPaths, { characters: fixtureCharacters(), worlds: fixtureWorlds() });
        CARD_CHATS_DIR = dataAccess.chatDirectory(CARD_SCRATCH);
        settingsBaseline = JSON.parse(readFileSync(dataAccess.guardFile(browserPaths.settingsFile), 'utf8'));
        if (!Number.isInteger(CDP_PORT) || CDP_PORT < 0 || CDP_PORT > 65535) throw new Error('Invalid LOOM_CDP_PORT.');
        if (!['http:', 'https:'].includes(new URL(ST_URL).protocol)) throw new Error('LOOM_ST_URL must use HTTP(S).');
        console.log('Browser data target: ' + browserPaths.userRoot + ' (run ' + RUN_ID + ')');
    } catch (error) {
        console.error('Browser configuration rejected: ' + error.message);
        process.exitCode = 1;
        return;
    }
    if (!existsSync(CHROME_PATH)) {
        console.error(`Chrome not found at ${CHROME_PATH}. Set LOOM_CHROME to the executable path.`);
        process.exitCode = 1;
        return;
    }
    const profileDir = await mkdtemp(path.join(tmpdir(), 'loom-verify-'));
    let chrome = null;
    let cdp = null;
    try {
        console.log(`Launching headless Chrome against ${ST_URL}`);
        // Read the expected version from the served extension manifest so the
        // check cannot drift when the project version is bumped. The repository
        // root manifest is the ST extension descriptor, not SillyTavern's PWA one.
        const manifestUrl = process.env.LOOM_MANIFEST_URL
            || new URL('scripts/extensions/third-party/Loom/manifest.json', ST_URL).href;
        const manifest = await (await fetch(manifestUrl)).json();
        expectedVersion = manifest.version;

        chrome = await launchChrome(profileDir);
        const page = await openPageTarget();
        cdp = await Cdp.connect(page.webSocketDebuggerUrl);
        await cdp.send('Runtime.enable');
        await cdp.send('Page.enable');
        await cdp.send('Network.enable');

        await cdp.send('Page.navigate', { url: ST_URL });
        await cdp.waitFor("return Boolean(window.Loom && window.Loom.getRuntimeInfo);", READY_TIMEOUT_MS, 'Loom runtime boot');
        await waitForHostReady(cdp);
        await prepareRun(cdp);

        await probeRuntime(cdp);
        await runProbe('entries', probeEntries, cdp);
        await runProbe('panel', probePanel, cdp);
        await runProbe('button layout', probeButtonLayout, cdp);
        await runProbe('panel sections', probePanelSections, cdp);
        await runProbe('identity and metadata', probeIdentityAndMetadata, cdp);
        await runProbe('prompt injection', probePromptInjection, cdp);
        await runProbe('prompt filter', probePromptFilter, cdp);
        await runProbe('block rendering', probeBlockRendering, cdp);
        await runProbe('native slot', probeNativeSlot, cdp);
        await runProbe('external extensions', probeExternalExtensions, cdp);
        await runProbe('live reads', probeLiveReads, cdp);
        await runProbe('permission flow', probePermissionFlow, cdp);
        await runProbe('consent prompt', probeConsent, cdp);
        await runProbe('extension lifecycle', probeExtensionLifecycle, cdp);
        await runProbe('ui components', probeUiComponents, cdp);
        await runProbe('component lifecycle', probeComponentLifecycle, cdp);
        await runProbe('keyed reconciliation', probeKeyedReconciliation, cdp);
        await runProbe('compositions', page => probeCompositions(page, assertThat, RUN_ID), cdp);
        await runProbe('ui authoring', page => probeUiAuthoring(page, assertThat, RUN_ID), cdp);
        await runProbe('ui styling', page => probeUiStyling(page, assertThat, RUN_ID), cdp);
        await runProbe('manifest loading', probeManifestLoading, cdp);
        await runProbe('state persistence', probeStatePersistence, cdp);
        await runProbe('chat write', probeChatWrite, cdp);
        await runProbe('world write', probeWorldWrite, cdp);
        await runProbe('world export/import', probeWorldExportImport, cdp);
        await selectScratchContext(cdp);
        await runProbe('world rename', probeWorldRename, cdp);
        await runProbe('rename card links', probeRenameCardLinks, cdp);
        await runProbe('extension install', probeExtensionInstall, cdp);
        await runProbe('capability ecosystem', page => probeCapabilityEcosystem(page, assertThat, RUN_ID), cdp);
        await runProbe('local importer', page => probeLocalImporter(page, assertThat, RUN_ID), cdp);
        await runProbe('world-book manager', probeWorldBookManager, cdp);
        await runProbe('character write', probeCharacterWrite, cdp);
        await runProbe('card lifecycle', probeCardLifecycle, cdp);
        await runProbe('chat mutation', probeChatMutation, cdp);
        // Reconfirm the surviving run-owned conversation before panel writes.
        await selectScratchContext(cdp);
        await runProbe('character panel', probeCharacterPanel, cdp);
        await runProbe('reload restore', probeReloadRestore, cdp);
        await runProbe('extension management', probeExtensionManagement, cdp);
        await runProbe('scripts', probeScripts, cdp);
        await runProbe('permission manager', page => probePermissionManager(page, assertThat, RUN_ID), cdp);
        await runProbe('mobile layout', probeMobileLayout, cdp);

        const loomErrors = consoleErrors.filter(message => /loom/i.test(message));
        assertThat('no Loom-related console errors', loomErrors.length === 0, loomErrors.join(' | '));
        if (consoleErrors.length > 0) {
            console.log(`\nPage console errors (${consoleErrors.length}, not all Loom-related):`);
            for (const message of consoleErrors.slice(0, 10)) console.log(`  - ${message}`);
        }
    } catch (error) {
        record('verification run', false, error.message);
    } finally {
        if (cdp && runPrepared) await cleanup(cdp);
        cdp?.close();
        if (chrome) {
            chrome.kill();
        }
        await sleep(300);
        // Chrome's profile lock can outlive the kill by a moment; a failed unlink here
        // used to abort the run after the results were already recorded.
        for (let attempt = 0; attempt < 5; attempt += 1) {
            try {
                await rm(profileDir, { recursive: true, force: true });
                break;
            } catch (error) {
                if (attempt === 4) console.warn('could not remove the Chrome profile:', error.message);
                else await sleep(500);
            }
        }
    }

    const failed = results.filter(entry => !entry.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length > 0) {
        console.log('Failed checks:');
        for (const entry of failed) console.log(`  - ${entry.name}${entry.detail ? ` (${entry.detail})` : ''}`);
        process.exitCode = 1;
    }
}

await main();
