import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerExtension, unregisterExtension } from '../Loom%20Core/index.js';
import { registerComponent, resetComponents } from './components.js';
import { BUILTIN_COMPONENTS } from './builtin-components.js';
import { createEvent, installDomFixture } from './dom-fixture.js';
import {
    createView,
    createViewFromSerialized,
    listViews,
    resetViews,
    serializeView,
    withViewTransaction,
} from './views.js';

const owner = 'views-test-owner';

let dom;
let counterUpdates = 0;
let lifecycleLog = [];

function registerTestComponents() {
    for (const component of BUILTIN_COMPONENTS) registerComponent(owner, component);
    registerComponent(owner, {
        id: 'counter',
        name: 'Counter',
        props: {
            value: { type: 'number', default: 0 },
            label: { type: 'string', default: '' },
        },
        mount: props => {
            const element = document.createElement('div');
            element.className = 'counter';
            element.textContent = `${props.label}:${props.value}`;
            return element;
        },
        update: (element, props) => {
            counterUpdates += 1;
            element.textContent = `${props.label}:${props.value}`;
        },
    });
    // Deliberately declares no update, to exercise the rebuild fallback.
    registerComponent(owner, {
        id: 'plainbox',
        name: 'Plain box',
        props: { label: { type: 'string', default: '' } },
        mount: props => {
            const element = document.createElement('div');
            element.className = 'plainbox';
            element.textContent = props.label;
            return element;
        },
    });
    // Lifecycle probe: records cleanup/unmount calls with its label.
    registerComponent(owner, {
        id: 'lifecycle',
        name: 'Lifecycle probe',
        container: true,
        props: { label: { type: 'string', default: '' } },
        mount: (props, context) => {
            const element = document.createElement('div');
            element.className = 'lifecycle';
            element.textContent = props.label;
            context.onCleanup(() => { lifecycleLog.push(`cleanup:${props.label}`); });
            context.onCleanup(() => { lifecycleLog.push(`cleanup2:${props.label}`); });
            return element;
        },
        update: (element, props) => { element.textContent = props.label; },
        unmount: (element, props) => { lifecycleLog.push(`unmount:${props.label}`); },
    });
}

beforeEach(() => {
    dom = installDomFixture();
    counterUpdates = 0;
    lifecycleLog = [];
    registerExtension({ id: owner, name: 'Views Test Owner' });
    registerTestComponents();
});

afterEach(() => {
    resetViews();
    unregisterExtension(owner);
    resetComponents();
    dom.uninstall();
});

test('setProps updates a component in place instead of rebuilding the tree', () => {
    const view = createView(owner, {
        id: 'v-update',
        root: {
            component: 'column',
            props: { gap: 4 },
            children: [
                { component: 'counter', props: { value: 1, label: 'n' } },
                { component: 'counter', props: { value: 2, label: 'n' } },
            ],
        },
    });

    const root = view.element;
    const first = root.children[0];
    const second = root.children[1];

    view.setProps([0], { value: 9 });

    assert.equal(counterUpdates, 1, 'the declared update ran exactly once');
    assert.equal(view.element, root, 'the view root was not replaced');
    assert.equal(root.children[0], first, 'the updated element was not replaced');
    assert.equal(root.children[1], second, 'sibling elements were not touched');
    assert.equal(first.textContent, 'n:9');
    assert.deepEqual(view.describe().children[0].props, { value: 9, label: 'n' });
});

test('setProps keeps event handlers usable after an in-place update', () => {
    let clicks = 0;
    const view = createView(owner, {
        id: 'v-update-events',
        root: {
            component: 'button',
            props: { label: 'Before' },
            on: { click: () => { clicks += 1; } },
        },
    });

    view.setProps([], { label: 'After' });
    assert.equal(view.element.textContent, 'After');
    view.element.dispatchEvent(createEvent('click'));
    assert.equal(clicks, 1, 'the original handler survived the local update');
});

test('setProps falls back to rebuilding only the affected subtree', () => {
    const view = createView(owner, {
        id: 'v-fallback',
        root: {
            component: 'column',
            children: [{ component: 'plainbox', props: { label: 'a' } }],
        },
    });

    const previousRoot = view.element;
    const previousChild = previousRoot.children[0];

    view.setProps([0], { label: 'b' });

    assert.equal(view.element, previousRoot, 'the root element is preserved');
    assert.notEqual(view.element.children[0], previousChild, 'only the target subtree was rebuilt');
    assert.equal(view.element.children[0].textContent, 'b');
    assert.equal(view.describe().children[0].props.label, 'b');
});

test('a subtree rebuild leaves sibling state untouched', () => {
    const view = createView(owner, {
        id: 'v-focus',
        root: {
            component: 'column',
            children: [
                { component: 'input', props: { value: 'abcdef' } },
                { component: 'plainbox', props: { label: 'a' } },
            ],
        },
    });

    const input = view.element.children[0];
    input.focus();
    input.setSelectionRange(2, 5);

    // plainbox has no update: only its own element is replaced.
    view.setProps([1], { label: 'b' });

    assert.equal(view.element.children[0], input, 'the sibling input was not rebuilt');
    assert.equal(globalThis.document.activeElement, input, 'focus stayed in the untouched sibling');
    assert.equal(input.selectionStart, 2);
    assert.equal(view.element.children[1].textContent, 'b');
});

test('setRoot preserves focus, selection and scroll offsets across the rebuild', () => {
    const view = createView(owner, {
        id: 'v-focus-root',
        root: {
            component: 'column',
            children: [
                { component: 'input', props: { value: 'abcdef' } },
                { component: 'plainbox', props: { label: 'a' } },
            ],
        },
    });

    const input = view.element.children[0];
    input.focus();
    input.setSelectionRange(2, 5);
    view.element.scrollTop = 42;
    dom.fixture.window.scrollX = 7;
    dom.fixture.window.scrollY = 180;

    view.setRoot({
        component: 'column',
        children: [
            { component: 'input', props: { value: 'abcdef' } },
            { component: 'plainbox', props: { label: 'a' } },
        ],
    });

    const rebuilt = view.element;
    const rebuiltInput = rebuilt.children[0];
    assert.notEqual(rebuiltInput, input, 'the input element was rebuilt');
    assert.equal(globalThis.document.activeElement, rebuiltInput, 'focus followed the equivalent node');
    assert.equal(rebuiltInput.selectionStart, 2);
    assert.equal(rebuiltInput.selectionEnd, 5);
    assert.equal(rebuilt.scrollTop, 42, 'the scroll offset of the rebuilt root was restored');
    assert.equal(dom.fixture.window.scrollX, 7, 'page scroll was not thrown away');
    assert.equal(dom.fixture.window.scrollY, 180, 'page scroll was not thrown away');
});

