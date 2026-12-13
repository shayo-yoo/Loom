import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomFixture, createEvent } from '../../Loom UI/dom-fixture.js';
import { readDirectory, normalizePackage } from './archive.js';
import { createImporterPanel } from './panel.js';

function previewInfo(overrides = {}) {
    return {
        pkg: {
            manifest: { id: 'picker-test', name: 'Picker test', version: '1.0.0', entry: 'index.js', dependencies: [], permissions: [] },
            files: [{ path: 'manifest.json' }, { path: 'index.js' }],
            byteLength: 128,
        },
        contentHash: 'sha256:test',
        plan: { externalImports: [], notes: [] },
        action: 'install',
        ...overrides,
    };
}

function deferred() {
    let resolve, reject;
    const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
    return { promise, resolve, reject };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(t, { supportsMultiple = true, supportsDirectory = true, ready = true, packages = [] } = {}) {
    const dom = installDomFixture();
    t.after(() => dom.uninstall());
    // The shared minimal fixture intentionally has no native picker. Supply only
    // this test's input capability and click behaviour; never change that fixture.
    dom.fixture.Element.prototype.click = function () {
        if (this.disabled) return;
        this.clickCount = (this.clickCount ?? 0) + 1;
        this.dispatchEvent(createEvent('click'));
    };
    const create = dom.fixture.document.createElement.bind(dom.fixture.document);
    dom.fixture.document.createElement = tagName => {
        const element = create(tagName);
        if (String(tagName).toLowerCase() === 'input') {
            if (supportsMultiple) element.multiple = false;
            if (supportsDirectory) element.webkitdirectory = false;
        }
        return element;
    };
    const controller = new AbortController();
    const calls = { zip: [], folder: [], files: [], install: [], toggle: [], reload: [], remove: [] };
    const manager = {
        list: () => packages,
        install: async value => {
            calls.install.push(value);
            const id = value.pkg.manifest.id;
            const old = packages.find(entry => entry.id === id);
            if (old) Object.assign(old, { version: value.pkg.manifest.version });
            else packages.push({ id, name: value.pkg.manifest.name, version: value.pkg.manifest.version, enabled: true, state: 'active', fileCount: value.pkg.files.length });
            return { id, pendingDependencies: false };
        },
        setEnabled: async (id, enabled) => {
            calls.toggle.push([id, enabled]);
            Object.assign(packages.find(entry => entry.id === id), { enabled, state: enabled ? 'active' : 'disabled', error: null });
        },
        reload: async id => { calls.reload.push(id); },
        remove: async id => { calls.remove.push(id); const index = packages.findIndex(entry => entry.id === id); if (index >= 0) packages.splice(index, 1); },
    };
    const session = {
        manager, ready, signal: controller.signal,
        previewZip: async value => { calls.zip.push(value); return previewInfo(); },
        previewDirectory: async value => { calls.folder.push(value); return previewInfo(); },
        previewFiles: async value => { calls.files.push(value); return previewInfo(); },
    };
    const root = createImporterPanel(session);
    dom.fixture.document.body.append(root);
    const action = name => root.querySelector(`[data-action="${name}"]`);
    const input = name => root.querySelector(`[data-local-import="${name}"]`);
    const change = (name, files) => { input(name).files = files; input(name).dispatchEvent(createEvent('change')); };
    return { root, session, manager, calls, controller, action, input, change };
}

test('chooser buttons directly open separate native ZIP, directory and multiple-file inputs', t => {
    const h = setup(t);
    for (const [action, input] of [['choose-zip', 'zip'], ['choose-folder', 'folder'], ['choose-files', 'files']]) {
        h.input(input).value = 'previous selection';
        h.action(action).click();
        assert.equal(h.input(input).clickCount, 1, `${action} synchronously invokes its own input.click`);
        assert.equal(h.input(input).value, '', 'same file can be selected again');
        assert.equal(h.input(input).hidden, true);
    }
    assert.equal(h.input('zip').type, 'file');
    assert.ok(h.input('zip').accept.includes('application/x-zip-compressed'));
    assert.equal(h.input('folder').hasAttribute('webkitdirectory'), true);
    assert.equal(h.input('folder').multiple, true);
    assert.equal(h.input('files').multiple, true);
    assert.equal(h.input('files').hasAttribute('webkitdirectory'), false);
    assert.match(h.root.textContent, /ZIP，不用解压/);
    assert.match(h.root.textContent, /确认后才执行代码/);
    assert.match(h.root.textContent, /并不写入服务端目录/);
    assert.deepEqual(h.calls.install, []);
});

for (const kind of ['zip', 'folder', 'files']) {
    test(`${kind} selection previews through its own session API without running installation`, async t => {
        const h = setup(t);
        const selected = kind === 'zip'
            ? [new File(['zip bytes'], 'package.zip')]
            : [new File(['{}'], 'manifest.json'), new File(['export default {};'], 'index.js')];
        h.change(kind, selected);
        await settle();
        assert.equal(h.calls[kind].length, 1);
        assert.deepEqual(h.calls[kind][0], kind === 'zip' ? selected[0] : selected);
        for (const other of ['zip', 'folder', 'files'].filter(name => name !== kind)) assert.deepEqual(h.calls[other], []);
        assert.deepEqual(h.calls.install, [], 'choosing files never runs the package');
        assert.match(h.input('preview').textContent, /Picker test/);
        assert.equal(h.action('install').disabled, false);
        assert.match(h.input('status').textContent, /确认安装并运行/);
    });
}

test('ready state and busy preview disable all pickers and suppress competing changes', async t => {
    const h = setup(t, { ready: false });
    for (const name of ['choose-zip', 'choose-folder', 'choose-files']) {
        assert.equal(h.action(name).disabled, true);
        h.action(name).click();
    }
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    assert.deepEqual(h.calls.zip, []);
    h.session.ready = true;
    h.session.render();
    const gate = deferred();
    h.session.previewZip = value => { h.calls.zip.push(value); return gate.promise; };
    h.change('zip', [new File(['x'], 'package.zip')]);
    for (const name of ['choose-zip', 'choose-folder', 'choose-files']) assert.equal(h.action(name).disabled, true);
    assert.equal(h.root.getAttribute('aria-busy'), 'true');
    h.change('folder', [new File(['x'], 'index.js')]);
    h.change('files', [new File(['x'], 'index.js')]);
    assert.deepEqual(h.calls.folder, []);
    assert.deepEqual(h.calls.files, []);
    gate.resolve(previewInfo());
    await settle();
    assert.equal(h.root.getAttribute('aria-busy'), 'false');
    for (const name of ['choose-zip', 'choose-folder', 'choose-files']) assert.equal(h.action(name).disabled, false);
});

test('incomplete root multi-selection presents package-specific missing manifest and entry errors', async t => {
    const h = setup(t);
    h.session.previewFiles = async files => ({ ...previewInfo(), pkg: normalizePackage(await readDirectory(files, { mode: 'files' })) });
    h.change('files', [new File(['export default {};'], 'index.js')]);
    await settle();
    assert.match(h.input('status').textContent, /^所选扩展包缺少 manifest\.json/);
    assert.match(h.input('status').textContent, /不会自动读取/);
    assert.equal(h.input('status').classList.contains('li-error'), true);
    assert.equal(h.action('install'), null);
    const manifest = JSON.stringify({ id: 'picker-test', name: 'Picker', entry: 'main.js' });
    h.change('files', [new File([manifest], 'manifest.json')]);
    await settle();
    assert.match(h.input('status').textContent, /^所选扩展包缺少 manifest\.json 声明的入口：main\.js/);
    assert.equal(h.action('install'), null);
    assert.deepEqual(h.calls.install, []);
});

test('directory selection without relative paths gives a ZIP or explicit-file fallback', async t => {
    const h = setup(t);
    h.session.previewDirectory = async files => ({ ...previewInfo(), pkg: normalizePackage(await readDirectory(files)) });
    h.change('folder', [new File(['{}'], 'manifest.json'), new File(['export default {};'], 'index.js')]);
    await settle();
    assert.match(h.input('status').textContent, /文件夹选择未提供相对路径/);
    assert.match(h.input('status').textContent, /完整 ZIP/);
    assert.match(h.input('status').textContent, /多选根目录文件/);
    assert.equal(h.action('install'), null);
    assert.deepEqual(h.calls.install, []);
});

test('native chooser cancellation with an empty change leaves the existing preview untouched', async t => {
    const h = setup(t);
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    const before = h.input('preview').textContent;
    for (const kind of ['zip', 'folder', 'files']) h.change(kind, []);
    await settle();
    assert.equal(h.input('preview').textContent, before);
    assert.equal(h.calls.zip.length, 1);
    assert.deepEqual(h.calls.folder, []);
    assert.deepEqual(h.calls.files, []);
    assert.deepEqual(h.calls.install, []);
});

test('installation needs explicit confirmation and cannot be duplicated while busy', async t => {
    const h = setup(t);
    const gate = deferred();
    h.manager.install = value => { h.calls.install.push(value); return gate.promise; };
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    assert.equal(h.calls.install.length, 0);
    const install = h.action('install');
    assert.equal(install.textContent, '安装并运行');
    install.click();
    install.click();
    assert.equal(h.calls.install.length, 1);
    assert.equal(h.action('cancel-preview').disabled, true);
    for (const name of ['choose-zip', 'choose-folder', 'choose-files']) assert.equal(h.action(name).disabled, true);
    h.manager.list = () => [{ id: 'picker-test', enabled: true, state: 'active' }];
    gate.resolve({ id: 'picker-test', pendingDependencies: false });
    await settle();
    assert.equal(h.action('install'), null);
    assert.match(h.input('status').textContent, /已安装到本机 Loom 并运行/);
    assert.match(h.input('status').textContent, /当前浏览器/);
});

test('waiting dependencies and module notes are explained without executing note markup', async t => {
    const h = setup(t);
    const note = '<img src=x onerror=untrusted()>computed import uses pre-analysis';
    h.session.previewFiles = async () => previewInfo({ plan: { externalImports: ['https://example.invalid/lib.mjs'], notes: [note] } });
    h.manager.install = async value => {
        h.calls.install.push(value);
        h.manager.list = () => [{ id: 'picker-test', enabled: true, state: 'failed', error: 'Missing dependencies: provider' }];
        return { id: 'picker-test', pendingDependencies: true };
    };
    h.change('files', [new File(['x'], 'manifest.json')]);
    await settle();
    assert.ok(h.input('preview').textContent.includes(note));
    assert.match(h.input('preview').textContent, /包兼容提示/);
    assert.equal(h.input('preview').querySelector('img'), null);
    assert.deepEqual(h.calls.install, []);
    h.action('install').click();
    await settle();
    assert.match(h.input('status').textContent, /已安装到本机 Loom，等待依赖/);
    assert.match(h.input('status').textContent, /重新载入/);
});

test('updating a disabled package reports preservation of the disabled state', async t => {
    const h = setup(t, { packages: [{ id: 'picker-test', name: 'Picker', version: '1', enabled: false, state: 'disabled', fileCount: 2 }] });
    h.session.previewZip = async () => previewInfo({ action: 'update', previousVersion: '0.9.0' });
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    assert.match(h.action('install').textContent, /更新 0.9.0 → 1.0.0（保留数据）/);
    assert.deepEqual(h.calls.install, []);
    h.action('install').click();
    await settle();
    assert.equal(h.calls.install.length, 1);
    assert.match(h.input('status').textContent, /已更新到本机 Loom，扩展保持停用/);
    assert.doesNotMatch(h.input('status').textContent, /并运行/);
    assert.deepEqual(h.calls.toggle, []);
});

test('cancel preview clears selection and prevents a retained detached install action', async t => {
    const h = setup(t);
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    const previousInstall = h.action('install');
    h.action('cancel-preview').click();
    assert.equal(h.action('install'), null);
    previousInstall.click();
    await settle();
    assert.deepEqual(h.calls.install, []);
    assert.match(h.input('status').textContent, /已取消，未安装/);
    assert.equal(h.input('preview').textContent, '');
});

test('same-content preview cannot be installed again', async t => {
    const h = setup(t);
    h.session.previewZip = async () => previewInfo({ action: 'identical' });
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    assert.equal(h.action('install').disabled, true);
    h.action('install').click();
    await settle();
    assert.deepEqual(h.calls.install, []);
});

test('devices without multiple-file support keep ZIP available and explain the disabled fallback', async t => {
    const h = setup(t, { supportsMultiple: false });
    assert.equal(h.action('choose-files').disabled, true);
    assert.equal(h.action('choose-zip').disabled, false);
    assert.match(h.root.textContent, /当前浏览器未提供多文件选择，请使用 ZIP/);
    h.action('choose-files').click();
    assert.equal(h.input('files').clickCount, undefined);
    h.change('files', [new File(['x'], 'index.js')]);
    await settle();
    assert.deepEqual(h.calls.files, []);
    assert.equal(h.input('status').classList.contains('li-error'), true);
    assert.match(h.input('status').textContent, /完整 ZIP/);
});

for (const stop of ['dispose', 'abort']) {
    test(`${stop} makes pending preview and all later picker actions inert`, async t => {
        const h = setup(t);
        const gate = deferred();
        h.session.previewZip = value => { h.calls.zip.push(value); return gate.promise; };
        h.change('zip', [new File(['x'], 'package.zip')]);
        const statusBeforeStop = h.input('status').textContent;
        if (stop === 'dispose') h.session.disposePanel();
        else h.controller.abort();
        gate.resolve(previewInfo());
        await settle();
        assert.equal(h.action('install'), null, 'late preview cannot re-enable installation');
        assert.equal(h.input('status').textContent, statusBeforeStop);
        for (const [action, input] of [['choose-zip', 'zip'], ['choose-folder', 'folder'], ['choose-files', 'files']]) {
            h.action(action).click();
            assert.equal(h.input(input).clickCount, undefined);
            h.change(input, [new File(['x'], 'index.js')]);
        }
        await settle();
        assert.equal(h.calls.zip.length, 1);
        assert.deepEqual(h.calls.folder, []);
        assert.deepEqual(h.calls.files, []);
        assert.deepEqual(h.calls.install, []);
    });
}

test('disposing an available preview disables retained install, cancellation and package actions', async t => {
    const h = setup(t, { packages: [{ id: 'installed', name: 'Installed', version: '1', enabled: true, state: 'active', fileCount: 2 }] });
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    const previousActions = h.root.querySelectorAll('button');
    h.session.disposePanel();
    h.session.disposePanel();
    for (const button of previousActions) { assert.equal(button.disabled, true); button.click(); }
    h.session.setMessage('late message');
    h.session.render();
    await settle();
    assert.deepEqual(h.calls.install, []);
    assert.deepEqual(h.calls.toggle, []);
    assert.deepEqual(h.calls.reload, []);
    assert.deepEqual(h.calls.remove, []);
    assert.doesNotMatch(h.input('status').textContent, /late message/);
});

test('devices without directory support disable the folder entry and guide users to a complete ZIP', async t => {
    const h = setup(t, { supportsDirectory: false });
    assert.equal(h.action('choose-folder').disabled, true);
    assert.equal(h.action('choose-zip').disabled, false);
    assert.equal(h.action('choose-files').disabled, false);
    assert.match(h.root.textContent, /当前浏览器未提供文件夹选择，请使用完整 ZIP（不用解压）/);
    h.action('choose-folder').click();
    assert.equal(h.input('folder').clickCount, undefined);
    h.change('folder', [new File(['{}'], 'manifest.json')]);
    await settle();
    assert.deepEqual(h.calls.folder, []);
    assert.equal(h.input('status').classList.contains('li-error'), true);
    assert.match(h.input('status').textContent, /完整 ZIP/);
    assert.equal(h.action('install'), null);
});

test('older preview plans without notes remain installable', async t => {
    const h = setup(t);
    h.session.previewZip = async () => previewInfo({ plan: { externalImports: [] } });
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    assert.equal(h.action('install').disabled, false);
    assert.doesNotMatch(h.input('preview').textContent, /包兼容提示/);
    h.action('install').click();
    await settle();
    assert.equal(h.calls.install.length, 1);
    assert.match(h.input('status').textContent, /已安装到本机 Loom 并运行/);
});

test('a failed replacement selection clears the prior valid preview', async t => {
    const h = setup(t);
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    h.session.previewFiles = async () => { throw new Error('所选扩展包缺少 manifest.json，请选择完整 ZIP。'); };
    h.change('files', [new File(['x'], 'index.js')]);
    await settle();
    assert.equal(h.action('install'), null);
    assert.match(h.input('status').textContent, /缺少 manifest.json/);
    assert.deepEqual(h.calls.install, []);
});

test('active updates report updated execution only after the manager completes', async t => {
    const packages = [{ id: 'picker-test', name: 'Picker', version: '0.9.0', enabled: true, state: 'active', fileCount: 2 }];
    const h = setup(t, { packages });
    h.session.previewDirectory = async () => previewInfo({ action: 'update', previousVersion: '0.9.0' });
    h.change('folder', [new File(['x'], 'manifest.json')]);
    await settle();
    assert.equal(packages[0].version, '0.9.0');
    assert.deepEqual(h.calls.install, []);
    h.action('install').click();
    await settle();
    assert.equal(packages[0].version, '1.0.0');
    assert.match(h.input('status').textContent, /已更新到本机 Loom 并运行/);
});

test('failed updates keep the preview retryable and display the manager failure', async t => {
    const packages = [{ id: 'picker-test', name: 'Picker', version: '0.9.0', enabled: true, state: 'active', fileCount: 2 }];
    const h = setup(t, { packages });
    h.session.previewZip = async () => previewInfo({ action: 'update', previousVersion: '0.9.0' });
    h.manager.install = async () => { throw new Error('新版激活失败；旧包已恢复。'); };
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    h.action('install').click();
    await settle();
    assert.equal(packages[0].version, '0.9.0');
    assert.equal(h.action('install').disabled, false);
    assert.match(h.input('status').textContent, /新版激活失败；旧包已恢复/);
    assert.equal(h.input('status').classList.contains('li-error'), true);
    assert.doesNotMatch(h.input('status').textContent, /并运行/);
});

for (const action of ['toggle', 'reload']) {
    test(action + ' cannot claim execution when the manager leaves dependencies unresolved', async t => {
        const entry = { id: 'installed', name: 'Installed', version: '1', enabled: action === 'reload', state: 'disabled', fileCount: 2 };
        const h = setup(t, { packages: [entry] });
        h.manager[action === 'toggle' ? 'setEnabled' : 'reload'] = async () => {
            Object.assign(entry, { enabled: true, state: 'failed', error: 'Missing dependencies: provider' });
        };
        h.action(action).click();
        await settle();
        assert.match(h.input('status').textContent, /扩展尚未运行/);
        assert.match(h.input('status').textContent, /Missing dependencies: provider/);
        assert.match(h.input('status').textContent, /重新载入/);
        assert.equal(h.input('status').classList.contains('li-error'), true);
        assert.doesNotMatch(h.input('status').textContent, /已启用|已从本地保存的包重新载入|并运行/);
    });
}

test('install does not infer active execution from a non-pending result', async t => {
    const h = setup(t);
    h.manager.install = async () => {
        h.manager.list = () => [{ id: 'picker-test', enabled: true, state: 'unavailable', error: '运行实例已被卸载' }];
        return { id: 'picker-test', pendingDependencies: false };
    };
    h.change('files', [new File(['x'], 'manifest.json')]);
    await settle();
    h.action('install').click();
    await settle();
    assert.match(h.input('status').textContent, /尚未运行/);
    assert.match(h.input('status').textContent, /运行实例已被卸载/);
    assert.doesNotMatch(h.input('status').textContent, /并运行/);
});

test('a commit-time identical result never claims a new installation or activation', async t => {
    const h = setup(t);
    h.manager.install = async () => ({ id: 'picker-test', identical: true });
    h.change('zip', [new File(['x'], 'package.zip')]);
    await settle();
    h.action('install').click();
    await settle();
    assert.match(h.input('status').textContent, /相同内容已安装，无需重复安装/);
    assert.doesNotMatch(h.input('status').textContent, /并运行/);
});

test('package disable, enable, reload and removal retain their existing manager routes', async t => {
    const packages = [{ id: 'installed', name: 'Installed', version: '1', enabled: true, state: 'active', fileCount: 2 }];
    const h = setup(t, { packages });
    h.action('toggle').click();
    await settle();
    assert.deepEqual(h.calls.toggle, [['installed', false]]);
    assert.equal(h.action('reload').disabled, true);
    assert.match(h.input('status').textContent, /已停用，包、数据和授权已保留/);
    h.action('toggle').click();
    await settle();
    assert.deepEqual(h.calls.toggle[1], ['installed', true]);
    assert.match(h.input('status').textContent, /已启用并运行/);
    h.action('reload').click();
    await settle();
    assert.deepEqual(h.calls.reload, ['installed']);
    assert.match(h.input('status').textContent, /重新载入并运行/);
    h.action('remove').click();
    await settle();
    assert.deepEqual(h.calls.remove, ['installed']);
    assert.match(h.input('status').textContent, /包、扩展数据和授权已移除/);
    assert.equal(h.action('toggle'), null);
});

for (const stop of ['dispose', 'abort']) {
    test(stop + ' suppresses a late install success message', async t => {
        const h = setup(t);
        const gate = deferred();
        h.manager.install = () => gate.promise;
        h.change('zip', [new File(['x'], 'package.zip')]);
        await settle();
        h.action('install').click();
        const before = h.input('status').textContent;
        if (stop === 'dispose') h.session.disposePanel();
        else h.controller.abort();
        gate.resolve({ id: 'picker-test', pendingDependencies: false });
        await settle();
        assert.equal(h.input('status').textContent, before);
        assert.doesNotMatch(h.input('status').textContent, /已安装到本机/);
    });
}
