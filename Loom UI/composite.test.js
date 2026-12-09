import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerExtension, unregisterExtension } from '../Loom%20Core/index.js';
import { getComponent, listComponents, registerComponent, resetComponents, unregisterComponent } from './components.js';
import { BUILTIN_COMPONENTS } from './builtin-components.js';
import { describeCompositeComponent, exportCompositeComponent, importCompositeComponent, registerCompositeComponent, updateCompositeComponent } from './composite.js';
import { createView, listViews, resetViews } from './views.js';
import { createEvent, installDomFixture } from './dom-fixture.js';

const owner = 'composite-test-owner';
let dom;

beforeEach(() => {
    dom = installDomFixture();
    registerExtension({ id: owner, name: 'Composite Test Owner' });
    for (const component of BUILTIN_COMPONENTS) registerComponent(owner, component);
});

afterEach(() => {
    resetViews();
    unregisterExtension(owner);
    resetComponents();
    dom.uninstall();
});

test('a composite component renders its tree and keeps a stable identity', () => {
    const snapshot = registerCompositeComponent(owner, {
        id: 'greeting',
        name: 'Greeting',
        props: { name: { type: 'string', default: 'world' } },
        build: props => ({ component: 'text', props: { text: `Hello ${props.name}` } }),
    });

    assert.equal(snapshot.id, 'greeting');
    assert.equal(snapshot.container, true);
    assert.deepEqual(getComponent('greeting')?.props.map(prop => prop.name), ['name']);

    const view = createView(owner, { root: { component: 'greeting', props: { name: 'Loom' } } });
    assert.match(view.element.textContent, /Hello Loom/);
    assert.equal(view.element.dataset.composite, 'greeting');
});

test('updating a composite re-renders the nested view without leaking it', () => {
    registerCompositeComponent(owner, {
        id: 'greeting',
        name: 'Greeting',
        props: { name: { type: 'string', default: 'world' } },
        build: props => ({ component: 'text', props: { text: `Hello ${props.name}` } }),
    });
    const view = createView(owner, { root: { component: 'greeting', props: { name: 'Loom' } } });

    view.setProps([], { name: 'World' });
    assert.match(view.element.textContent, /Hello World/);
    assert.equal(view.element.children.length, 1, 'only one nested root remains');

    view.destroy();
    assert.equal(document.querySelectorAll('.loom-composite').length, 0);
});

test('a composite can nest other components and be used by another extension', () => {
    registerCompositeComponent(owner, {
        id: 'card-row',
        name: 'Card row',
        props: { label: { type: 'string', default: 'x' } },
        build: props => ({
            component: 'card',
            props: { title: props.label },
            children: [{ component: 'text', props: { text: 'body' } }],
        }),
    });

    registerExtension({ id: 'composite-consumer', name: 'Consumer' });
    try {
        const view = createView('composite-consumer', { root: { component: 'card-row', props: { label: 'Nested' } } });
        assert.match(view.element.textContent, /Nested/);
        assert.match(view.element.textContent, /body/);
        view.destroy();
    } finally {
        unregisterExtension('composite-consumer');
    }
});



test('build composites preserve input drafts, focus and consumer children on unrelated updates', () => {
    registerCompositeComponent(owner, {
        id: 'draft-card', name: 'Draft card',
        props: { title: { type: 'string', default: 'Before' } },
        build: props => ({
            component: 'card', props: { title: props.title },
            children: [{ component: 'input', key: 'editor', props: { value: 'saved' } }],
        }),
    });
    const view = createView(owner, { root: {
        component: 'draft-card', children: [{ component: 'text', props: { text: 'Consumer child' } }],
    } });
    const input = view.element.querySelector('input');
    const externalChild = view.element.children[1];
    const viewCount = listViews().length;
    input.value = 'unsaved draft';
    input.focus();
    input.setSelectionRange(2, 8);

    view.setProps([], { title: 'After' });

    assert.equal(view.element.querySelector('input'), input);
    assert.equal(input.value, 'unsaved draft');
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 8);
    assert.equal(view.element.children[1], externalChild);
    assert.match(view.element.textContent, /After/);
    assert.match(externalChild.textContent, /Consumer child/);
    assert.equal(listViews().length, viewCount);
});

