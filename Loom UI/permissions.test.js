import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PERMISSION_SECTION_ID,
    PERMISSION_TOGGLE_CLASS,
    applyPermissionDecision,
    buildPermissionSectionHtml,
    countGranted,
    summarizePermissions,
} from './permissions.js';

const capabilities = [
    { extensionId: 'loom-host', id: 'settings.set', permissions: ['host.settings.write'] },
    { extensionId: 'loom-host', id: 'settings.remove', permissions: ['host.settings.write'] },
    { extensionId: 'loom-host', id: 'context.snapshot', permissions: [] },
    { extensionId: 'service', id: 'notes.write', permissions: ['notes.write'], servicePermissions: ['notes.use', 'notes.write'] },
];
const extensions = [
    { id: 'loom-host', name: 'Loom Host Adapter' },
    { id: 'loom-ui', name: 'Loom UI' },
    { id: 'demo', name: 'Demo Extension' },
];
const findGroup = (rows, extensionId) => rows.find(group => group.extensionId === extensionId);
const findPermission = (group, permission) => group.permissions.find(row => row.permission === permission);
const model = options => summarizePermissions({ capabilities, extensions, ...options });

test('groups registered extensions instead of making a permission/provider ownership matrix', () => {
    const rows = model({ states: [{ id: 'demo', state: 'active', permissions: ['host.settings.write'] }] });
    assert.deepEqual(rows.map(group => group.extensionId), ['demo', 'loom-host', 'loom-ui']);
    assert.deepEqual(findGroup(rows, 'demo').permissions.map(row => row.permission), ['host.settings.write']);
    const host = findGroup(rows, 'loom-host');
    assert.deepEqual(host.permissions, [], 'providing a capability does not imply permission to call it');
    assert.deepEqual(host.availablePermissions.map(row => row.permission), ['host.settings.write', 'notes.use', 'notes.write']);
    assert.deepEqual(findGroup(rows, 'loom-ui').permissions, []);
    assert.equal(findGroup(rows, 'demo').state, 'active');
    assert.equal(host.state, 'unmanaged');
});

test('merges only owner manifest, requests and grants into main permissions', () => {
    const rows = model({
        states: [{ id: 'demo', state: 'loaded', permissions: ['manifest.read', 'manifest.read', 'host.settings.write'] }],
        requests: [
            { id: 'r2', extensionId: 'demo', permission: 'requested.write', reason: 'save notes' },
            { id: 'r1', extensionId: 'demo', permission: 'requested.write', reason: 'save notes' },
            { id: 'r3', extensionId: 'demo', permission: 'requested.write', reason: 'update notes' },
            { id: 'r4', extensionId: 'loom-ui', permission: 'other.only', reason: 'not demo' },
        ],
        granted: [{ extensionId: 'demo', permissions: ['grant.only', 'host.settings.write'] }],
    });
    const demo = findGroup(rows, 'demo');
    assert.deepEqual(demo.permissions.map(row => row.permission), ['grant.only', 'host.settings.write', 'manifest.read', 'requested.write']);
    assert.deepEqual(findPermission(demo, 'requested.write'), {
        permission: 'requested.write', granted: false, declared: false, requested: true,
        requestIds: ['r1', 'r2', 'r3'], reason: 'save notes\nupdate notes', requiredBy: [],
    });
    assert.deepEqual(findPermission(demo, 'host.settings.write'), {
        permission: 'host.settings.write', granted: true, declared: true, requested: false,
        requestIds: [], reason: '', requiredBy: ['loom-host:settings.remove', 'loom-host:settings.set'],
    });
    assert.equal(findPermission(demo, 'grant.only').granted, true);
    assert.equal(findPermission(demo, 'grant.only').declared, false);
    assert.deepEqual(findGroup(rows, 'loom-ui').permissions.map(row => row.permission), ['other.only']);
});

test('service and operation declarations explain caller needs without auto-selecting providers', () => {
    const rows = model();
    const demo = findGroup(rows, 'demo');
    const use = demo.availablePermissions.find(row => row.permission === 'notes.use');
    const write = demo.availablePermissions.find(row => row.permission === 'notes.write');
    assert.deepEqual(use.requiredBy, ['service:notes.write']);
    assert.deepEqual(write.requiredBy, ['service:notes.write']);
    assert.equal(write.granted, false);
    assert.equal(write.declared, false);
    assert.equal(write.requested, false);
    assert.deepEqual(demo.permissions, []);
});

