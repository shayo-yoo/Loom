import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDomFixture } from './dom-fixture.js';
import { registerExtension, unregisterExtension } from '../Loom%20Core/index.js';
import { registerComponent, resetComponents } from './components.js';
import { createView, resetViews, withViewTransaction } from './views.js';
import { normalizeNode, validateNode, serializeNode, describeNode } from './view-tree.js';
import { compileStructure, validateStructure } from './composite-structure.js';
import { copyNodeStyles } from './node-styles.js';

let dom;
let updates;
const owner = 'node-style-tests';
beforeEach(() => {
    dom = installDomFixture(); updates = 0;
    registerExtension({ id: owner, name: owner });
    registerComponent(owner, { id: 'styled', name: 'Styled', container: true,
        props: { value: { type: 'number', default: 0 } },
        mount() { const e = document.createElement('div'); e.className = 'base shared';
            e.style.setProperty('color', 'green'); return e; },
        update(e, props) { updates++; e.className = 'base shared changed';
            e.style.setProperty('color', props.value ? 'purple' : 'green');
            if (props.value === 9) throw new Error('rejected'); },
    });
    registerComponent(owner, { id: 'no-update', name: 'No update', mount: () => document.createElement('div') });
});
afterEach(() => { resetViews(); resetComponents(); unregisterExtension(owner); dom.uninstall(); });

const root = (style, className = 'custom shared') => ({ component: 'styled', className, style });
test('presentation remains optional and snapshots every node projection', () => {
    assert.deepEqual(normalizeNode({ component: 'styled' }), { component: 'styled', props: {}, children: [], on: {} });
    const source = root({ color: 'red', '--Accent': '1', 'background-color': 'black' });
    for (const project of [normalizeNode, validateNode, serializeNode, describeNode]) {
        const copy = project(source); assert.deepEqual(copy.style, source.style);
        assert.notEqual(copy.style, source.style); copy.style.color = 'blue'; assert.equal(source.style.color, 'red');
    }
    for (const style of [null, [], 'red', { backgroundColor: 'red' }, { color: 2 }, { '--': 'x' }, { 'color;': 'x' }]) {
        assert.throws(() => copyNodeStyles({ style }), /style|CSS/);
    }
    assert.throws(() => copyNodeStyles({ className: [] }), /className/);
    assert.throws(() => copyNodeStyles({ style: Object.defineProperty({}, 'color', { enumerable: true, get() { throw Error('getter'); } }) }), /data properties/);
});

test('style-only reconciliation preserves component identity, base values and external edits', () => {
    const view = createView(owner, { root: root({ color: 'red', '--accent': '1' }) });
    const element = view.element;
    view.reconcileRoot(root({ color: 'blue' }, 'next shared'));
    assert.equal(view.element, element); assert.equal(updates, 0);
    assert.equal(element.className, 'base shared next');
    assert.equal(element.style.getPropertyValue('--accent'), '');
    element.style.setProperty('color', 'orange');
    view.reconcileRoot({ component: 'styled' });
    assert.equal(element.className, 'base shared'); assert.equal(element.style.getPropertyValue('color'), 'orange');
    const plain = createView(owner, { root: { component: 'no-update', style: { color: 'red' } } });
    const original = plain.element; plain.reconcileRoot({ component: 'no-update', className: 'next' });
    assert.equal(plain.element, original);
});

test('props update reapplies presentation then removal restores latest component values', () => {
    const view = createView(owner, { root: root({ color: 'red' }) });
    view.setProps([], { value: 1 });
    assert.equal(view.element.className, 'base shared changed custom');
    assert.equal(view.element.style.getPropertyValue('color'), 'red');
    view.reconcileRoot({ component: 'styled', props: { value: 1 } });
    assert.equal(view.element.className, 'base shared changed');
    assert.equal(view.element.style.getPropertyValue('color'), 'purple');
});

test('failed and outer transactions restore presentation DOM and ownership metadata', () => {
    const view = createView(owner, { root: root({ color: 'red', '--accent': '1' }) });
    assert.throws(() => view.setProps([], { value: 9 }), /rejected/);
    assert.equal(view.element.className, 'base shared custom');
    assert.equal(view.element.style.getPropertyValue('color'), 'red');
    assert.throws(() => withViewTransaction(() => {
        view.reconcileRoot(root({ color: 'blue', '--new': '2' }, 'new'));
        throw Error('outer');
    }), /outer/);
    assert.equal(view.element.className, 'base shared custom');
    assert.equal(view.element.style.getPropertyValue('--new'), '');
    assert.equal(view.element.style.getPropertyValue('--accent'), '1');
    assert.equal(view.describe().style.color, 'red');
    view.reconcileRoot({ component: 'styled' });
    assert.equal(view.element.style.getPropertyValue('color'), 'green');
    assert.equal(view.element.className, 'base shared');
});

test('declarative structures validate and compile independent style snapshots', () => {
    const source = root({ '--accent': 'pink' });
    validateStructure(source, [], [], {}, 'composite-owner');
    const node = compileStructure(source, {}, {}, {});
    assert.deepEqual(node.style, source.style); assert.notEqual(node.style, source.style);
    assert.equal(node.className, source.className);
    assert.throws(() => validateStructure(root({ fontSize: '1px' }), [], [], {}, 'composite-owner'), /CSS/);
});
