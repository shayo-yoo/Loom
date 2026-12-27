/**
 * Use a disposable ST user. Launches separate real browser processes with one
 * run-owned profile. LOOM_LB_CHECKOUT additionally runs the private consumer,
 * LOOM_LEGACY_CHECKOUT exercises a 0.52 upgrade, downgrade and recovery.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const url = new URL(process.env.LOOM_ST_URL);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'use an isolated local ST');
const { chromium } = createRequire(process.env.LOOM_PLAYWRIGHT_PACKAGE || import.meta.url)('playwright');
const parent = await realpath(tmpdir());
const profile = await mkdtemp(path.join(parent, 'loom-state-'));
const id = 'loom-state-probe-' + randomUUID();
let context;
let checks = 0;
let launches = 0;
function check(label, result) {
    assert.equal(result, true, label);
    console.log('PASS', label);
    checks++;
}
async function launch(legacy = false) {
    context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.LOOM_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        headless: true,
    });
    launches++;
    console.log('Chrome', context.browser().version(), legacy ? 'legacy' : 'current');
    return load(legacy);
}
async function load(legacy = false) {
    const page = await context.newPage();
    if (legacy) {
        // Change only this test page's Loom source files. The running ST
        // installation, data root, browser profile and origin stay the same.
        const root = await realpath(process.env.LOOM_LEGACY_CHECKOUT);
        const prefix = '/scripts/extensions/third-party/Loom/';
        await page.route(url.origin + prefix + '**', async route => {
            const relative = decodeURIComponent(new URL(route.request().url()).pathname.slice(prefix.length));
            if (!/\.(m?js|json|css)$/.test(relative) || /[\\:]|(^|\/)\.{1,2}(\/|$)/.test(relative)) {
                console.error('Unexpected legacy resource', relative);
                return route.abort();
            }
            const file = await realpath(path.join(root, relative));
            if (!file.startsWith(root + path.sep)) return route.abort();
            return route.fulfill({ path: file, contentType: /\.m?js$/.test(file) ? 'text/javascript' : undefined });
        });
    }
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.LoomUI?.isReady?.(), null, { timeout: 90000 });
    await page.evaluate(owner => {
        window.probeOwner = owner;
        window.useClient = () => {
            Loom.registerExtension({ id: owner, name: owner });
            const client = Loom.createCapabilityClient(owner);
            window.a = client;
            window.b = Loom.createCapabilityClient(owner);
            window.localKey = key => client.openVersionedState(key, { storage: 'browser' });
            window.write = (host, value, operationId = crypto.randomUUID()) => {
                const revision = host.commit(host.read(), value === undefined ?
                    { present: false, value: null } : { present: true, value }, operationId);
                return { operationId, revision };
            };
            window.proof = (host, query, signal = AbortSignal.timeout(5000)) => host.readReceipt(query, signal);
            window.rejected = async promise => {
                try { await promise; return 'unexpected success'; } catch (error) { return error.code; }
            };
        };
        window.stored = async key => {
            const { name } = (await indexedDB.databases()).find(db => db.name.startsWith('loom-owned-state-v1:'));
            return new Promise((resolve, reject) => {
                const open = indexedDB.open(name);
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    const tx = db.transaction('keys');
                    const request = tx.objectStore('keys').get([owner, key]);
                    tx.oncomplete = () => { db.close(); resolve(request.result); };
                    tx.onabort = () => { db.close(); reject(tx.error); };
                };
            });
        };
    }, id);
    return page;
}

// Independent check of the ST compatibility snapshot, never used for a receipt.
async function waitForMirror(page, score) {
    const deadline = Date.now() + 20000;
    do {
        const matches = await page.evaluate(async ({ owner, score }) => {
            const response = await fetch('/api/settings/get', {
                method: 'POST', headers: SillyTavern.getContext().getRequestHeaders(), body: '{}',
                cache: 'no-store', signal: AbortSignal.timeout(5000),
            });
            if (!response.ok) return false;
            const mirror = JSON.parse((await response.json()).settings).extension_settings?.__loom?.state?.[owner];
            return score === null ? mirror === undefined :
                mirror?.score === score && Object.keys(mirror).length === 1;
        }, { owner: id, score });
        if (matches === true) return;
        await new Promise(resolve => setTimeout(resolve, 350));
    } while (Date.now() < deadline);
    throw Error('ST did not persist the expected test namespace');
}

async function migration() {
    const old = await launch(true);
    const backup = await old.evaluate(() => {
        useClient();
        if (Loom.getRuntimeInfo().version !== '0.52.0' || a.openVersionedState) throw Error('Expected Loom 0.52.0');
        a.setState('score', 7);
        return a.getState('score');
    });
    await waitForMirror(old, backup);
    check('0.52 backup of an unversioned ST value', backup === 7);
    await context.close();

    const upgraded = await launch();
    const saved = await upgraded.evaluate(async oldValue => {
        useClient();
        if (a.getState('score') !== oldValue) throw Error('Missing legacy value');
        const host = localKey('score');
        return proof(host, write(host, 8));
    }, backup);
    await waitForMirror(upgraded, 8);
    check('0.53 upgrade preserves old value and saves a plain ST mirror', saved.durable && saved.readback);
    await context.close();

    const downgraded = await launch(true);
    check('0.52 reads the mirror and can restore its backup', await downgraded.evaluate(oldValue => {
        useClient();
        if (Loom.getRuntimeInfo().version !== '0.52.0' || a.getState('score') !== 8) return false;
        a.setState('score', oldValue);
        return a.getState('score') === oldValue;
    }, backup));
    await waitForMirror(downgraded, backup);
    await context.close();

    const current = await launch();
    const result = await current.evaluate(async ({ backup, saved }) => {
        useClient();
        const host = localKey('score');
        const query = { operationId: saved.operationId, revision: saved.revision };
        const restored = host.read() === saved.revision && a.getState('score') === 8;
        const expired = await rejected(proof(host, query)) === 'RECEIPT_EXPIRED';
        if (!restored || !expired) return { restored, expired };
        const reconciled = await proof(host, write(host, backup));
        return { restored, expired, revision: reconciled.revision, reconciled: reconciled.durable && reconciled.revision > saved.revision &&
            (await stored('score')).value === backup };
    }, { backup, saved });
    check('0.53 re-upgrade honors local authority', result.restored);
    check('0.53 re-upgrade cannot replay a receipt', result.expired);
    check('0.53 explicit reconciliation restores the selected backup', result.reconciled);
    await waitForMirror(current, backup);
    await context.close();

    const recovered = await launch();
    check('reconciled backup and revision survive a fresh process', await recovered.evaluate(async ({ backup, revision }) => {
        useClient();
        const host = a.openVersionedState('score');
        const row = await stored('score');
        return host.contractVersion === 2 && host.read() === revision && a.getState('score') === backup &&
            row.present && row.revision === revision && row.value === backup;
    }, { backup, revision: result.revision }));
    await recovered.evaluate(() => Loom.unregisterExtension(probeOwner));
    await waitForMirror(recovered, null);
    check('migration fixture removed from ST and IndexedDB', await recovered.evaluate(async () => !await stored('score')));
}

async function consumer(page, checkout) {
    const { build } = createRequire(path.join(checkout, 'package.json'))('esbuild');
    const bundle = await build({
        entryPoints: [path.join(checkout, 'adapter/workflow-v2-commit.js')],
        bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'ProbeLB',
    });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const results = await page.evaluate(async () => {
        const key = 'variableStoreV1';
        const variables = score => ({ version: 1, global: { score }, characters: {}, chats: {} });
        const approvals = { revision: 1, targets: { score: { scope: 'global', key: 'score', writable: true } },
            workflow: { id: 'probe', name: 'Probe', version: 2, steps: [
                { id: 'root', op: 'root', name: 'score', as: 'ref' },
                { id: 'read', op: 'read', input: 'ref', as: 'before' },
                { id: 'emit', op: 'emit', input: 'before' },
                { id: 'arg', op: 'argument', as: 'next' },
                { id: 'write', op: 'stageWrite', target: 'ref', input: 'next' },
                { id: 'return', op: 'return', input: 'before' },
            ] } };
        const events = new EventTarget();
        const fakeChat = { characters: [{ avatar: 'probe.png', chat: 'room' }], characterId: 0, chatId: 'room',
            eventTypes: { CHAT_CHANGED: 'switch' }, eventSource: {
                on: (...args) => events.addEventListener(...args), off: (...args) => events.removeEventListener(...args),
            } };
        const opts = { client: a, getProgram: () => approvals, getContext: () => fakeChat };
        a.setState(key, variables(7));
        const local = ProbeLB.createV2VariableController({ ...opts, revisionHost: a.openVersionedState(key) });
        const old = local.preview({ argument: 9 });
        b.setState(key, variables(8));
        b.setState(key, variables(7));
        const conflict = old.confirm();
        const confirmed = local.preview({ argument: 8 }).confirm();
        const undone = confirmed.undo();
        const again = confirmed.undo();
        local.dispose();
        const sent = [];
        const live = ProbeLB.createV2VariableController({ ...opts, revisionHost: localKey(key),
            dispatch(outputs, receipt) { sent.push(outputs[0].value === 7 && receipt.durable && receipt.readback); } });
        const confirm = argument => live.preview({ argument }).confirm();
        const first = confirm(8);
        const dispatch = await first.delivery.send();
        const repeated = await first.delivery.send();
        const second = confirm(9);
        const waiting = second.delivery.send();
        const undo = second.undo();
        const stale = await waiting;
        const auth = confirm(10).delivery.send();
        approvals.revision++;
        const denied = await auth;
        const chat = confirm(11).delivery.send();
        events.dispatchEvent(new Event('switch'));
        const changed = await chat;
        const modified = confirm(12).delivery.send();
        b.setState(key, variables(13));
        const superseded = await modified;
        const original = IDBObjectStore.prototype.put;
        let failed;
        try {
            IDBObjectStore.prototype.put = function(row, ...rest) {
                const request = original.call(this, row, ...rest);
                if (row?.owner === probeOwner && row.key === key) this.transaction.abort();
                return request;
            };
            failed = await confirm(14).delivery.send();
        } finally { IDBObjectStore.prototype.put = original; }
        live.dispose();
        return {
            aba: conflict.error?.code === 'VARIABLE_CONFLICT',
            local: confirmed.success && !confirmed.delivery && undone.success && !again.success,
            once: dispatch.success && repeated.error?.code === 'STALE_OUTPUT' && sent.length === 1 && sent[0],
            veto: undo.success && stale.error?.code === 'STALE_OUTPUT' && denied.error?.code === 'PROGRAM_CONFLICT'
                && changed.error?.code === 'STALE_OUTPUT' && superseded.error?.code === 'RECEIPT_UNAVAILABLE',
            failedSave: failed.error?.code === 'RECEIPT_UNAVAILABLE' && a.getState(key).global.score === 14 && sent.length === 1,
        };
    });
    for (const [key, success] of Object.entries(results)) check('LOOM-LB ' + key, success);
}

try {
    const page = await launch();
    const start = await page.evaluate(async () => {
        const settings = SillyTavern.getContext().extensionSettings;
        ((settings.__loom ??= {}).state ??= {})[probeOwner] = { score: 7 };
        useClient();
        const x = a.openVersionedState('score'), y = b.openVersionedState('score');
        const old = y.read();
        const legacy = a.getState('score') === 7 && old === x.read() && x.contractVersion === 1;
        x.commit(old, { present: true, value: 8 });
        b.setState('score', 7);
        let conflict = false;
        try { y.commit(old, { present: true, value: 10 }); } catch (error) { conflict = error.code === 'HOST_REVISION_CONFLICT'; }
        const v = localKey('score'), other = localKey('other');
        const first = write(v, 8);
        const skipped = rejected(proof(v, first));
        const second = write(v, 9);
        const another = write(other, null);
        const receipt = await proof(v, second);
        const record = await stored('score');
        const nullSaved = await proof(other, another);
        const cross = await rejected(proof(other, second));
        const cancelled = new AbortController();
        const third = write(other, 11);
        const aborting = rejected(proof(other, third, cancelled.signal));
        cancelled.abort();
        const duplicate = await rejected(Promise.resolve().then(() => write(v, 12, second.operationId)));
        const recovered = await proof(other, third);
        const removed = write(other, undefined);
        const removedProof = await proof(other, removed);
        return { version: Loom.getRuntimeInfo().version, legacy, conflict, second,
            exact: v.contractVersion === 2 && Object.keys(receipt).sort().join() === 'contractVersion,durable,operationId,readback,revision'
                && receipt.contractVersion === 1 && receipt.revision === second.revision && receipt.operationId === second.operationId
                && receipt.durable && receipt.readback && record.value === 9 && record.present && record.operationId === receipt.operationId
                && record.revision === receipt.revision && b.getState('score') === 9,
            skipped: await skipped === 'RECEIPT_EXPIRED', isolated: nullSaved.durable && cross === 'RECEIPT_EXPIRED',
            abort: await aborting === 'RECEIPT_CANCELLED' && recovered.durable,
            duplicate: duplicate === 'DUPLICATE_OPERATION_ID', deleted: removedProof.durable && a.getState('other') === undefined };
    });
    console.log('Loom', start.version);
    for (const key of ['legacy', 'conflict', 'exact', 'skipped', 'isolated', 'abort', 'duplicate', 'deleted']) check(key, start[key]);
    check('public counter example rejects an old preview and verifies one new commit', await page.evaluate(async () => {
        const { previewIncrement } = await import('/scripts/extensions/third-party/Loom/examples/versioned-state/preview.js');
        const signal = AbortSignal.timeout(5000);
        const old = previewIncrement(a, 'sample');
        const local = await previewIncrement(b, 'sample').confirm(signal);
        const conflict = await old.confirm(signal);
        const fresh = previewIncrement(a, 'sample', { browser: true });
        const confirmed = await fresh.confirm(signal);
        const repeated = await fresh.confirm(signal).then(() => true, () => false);
        return local.status === 'committed' && conflict.status === 'conflict' && fresh.before === 1 &&
            fresh.after === 2 && confirmed.status === 'verified' && !repeated && a.getState('sample') === 2;
    }));
    const secondPage = await load();
    check('B07 competing page refuses browser writer', await secondPage.evaluate(() => {
        useClient();
        const ordinary = a.openVersionedState('ordinary');
        if (ordinary.contractVersion !== 1 || 'readReceipt' in ordinary) return false;
        try { localKey('score'); return false; } catch (error) { return error.code === 'STATE_BUSY'; }
    }));
    await secondPage.close();
    check('B04 local transaction refuses to replace a newer row', await page.evaluate(async () => {
        const host = localKey('order');
        await proof(host, write(host, 1));
        const newer = { ...await stored('order'), revision: host.read() + 10000, value: 3, operationId: null };
        // Inject a later revision through a separate real connection. This
        // tests the storage comparison in addition to the cooperative lock.
        const { name } = (await indexedDB.databases()).find(db => db.name.startsWith('loom-owned-state-v1:'));
        await new Promise((resolve, reject) => {
            const open = indexedDB.open(name);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const tx = db.transaction('keys', 'readwrite', { durability: 'strict' });
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onabort = () => { db.close(); reject(tx.error); };
                tx.objectStore('keys').put(newer);
            };
        });
        const failed = await rejected(proof(host, write(host, 2)));
        const disk = await stored('order');
        return failed === 'SAVE_FAILED' && disk.revision === newer.revision && disk.value === 3;
    }));
    check('B02 actual IDB transaction abort, previous disk record intact', await page.evaluate(async () => {
        const host = localKey('score');
        const original = IDBObjectStore.prototype.put;
        let aborted = false;
        try {
            IDBObjectStore.prototype.put = function(row, ...rest) {
                const request = original.call(this, row, ...rest);
                if (row?.owner === probeOwner && row.key === 'score') { this.transaction.abort(); aborted = true; }
                return request;
            };
            const failure = await rejected(proof(host, write(host, 99)));
            return aborted && failure === 'SAVE_FAILED' && a.getState('score') === 99 && (await stored('score')).value === 9;
        } finally { IDBObjectStore.prototype.put = original; }
    }));
    if (process.env.LOOM_LB_CHECKOUT) await consumer(page, process.env.LOOM_LB_CHECKOUT);
    check('B05 revoke while saving prevents receipt, leaves committed value', await page.evaluate(async () => {
        Loom.grantPermission(probeOwner, 'probe.changed');
        const host = localKey('revoke');
        const waiting = rejected(proof(host, write(host, 1)));
        Loom.revokePermission(probeOwner, 'probe.changed');
        return await waiting === 'STATE_UNAVAILABLE' && a.getState('revoke') === 1;
    }));
    // Simulate a changed login response, without switching a real account.
    await page.route('**/api/users/me', route => route.fulfill({ json: { handle: 'probe-other', created: 1 } }));
    check('B05 changed account response blocks positive proof and expires access', await page.evaluate(async () => {
        const host = localKey('login');
        const response = await rejected(proof(host, write(host, 1)));
        const code = await rejected(Promise.resolve().then(() => host.read()));
        return response === 'STATE_UNAVAILABLE' && code === 'STATE_UNAVAILABLE';
    }));
    check('A06 a late registration cannot read or overwrite a snapshot after account loss', await page.evaluate(() => {
        const id = probeOwner + '-late';
        const snapshots = SillyTavern.getContext().extensionSettings.__loom.state;
        snapshots[id] = { value: 7 };
        try {
            Loom.registerExtension({ id, name: id });
            const late = Loom.createCapabilityClient(id);
            let code;
            try { late.openVersionedState('value'); } catch (error) { code = error.code; }
            if (late.getState('value') !== undefined || code !== 'STATE_UNAVAILABLE') return false;
            late.setState('value', 9);
            return snapshots[id].value === 7;
        } finally { delete snapshots[id]; }
    }));
    await context.close();
    const restarted = await launch();
    const reopen = await restarted.evaluate(async query => {
        const disk = await stored('score');
        const settings = SillyTavern.getContext().extensionSettings;
        ((settings.__loom ??= {}).state ??= {})[probeOwner] = { score: 99, other: 11 };
        useClient();
        const host = localKey('score');
        return { record: disk.value === 9 && disk.revision === query.revision && disk.operationId === query.operationId,
            restored: host.read() === query.revision && a.getState('score') === 9 && a.getState('other') === undefined,
            expired: await rejected(proof(host, query)) === 'RECEIPT_EXPIRED' };
    }, start.second);
    for (const [key, value] of Object.entries(reopen)) check('B01/B06 restart ' + key, value);
    check('delete all keys and store a last-key tombstone', await restarted.evaluate(async () => {
        for (const key of Loom.listStateKeys(probeOwner)) {
            const host = localKey(key);
            await proof(host, write(host, undefined));
        }
        const row = await stored('score');
        return !row.present && row.value === null && !Loom.listStateKeys(probeOwner).length;
    }));
    await context.close();
    const last = await launch();
    check('B06 last deletion survives another process restart', await last.evaluate(async () => {
        useClient();
        const host = localKey('score');
        const record = await stored('score');
        const deleted = !Loom.listStateKeys(probeOwner).length && host.read() === record.revision && !record.present;
        Loom.unregisterExtension(probeOwner);
        return deleted && await stored('score') === undefined;
    }));
    await waitForMirror(last, null);
    if (process.env.LOOM_LEGACY_CHECKOUT) {
        await context.close();
        await migration();
    }
    console.log('PASS', checks, 'checks,', launches, 'Chrome launches, signal timeout 5000ms');
} finally {
    await context?.close();
    if (await realpath(profile) !== profile || path.dirname(profile) !== parent ||
        !path.basename(profile).startsWith('loom-state-')) throw Error('Unexpected browser profile path');
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
