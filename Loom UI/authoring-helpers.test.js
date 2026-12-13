import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { registerExtension, unregisterExtension } from '../Loom%20Core/index.js';
import { registerComponent, resetComponents } from './components.js';
import { BUILTIN_COMPONENTS } from './builtin-components.js';
import { createEvent, installDomFixture } from './dom-fixture.js';
import { createView, resetViews } from './views.js';
import { serializeNode, validateNode } from './view-tree.js';
import { nodes, paginate } from './authoring-helpers.js';

const stringBinding = (value = '') => ({ value, set() {} });
const booleanBinding = (value = false) => ({ value, set() {} });

test('nodes generate plain existing component trees and preserve explicit arguments', () => {
    const onClick = () => 'clicked';
    const child = nodes.button('Save', onClick, { label: 'ignored', variant: 'primary' });
    const children = Object.freeze([child]);
    const layoutProps = Object.freeze({ gap: 12 });
    const root = nodes.card('Settings', [nodes.column([nodes.row(children, layoutProps)])], {
        title: 'ignored', subtitle: 'Local draft',
    });
    assert.deepEqual(child, {
        component: 'button', props: { label: 'Save', variant: 'primary' }, on: { click: onClick },
    });
    assert.equal(root.component, 'card');
    assert.deepEqual(root.props, { title: 'Settings', subtitle: 'Local draft' });
    const row = root.children[0].children[0];
    assert.deepEqual(row.props, { gap: 12 });
    assert.notEqual(row.children, children);
    row.children.push(nodes.text('More', { text: 'ignored' }));
    assert.equal(children.length, 1);
    assert.equal(row.children[1].props.text, 'More');
    assert.ok(Object.isFrozen(nodes));
});

test('all helper options extract node keys without mutating component props', () => {
    const action = { pending: false, error: null, run: () => Promise.resolve({ ok: true }) };
    const factories = [
        p => nodes.text('Text', p), p => nodes.button('Button', () => {}, p),
        p => nodes.row([], p), p => nodes.column([], p), p => nodes.card('Card', [], p),
        p => nodes.input(stringBinding(), p), p => nodes.textarea(stringBinding(), p),
        p => nodes.toggle('Toggle', booleanBinding(), p), p => nodes.select([], stringBinding(), p),
        p => nodes.field('Field', nodes.input(stringBinding()), p),
        p => nodes.actionButton(action, { label: 'Run', ...p }), p => nodes.feedback(p),
    ];
    for (const factory of factories) {
        for (const key of ['stable', 0, 1.5]) {
            const props = Object.freeze({ key });
            const node = factory(props);
            assert.equal(node.key, key);
            assert.equal(Object.hasOwn(node.props, 'key'), false);
            assert.deepEqual(props, { key });
        }
        assert.equal(Object.hasOwn(factory({ key: undefined }), 'key'), false);
        for (const key of ['', null, true, {}, NaN, Infinity]) {
            assert.throws(() => factory({ key }), /Node key/);
        }
    }
});

test('all helper options extract presentation and copy style values', () => {
    const factories = [
        p => nodes.text('Text', p), p => nodes.button('Button', () => {}, p),
        p => nodes.row([], p), p => nodes.column([], p), p => nodes.card('Card', [], p),
        p => nodes.input(stringBinding(), p), p => nodes.textarea(stringBinding(), p),
        p => nodes.toggle('Toggle', booleanBinding(), p), p => nodes.select([], stringBinding(), p),
        p => nodes.field('Field', nodes.input(stringBinding()), p),
        p => nodes.actionButton({ pending: false, run() {} }, { label: 'Run', ...p }), p => nodes.feedback(p),
    ];
    for (const factory of factories) {
        const style = Object.freeze({ '--accent': 'red' });
        const node = factory({ className: 'custom', style });
        assert.equal(node.className, 'custom'); assert.deepEqual(node.style, style);
        assert.notEqual(node.style, style);
        assert.equal(Object.hasOwn(node.props, 'className'), false);
        assert.equal(Object.hasOwn(node.props, 'style'), false);
        assert.throws(() => factory({ style: { fontSize: '2px' } }), /CSS/);
    }
});