test('serializeView drops handlers and round-trips through JSON', () => {
    let clicks = 0;
    const view = createView(owner, {
        id: 'v-source',
        root: {
            component: 'card',
            props: { title: 'Panel' },
            children: [
                'shorthand child',
                {
                    component: 'row',
                    props: { gap: 4 },
                    children: [{ component: 'counter', props: { value: 3, label: 'n' } }],
                },
                {
                    component: 'button',
                    props: { label: 'Go' },
                    on: { click: () => { clicks += 1; } },
                },
            ],
        },
    });

    const serialized = serializeView('v-source');
    assert.deepEqual(serialized, view.describe(), 'serialization matches describe() structure');
    assert.deepEqual(serialized, view.serialize(), 'the view handle exposes the same data');
    assert.equal(JSON.stringify(serialized).includes('"on"'), false, 'handlers are dropped');
    assert.deepEqual(JSON.parse(JSON.stringify(serialized)), serialized, 'output is JSON-safe');
    assert.equal(serialized.children[0].component, 'text', 'string shorthand becomes a text node');

    // Mutating the serialized copy must not mutate the mounted tree.
    serialized.children[0].props.text = 'changed';
    assert.equal(view.describe().children[0].props.text, 'shorthand child');

    const raw = JSON.parse(JSON.stringify(serializeView('v-source')));
    const copy = createViewFromSerialized(owner, raw, { id: 'v-copy' });
    assert.deepEqual(copy.describe(), view.describe(), 'the remounted view is structurally equivalent');
    assert.equal(copy.element.dataset.loomComponent, 'card');

    // The copy has no handlers: clicking it is a no-op instead of calling the original.
    copy.element.querySelector('.loom-button').dispatchEvent(createEvent('click'));
    assert.equal(clicks, 0);
    view.element.querySelector('.loom-button').dispatchEvent(createEvent('click'));
    assert.equal(clicks, 1, 'the original view kept its handler');
});

test('createViewFromSerialized rejects handler payloads and unknown views', () => {
    assert.throws(
        () => createViewFromSerialized(owner, { component: 'button', props: { label: 'x' }, on: { click: () => {} } }),
        /cannot contain event handlers/,
    );
    assert.throws(
        () => createViewFromSerialized(owner, {
            component: 'row',
            children: [{ component: 'button', props: { label: 'x' }, on: {} }],
        }),
        /cannot contain event handlers/,
    );
    assert.throws(() => createViewFromSerialized(owner, 42), /must be a string or an object/);
    assert.throws(() => serializeView('missing-view'), /View not found: missing-view/);
});

test('describe() and listViews() keep their existing shape', () => {
    const view = createView(owner, { id: 'v-shape', root: 'hello' });

    assert.deepEqual(view.describe(), {
        component: 'text',
        props: { text: 'hello', variant: 'body', tone: 'default' },
        children: [],
    });
    assert.deepEqual(listViews(owner), [{
        id: 'v-shape',
        extensionId: owner,
        root: view.describe(),
    }]);
});

test('runs component cleanups and unmount hooks when the view is destroyed', () => {
    const view = createView(owner, {
        id: 'v-lifecycle',
        root: { component: 'lifecycle', props: { label: 'root' }, children: ['child text'] },
    });
    assert.deepEqual(lifecycleLog, []);

    view.destroy();
    assert.deepEqual(lifecycleLog, ['cleanup2:root', 'cleanup:root', 'unmount:root'], 'cleanups run LIFO before unmount');
    assert.equal(view.destroy(), false, 'destroy is idempotent');
    assert.equal(lifecycleLog.length, 3, 'cleanups must not run twice');
});

test('disposes children before parents when the root is replaced', () => {
    const view = createView(owner, {
        id: 'v-nested',
        root: {
            component: 'lifecycle',
            props: { label: 'parent' },
            children: [{ component: 'lifecycle', props: { label: 'child' } }],
        },
    });

    view.setRoot({ component: 'lifecycle', props: { label: 'next' } });
    assert.deepEqual(lifecycleLog, [
        'cleanup2:child', 'cleanup:child', 'unmount:child',
        'cleanup2:parent', 'cleanup:parent', 'unmount:parent',
    ], 'leaves are released before the parent that contains them');
});

test('a throwing cleanup does not stop the others or the unmount hook', () => {
    const originalError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    try {
        registerComponent(owner, {
            id: 'throws-on-cleanup',
            name: 'Throws',
            props: {},
            mount: (props, context) => {
                context.onCleanup(() => { throw new Error('cleanup boom'); });
                context.onCleanup(() => { lifecycleLog.push('after-throw'); });
                return document.createElement('div');
            },
            unmount: () => { lifecycleLog.push('unmounted'); },
        });

        const view = createView(owner, { id: 'v-throw', root: { component: 'throws-on-cleanup', props: {} } });
        view.destroy();
        assert.deepEqual(lifecycleLog, ['after-throw', 'unmounted']);
        assert.equal(errors.some(message => message.includes('cleanup boom')), true, 'the failure is reported');
    } finally {
        console.error = originalError;
    }
});

test('in-place prop updates do not trigger cleanups', () => {
    const view = createView(owner, {
        id: 'v-inplace-lifecycle',
        root: { component: 'lifecycle', props: { label: 'kept' } },
    });
    view.setProps([], { label: 'kept' });
    assert.deepEqual(lifecycleLog, [], 'update must not dispose the component');
});

test('rejects a non-function cleanup registration', () => {
    registerComponent(owner, {
        id: 'bad-cleanup',
        name: 'Bad cleanup',
        props: {},
        mount: (props, context) => {
            context.onCleanup('not a function');
            return document.createElement('div');
        },
    });

    assert.throws(
        () => createView(owner, { id: 'v-bad-cleanup', root: { component: 'bad-cleanup', props: {} } }),
        /onCleanup expects a function/,
    );
});