test('build composite declared events reach the consumer and use its latest handler', () => {
    registerCompositeComponent(owner, {
        id: 'save-action', name: 'Save action', events: ['saved'],
        build: (props, context) => ({
            component: 'button', props: { label: 'Save' },
            on: { click: () => context.emit('saved', { value: 42 }) },
        }),
    });
    const received = [];
    const view = createView(owner, { root: {
        component: 'save-action', on: { saved: event => received.push(['old', event]) },
    } });
    const button = view.element.querySelector('button');
    button.dispatchEvent(createEvent('click'));
    view.reconcileRoot({ component: 'save-action', on: { saved: event => received.push(['new', event]) } });
    button.dispatchEvent(createEvent('click'));

    assert.deepEqual(received.map(([handler, event]) => [handler, event.payload]), [
        ['old', { value: 42 }], ['new', { value: 42 }],
    ]);
    assert.equal(received[0][1].viewId, view.id);
    assert.equal(received[0][1].extensionId, owner);
    assert.deepEqual(received[0][1].path, []);
});

test('declarative resources bind props, forward events and round-trip as editable JSON', () => {
    const definition = {
        id: 'resource-action', name: 'Resource action', description: 'Reusable action',
        props: { label: { type: 'string', default: 'Save' } }, events: ['saved'],
        structure: { component: 'button', bind: { label: 'label' }, on: { click: { emit: 'saved' } } },
    };
    registerCompositeComponent(owner, definition);
    definition.structure.bind.label = 'changed-after-registration';
    const exported = exportCompositeComponent('resource-action');
    assert.equal(exported.kind, 'loom.composite');
    assert.equal(exported.schemaVersion, 1);
    assert.equal(exported.structure.bind.label, 'label');
    assert.deepEqual(describeCompositeComponent('resource-action').editable, { structure: true, css: true });
    assert.deepEqual(describeCompositeComponent('resource-action').dependencies, ['button']);
    assert.equal(typeof exported.structure.on.click, 'object');
    importCompositeComponent(owner, JSON.parse(JSON.stringify(exported)), { id: 'resource-copy' });
    const events = [];
    const view = createView(owner, { root: {
        component: 'resource-copy', props: { label: 'Copied' }, on: { saved: event => events.push(event) },
    } });
    assert.equal(view.element.querySelector('button').textContent, 'Copied');
    view.element.querySelector('button').dispatchEvent(createEvent('click'));
    assert.deepEqual(events.map(event => event.payload), [{}]);
    assert.deepEqual(events[0].path, []);
    const snapshot = describeCompositeComponent('resource-action');
    snapshot.resource.structure.bind.label = 'mutated-snapshot';
    snapshot.props[0].default = 'Mutated';
    assert.deepEqual(exportCompositeComponent('resource-action'), exported);
    assert.equal(view.serialize().component, 'resource-copy');
    assert.equal(view.serialize().structure, undefined, 'ordinary views keep component references');
});