test('node helpers reject invalid structural inputs before generating nodes', () => {
    assert.throws(() => nodes.text({ message: 'unknown' }), /Text must be a string/);
    assert.throws(() => nodes.button('Save', undefined), /onClick must be a function/);
    assert.throws(() => nodes.row(null), /children must be an array/);
    assert.throws(() => nodes.column('text'), /children must be an array/);
    assert.throws(() => nodes.card('Card', {}), /children must be an array/);
    assert.throws(() => nodes.text('Text', []), /props must be an object/);
    assert.throws(() => nodes.field('Label', 'text'), /Field control/);
    assert.throws(() => nodes.field('Label', {}), /Field control/);
    assert.throws(() => nodes.select('option', stringBinding()), /options must be an array/);
});

test('text controls use string bindings and forward the native payload to set', () => {
    for (const create of [nodes.input, nodes.textarea, b => nodes.select(['one'], b)]) {
        const calls = [];
        const binding = {
            value: 'one',
            set(value) { assert.equal(this, binding); calls.push(value); return 'set-result'; },
        };
        const node = create(binding, { value: { wrong: true } });
        assert.equal(node.props.value, 'one');
        assert.deepEqual(Object.keys(node.on), ['change']);
        assert.equal(node.on.change({ payload: { value: 'two' } }), 'set-result');
        assert.deepEqual(calls, ['two']);
        assert.equal(binding.value, 'one', 'helpers do not own or mutate binding state');
    }
});

test('toggle binding uses checked rather than value and preserves false', () => {
    const received = [];
    const node = nodes.toggle('Enabled', { value: false, set: value => received.push(value) }, {
        checked: true, label: 'ignored',
    });
    assert.deepEqual(node.props, { label: 'Enabled', checked: false });
    node.on.change({ payload: { checked: true } });
    node.on.change({ payload: { checked: false } });
    assert.deepEqual(received, [true, false]);
});

test('bindings reject unknown values and setters without coercion', () => {
    for (const create of [nodes.input, nodes.textarea, b => nodes.select([], b)]) {
        for (const value of [undefined, null, 0, false, {}, [], new String('text')]) {
            assert.throws(() => create({ value, set() {} }), /Binding value must be a string/);
        }
        assert.throws(() => create({ value: '', set: undefined }), /Binding set must be a function/);
        assert.throws(() => create(null), /Binding must be an object/);
    }
    for (const value of [undefined, null, '', 0, {}, []]) {
        assert.throws(() => nodes.toggle('Enabled', { value, set() {} }), /Binding value must be a boolean/);
    }
});

test('binding handlers reject malformed payloads without writing unknown into state', () => {
    const received = [];
    for (const create of [nodes.input, nodes.textarea, b => nodes.select([], b)]) {
        const node = create({ value: '', set: value => received.push(value) });
        for (const envelope of [undefined, {}, { payload: {} }, { payload: { value: {} } }]) {
            assert.throws(() => node.on.change(envelope), /Binding event value must be a string/);
        }
    }
    const toggle = nodes.toggle('Flag', { value: false, set: value => received.push(value) });
    assert.throws(() => toggle.on.change({ payload: { value: true } }), /Binding event value/);
    assert.throws(() => toggle.on.change({ payload: { checked: 'true' } }), /Binding event value/);
    assert.deepEqual(received, []);
});

test('input and textarea select one event and omit helper event from props', () => {
    for (const create of [nodes.input, nodes.textarea]) {
        for (const event of ['change', 'input']) {
            const values = [];
            const props = Object.freeze({ key: 'editor', event, placeholder: 'Type' });
            const node = create({ value: '', set: value => values.push(value) }, props);
            assert.deepEqual(Object.keys(node.on), [event]);
            assert.deepEqual(node.props, { placeholder: 'Type', value: '' });
            node.on[event]({ payload: { value: 'typed' } });
            assert.deepEqual(values, ['typed']);
            assert.equal(props.event, event);
        }
        for (const event of ['blur', null, 0]) {
            assert.throws(() => create(stringBinding(), { event }), /Binding event must be/);
        }
    }
});