test('advanced catalogue excludes primary rows and unrelated manifest-only permissions', () => {
    const demo = findGroup(model({
        states: [{ id: 'demo', permissions: ['host.settings.write', 'custom.manifest'] }],
        granted: [{ extensionId: 'demo', permissions: ['notes.use'] }],
    }), 'demo');
    assert.deepEqual(demo.availablePermissions.map(row => row.permission), ['notes.write']);
    assert.equal(demo.availablePermissions.some(row => row.permission === 'custom.manifest'), false);
});

test('keeps old grants on changed manifests and leaves newly introduced permissions false', () => {
    const granted = [{ extensionId: 'demo', permissions: ['old.permission'] }];
    const before = findGroup(model({ states: [{ id: 'demo', state: 'inactive', permissions: ['old.permission'] }], granted }), 'demo');
    const after = findGroup(model({ states: [{ id: 'demo', state: 'active', permissions: ['old.permission', 'new.permission'] }], granted }), 'demo');
    assert.equal(findPermission(before, 'old.permission').granted, true);
    assert.equal(findPermission(after, 'old.permission').granted, true);
    assert.equal(findPermission(after, 'new.permission').granted, false);
    assert.equal(countGranted([after]), 1);
});

test('unregistered states, requests and retained grants do not create enabled groups', () => {
    assert.deepEqual(summarizePermissions({
        capabilities, states: [{ id: 'ghost', state: 'inactive', permissions: ['p.one'] }],
        granted: [{ extensionId: 'ghost', permissions: ['p.one'] }],
        requests: [{ id: 'r1', extensionId: 'ghost', permission: 'p.two' }],
    }), []);
    assert.equal(model({ granted: [{ extensionId: 'ghost', permissions: ['notes.use'] }] }).length, 3);
    assert.equal(countGranted(model({ granted: [{ extensionId: 'ghost', permissions: ['notes.use'] }] })), 0);
});

test('keeps registered zero-permission groups and uses identity names and state defaults', () => {
    const rows = summarizePermissions({ extensions: [{ id: 'nameless' }, { id: 'named', name: 'Named' }] });
    assert.deepEqual(rows.map(group => [group.extensionId, group.name, group.state, group.permissions, group.availablePermissions]), [
        ['named', 'Named', 'unmanaged', [], []],
        ['nameless', 'nameless', 'unmanaged', [], []],
    ]);
    assert.match(buildPermissionSectionHtml(rows), /该扩展当前无需权限/);
    assert.equal((buildPermissionSectionHtml(rows).match(/data-permission-extension=/g) ?? []).length, 2);
});

test('reads flat manifest permissions when supplied and prefers lifecycle snapshot metadata', () => {
    const first = summarizePermissions({ extensions: [{ id: 'demo', permissions: ['p.flat'] }] });
    assert.deepEqual(first[0].permissions.map(row => row.permission), ['p.flat']);
    const authoritative = summarizePermissions({
        extensions: [{ id: 'demo', permissions: ['p.stale'] }], states: [{ id: 'demo', permissions: [], state: 'failed' }],
    });
    assert.deepEqual(authoritative[0].permissions, []);
    assert.equal(authoritative[0].state, 'failed');
});

test('builds focusable extension details with preserved requested open groups only', () => {
    const rows = model({
        states: [{ id: 'demo', state: 'active', permissions: ['notes.write', 'notes.use'] }],
        granted: [{ extensionId: 'demo', permissions: ['notes.write'] }],
        requests: [{ id: 'r1', extensionId: 'demo', permission: 'notes.use', reason: 'use service' }],
    });
    const html = buildPermissionSectionHtml(rows, { openExtensions: new Set(['demo', 'removed']) });
    assert.match(html, /<details class="loom_permission_extension" data-permission-extension="demo" open>/);
    assert.match(html, /<details class="loom_permission_extension" data-permission-extension="loom-host">/);
    assert.match(html, /<summary tabindex="0">/);
    assert.match(html, /已授权 1\/2 · 待处理 1/);
    assert.match(html, /Demo Extension/);
    assert.match(html, /已启用/);
    assert.doesNotMatch(buildPermissionSectionHtml(rows), /data-permission-extension="demo" open/);
});

