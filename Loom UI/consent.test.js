import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CONSENT_CONTAINER_ID,
    CONSENT_VIEW_ID,
    buildConsentNodes,
    describeContract,
    summarizeRequests,
} from './consent.js';

const extensions = [
    { id: 'demo', name: 'Demo Extension' },
    { id: 'loom-host', name: 'Loom Host Adapter' },
];
const capabilities = [
    { extensionId: 'loom-host', id: 'settings.set', permissions: ['host.settings.write'] },
    { extensionId: 'loom-host', id: 'settings.remove', permissions: ['host.settings.write'] },
    { extensionId: 'loom-host', id: 'chat.messages', permissions: ['host.chat.read'] },
];

const requests = [
    { id: 'perm-2', extensionId: 'demo', permission: 'host.chat.read', reason: '读取聊天上下文' },
    { id: 'perm-1', extensionId: 'demo', permission: 'host.settings.write', reason: '' },
];

test('summarizes requests with extension names and the capabilities that declare them', () => {
    const summaries = summarizeRequests({ requests, extensions, capabilities });

    assert.deepEqual(summaries.map(summary => summary.id), ['perm-2', 'perm-1']);
    assert.deepEqual(summaries[0].declaredBy, ['loom-host:chat.messages']);
    assert.deepEqual(summaries[0].contracts, [{
        id: 'loom-host:chat.messages',
        input: '无',
        output: '无',
    }], 'capabilities without declared contracts report 无');
    assert.equal(summaries[0].extensionId, 'demo');
    assert.equal(summaries[0].extensionName, 'Demo Extension');
    assert.equal(summaries[0].permission, 'host.chat.read');
    assert.equal(summaries[0].reason, '读取聊天上下文');
    assert.deepEqual(summaries[1].declaredBy, ['loom-host:settings.remove', 'loom-host:settings.set']);
    assert.equal(summaries[1].reason, '');
});

test('consent explains capabilities that require service access permissions without duplicate declarations', () => {
    const summaries = summarizeRequests({
        requests: [{ id: 'service-request', extensionId: 'demo', permission: 'p.use' }],
        extensions,
        capabilities: [{ extensionId: 'service', id: 'run',
            permissions: ['p.use'], servicePermissions: ['p.use'],
            input: { type: 'string' }, output: { type: 'number' } }],
    });
    assert.deepEqual(summaries[0].declaredBy, ['service:run']);
    assert.deepEqual(summaries[0].contracts, [{ id: 'service:run', input: 'string', output: 'number' }]);
});

test('describes capability contracts compactly', () => {
    assert.equal(describeContract(null), '无');
    assert.equal(describeContract({ type: 'null' }), 'null');
    assert.equal(describeContract({ type: 'array', items: { type: 'string' } }), '数组<string>');
    assert.equal(describeContract({
        type: 'object',
        required: ['name', 'uid'],
        properties: { name: { type: 'string' }, uid: { type: 'string' } },
    }), '{ name, uid }');
    assert.equal(describeContract({
        type: 'object',
        required: ['a', 'b', 'c', 'd', 'e'],
        properties: { a: {}, b: {}, c: {}, d: {}, e: {} },
    }), '{ a, b, c, d, +1 }', 'long required lists are truncated');
    assert.equal(describeContract({ type: 'object', properties: { key: { type: 'string' } } }), '{ key }');
    assert.equal(describeContract({ type: 'object' }), '空对象');
    assert.equal(describeContract({ type: 'string', enum: ['a'] }), 'string 枚举');
    assert.equal(describeContract({ type: ['string', 'null'] }), 'string|null');
});

test('falls back to the extension id and flags undeclared permissions', () => {
    const summaries = summarizeRequests({
        requests: [{ id: 'perm-9', extensionId: 'ghost', permission: 'demo.custom' }],
        extensions,
        capabilities,
    });
    assert.equal(summaries[0].extensionName, 'ghost');
    assert.deepEqual(summaries[0].declaredBy, []);

    assert.equal(buildConsentNodes(summaries, {}).props.subtitle,
        '1 个扩展 · 1 项待处理。新权限保持关闭，请按需授权。');
});

test('sorts requests so the prompt order is stable', () => {
    const summaries = summarizeRequests({
        requests: [
            { id: 'a', extensionId: 'loom-host', permission: 'host.chat.read' },
            { id: 'b', extensionId: 'demo', permission: 'host.settings.write' },
            { id: 'c', extensionId: 'demo', permission: 'host.chat.read' },
        ],
        extensions,
        capabilities,
    });
    assert.deepEqual(summaries.map(summary => summary.id), ['c', 'b', 'a']);
});

test('builds nothing when there is nothing to ask', () => {
    assert.equal(buildConsentNodes([], {}), null);
    assert.equal(buildConsentNodes(), null);
});

test('builds one compact management entry per extension without granting inline', () => {
    const summaries = summarizeRequests({ requests, extensions, capabilities });
    const nodes = buildConsentNodes(summaries, {});
    assert.equal(nodes.component, 'card');
    assert.match(nodes.props.title, /权限请求/);
    assert.match(nodes.props.subtitle, /1 个扩展 · 2 项待处理/);
    assert.equal(nodes.children.length, 1);
    const buttons = nodes.children[0].children[1].children;
    assert.deepEqual(buttons.map(node => node.props.label), ['管理权限', '暂不授权']);
    assert.match(nodes.children[0].children[0].props.text, /Demo Extension · 2 项未授权/);
});

test('management targets the extension and denial retires only its grouped requests', () => {
    const summaries = summarizeRequests({ requests, extensions, capabilities });
    const reviewed = [], denied = [];
    const nodes = buildConsentNodes(summaries, {
        review: extensionId => reviewed.push(extensionId),
        deny: requestIds => denied.push(requestIds),
    });
    const buttons = nodes.children[0].children[1].children;
    buttons[0].on.click();
    buttons[1].on.click();
    assert.deepEqual(reviewed, ['demo']);
    assert.deepEqual(denied, [['perm-2', 'perm-1']]);
});

test('a long request queue stays bounded and links to all extension groups', () => {
    const summaries = Array.from({ length: 12 }, (_, index) => ({
        id: `req-${index}`, extensionId: `ext-${index}`, extensionName: `Ext ${index}`,
    }));
    const reviewed = [];
    const nodes = buildConsentNodes(summaries, { review: id => reviewed.push(id) });
    assert.equal(nodes.children.length, 4, 'three groups and one all-extensions action');
    assert.match(nodes.props.subtitle, /12 个扩展 · 12 项待处理/);
    assert.equal(nodes.children[3].props.label, '查看全部 12 个扩展');
    nodes.children[3].on.click();
    assert.deepEqual(reviewed, [null]);
});

test('missing review and denial handlers do not throw or grant', () => {
    const nodes = buildConsentNodes(summarizeRequests({ requests, extensions, capabilities }));
    for (const button of nodes.children[0].children[1].children) {
        assert.doesNotThrow(() => button.on.click());
    }
});

test('exposes stable ids for the container and the view', () => {
    assert.equal(CONSENT_CONTAINER_ID, 'loom_consent');
    assert.equal(CONSENT_VIEW_ID, 'loom-consent');
});