test('onMount callbacks run once, after the tree is attached', () => {
    const calls = [];
    registerComponent(owner, {
        id: 'mount-probe',
        name: 'Mount probe',
        container: true,
        props: { label: { type: 'string', default: '' } },
        mount: (props, context) => {
            const element = document.createElement('div');
            element.className = 'mount-probe';
            context.onMount(attached => {
                calls.push(`${props.label}:${document.body.contains(attached)}`);
            });
            return element;
        },
        update: (element, props) => { element.textContent = props.label; },
    });

    const view = createView(owner, {
        id: 'v-mount-probe',
        root: {
            component: 'mount-probe',
            props: { label: 'root' },
            children: [{ component: 'mount-probe', props: { label: 'child' } }],
        },
    });

    assert.deepEqual(calls, ['root:true', 'child:true'], 'callbacks run parent-first with a connected element');

    // In-place updates do not re-run the mount callback.
    view.setProps([], { label: 'root' });
    assert.equal(calls.length, 2);

    // A structural rebuild produces a fresh mount, so the callback runs again.
    view.setRoot({ component: 'mount-probe', props: { label: 'fresh' } });
    assert.deepEqual(calls.slice(2), ['fresh:true']);
});

test('a throwing onMount callback does not break the view', () => {
    const originalError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    try {
        registerComponent(owner, {
            id: 'mount-throws',
            name: 'Mount throws',
            props: {},
            mount: (props, context) => {
                context.onMount(() => { throw new Error('mount boom'); });
                return document.createElement('div');
            },
        });
        const view = createView(owner, { id: 'v-mount-throws', root: { component: 'mount-throws', props: {} } });
        assert.ok(view.element);
        assert.equal(errors.some(message => message.includes('mount boom')), true, 'the failure is reported');
    } finally {
        console.error = originalError;
    }
});

test('rejects a non-function mount callback registration', () => {
    registerComponent(owner, {
        id: 'bad-mount-callback',
        name: 'Bad mount callback',
        props: {},
        mount: (props, context) => {
            context.onMount(42);
            return document.createElement('div');
        },
    });

    assert.throws(
        () => createView(owner, { id: 'v-bad-mount', root: { component: 'bad-mount-callback', props: {} } }),
        /onMount expects a function/,
    );
});

/* ------------------------------------------------------------------------- */
/* keyed reconciliation                                                       */
/* ------------------------------------------------------------------------- */

function keyedList(items) {
    return {
        component: 'column',
        children: items.map(item => ({
            component: 'lifecycle',
            key: item.id,
            props: { label: item.label },
        })),
    };
}

test('keyed children keep their element and state when reordered', () => {
    const view = createView(owner, { id: 'v-keyed', root: keyedList([
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
        { id: 'c', label: 'C' },
    ]) });

    const [a, b, c] = [...view.element.children];
    lifecycleLog = [];

    view.setChildren([], keyedList([
        { id: 'c', label: 'C' },
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
    ]).children);

    const reordered = [...view.element.children];
    assert.equal(reordered[0], c, 'C kept its element');
    assert.equal(reordered[1], a, 'A kept its element');
    assert.equal(reordered[2], b, 'B kept its element');
    assert.deepEqual(lifecycleLog, [], 'a reorder must not dispose or remount anything');
    assert.deepEqual(view.describe().children.map(child => child.key), ['c', 'a', 'b']);
});

test('keyed children are inserted and removed individually', () => {
    const view = createView(owner, { id: 'v-keyed-io', root: keyedList([
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
    ]) });

    const [a, b] = [...view.element.children];
    lifecycleLog = [];

    view.setChildren([], keyedList([
        { id: 'a', label: 'A' },
        { id: 'x', label: 'X' },
        { id: 'b', label: 'B' },
    ]).children);

    const afterInsert = [...view.element.children];
    assert.equal(afterInsert[0], a, 'A was reused');
    assert.equal(afterInsert[2], b, 'B was reused');
    assert.equal(afterInsert[1].textContent, 'X');
    assert.deepEqual(lifecycleLog, [], 'inserting must not touch the existing items');

    lifecycleLog = [];
    view.setChildren([], keyedList([{ id: 'a', label: 'A' }]).children);
    assert.deepEqual([...view.element.children], [a]);
    assert.deepEqual(lifecycleLog, [
        'cleanup2:X', 'cleanup:X', 'unmount:X',
        'cleanup2:B', 'cleanup:B', 'unmount:B',
    ], 'only the removed items are disposed, in document order');
});

test('a keyed item updates in place when only its props change', () => {
    const view = createView(owner, { id: 'v-keyed-props', root: keyedList([{ id: 'a', label: 'A' }]) });
    const [a] = [...view.element.children];
    lifecycleLog = [];

    view.setChildren([], keyedList([{ id: 'a', label: 'A2' }]).children);
    assert.equal(view.element.children[0], a, 'the element was reused');
    assert.equal(a.textContent, 'A2');
    assert.deepEqual(lifecycleLog, [], 'an in-place item update does not remount');
});

test('unkeyed children fall back to index + component matching', () => {
    const view = createView(owner, {
        id: 'v-unkeyed',
        root: {
            component: 'column',
            children: [
                { component: 'lifecycle', props: { label: 'first' } },
                { component: 'lifecycle', props: { label: 'second' } },
            ],
        },
    });

    const [first, second] = [...view.element.children];
    lifecycleLog = [];

    view.setChildren([], [
        { component: 'lifecycle', props: { label: 'first' } },
        { component: 'lifecycle', props: { label: 'second' } },
    ]);
    assert.deepEqual([...view.element.children], [first, second], 'same shape reuses both elements');
    assert.deepEqual(lifecycleLog, []);
});

test('a changed component at the same index is remounted, not patched', () => {
    const view = createView(owner, {
        id: 'v-component-swap',
        root: { component: 'column', children: [{ component: 'lifecycle', props: { label: 'a' } }] },
    });

    const previous = view.element.children[0];
    lifecycleLog = [];

    view.setChildren([], [{ component: 'plainbox', props: { label: 'swapped' } }]);
    const next = view.element.children[0];
    assert.notEqual(next, previous);
    assert.equal(next.textContent, 'swapped');
    assert.deepEqual(lifecycleLog, ['cleanup2:a', 'cleanup:a', 'unmount:a'], 'the replaced item was disposed');
});

test('appendChild and remove update only the affected child', () => {
    const view = createView(owner, {
        id: 'v-append-remove',
        root: { component: 'column', children: [{ component: 'lifecycle', props: { label: 'kept' } }] },
    });

    const kept = view.element.children[0];
    view.appendChild([], { component: 'lifecycle', props: { label: 'added' } });
    assert.equal(view.element.children[0], kept, 'the existing child was not rebuilt');
    assert.equal(view.element.children[1].textContent, 'added');

    lifecycleLog = [];
    view.remove([1]);
    assert.deepEqual([...view.element.children], [kept]);
    assert.deepEqual(lifecycleLog, ['cleanup2:added', 'cleanup:added', 'unmount:added']);
    assert.deepEqual(view.describe().children.map(child => child.props.label), ['kept']);
});