test('declarative references compose existing resources and local hooks stay outside JSON', () => {
    const called = [];
    registerCompositeComponent(owner, {
        id: 'hook-action', name: 'Hook action',
        props: { label: { type: 'string', default: 'First' } },
        hooks: { clicked: (event, props, context) => called.push([event.payload, props.label, context.extensionId]) },
        structure: { component: 'button', bind: { label: 'label' }, on: { click: { hook: 'clicked' } } },
    });
    registerCompositeComponent(owner, {
        id: 'hook-wrapper', name: 'Hook wrapper', structure: { component: 'hook-action' },
    });
    const nested = createView(owner, { root: { component: 'hook-wrapper' } });
    nested.element.querySelector('button').dispatchEvent(createEvent('click'));
    assert.deepEqual(called, [[{}, 'First', owner]]);
    const resource = exportCompositeComponent('hook-action');
    assert.equal(resource.hooks, undefined);
    assert.throws(() => importCompositeComponent(owner, resource, { id: 'missing-hook' }), /Missing local composite hook/);
    assert.equal(getComponent('missing-hook'), null);
    importCompositeComponent(owner, resource, { id: 'rebound-hook', hooks: {
        clicked: (event, props) => called.push([event.payload, props.label, 'rebound']),
    } });
    const view = createView(owner, { root: { component: 'rebound-hook' } });
    view.setProps([], { label: 'Latest' });
    view.element.querySelector('button').dispatchEvent(createEvent('click'));
    assert.deepEqual(called[1], [{}, 'Latest', 'rebound']);
});

test('component inspection cannot mutate composite defaults or new instances', () => {
    const seen = [];
    registerComponent(owner, {
        id: 'default-reader', name: 'Default reader', props: { value: 'object' },
        mount: props => { seen.push(props.value); return document.createElement('div'); },
    });
    const registered = registerCompositeComponent(owner, {
        id: 'snapshot-default', name: 'Snapshot default',
        props: { data: { type: 'object', default: { list: ['original'] } } },
        structure: { component: 'default-reader', bind: { value: 'data' } },
    });

    registered.props[0].default.list.push('registration snapshot mutation');
    const listed = listComponents(owner).find(component => component.id === 'snapshot-default');
    listed.props[0].default.list.push('list snapshot mutation');
    assert.deepEqual(exportCompositeComponent('snapshot-default').props.data.default, { list: ['original'] });

    createView(owner, { root: { component: 'snapshot-default' } });
    createView(owner, { root: { component: 'snapshot-default' } });
    assert.notEqual(seen[0], seen[1]);
    seen[0].list.push('instance mutation');
    assert.deepEqual(seen[1], { list: ['original'] });
    assert.deepEqual(exportCompositeComponent('snapshot-default').props.data.default, { list: ['original'] });
});

test('resource edits update mounted instances while retaining unchanged drafts and independent values', () => {
    const seen = [];
    registerComponent(owner, {
        id: 'object-reader', name: 'Object reader', props: { value: 'object' },
        mount: props => { seen.push(props.value); return document.createElement('div'); },
    });
    registerCompositeComponent(owner, {
        id: 'editable-card', name: 'Editable card',
        props: { data: { type: 'object', default: { list: ['a'] } } },
        structure: { component: 'card', props: { title: 'Before' }, children: [
            { component: 'input', key: 'draft', props: { value: 'saved' } },
            { component: 'object-reader', key: 'object', bind: { value: 'data' } },
        ] },
    });
    const first = createView(owner, { root: { component: 'editable-card' } });
    const second = createView(owner, { root: { component: 'editable-card' } });
    assert.notEqual(seen[0], seen[1]);
    seen[0].list.push('instance-local');
    assert.deepEqual(seen[1], { list: ['a'] });
    assert.deepEqual(exportCompositeComponent('editable-card').props.data.default, { list: ['a'] });
    const inputs = [first, second].map(view => view.element.querySelector('input'));
    inputs[0].value = 'draft one';
    inputs[1].value = 'draft two';
    inputs[0].focus();
    inputs[0].setSelectionRange(1, 4);
    const edited = exportCompositeComponent('editable-card').structure;
    edited.props.title = 'After';
    const result = updateCompositeComponent(owner, 'editable-card', { structure: edited });
    assert.equal(result.resource.structure.props.title, 'After');
    assert.equal(first.element.querySelector('input'), inputs[0]);
    assert.equal(second.element.querySelector('input'), inputs[1]);
    assert.equal(inputs[0].value, 'draft one');
    assert.equal(inputs[1].value, 'draft two');
    assert.equal(document.activeElement, inputs[0]);
    assert.equal(inputs[0].selectionStart, 1);
    assert.equal(inputs[0].selectionEnd, 4);
    assert.match(first.element.textContent, /After/);
    assert.match(second.element.textContent, /After/);
});

