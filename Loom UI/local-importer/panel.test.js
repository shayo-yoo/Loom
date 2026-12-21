import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomFixture, createEvent } from '../dom-fixture.js';
import { createImporterTools } from './panel.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function previewInfo(overrides = {}) {
    return {
        pkg: { manifest: { id: 'picker-test', name: 'Picker test', version: '1.0.0', entry: 'index.js', dependencies: [], permissions: [] },
            files: [{ path: 'manifest.json' }, { path: 'index.js' }], byteLength: 128 },
        contentHash: 'sha256:test', plan: { externalImports: [], notes: [] }, action: 'install', ...overrides,
    };
}
function setup(t, { ready = true } = {}) {
    const dom = installDomFixture(); t.after(() => dom.uninstall());
    const create = document.createElement.bind(document);
    document.createElement = name => {
        const element = create(name);
        if (name === 'input') { element.multiple = false; element.webkitdirectory = false; }
        return element;
    };
    dom.fixture.Element.prototype.click = function () { if (!this.disabled) this.dispatchEvent(createEvent('click')); };
    const controller = new AbortController(), calls = { zip: [], folder: [], files: [], install: [], github: [], legacy: [], reload: [], checks: [] };
    const records = [];
    const manager = { list: () => records, reload: async id => { calls.reload.push(id); },
        install: async value => { calls.install.push(value); return { id: value.pkg.manifest.id, pendingDependencies: false }; } };
    const session = { manager, ready, signal: controller.signal,
        previewZip: async value => { calls.zip.push(value); return previewInfo(); },
        previewDirectory: async value => { calls.folder.push(value); return previewInfo(); },
        previewFiles: async value => { calls.files.push(value); return previewInfo(); },
        previewGitHub: async value => { calls.github.push(value); return previewInfo({ github: { repo: value, sha: 'a'.repeat(40) } }); },
        findLegacy: async () => ({ items: [{ id: 'old-package', version: '0.9', updatedAt: 10, enabled: false }], failed: 0 }),
        previewLegacy: async item => { calls.legacy.push(item); return previewInfo({ restoreDisabled: true }); },
    };
    const root = createImporterTools(session); document.body.append(root);
    const action = name => root.querySelector('[data-action="' + name + '"]');
    const input = name => root.querySelector('[data-local-import="' + name + '"]');
    const change = (kind, selected) => { input(kind).files = selected; input(kind).dispatchEvent(createEvent('change')); };
    return { root, session, manager, records, calls, controller, action, input, change };
}

for (const kind of ['zip', 'folder', 'files']) {
    test(kind + ' selection is previewed before any package is installed', async t => {
        const h = setup(t), selected = [{ name: 'package' }];
        h.change(kind, selected); await tick();
        assert.equal(h.calls[kind].length, 1);
        assert.match(h.input('preview').textContent, /Picker test · 1.0.0/);
        assert.match(h.input('preview').textContent, /sha256:test/);
        assert.deepEqual(h.calls.install, []);
        h.action('install').click(); await tick();
        assert.equal(h.calls.install.length, 1);
        assert.match(h.input('status').textContent, /已安装并运行/);
    });
}

test('GitHub source is sent to the same package preview and confirmation flow', async t => {
    const h = setup(t); h.input('github').value = 'demo/package';
    h.action('preview-github').click(); await tick();
    assert.deepEqual(h.calls.github, ['demo/package']);
    assert.match(h.input('preview').textContent, /demo\/package/);
    assert.equal(h.calls.install.length, 0);
    h.action('install').click(); await tick();
    assert.equal(h.calls.install.length, 1);
});

test('cancelling a preview never installs its package', async t => {
    const h = setup(t); h.change('zip', [{ name: 'package' }]); await tick();
    h.action('cancel-preview').click();
    assert.equal(h.action('install'), null);
    assert.deepEqual(h.calls.install, []);
    assert.match(h.input('status').textContent, /已取消/);
});

test('disabled updates retain confirmation wording and package state', async t => {
    const h = setup(t);
    h.session.previewZip = async () => previewInfo({ action: 'update', previousVersion: '0.9', previousEnabled: false });
    h.change('zip', [{ name: 'package' }]); await tick();
    assert.match(h.action('install').textContent, /更新 0.9 → 1.0.0（保持停用）/);
    assert.deepEqual(h.calls.install, []);
});

test('legacy package recovery previews an entry and confirms through the shared manager', async t => {
    const h = setup(t);
    h.action('find-legacy').click(); await tick();
    assert.match(h.input('legacy').textContent, /old-package/);
    h.action('preview-legacy').click(); await tick();
    assert.equal(h.calls.legacy.length, 1);
    h.action('install').click(); await tick();
    assert.equal(h.calls.install.length, 1);
    assert.match(h.input('status').textContent, /保持停用/);
});

test('not-ready tools keep package inputs disabled', t => {
    const h = setup(t, { ready: false });
    assert.equal(h.action('choose-zip').disabled, true);
    assert.equal(h.action('preview-github').disabled, true);
});

test('batch package management stays available in the shared installer tools', async t => {
    const h = setup(t);
    h.records.push({ id: 'needs-retry', enabled: true, state: 'failed' },
        { id: 'tracked-package', enabled: true, state: 'active', github: { repo: 'demo/package' } });
    h.session.checkUpdate = async id => { h.calls.checks.push(id); };
    h.session.render();
    assert.equal(h.root.querySelector('[data-local-import="management"]').hidden, false);
    assert.match(h.root.querySelector('[data-local-import="counts"]').textContent, /已安装 2 · 运行中 1 · 已停用 0 · 待重试 1/);
    h.action('retry-failed').click(); await tick();
    assert.deepEqual(h.calls.reload, ['needs-retry']);
    h.action('check-all').click(); await tick();
    assert.deepEqual(h.calls.checks, ['tracked-package']);
});
