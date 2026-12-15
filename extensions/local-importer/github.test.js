import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { normalizeGitHubRepo, resolveGitHub, downloadGitHub } from './github.js';
import { createPackageManager } from './manager.js';
import { PACKAGE_LIMITS } from './archive.js';

const repo = 'Owner/demo';
const sha = 'ab'.repeat(20);
const pin = { repo, sha };
const api = 'https://api.github.com/repos/' + repo;
const raw = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/';
const treeUrl = api + '/git/trees/' + sha + '?recursive=1';
function blob(path, data = 'x') {
    const size = Buffer.byteLength(data);
    const sha = createHash('sha1').update('blob ' + size + '\0').update(data).digest('hex');
    return { type: 'blob', mode: '100644', path, sha, size };
}

test('only accepts GitHub repository roots and full commit IDs', async t => {
    const request = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'));
    assert.equal(normalizeGitHubRepo(repo), repo);
    assert.equal(normalizeGitHubRepo(' https://github.com/Owner/demo.git/ '), repo);
    for (const value of [null, 'http://github.com/a/b', 'https://github.com.evil/a/b', 'https://user@github.com/a/b',
        'a/..', 'a/b#x', 'a/b?x', 'a/b/tree/main', 'a/%2F', 'a/b.git.git']) assert.throws(() => normalizeGitHubRepo(value));
    await assert.rejects(downloadGitHub({ repo, sha: 'main' }));
    await assert.rejects(downloadGitHub({ repo: 'a/b/..', sha }));
    assert.equal(request.mock.callCount(), 0);
});

test('resolves default tip, pins tree and raw files and feeds manager.preview directly', async t => {
    const contents = new Map([
        ['manifest.json', JSON.stringify({ id: 'demo', name: 'Demo', version: '1.0.0', entry: 'index.js' })],
        ['index.js', 'export default { activate() {} };'],
        ['assets/图 1.png', new Uint8Array([0, 255, 128])],
    ]);
    const tree = [{ type: 'tree', mode: '040000', path: 'assets' }, ...Array.from(contents, ([name, data]) => blob(name, data))];
    t.mock.method(globalThis, 'fetch', (url, options) => {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        if (url === api + '/commits?per_page=1') return Response.json([{ sha: sha.toUpperCase() }]);
        if (url === treeUrl) return Response.json({ truncated: false, tree });
        assert.ok(url.startsWith(raw));
        const path = decodeURIComponent(url.slice(raw.length));
        assert.equal(url, raw + encodeURI(path));
        return new Response(contents.get(path));
    });
    const resolved = await resolveGitHub('https://github.com/' + repo);
    assert.deepEqual(resolved, pin);
    const files = await downloadGitHub(resolved);
    assert.deepEqual(files.map(file => file.path), [...contents.keys()]);
    assert.deepEqual(files[2].data, contents.get(files[2].path));
    const manager = createPackageManager({
        core: { getExtensionState: () => null, startExtensions: () => ({ activated: [], failed: [] }) },
        store: { list: () => [], get: () => null, close() {} },
    });
    t.after(() => manager.close());
    const preview = await manager.preview(files);
    assert.equal(preview.action, 'install');
    assert.equal(preview.pkg.manifest.id, 'demo');
});

test('rejects invalid trees and budgets before starting raw downloads', async t => {
    let result;
    const request = t.mock.method(globalThis, 'fetch', () => Response.json(result));
    const entry = blob('test');
    const many = (length, size) => Array.from({ length }, (_, i) => ({ ...entry, path: String(i), size }));
    const cases = [[], [entry, entry], [blob('../file')], [blob('a/%2e')], [blob('node_modules/x')],
        [{ ...entry, mode: '120000' }], [{ ...entry, type: 'commit', mode: '160000' }], [{ ...entry, sha: 'x' }],
        many(1, -1), many(1, PACKAGE_LIMITS.fileBytes + 1), many(5, PACKAGE_LIMITS.fileBytes), many(PACKAGE_LIMITS.files + 1, 0)];
    for (const tree of cases) {
        result = { tree, truncated: false };
        await assert.rejects(downloadGitHub(pin));
    }
    result = { tree: [entry], truncated: true };
    await assert.rejects(downloadGitHub(pin));
    assert.equal(request.mock.callCount(), cases.length + 1);
});

test('rejects oversized, short and same-size corrupted raw bodies', async t => {
    let body;
    t.mock.method(globalThis, 'fetch', url => url === treeUrl
        ? Response.json({ truncated: false, tree: [blob('a')] }) : new Response(body));
    for (body of ['xx', '', 'y']) await assert.rejects(downloadGitHub(pin), /大小|校验/);
});

test('handles API errors, malformed responses, size bounds and cancellation', async t => {
    let response;
    const request = t.mock.method(globalThis, 'fetch', () => response);
    for (response of [new Response('', { status: 403 }), Response.json([{ sha: 'main' }]), new Response('x'.repeat(524289))]) {
        await assert.rejects(resolveGitHub(repo), /403|提交|大小/);
    }
    await assert.rejects(resolveGitHub(repo, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(request.mock.callCount(), 3);
});

test('aborting active downloads stops all four workers without scheduling more', async t => {
    const controller = new AbortController();
    const signals = [];
    t.mock.method(globalThis, 'fetch', (url, { signal }) => {
        if (url === treeUrl) return Response.json({ truncated: false, tree: Array.from('abcdef', path => blob(path)) });
        signals.push(signal);
        return new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            if (signals.length === 4) queueMicrotask(() => controller.abort());
        });
    });
    await assert.rejects(downloadGitHub(pin, controller.signal), { name: 'AbortError' });
    assert.equal(signals.length, 4);
    assert.ok(signals.every(signal => signal.aborted));
});