test('rejects duplicate sibling keys', () => {
    assert.throws(() => createView(owner, {
        id: 'v-duplicate-keys',
        root: {
            component: 'column',
            children: [
                { component: 'lifecycle', key: 'dup', props: { label: 'one' } },
                { component: 'lifecycle', key: 'dup', props: { label: 'two' } },
            ],
        },
    }), /Duplicate node key/);

    assert.throws(() => createView(owner, {
        id: 'v-bad-key',
        root: { component: 'lifecycle', key: true, props: {} },
    }), /key must be a non-empty string or a finite number/);
});

test('keyed children survive serialization round-trips', () => {
    const view = createView(owner, { id: 'v-keyed-serialize', root: keyedList([{ id: 'a', label: 'A' }]) });
    const serialized = view.serialize();
    assert.equal(serialized.children[0].key, 'a');
    assert.equal(JSON.stringify(JSON.parse(JSON.stringify(serialized))).includes('"key":"a"'), true);
});

test('a reconciled child rebinds changed event handlers', () => {
    const clicked = [];
    const view = createView(owner, {
        id: 'v-rebind',
        root: {
            component: 'column',
            children: [{
                component: 'button',
                key: 'btn',
                props: { label: 'Go' },
                on: { click: () => clicked.push('first') },
            }],
        },
    });

    view.setChildren([], [{
        component: 'button',
        key: 'btn',
        props: { label: 'Go' },
        on: { click: () => clicked.push('second') },
    }]);

    view.element.children[0].dispatchEvent(createEvent('click'));
    assert.deepEqual(clicked, ['second'], 'the reconciled handler replaced the old one');
});


/* Failure atomicity and the incremental root contract. */

function registerResourceProbe(id = 'resource-probe', options = {}) {
    const events = options.log ?? [];
    registerComponent(owner, {
        id, name: id, container: Boolean(options.container),
        props: { label: { type: 'string', default: '' } },
        events: ['ping'],
        mount(props, context) {
            const element = document.createElement('div');
            element.textContent = props.label;
            const listener = () => context.emit('ping', props.label);
            document.addEventListener('probe', listener);
            context.onCleanup(() => {
                document.removeEventListener('probe', listener);
                events.push('cleanup:' + props.label);
            });
            context.onCleanup(() => events.push('cleanup2:' + props.label));
            context.onMount(() => events.push('mounted:' + props.label + ':' + element.isConnected));
            if (props.label === 'throw') throw new Error('probe mount failed');
            if (props.label === 'invalid') return {};
            if (options.content) return { element, content: index => options.content(element, index) };
            return element;
        },
        unmount(element, props) { events.push('unmount:' + props.label); },
        ...(options.update ? { update: options.update } : {}),
    });
    return events;
}

test('root setProps fallback synchronizes handles, indexes, callbacks and exactly-once cleanup', () => {
    const log = registerResourceProbe();
    const seen = [];
    const view = createView(owner, {
        id: 'fallback-root',
        root: { component: 'resource-probe', props: { label: 'before' }, on: { ping: event => seen.push(event) } },
    });
    const before = view.element;
    assert.equal(view.setProps([], { label: 'after' }), view);
    const after = view.element;
    assert.notEqual(after, before);
    assert.equal(after, document.body.querySelector('[data-loom-path=""]'));
    assert.equal(after.textContent, 'after');
    assert.equal(after.dataset.loomPath, '');
    assert.equal(document.listenerCount('probe'), 1);
    view.setProps([], { label: 'again' });
    assert.notEqual(view.element, after);
    document.dispatchEvent(createEvent('probe'));
    assert.deepEqual(seen.map(event => [event.payload, event.path]), [['again', []]]);
    assert.deepEqual(listViews(owner)[0].root, view.describe());
    assert.ok(log.includes('mounted:after:true'));
    assert.ok(log.includes('mounted:again:true'));
    assert.equal(view.destroy(), true);
    assert.equal(view.destroy(), false);
    assert.equal(document.body.textContent, '');
    assert.equal(document.listenerCount('probe'), 0);
    for (const label of ['before', 'after', 'again']) {
        assert.equal(log.filter(item => item === 'cleanup:' + label).length, 1);
        const index = log.indexOf('cleanup2:' + label);
        assert.deepEqual(log.slice(index, index + 3), ['cleanup2:' + label, 'cleanup:' + label, 'unmount:' + label]);
    }
});

test('invalid dynamic children leave the original tree, DOM and handlers usable', () => {
    let calls = 0;
    const view = createView(owner, {
        root: { component: 'column', children: [{ component: 'button', key: 'a', props: { label: 'old' }, on: { click: () => calls++ } }] },
    });
    const old = view.element.children[0];
    const description = view.describe();
    assert.throws(() => view.setChildren([], [
        { component: 'text', key: 'same', props: { text: 'one' } },
        { component: 'text', key: 'same', props: { text: 'two' } },
    ]), /Duplicate node key/);
    assert.throws(() => view.appendChild([], { component: 'text', key: 'a', props: { text: 'extra' } }), /Duplicate node key/);
    assert.deepEqual(view.describe(), description);
    assert.deepEqual([...view.element.children], [old]);
    old.dispatchEvent(createEvent('click'));
    assert.equal(calls, 1);
    view.appendChild([], 'valid');
    assert.equal(view.element.children[0], old);
    assert.equal(view.element.children[1].textContent, 'valid');
});

test('failed and invalid mounts release pre-return resources and keep prior fallback state', () => {
    const log = registerResourceProbe();
    const view = createView(owner, { root: { component: 'resource-probe', props: { label: 'old' } } });
    const original = view.element;
    for (const label of ['throw', 'invalid']) {
        assert.throws(() => view.setProps([], { label }), /probe mount failed|did not return a DOM element/);
        assert.equal(view.element, original);
        assert.equal(view.describe().props.label, 'old');
        assert.equal(document.listenerCount('probe'), 1);
        assert.ok(log.includes('cleanup:' + label));
        assert.equal(log.includes('unmount:' + label), false, 'no valid element was returned');
        assert.equal(log.includes('mounted:' + label + ':true'), false);
    }
    view.destroy();
    assert.equal(document.listenerCount('probe'), 0);
});