test('select copies the options list and uses existing string and value/label forms', () => {
    const options = Object.freeze(['one', Object.freeze({ value: 'two', label: 'Second' })]);
    const node = nodes.select(options, stringBinding('two'));
    assert.deepEqual(node.props, { options, value: 'two' });
    assert.notEqual(node.props.options, options);
    node.props.options.push('three');
    assert.equal(options.length, 2);
});

test('field creates exactly one control child with label hint and error props', () => {
    const control = nodes.input(stringBinding('draft'), { key: 'input' });
    const props = Object.freeze({ key: 'field', hint: '<b>Hint</b>', error: 'Required' });
    const node = nodes.field('Name', control, props);
    assert.deepEqual(node, {
        component: 'field', key: 'field', props: { label: 'Name', hint: '<b>Hint</b>', error: 'Required' },
        children: [control],
    });
    assert.equal(node.children[0], control);
});

test('actionButton delegates one run with no UI event argument or envelope side effects', async () => {
    const envelope = Object.freeze({ ok: false, error: { code: 'DENIED', message: 'Denied' } });
    const promise = Promise.resolve(envelope);
    let calls = 0;
    const action = Object.freeze({
        pending: false,
        get error() { throw new Error('must not inspect action.error'); },
        run(...args) { assert.equal(this, action); assert.deepEqual(args, []); calls += 1; return promise; },
    });
    const node = nodes.actionButton(action, { label: 'Save', variant: 'primary' });
    assert.deepEqual(node.props, { label: 'Save', disabled: false, variant: 'primary' });
    const result = node.on.click({ payload: { businessInput: 'not forwarded' } });
    assert.equal(result, promise);
    assert.equal(await result, envelope);
    assert.equal(calls, 1);
});

test('actionButton derives busy label and disabled state and guards a stale click', async () => {
    let pending = false;
    let calls = 0;
    let finish;
    const promise = new Promise(resolve => { finish = resolve; });
    const action = {
        get pending() { return pending; }, error: null,
        run() { calls += 1; pending = true; return promise; },
    };
    const options = Object.freeze({ label: 'Save', busyLabel: 'Saving', key: 'save' });
    const idle = nodes.actionButton(action, options);
    const first = idle.on.click();
    assert.equal(idle.on.click(), undefined, 'same retained handler checks current action.pending');
    const busy = nodes.actionButton(action, options);
    assert.deepEqual(busy.props, { label: 'Saving', disabled: true });
    assert.equal(busy.key, 'save');
    assert.equal(busy.on.click(), undefined);
    assert.equal(nodes.actionButton(action, { label: 'Save' }).props.label, 'Save');
    assert.equal(calls, 1);
    finish({ ok: true, data: 'saved' });
    await first;
});

test('explicitly disabled actionButton does not run or keep its own pending state', () => {
    let calls = 0;
    const action = { pending: false, error: null, run() { calls += 1; } };
    const node = nodes.actionButton(action, { label: 'Delete', disabled: true });
    assert.equal(node.props.disabled, true);
    assert.equal(node.on.click(), undefined);
    assert.equal(calls, 0);
    assert.equal(action.pending, false);
    assert.throws(() => nodes.actionButton({ ...action, pending: 'yes' }, { label: 'Run' }), /pending/);
    assert.throws(() => nodes.actionButton(action, { label: 'Run', disabled: 1 }), /disabled/);
});

test('feedback prioritizes pending then error then empty then message', () => {
    const base = { pending: true, error: new Error('Failure'), empty: true, message: 'Done',
        pendingMessage: 'Working', emptyMessage: 'No results', key: 'status' };
    const pending = nodes.feedback(base);
    assert.deepEqual(pending, { component: 'text', key: 'status', props: { text: 'Working', tone: 'muted' } });
    const error = nodes.feedback({ ...base, pending: false });
    assert.deepEqual(error.props, { text: 'Failure', tone: 'error' });
    assert.equal(nodes.feedback({ ...base, pending: false, error: null }).props.text, 'No results');
    assert.deepEqual(nodes.feedback({ ...base, pending: false, error: null, empty: false }).props, { text: 'Done' });
    assert.equal(nodes.feedback().props.text, '');
    assert.ok(nodes.feedback({ pending: true }).props.text.length > 0);
    assert.ok(nodes.feedback({ empty: true }).props.text.length > 0);
});