test('renders explicit toggle decisions and isolates batch actions from advanced rows', () => {
    const rows = summarizePermissions({
        capabilities, extensions: [{ id: 'demo', name: 'Demo' }],
        states: [{ id: 'demo', permissions: ['notes.use', 'manifest.only'] }],
        granted: [{ extensionId: 'demo', permissions: ['notes.use'] }],
    });
    const html = buildPermissionSectionHtml(rows);
    assert.match(html, new RegExp(`class="menu_button ${PERMISSION_TOGGLE_CLASS}"`));
    assert.match(html, /data-permission="notes.use" data-extension="demo" data-granted="true" aria-pressed="true"[^>]*>撤销<\/button>/);
    assert.match(html, /data-permission="manifest.only" data-extension="demo" data-granted="false" aria-pressed="false"[^>]*>授权<\/button>/);
    const [main, advanced] = html.split('<details class="loom_permission_advanced"');
    assert.match(main, /data-permission-batch="grant" data-extension="demo">授权所列权限/);
    assert.match(main, /data-permission-batch="revoke" data-extension="demo">撤销所列权限/);
    assert.doesNotMatch(main, /data-permission="host.settings.write"/);
    assert.match(advanced, /data-permission-advanced="demo"/);
    assert.match(advanced, /其他能力权限（高级）/);
    assert.match(advanced, /data-permission="host.settings.write"/);
    assert.doesNotMatch(advanced, /data-permission-batch=/);
});

test('renders the registered-extension empty state without inventing permissions', () => {
    assert.match(buildPermissionSectionHtml(), /没有已注册扩展可管理权限/);
    const noPermissions = buildPermissionSectionHtml(summarizePermissions({ extensions: [{ id: 'demo' }] }));
    assert.doesNotMatch(noPermissions, /data-permission-batch=/);
    assert.doesNotMatch(noPermissions, /data-permission=/);
    assert.match(noPermissions, /已授权 0\/0 · 待处理 0/);
});