test('partial child mount and content failures clean every completed child before its parent', () => {
    const log = registerResourceProbe();
    registerResourceProbe('resource-container', { log, container: true });
    assert.throws(() => createView(owner, {
        id: 'partial-create',
        root: { component: 'resource-container', props: { label: 'parent' }, children: [
            { component: 'resource-probe', props: { label: 'good' } },
            { component: 'resource-probe', props: { label: 'throw' } },
        ] },
    }), /probe mount failed/);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(listViews(owner).length, 0);
    assert.equal(document.body.children.length, 0);
    assert.ok(log.indexOf('unmount:good') < log.indexOf('unmount:parent'));
    assert.equal(log.some(item => item.startsWith('mounted:')), false);

    registerResourceProbe('broken-host', { log, container: true, content: (element, index) => {
        if (index === 1) throw new Error('content rejected');
        return element;
    } });
    assert.throws(() => createView(owner, {
        root: { component: 'broken-host', props: { label: 'host' }, children: [
            { component: 'resource-probe', props: { label: 'first' } },
            { component: 'resource-probe', props: { label: 'second' } },
        ] },
    }), /content rejected/);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(log.filter(item => item === 'cleanup:first').length, 1);
    assert.equal(log.filter(item => item === 'cleanup:second').length, 1);
});

test('failed setRoot and append keep existing state and never run failed callbacks', () => {
    const log = registerResourceProbe();
    const view = createView(owner, { root: { component: 'column', children: ['kept'] } });
    const original = view.element;
    const tree = view.describe();
    assert.throws(() => view.setRoot({ component: 'column', children: [
        { component: 'resource-probe', props: { label: 'prepared' } },
        { component: 'resource-probe', props: { label: 'throw' } },
    ] }), /probe mount failed/);
    assert.throws(() => view.appendChild([], { component: 'resource-probe', props: { label: 'throw' } }), /probe mount failed/);
    assert.equal(view.element, original);
    assert.deepEqual(view.describe(), tree);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(log.some(item => item.startsWith('mounted:')), false);
    view.appendChild([], 'next');
    assert.equal(view.element.textContent, 'keptnext');
});

test('late keyed update rejection rolls back replacement, descriptions, events and resources', () => {
    const log = registerResourceProbe();
    const seen = [];
    const view = createView(owner, {
        root: { component: 'column', children: [
            { component: 'resource-probe', key: 'a', props: { label: 'old' }, on: { ping: () => seen.push('old') } },
            { component: 'image', key: 'b', props: { src: 'https://example.test/old.png', alt: 'old' } },
        ] },
    });
    const original = [...view.element.children];
    const before = view.describe();
    assert.throws(() => view.setChildren([], [
        { component: 'resource-probe', key: 'a', props: { label: 'new' }, on: { ping: () => seen.push('new') } },
        { component: 'image', key: 'b', props: { src: 'javascript:bad', alt: 'new' } },
    ]), /Image src must/);
    assert.deepEqual(view.describe(), before);
    assert.deepEqual([...view.element.children], original);
    assert.equal(document.listenerCount('probe'), 1);
    assert.equal(log.includes('cleanup:old'), false);
    assert.equal(log.includes('cleanup:new'), true);
    assert.equal(log.includes('mounted:new:true'), false);
    document.dispatchEvent(createEvent('probe'));
    assert.deepEqual(seen, ['old']);
    view.setProps([0], { label: 'recovered' });
    assert.equal(view.element.children[0].textContent, 'recovered');
    view.destroy();
    assert.equal(document.listenerCount('probe'), 0);
});

test('an earlier reusable update is restored after a later update rejects', () => {
    const view = createView(owner, {
        root: { component: 'column', children: [
            { component: 'counter', key: 'count', props: { value: 1, label: 'old' } },
            { component: 'image', key: 'image', props: { src: 'https://example.test/a.png', alt: 'a' } },
        ] },
    });
    const [counter, image] = [...view.element.children];
    const before = view.describe();
    assert.throws(() => view.setChildren([], [
        { component: 'counter', key: 'count', props: { value: 2, label: 'new' } },
        { component: 'image', key: 'image', props: { src: 'javascript:bad', alt: 'b' } },
    ]), /Image src must/);
    assert.deepEqual(view.describe(), before);
    assert.deepEqual([...view.element.children], [counter, image]);
    assert.equal(counter.textContent, 'old:1');
});

test('rollback restores input drafts and focus even when update changed them before rejecting', () => {
    registerComponent(owner, {
        id: 'mutating-input', name: 'Mutating input', props: { value: 'string' },
        mount: props => { const element = document.createElement('input'); element.value = props.value; return element; },
        update: (element, props) => {
            element.value = props.value;
            if (props.value === 'reject') throw new Error('mutated then rejected');
        },
    });
    const view = createView(owner, { root: { component: 'mutating-input', props: { value: 'declared' } } });
    const input = view.element;
    input.value = 'unsaved draft';
    input.focus();
    input.setSelectionRange(2, 6);
    assert.throws(() => view.setProps([], { value: 'reject' }), /mutated then rejected/);
    assert.equal(view.element, input);
    assert.equal(input.value, 'unsaved draft');
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 6);
    assert.equal(view.describe().props.value, 'declared');
});

test('failed rollback destroys the view and releases both old and prepared resources once', () => {
    const log = registerResourceProbe();
    registerComponent(owner, {
        id: 'irrecoverable', name: 'Irrecoverable', props: { value: { type: 'number', default: 0 } },
        mount(props, context) {
            const listener = () => {};
            document.addEventListener('irrecoverable', listener);
            context.onCleanup(() => document.removeEventListener('irrecoverable', listener));
            return document.createElement('div');
        },
        update() { throw new Error('cannot restore'); },
    });
    const view = createView(owner, { id: 'failed-rollback', root: { component: 'column', children: [
        { component: 'resource-probe', key: 'r', props: { label: 'old' } },
        { component: 'irrecoverable', key: 'f', props: { value: 0 } },
    ] } });
    assert.throws(() => view.setChildren([], [
        { component: 'resource-probe', key: 'r', props: { label: 'new' } },
        { component: 'irrecoverable', key: 'f', props: { value: 1 } },
    ]), error => error instanceof AggregateError && /rollback failed; view destroyed/.test(error.message) && error.errors.length === 2);
    assert.equal(listViews(owner).length, 0);
    assert.equal(document.body.children.length, 0);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(document.listenerCount('irrecoverable'), 0);
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
    assert.equal(log.filter(item => item === 'cleanup:new').length, 1);
    assert.throws(() => view.describe(), /View has been destroyed/);
    assert.equal(view.destroy(), false);
});