test('feedback displays plain error messages without coercing opaque values', () => {
    assert.equal(nodes.feedback({ error: { message: '<img src=x onerror=bad()>' } }).props.text,
        '<img src=x onerror=bad()>');
    assert.equal(nodes.feedback({ error: { message: { unknown: true } } }).props.text, '操作失败');
    assert.throws(() => nodes.feedback({ message: {} }), /message must be a string/);
    assert.throws(() => nodes.feedback({ error: 'unknown' }), /error must be an object/);
});

test('helpers serialize as ordinary nodes with key preserved and behaviour stripped', () => {
    const root = nodes.column([
        nodes.input(stringBinding('query'), { key: 'query', event: 'input' }),
        nodes.button('Search', () => {}, { key: 'search' }),
    ], { key: 'root', gap: 4 });
    assert.deepEqual(serializeNode(root), {
        component: 'column', props: { gap: 4 }, key: 'root', children: [
            { component: 'input', props: { value: 'query' }, key: 'query', children: [] },
            { component: 'button', props: { label: 'Search' }, key: 'search', children: [] },
        ],
    });
});

test('paginate defaults and computes full and partial pages without changing inputs', () => {
    const source = Object.freeze(Array.from({ length: 23 }, (_, index) => Object.freeze({ id: index + 1 })));
    const options = Object.freeze({ page: 2, pageSize: 10 });
    assert.deepEqual(paginate(source), {
        items: source.slice(0, 10), total: 23, page: 1, pages: 3, pageSize: 10, hasPrevious: false, hasNext: true,
    });
    assert.deepEqual(paginate(source, options), {
        items: source.slice(10, 20), total: 23, page: 2, pages: 3, pageSize: 10, hasPrevious: true, hasNext: true,
    });
    const last = paginate(source, { page: 3 });
    assert.deepEqual(last.items, source.slice(20));
    assert.equal(last.items[0], source[20]);
    assert.equal(last.hasPrevious, true);
    assert.equal(last.hasNext, false);
    last.items.push({ id: 24 });
    assert.equal(source.length, 23);
    assert.deepEqual(options, { page: 2, pageSize: 10 });
});

test('paginate clamps integer page requests and reports a consistent empty page', () => {
    for (const page of [Number.MIN_SAFE_INTEGER, -1, 0, 1]) {
        const result = paginate([1, 2, 3], { page, pageSize: 2 });
        assert.equal(result.page, 1);
        assert.deepEqual(result.items, [1, 2]);
    }
    const last = paginate([1, 2, 3], { page: Number.MAX_SAFE_INTEGER, pageSize: 2 });
    assert.equal(last.page, 2);
    assert.deepEqual(last.items, [3]);
    assert.deepEqual(paginate([], { page: 99, pageSize: 3 }), {
        items: [], total: 0, page: 1, pages: 1, pageSize: 3, hasPrevious: false, hasNext: false,
    });
    assert.equal(paginate([1, 2], { pageSize: 2 }).pages, 1);
    assert.equal(paginate([1], { pageSize: Number.MAX_SAFE_INTEGER }).page, 1);
});

test('paginate rejects non-array items invalid options and noninteger boundaries', () => {
    for (const value of [undefined, null, {}, 'abc', new Set([1])]) {
        assert.throws(() => paginate(value), /items must be an array/);
    }
    for (const options of [null, [], 'page']) assert.throws(() => paginate([], options), /options must be an object/);
    for (const page of [NaN, Infinity, -Infinity, 1.5, '2', null, true, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => paginate([], { page }), /page must be a safe integer/);
    }
    for (const pageSize of [0, -1, 0.5, NaN, Infinity, '10', null, true, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => paginate([], { pageSize }), /pageSize must be a positive safe integer/);
    }
});