test('invalid edits and circular references leave previous definitions and mounted views usable', () => {
    registerCompositeComponent(owner, {
        id: 'editable', name: 'Editable', structure: { component: 'text', props: { text: 'Good' } },
    });
    registerCompositeComponent(owner, {
        id: 'dependent', name: 'Dependent', structure: { component: 'editable' },
    });
    const view = createView(owner, { root: { component: 'editable' } });
    const prior = exportCompositeComponent('editable');
    const priorElement = view.element.firstChild;
    assert.throws(() => updateCompositeComponent(owner, 'editable', { structure: { component: 'dependent' } }), /Circular composite reference/);
    assert.throws(() => updateCompositeComponent(owner, 'editable', { structure: { component: 'unknown-component' } }), /Unknown component/);
    assert.throws(() => updateCompositeComponent('other-owner', 'editable', { css: '' }), /Only the owning extension/);
    assert.throws(() => updateCompositeComponent(owner, 'editable', { events: ['changed'] }), /unsupported field/);
    assert.deepEqual(exportCompositeComponent('editable'), prior);
    assert.equal(view.element.firstChild, priorElement);
    assert.match(view.element.textContent, /Good/);
    updateCompositeComponent(owner, 'editable', { structure: { component: 'text', props: { text: 'Still usable' } } });
    assert.match(view.element.textContent, /Still usable/);
});

test('a throwing live update rolls back every touched instance before committing the definition', () => {
    registerComponent(owner, {
        id: 'fragile-text', name: 'Fragile text', props: { text: 'string', reject: 'boolean' },
        mount: props => { const element = document.createElement('div'); element.textContent = props.text; return element; },
        update: (element, props) => {
            if (props.reject && props.text === 'After') throw new Error('intentional update failure');
            element.textContent = props.text;
        },
    });
    registerCompositeComponent(owner, {
        id: 'rollback-card', name: 'Rollback card', props: { reject: { type: 'boolean', default: false } },
        structure: { component: 'fragile-text', props: { text: 'Before' }, bind: { reject: 'reject' } },
    });
    const first = createView(owner, { root: { component: 'rollback-card' } });
    const second = createView(owner, { root: { component: 'rollback-card', props: { reject: true } } });
    const before = exportCompositeComponent('rollback-card');
    assert.throws(() => updateCompositeComponent(owner, 'rollback-card', { structure: {
        component: 'fragile-text', props: { text: 'After' }, bind: { reject: 'reject' },
    } }), /intentional update failure/);
    assert.deepEqual(exportCompositeComponent('rollback-card'), before);
    assert.match(first.element.textContent, /Before/);
    assert.match(second.element.textContent, /Before/);
    assert.equal(listViews().length, 4);
});

test('a later instance failure preserves earlier replaced editors and their drafts', () => {
    registerComponent(owner, {
        id: 'batch-fragile', name: 'Batch fragile', props: { text: 'string', reject: 'boolean' },
        mount: props => { const element = document.createElement('div'); element.textContent = props.text; return element; },
        update: (element, props) => {
            if (props.reject && props.text === 'After') throw new Error('later instance rejected update');
            element.textContent = props.text;
        },
    });
    registerCompositeComponent(owner, {
        id: 'batch-card', name: 'Batch card', props: { reject: { type: 'boolean', default: false } },
        structure: { component: 'card', children: [
            { component: 'input', key: 'editor', props: { value: 'saved' } },
            { component: 'batch-fragile', key: 'fragile', props: { text: 'Before' }, bind: { reject: 'reject' } },
        ] },
    });
    const first = createView(owner, { root: { component: 'batch-card' } });
    const second = createView(owner, { root: { component: 'batch-card', props: { reject: true } } });
    const inputs = [first, second].map(view => view.element.querySelector('input'));
    inputs[0].value = 'unsaved first';
    inputs[1].value = 'unsaved second';
    inputs[0].focus();
    inputs[0].setSelectionRange(1, 6);
    const before = exportCompositeComponent('batch-card');
    assert.throws(() => updateCompositeComponent(owner, 'batch-card', { structure: {
        component: 'card', children: [
            { component: 'textarea', key: 'editor', props: { value: 'saved' } },
            { component: 'batch-fragile', key: 'fragile', props: { text: 'After' }, bind: { reject: 'reject' } },
        ],
    } }), /later instance rejected update/);
    assert.deepEqual(exportCompositeComponent('batch-card'), before);
    assert.equal(first.element.querySelector('input'), inputs[0]);
    assert.equal(second.element.querySelector('input'), inputs[1]);
    assert.equal(inputs[0].value, 'unsaved first');
    assert.equal(inputs[1].value, 'unsaved second');
    assert.equal(document.activeElement, inputs[0]);
    assert.equal(inputs[0].selectionStart, 1);
    assert.equal(inputs[0].selectionEnd, 6);
    assert.equal(document.querySelectorAll('textarea').length, 0);
    assert.equal(listViews().length, 4);
});