test('reconcileRoot preserves root and keyed drafts, focus, selection and refreshed event paths', () => {
    const seen = [];
    const child = key => ({ component: 'input', key, props: { value: key }, on: { change: event => seen.push(event) } });
    const view = createView(owner, { root: { component: 'column', props: { gap: 4 }, children: [child('a'), child('b')] } });
    const root = view.element;
    const [a, b] = [...root.children];
    a.value = 'unsaved input';
    a.focus();
    a.setSelectionRange(3, 7);
    a.scrollTop = 9;
    assert.equal(view.reconcileRoot({ component: 'column', props: { gap: 12 }, children: [child('b'), child('a')] }), view);
    assert.equal(view.element, root);
    assert.deepEqual([...root.children], [b, a]);
    assert.equal(a.value, 'unsaved input');
    assert.equal(document.activeElement, a);
    assert.equal(a.selectionStart, 3);
    assert.equal(a.selectionEnd, 7);
    assert.equal(a.scrollTop, 9);
    a.dispatchEvent(createEvent('change'));
    assert.deepEqual(seen.map(event => event.path), [[1]]);
    assert.equal(a.dataset.loomPath, '1');
});

test('reconcileRoot replaces incompatible roots while setRoot always rebuilds', () => {
    const view = createView(owner, { root: { component: 'text', key: 'a', props: { text: 'first' } } });
    const first = view.element;
    view.reconcileRoot({ component: 'text', key: 'a', props: { text: 'next' } });
    assert.equal(view.element, first);
    view.reconcileRoot({ component: 'text', key: 'b', props: { text: 'new key' } });
    assert.notEqual(view.element, first);
    const keyed = view.element;
    view.setRoot({ component: 'text', key: 'b', props: { text: 'new key' } });
    assert.notEqual(view.element, keyed);
    assert.equal(document.body.children.length, 1);
    view.destroy();
    assert.equal(document.body.children.length, 0);
});

test('detached views defer callbacks until their host flushes after attachment', () => {
    const log = registerResourceProbe();
    const target = document.createElement('section');
    const view = createView(owner, { target, root: { component: 'resource-probe', props: { label: 'detached' } } });
    assert.equal(log.some(item => item.startsWith('mounted:')), false);
    view.setProps([], { label: 'replacement' });
    assert.equal(log.some(item => item.startsWith('mounted:')), false);
    assert.equal(view.runMountCallbacks(), view);
    assert.equal(log.some(item => item.startsWith('mounted:')), false);
    document.body.append(target);
    assert.equal(view.runMountCallbacks(), view);
    view.runMountCallbacks();
    assert.deepEqual(log.filter(item => item.startsWith('mounted:')), ['mounted:replacement:true']);
});

test('tabs reconcile by key through their per-index hosts and modal resources survive rejection', () => {
    const view = createView(owner, { root: { component: 'tabs', props: { labels: ['one', 'two'], active: 0 }, children: [
        { component: 'input', key: 'a', props: { value: 'a' } },
        { component: 'modal', key: 'm', props: { open: false }, children: [
            { component: 'image', props: { src: 'https://example.test/a.png', alt: 'a' } },
        ] },
    ] } });
    const input = view.element.querySelector('input');
    input.value = 'draft';
    input.focus();
    input.setSelectionRange(1, 3);
    const before = view.describe();
    const next = view.serialize();
    next.children[1].children[0].props.src = 'javascript:bad';
    assert.throws(() => view.reconcileRoot(next), /Image src must/);
    assert.deepEqual(view.describe(), before);
    assert.equal(view.element.querySelector('input'), input);
    assert.equal(input.value, 'draft');
    assert.equal(document.listenerCount('keydown'), 1);
    view.reconcileRoot({ component: 'tabs', props: { labels: ['two', 'one'], active: 1 }, children: [before.children[1], before.children[0]] });
    assert.equal(view.element.querySelector('[data-index="1"] input'), input);
    assert.equal(input.value, 'draft');
    assert.equal(document.activeElement, input);
    assert.equal(document.listenerCount('keydown'), 1);
    view.destroy();
    assert.equal(document.listenerCount('keydown'), 0);
});


test('placement failure restores moved keyed nodes and cleans prepared resources', () => {
    const log = registerResourceProbe();
    const view = createView(owner, { root: { component: 'column', children: [
        { component: 'resource-probe', key: 'a', props: { label: 'a' } },
        { component: 'resource-probe', key: 'b', props: { label: 'b' } },
    ] } });
    const [a, b] = [...view.element.children];
    const before = view.describe();
    const append = view.element.append;
    let attempts = 0;
    view.element.append = function (...nodes) {
        attempts++;
        if (attempts === 2) throw new Error('placement rejected');
        return append.apply(this, nodes);
    };
    assert.throws(() => view.setChildren([], [before.children[1],
        { component: 'resource-probe', key: 'new', props: { label: 'new' } }, before.children[0]]), /placement rejected/);
    view.element.append = append;
    assert.deepEqual(view.describe(), before);
    assert.deepEqual([...view.element.children], [a, b]);
    assert.equal(document.listenerCount('probe'), 2);
    assert.ok(log.includes('cleanup:new'));
    assert.equal(log.includes('cleanup:a'), false);
    assert.equal(log.includes('cleanup:b'), false);
    view.destroy();
    assert.equal(document.listenerCount('probe'), 0);
});