describe('authoring nodes with the existing view engine', () => {
    const owner = 'authoring-helpers-test-owner';
    let dom;
    beforeEach(() => {
        dom = installDomFixture();
        registerExtension({ id: owner, name: 'Authoring Helpers Test Owner' });
        for (const component of BUILTIN_COMPONENTS) registerComponent(owner, component);
    });
    afterEach(() => {
        resetViews();
        unregisterExtension(owner);
        resetComponents();
        dom.uninstall();
    });

    test('constructors validate with built-in props and ordinary nodes remain compatible', () => {
        const root = nodes.card('Form', [nodes.column([
            nodes.text('Description', { tone: 'info' }),
            nodes.row([nodes.button('Save', () => {}), nodes.toggle('Enabled', booleanBinding())]),
            nodes.field('Name', nodes.input(stringBinding('draft')), { hint: 'Hint', error: '' }),
            nodes.textarea(stringBinding('Long text'), { rows: 8 }),
            nodes.select(['one', { value: 'two', label: 'Second' }], stringBinding('one')),
            { component: 'text', props: { text: 'Legacy node' } },
        ])]);
        const validated = validateNode(root);
        assert.equal(validated.children[0].children[2].component, 'field');
        const view = createView(owner, { root });
        assert.equal(view.element.querySelector('input.loom-input').value, 'draft');
        assert.equal(view.element.querySelector('textarea').value, 'Long text');
        assert.ok(view.element.textContent.includes('Legacy node'));
        assert.throws(() => validateNode(nodes.text('Text', { unknown: 'prop' })), /does not accept prop/);
    });

    test('native change bindings work for text select and checkbox with no eager set', () => {
        const calls = [];
        const root = nodes.column([
            nodes.input({ value: 'before', set: value => calls.push(['input', value]) }),
            nodes.textarea({ value: 'before', set: value => calls.push(['textarea', value]) }),
            nodes.select(['one', 'two'], { value: 'one', set: value => calls.push(['select', value]) }),
            nodes.toggle('Enabled', { value: false, set: value => calls.push(['toggle', value]) }),
        ]);
        const view = createView(owner, { root });
        assert.deepEqual(calls, []);
        for (const tag of ['input.loom-input', 'textarea', 'select']) {
            const control = view.element.querySelector(tag);
            control.value = tag === 'select' ? 'two' : 'edited';
            control.dispatchEvent(createEvent('input'));
            assert.deepEqual(calls, [], 'default change binding ignores live input');
        }
        for (const tag of ['input.loom-input', 'textarea', 'select']) {
            view.element.querySelector(tag).dispatchEvent(createEvent('change'));
        }
        const checkbox = view.element.querySelector('.loom-toggle input');
        checkbox.checked = true;
        checkbox.dispatchEvent(createEvent('change'));
        assert.deepEqual(calls, [['input', 'edited'], ['textarea', 'edited'], ['select', 'two'], ['toggle', true]]);
    });

    test('live text binding only writes once for input followed by native change', () => {
        for (const create of [nodes.input, nodes.textarea]) {
            const calls = [];
            const view = createView(owner, { root: create({ value: '', set: value => calls.push(value) }, { event: 'input' }) });
            view.element.value = 'typed';
            view.element.dispatchEvent(createEvent('input'));
            view.element.dispatchEvent(createEvent('change'));
            assert.deepEqual(calls, ['typed']);
        }
    });

    test('field and feedback render markup as literal text', () => {
        const markup = '<img src=x onerror=bad()>';
        const root = nodes.column([
            nodes.field(markup, nodes.input(stringBinding()), { hint: markup, error: markup }),
            nodes.feedback({ error: new Error(markup) }),
        ]);
        const view = createView(owner, { root });
        assert.equal(view.element.querySelector('img'), null);
        assert.ok(view.element.textContent.includes(markup));
        const input = view.element.querySelector('input');
        assert.equal(input.getAttribute('aria-invalid'), 'true');
        const label = view.element.querySelector('label');
        assert.equal(label.getAttribute('for'), input.id);
    });

    test('keyed generated controls reconcile through the existing engine', () => {
        const build = values => nodes.column(values.map(value => nodes.input(stringBinding(value), { key: value })));
        const view = createView(owner, { root: build(['one', 'two']) });
        const first = view.element.querySelectorAll('input')[0];
        first.focus();
        first.setSelectionRange(1, 2);
        view.reconcileRoot(build(['two', 'one']));
        const inputs = view.element.querySelectorAll('input');
        assert.equal(inputs[1], first);
        assert.equal(document.activeElement, first);
        assert.equal(first.selectionStart, 1);
        assert.equal(first.selectionEnd, 2);
        assert.equal(view.describe().children[1].key, 'one');
    });
});