test('failed declarative registration and imports do not partially register executable data', () => {
    const register = (id, structure, extra = {}) => registerCompositeComponent(owner, { id, name: id, structure, ...extra });
    registerComponent(owner, {
        id: 'opaque-default-child', name: 'Opaque default child',
        props: { data: { type: 'object', default: { callback: () => {} } } },
        mount: () => document.createElement('div'),
    });
    assert.throws(() => register('opaque-default-resource', { component: 'opaque-default-child' }), /only JSON values/);
    assert.equal(getComponent('opaque-default-resource'), null);
    assert.throws(() => register('unknown', { component: 'missing' }), /Unknown component/);
    assert.throws(() => register('self', { component: 'self' }), /Circular composite reference/);
    assert.throws(() => register('bad-bind', { component: 'button', bind: { label: 'unknown' } }), /undeclared composite prop/);
    assert.throws(() => register('bad-type', { component: 'button', bind: { label: 'value' } }, { props: { value: 'number' } }), /incompatible prop types/);
    assert.throws(() => register('bad-event', { component: 'button', props: { label: 'Click' }, on: { click: { emit: 'unknown' } } }), /does not emit event/);
    assert.throws(() => register('function-data', { component: 'button', on: { click: () => {} } }), /only JSON values/);
    assert.throws(() => register('danger-data', JSON.parse('{"component":"text","props":{"constructor":"x"}}')), /forbidden key/);
    const circular = { component: 'card', children: [] };
    circular.children.push(circular);
    assert.throws(() => register('circular-data', circular), /circular JSON reference/);
    assert.throws(() => register('sparse-array', { component: 'card', children: Array(1) }), /dense JSON array/);
    const overflowArray = Array(1);
    overflowArray['4294967295'] = 'extra';
    assert.throws(() => register('overflow-array', { component: 'card', children: overflowArray }), /JSON array without extra fields/);
    const accessor = { component: 'text' };
    let getterCalls = 0;
    Object.defineProperty(accessor, 'props', { enumerable: true, get: () => { getterCalls += 1; return {}; } });
    assert.throws(() => register('accessor-data', accessor), /enumerable data property/);
    assert.equal(getterCalls, 0);
    assert.throws(() => importCompositeComponent(owner, { kind: 'loom.composite', schemaVersion: 2, id: 'future', structure: { component: 'text' } }), /Unsupported composite resource/);
    assert.equal(getComponent('future'), null);
    for (const id of ['unknown', 'self', 'bad-bind', 'bad-type', 'bad-event', 'function-data', 'danger-data', 'circular-data', 'sparse-array', 'overflow-array', 'accessor-data']) {
        assert.equal(getComponent(id), null);
    }
});