test('nested incremental updates rollback with their outer view before retiring resources', () => {
    const log = registerResourceProbe();
    let nested;
    registerComponent(owner, {
        id: 'nested-view', name: 'Nested view', props: { label: 'string' },
        mount(props, context) {
            const element = document.createElement('section');
            nested = createView(owner, { target: element, root: {
                component: 'resource-probe', key: 'child', props: { label: props.label },
            } });
            context.onCleanup(() => nested.destroy());
            context.onMount(() => nested.runMountCallbacks());
            return element;
        },
        update(element, props) {
            nested.reconcileRoot({ component: 'resource-probe', key: 'child', props: { label: props.label } });
        },
    });
    const view = createView(owner, { root: { component: 'column', children: [
        { component: 'nested-view', key: 'nested', props: { label: 'old-inner' } },
        { component: 'image', key: 'bad', props: { src: 'https://example.test/old.png', alt: 'old' } },
    ] } });
    const inner = nested.element;
    const outerTree = view.describe();
    const innerTree = nested.describe();
    assert.throws(() => view.setChildren([], [
        { component: 'nested-view', key: 'nested', props: { label: 'new-inner' } },
        { component: 'image', key: 'bad', props: { src: 'javascript:bad', alt: 'new' } },
    ]), /Image src must/);
    assert.deepEqual(view.describe(), outerTree);
    assert.deepEqual(nested.describe(), innerTree);
    assert.equal(nested.element, inner);
    assert.equal(view.element.contains(inner), true);
    assert.equal(log.includes('cleanup:old-inner'), false);
    assert.equal(log.includes('cleanup:new-inner'), true);
    assert.equal(log.includes('mounted:new-inner:true'), false);
    assert.equal(document.listenerCount('probe'), 1);
    view.setProps([0], { label: 'success' });
    assert.equal(nested.element.textContent, 'success');
    assert.equal(log.filter(item => item === 'cleanup:old-inner').length, 1);
    assert.ok(log.includes('mounted:success:true'));
    view.destroy();
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(listViews(owner).length, 0);
});


test('extension cleanup destroys the latest fallback root and can bind again after registration', () => {
    const log = registerResourceProbe();
    const view = createView(owner, { id: 'latest-unregister', root: { component: 'resource-probe', props: { label: 'first' } } });
    view.setProps([], { label: 'latest' });
    unregisterExtension(owner);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(document.body.children.length, 0);
    assert.equal(listViews(owner).length, 0);
    assert.equal(log.filter(item => item === 'cleanup:latest').length, 1);
    assert.equal(view.destroy(), false);
    registerExtension({ id: owner, name: 'Re-registered owner' });
    registerResourceProbe('again-probe', { log });
    createView(owner, { root: { component: 'again-probe', props: { label: 'again' } } });
    assert.equal(document.listenerCount('probe'), 1);
    unregisterExtension(owner);
    assert.equal(document.listenerCount('probe'), 0);
    assert.equal(log.filter(item => item === 'cleanup:again').length, 1);
});

test('one synchronous view boundary preserves earlier identities and drafts after a later view rejects', () => {
    const log = registerResourceProbe('batch-probe', { container: true });
    const first = createView(owner, { root: {
        component: 'batch-probe', props: { label: 'old' }, children: [
            { component: 'input', key: 'draft', props: { value: 'seed' } },
        ],
    } });
    const second = createView(owner, { root: { component: 'image', props: { src: 'https://example.test/old.png', alt: 'old' } } });
    const root = first.element;
    const draft = root.querySelector('input');
    draft.value = 'unsaved user draft';
    draft.focus();
    draft.setSelectionRange(3, 8);
    const tree = first.describe();
    assert.throws(() => withViewTransaction(() => {
        first.setProps([], { label: 'candidate' });
        assert.equal(log.includes('cleanup:old'), false);
        assert.equal(log.includes('mounted:candidate:true'), false);
        second.setProps([], { src: 'javascript:rejected' });
    }), /Image src must/);
    assert.equal(first.element, root);
    assert.equal(root.querySelector('input'), draft);
    assert.equal(draft.value, 'unsaved user draft');
    assert.equal(document.activeElement, draft);
    assert.equal(draft.selectionStart, 3);
    assert.equal(draft.selectionEnd, 8);
    assert.deepEqual(first.describe(), tree);
    assert.equal(log.includes('cleanup:old'), false);
    assert.equal(log.filter(item => item === 'cleanup:candidate').length, 1);
    assert.equal(log.includes('mounted:candidate:true'), false);
    assert.equal(document.listenerCount('probe'), 1);
    first.destroy();
    second.destroy();
    assert.equal(document.listenerCount('probe'), 0);
});

test('nested internal boundaries defer disposal until success and rollback a late callback error', () => {
    const log = registerResourceProbe();
    const first = createView(owner, { root: { component: 'resource-probe', props: { label: 'a' } } });
    const second = createView(owner, { root: { component: 'resource-probe', props: { label: 'b' } } });
    const result = withViewTransaction(() => {
        first.setProps([], { label: 'next-a' });
        assert.equal(withViewTransaction(() => {
            second.setProps([], { label: 'next-b' });
            return 7;
        }), 7);
        for (const label of ['a', 'b']) assert.equal(log.includes('cleanup:' + label), false);
        for (const label of ['next-a', 'next-b']) assert.equal(log.includes('mounted:' + label + ':true'), false);
        return 'committed';
    });
    assert.equal(result, 'committed');
    for (const label of ['a', 'b']) assert.equal(log.filter(item => item === 'cleanup:' + label).length, 1);
    for (const label of ['next-a', 'next-b']) assert.ok(log.includes('mounted:' + label + ':true'));
    const firstElement = first.element;
    const secondElement = second.element;
    assert.throws(() => withViewTransaction(() => {
        first.setProps([], { label: 'rejected-a' });
        withViewTransaction(() => second.setProps([], { label: 'rejected-b' }));
        throw new Error('late configuration failure');
    }), /late configuration failure/);
    assert.equal(first.element, firstElement);
    assert.equal(second.element, secondElement);
    assert.equal(first.element.textContent, 'next-a');
    assert.equal(second.element.textContent, 'next-b');
    assert.equal(log.includes('cleanup:next-a'), false);
    assert.equal(log.includes('cleanup:next-b'), false);
    assert.equal(document.listenerCount('probe'), 2);
    first.destroy();
    second.destroy();
    assert.equal(document.listenerCount('probe'), 0);
});

test('successful component focus and selection win while failed updates restore the snapshot', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    registerComponent(owner, {
        id: 'focus-input', name: 'Focus input',
        props: {
            value: { type: 'string', default: '' },
            focusOutside: { type: 'boolean', default: false },
        },
        mount(props) {
            const input = document.createElement('input');
            input.value = props.value;
            return input;
        },
        update(input, props) {
            input.value = props.value;
            input.setSelectionRange(props.value.length, props.value.length);
            if (props.focusOutside) opener.focus();
        },
    });
    const image = { component: 'image', key: 'image', props: { src: 'https://example.test/old.png', alt: 'old' } };
    const view = createView(owner, { root: { component: 'column', children: [
        { component: 'focus-input', key: 'input', props: { value: 'old' } }, image,
    ] } });
    const input = view.element.querySelector('input');
    input.focus();
    input.setSelectionRange(1, 2);
    view.setProps([0], { value: 'updated' });
    assert.equal(document.activeElement, input);
    assert.equal(input.selectionStart, 7, 'a successful update can move its own caret');
    assert.equal(input.selectionEnd, 7);
    view.setProps([0], { focusOutside: true });
    assert.equal(document.activeElement, opener, 'a successful component can return focus outside the view');
    view.setProps([0], { focusOutside: false });
    input.value = 'unsaved draft';
    input.focus();
    input.setSelectionRange(2, 5);
    const previous = view.describe();
    assert.throws(() => view.setChildren([], [
        { component: 'focus-input', key: 'input', props: { value: 'rejected', focusOutside: true } },
        { ...image, props: { ...image.props, src: 'javascript:rejected' } },
    ]), /Image src must/);
    assert.equal(document.activeElement, input, 'rollback restores focus even when the failed update moved it');
    assert.equal(input.value, 'unsaved draft');
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 5);
    assert.deepEqual(view.describe(), previous);
});