test('escapes every dynamic text and attribute, including new group and advanced identifiers', () => {
    const row = {
        permission: '<script>"permission"</script>', granted: false, declared: true, requested: true,
        requestIds: ['r1'], reason: '<img onerror="run">', requiredBy: ['provider<a>:cap'],
    };
    const html = buildPermissionSectionHtml([{
        extensionId: '"quoted"', name: "'single'<b>", state: '<state>',
        permissions: [row], availablePermissions: [{ ...row, permission: '<advanced>' }],
    }], { openExtensions: ['"quoted"'] });
    assert.doesNotMatch(html, /<script>|<img|<b>|<state>/);
    assert.match(html, /data-permission-extension="&quot;quoted&quot;" open/);
    assert.match(html, /data-permission-advanced="&quot;quoted&quot;"/);
    assert.match(html, /&#39;single&#39;&lt;b&gt;/);
    assert.match(html, /&lt;script&gt;&quot;permission&quot;&lt;\/script&gt;/);
    assert.match(html, /&lt;img onerror=&quot;run&quot;&gt;/);
    assert.match(html, /provider&lt;a&gt;:cap/);
    assert.match(html, /&lt;state&gt;/);
});

test('counts actual grants including grant-only permissions and deduplicates pairs across both lists', () => {
    const rows = model({ granted: [
        { extensionId: 'demo', permissions: ['notes.use', 'grant.only', 'grant.only'] },
        { extensionId: 'demo', permissions: ['host.settings.write'] },
        { extensionId: 'loom-ui', permissions: ['notes.use'] },
    ] });
    assert.equal(countGranted(rows), 4);
    const duplicate = { permission: 'p.one', granted: true };
    assert.equal(countGranted([
        { extensionId: 'one', permissions: [duplicate, duplicate], availablePermissions: [duplicate, { permission: 'p.two', granted: true }] },
        { extensionId: 'one', permissions: [duplicate], availablePermissions: [] },
        { extensionId: 'two', permissions: [duplicate], availablePermissions: [{ permission: 'p.false', granted: false }] },
    ]), 3);
    assert.equal(countGranted(), 0);
});

test('summary and rendering leave input requests, manifests and grants unchanged', () => {
    const input = {
        capabilities, extensions,
        states: [{ id: 'demo', permissions: ['p.new'] }],
        requests: [{ id: 'r1', extensionId: 'demo', permission: 'p.asked', reason: 'please' }],
        granted: [{ extensionId: 'demo', permissions: ['p.old'] }],
    };
    const before = structuredClone(input);
    const rows = summarizePermissions(input);
    buildPermissionSectionHtml(rows);
    assert.deepEqual(input, before);
    assert.equal(findPermission(findGroup(rows, 'demo'), 'p.new').granted, false);
});

test('operator decision denies only matching open prompts before one final grant', () => {
    const calls = [];
    let held = false;
    const runtime = {
        listExtensions: () => [{ id: 'demo' }],
        listPermissionRequests: () => [
            { id: 'old-a', extensionId: 'demo', permission: 'p.one' },
            { id: 'other-permission', extensionId: 'demo', permission: 'p.two' },
            { id: 'other-owner', extensionId: 'other', permission: 'p.one' },
            { id: 'old-b', extensionId: 'demo', permission: 'p.one' },
        ],
        resolvePermissionRequest: (id, options) => calls.push(['resolve', id, options]),
        grantPermission: (owner, permission) => { calls.push(['grant', owner, permission]); held = true; },
        revokePermission: (owner, permission) => { calls.push(['revoke', owner, permission]); held = false; },
        checkPermission: () => held,
    };
    assert.equal(applyPermissionDecision(runtime, 'demo', 'p.one', true), true);
    assert.deepEqual(calls, [
        ['resolve', 'old-a', { approved: false }], ['resolve', 'old-b', { approved: false }], ['grant', 'demo', 'p.one'],
    ]);
});

test('operator rejects unregistered owners before mutating any runtime state', () => {
    const runtime = {
        listExtensions: () => [],
        listPermissionRequests: () => { assert.fail('must not inspect or resolve requests'); },
        grantPermission: () => { assert.fail('must not grant'); },
        revokePermission: () => { assert.fail('must not revoke'); },
    };
    assert.throws(() => applyPermissionDecision(runtime, 'missing', 'p.one', true), /未注册/);
});

test('real Core prompts cannot resurrect a revoked pair after an operator decision', async () => {
    const runtime = await import('../Loom%20Core/index.js?permission-ui-actions');
    runtime.registerExtension({ id: 'permission-ui-one', name: 'One' });
    runtime.registerExtension({ id: 'permission-ui-two', name: 'Two' });
    try {
        const old = runtime.requestPermission('permission-ui-one', 'p.one', { reason: 'first' });
        const otherPermission = runtime.requestPermission('permission-ui-one', 'p.two');
        const otherOwner = runtime.requestPermission('permission-ui-two', 'p.one');
        assert.equal(applyPermissionDecision(runtime, 'permission-ui-one', 'p.one', true), true);
        assert.equal(runtime.checkPermission('permission-ui-one', 'p.one'), true);
        assert.deepEqual(new Set(runtime.listPermissionRequests().map(request => request.id)), new Set([otherPermission.requestId, otherOwner.requestId]));
        assert.equal(runtime.resolvePermissionRequest(old.requestId, { approved: true }).status, 'unknown');
        assert.equal(applyPermissionDecision(runtime, 'permission-ui-one', 'p.one', false), false);
        assert.equal(runtime.resolvePermissionRequest(old.requestId, { approved: true }).status, 'unknown');
        assert.equal(runtime.checkPermission('permission-ui-one', 'p.one'), false);
        const pendingAgain = runtime.requestPermission('permission-ui-one', 'p.one');
        assert.equal(applyPermissionDecision(runtime, 'permission-ui-one', 'p.one', false), false);
        assert.equal(runtime.resolvePermissionRequest(pendingAgain.requestId, { approved: true }).status, 'unknown');
        assert.equal(runtime.checkPermission('permission-ui-one', 'p.one'), false);
        assert.equal(runtime.listPermissionRequests().length, 2, 'other pairs remain pending');
    } finally {
        runtime.unregisterExtension('permission-ui-one');
        runtime.unregisterExtension('permission-ui-two');
    }
});

test('exposes stable permission section and toggle names', () => {
    assert.equal(PERMISSION_SECTION_ID, 'loom_permissions');
    assert.equal(PERMISSION_TOGGLE_CLASS, 'loom_permission_toggle');
});