test('builder descriptions remain compatible but cannot be exported as declarative resources', () => {
    const callback = () => 'local callback';
    const registered = registerCompositeComponent(owner, {
        id: 'opaque-default', name: 'Opaque default',
        props: { data: { type: 'object', default: { callback } } },
        build: props => ({ component: 'text', props: { text: props.data.callback() } }),
    });
    assert.equal(registered.props[0].default.callback, callback);
    assert.match(createView(owner, { root: { component: 'opaque-default' } }).element.textContent, /local callback/);
    registerCompositeComponent(owner, {
        id: 'opaque', name: 'Opaque', events: ['done'], build: () => ({ component: 'text' }),
    });
    assert.equal(describeCompositeComponent('opaque').mode, 'build');
    assert.deepEqual(describeCompositeComponent('opaque').editable, { structure: false, css: true });
    assert.equal(describeCompositeComponent('opaque').resource, null);
    assert.deepEqual(getComponent('opaque').events, ['done']);
    assert.throws(() => exportCompositeComponent('opaque'), /Cannot export/);
    assert.throws(() => updateCompositeComponent(owner, 'opaque', { structure: { component: 'text' } }), /no editable structure/);
    unregisterComponent('opaque');
    registerComponent(owner, { id: 'opaque', name: 'Replacement', mount: () => document.createElement('div') });
    assert.equal(describeCompositeComponent('opaque'), null, 'a reused registry id cannot expose stale resources');
});

test('nested mount callbacks run after connection and provider unload disposes consumer instances', () => {
    const mounted = [];
    let cleaned = 0;
    registerComponent(owner, {
        id: 'lifecycle-child', name: 'Lifecycle child',
        mount: (props, context) => {
            const element = document.createElement('div');
            context.onMount(() => mounted.push(element.isConnected));
            context.onCleanup(() => { cleaned += 1; });
            return element;
        },
    });
    registerCompositeComponent(owner, {
        id: 'lifecycle-composite', name: 'Lifecycle composite', structure: { component: 'lifecycle-child' },
    });
    registerExtension({ id: 'lifecycle-consumer', name: 'Lifecycle consumer' });
    try {
        const view = createView('lifecycle-consumer', { root: { component: 'lifecycle-composite' } });
        assert.deepEqual(mounted, [true]);
        assert.equal(listViews().length, 2);
        assert.ok(view.element.hasAttribute('data-loom-scope'));
        unregisterExtension(owner);
        assert.equal(cleaned, 1);
        assert.equal(listViews().length, 1);
        assert.equal(view.element.hasAttribute('data-loom-scope'), false);
        assert.equal(view.element.children.length, 0);
        view.destroy();
        assert.equal(cleaned, 1, 'provider and consumer cleanup are idempotent');
    } finally {
        unregisterExtension('lifecycle-consumer');
    }
});

test('failed nested mount cleans partial views and scope markers', () => {
    let cleaned = 0;
    registerComponent(owner, {
        id: 'failed-child', name: 'Failed child',
        mount: (props, context) => {
            context.onCleanup(() => { cleaned += 1; });
            throw new Error('intentional mount failure');
        },
    });
    registerCompositeComponent(owner, {
        id: 'failed-composite', name: 'Failed composite', structure: { component: 'failed-child' },
    });
    assert.throws(() => createView(owner, { root: { component: 'failed-composite' } }), /intentional mount failure/);
    assert.equal(cleaned, 1);
    assert.deepEqual(listViews(), []);
    assert.equal(document.querySelectorAll('[data-loom-scope]').length, 0);
});

test('composite definitions are validated', () => {
    assert.throws(() => registerCompositeComponent(owner, { id: 'no-build', name: 'X' }), /build must be a function/);
    assert.throws(() => registerCompositeComponent(owner, null), /definition must be an object/);
    // Duplicate component ids are still refused by the component registry.
    registerComponent(owner, { id: 'taken', name: 'Taken', mount: () => document.createElement('div') });
    assert.throws(() => registerCompositeComponent(owner, {
        id: 'taken', name: 'Taken twice', build: () => ({ component: 'text', props: { text: 'x' } }),
    }), /already registered/);
});