test('internal view boundaries reject asynchronous results and rollback synchronous changes', () => {
    const log = registerResourceProbe();
    const view = createView(owner, { root: { component: 'resource-probe', props: { label: 'old' } } });
    const old = view.element;
    assert.throws(() => withViewTransaction(null), /synchronous function/);
    assert.throws(() => withViewTransaction(() => {
        view.setProps([], { label: 'candidate' });
        return { then() {} };
    }), /must be synchronous/);
    assert.equal(view.element, old);
    assert.equal(log.includes('cleanup:old'), false);
    assert.equal(log.filter(item => item === 'cleanup:candidate').length, 1);
    assert.equal(document.listenerCount('probe'), 1);
});

function registerProviderResource(provider, id, log, label) {
    registerExtension({ id: provider, name: provider });
    registerComponent(provider, {
        id, name: id,
        props: { value: { type: 'string', default: '' } },
        mount(props, context) {
            const element = document.createElement('div');
            element.textContent = label + ':' + props.value;
            const listener = () => {};
            document.addEventListener('provider-resource', listener);
            context.onCleanup(() => {
                document.removeEventListener('provider-resource', listener);
                log.push('cleanup:' + label);
            });
            return element;
        },
        update(element, props) {
            log.push('update:' + label);
            element.textContent = label + ':' + props.value;
        },
        unmount() { log.push('unmount:' + label); },
    });
}

test('unloaded component stays inert while siblings update and can be removed', () => {
    const provider = 'shared-provider';
    const id = 'shared-resource';
    const log = [];
    registerProviderResource(provider, id, log, 'old');
    const view = createView(owner, { root: { component: 'column', children: [
        { component: id, key: 'provider', props: { value: 'Before' } },
        { component: 'text', key: 'sibling', props: { text: 'Before' } },
    ] } });
    const stale = view.element.children[0];
    const unchanged = view.serialize().children[0];
    unregisterExtension(provider);
    assert.equal(document.listenerCount('provider-resource'), 1, 'consumer resources remain until its view reconciles');
    assert.throws(() => view.setChildren([], [unchanged,
        { component: 'image', key: 'bad', props: { src: 'javascript:rejected', alt: 'Rejected candidate' } },
    ]), /Image src must/);
    assert.equal(document.listenerCount('provider-resource'), 1, 'a rejected candidate must not retire old resources');
    assert.deepEqual(log, []);
    assert.equal(view.setChildren([], [unchanged,
        { component: 'text', key: 'sibling', props: { text: 'Children updated' } },
    ]), view);
    assert.equal(view.element.children[0], stale);
    assert.equal(view.element.children[1].textContent, 'Children updated');
    view.setProps([1], { text: 'After' });
    assert.equal(document.listenerCount('provider-resource'), 0);
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
    assert.equal(log.filter(item => item === 'unmount:old').length, 1);
    assert.equal(view.element.children[0], stale, 'the unchanged unavailable node keeps its mounted slot');
    assert.equal(view.element.children[1].textContent, 'After');
    assert.throws(() => view.setProps([0], { value: 'forbidden' }), /Unknown component: shared-resource/);
    assert.throws(() => view.reconcileRoot({ component: 'column', children: [
        { component: id, key: 'provider', props: { value: 'changed' } },
        { component: 'text', key: 'sibling', props: { text: 'After' } },
    ] }), /definition is unavailable: shared-resource/);
    assert.throws(() => view.appendChild([], { component: id, key: 'new', props: { value: 'new' } }), /Unknown component: shared-resource/);
    assert.throws(() => view.setChildren([], [unchanged,
        { component: id, key: 'new', props: { value: 'new' } },
    ]), /definition is unavailable: shared-resource/);
    assert.equal(view.element.children[1].textContent, 'After');
    view.setChildren([], [{ component: 'text', key: 'sibling', props: { text: 'After' } }]);
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
    assert.equal(log.filter(item => item === 'unmount:old').length, 1);
    assert.equal(document.listenerCount('provider-resource'), 0);
    view.destroy();
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
});

test('same-id provider registration remounts a stale entry using the new definition identity', () => {
    const provider = 'replacement-provider';
    const id = 'shared-resource';
    const log = [];
    registerProviderResource(provider, id, log, 'old');
    const tree = { component: 'column', children: [
        { component: id, key: 'provider', props: { value: 'Before' } },
        { component: 'text', key: 'sibling', props: { text: 'Before' } },
    ] };
    const view = createView(owner, { root: tree });
    const stale = view.element.children[0];
    unregisterExtension(provider);
    view.setProps([1], { text: 'Between' });
    registerProviderResource(provider, id, log, 'new');
    assert.equal(view.reconcileRoot({ component: 'column', children: [
        { component: id, key: 'provider', props: { value: 'Before' } },
        { component: 'text', key: 'sibling', props: { text: 'Between' } },
    ] }), view);
    const replacement = view.element.children[0];
    assert.notEqual(replacement, stale);
    assert.equal(replacement.textContent, 'new:Before');
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
    assert.equal(log.filter(item => item === 'unmount:old').length, 1);
    view.setProps([0], { value: 'After' });
    assert.equal(replacement.textContent, 'new:After');
    assert.deepEqual(log.filter(item => item.startsWith('update:')), ['update:new']);
    view.destroy();
    assert.equal(log.filter(item => item === 'cleanup:old').length, 1);
    assert.equal(log.filter(item => item === 'cleanup:new').length, 1);
    assert.equal(log.filter(item => item === 'unmount:new').length, 1);
    assert.equal(document.listenerCount('provider-resource'), 0);
    unregisterExtension(provider);
});
