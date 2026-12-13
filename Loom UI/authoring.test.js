import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../Loom%20Core/index.js';
import { forExtension } from './authoring.js';
import { registerComponent, listComponents, resetComponents } from './components.js';
import { BUILTIN_COMPONENTS } from './builtin-components.js';
import { installDomFixture, createEvent } from './dom-fixture.js';
import { createView, getView, listViews, resetViews } from './views.js';

let seq = 0;
const text = value => ({ component: 'text', props: { text: String(value) } });
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function setup(t, managed = false) {
    const dom = installDomFixture();
    const owner = 'author-test-' + (++seq), builtin = owner + '-ui';
    core.registerExtension({ id: builtin, name: builtin });
    for (const definition of BUILTIN_COMPONENTS) registerComponent(builtin, definition);
    if (managed) core.loadExtension({ id: owner, name: owner, activate() {} });
    else core.registerExtension({ id: owner, name: owner });
    if (managed) core.activateExtension(owner);
    const scope = forExtension(owner);
    t.after(() => { scope.dispose(); resetViews(); resetComponents(); core.unregisterExtension(owner); core.unregisterExtension(builtin); dom.uninstall(); });
    return { owner, scope, dom };
}

test('app CSS validates before mounting and empty CSS lifetime is isolated', async t => {
    const { scope } = setup(t);
    assert.throws(() => scope.mount({ target: document.body, css: 42, render: () => text('bad') }), /css must be a string/);
    assert.throws(() => scope.mount({ target: document.body, css: '@import \"x.css\";', render: () => text('bad') }), /Unsupported composite CSS/);
    const a = scope.mount({ target: document.body, css: '', render: () => text('a') });
    const b = scope.mount({ target: document.body, css: '', render: () => text('b') });
    await Promise.all([a.ready, b.ready]);
    assert.notEqual(a.element.getAttribute('data-loom-scope'), b.element.getAttribute('data-loom-scope'));
    const wrapper = a.element;
    a.destroy();
    assert.equal(wrapper.hasAttribute('data-loom-scope'), false);
    assert.equal(b.status, 'mounted');
});

test('scoped registration namespaces local IDs and expires without touching other owners', t => {
    const { owner, scope } = setup(t);
    const result = scope.registerComponent({ id: 'label', name: 'label', props: {}, mount: () => document.createElement('span') });
    assert.equal(result.id, owner + '.label');
    assert.equal(result.extensionId, owner);
    assert.equal(scope.componentId('label'), result.id);
    scope.dispose();
    assert.equal(listComponents(owner).length, 0);
    assert.throws(() => scope.mount({ render: () => text('late') }), error => error.code === 'UI_SCOPE_DISPOSED');
});

test('two apps keep independent immutable state, bind candidate values and incrementally update events', async t => {
    const { scope } = setup(t);
    const render = (state, app) => ({ component: 'column', children: [
        { component: 'input', key: 'draft', props: { value: app.bind('name').value }, on: { change: ({ payload }) => app.bind('name').set(payload.value) } },
        { component: 'button', key: 'step', props: { label: String(state.count) }, on: { click: () => app.setState({ count: state.count + 1 }) } },
    ] });
    const a = scope.mount({ target: document.body, state: { name: '', count: 0, nested: { value: 1 } }, render });
    const b = scope.mount({ target: document.body, state: { name: 'other', count: 10 }, render });
    await Promise.all([a.ready, b.ready]);
    const input = a.element.querySelector('input'); input.focus();
    input.value = 'edited'; input.dispatchEvent(createEvent('change'));
    assert.equal(a.state.name, 'edited'); assert.equal(input.value, 'edited');
    assert.equal(a.element.querySelector('input'), input);
    assert.equal(document.activeElement, input);
    a.element.querySelector('button').dispatchEvent(createEvent('click')); a.element.querySelector('button').dispatchEvent(createEvent('click'));
    assert.equal(a.state.count, 2); assert.equal(b.state.count, 10);
    assert.throws(() => { a.state.nested.value = 9; }, TypeError);
    assert.equal(a.state.nested.value, 1);
    assert.equal(b.state.name, 'other');
});

test('destroying a stale app does not remove a same-id replacement view', async t => {
    const { owner, scope } = setup(t);
    const app = scope.mount({ name: 'stable', target: document.body, render: () => text('app') });
    await app.ready;
    const oldView = getView(app.id);
    assert.ok(oldView);
    oldView.destroy();
    const replacement = createView(owner, { id: app.id, target: document.body, root: text('replacement') });
    const replacementElement = replacement.element;

    app.destroy();

    assert.equal(getView(app.id)?.element, replacementElement);
    assert.equal(replacementElement.isConnected, true);
    assert.equal(replacementElement.textContent, 'replacement');
    replacement.destroy();
});

test('disposing scope during first render aborts app before mount completes', async t => {
    const { scope } = setup(t);
    const app = scope.mount({ target: document.body, render: () => { scope.dispose(); return text('late'); } });
    await assert.rejects(app.ready, error => error.code === 'UI_APP_DISPOSED');
    assert.equal(app.signal.aborted, true);
    assert.equal(app.element.isConnected, false);
    assert.equal(listViews(app.extensionId).some(view => view.id === app.id), false);
});

test('render validation failure preserves the old state and DOM, followed by valid recovery', async t => {
    const { scope } = setup(t); const errors = [];
    const app = scope.mount({ target: document.body, state: { value: 'old' }, onError: error => errors.push(error), render: state => state.value === 'bad' ? { component: 'missing' } : text(state.value) });
    await app.ready; const before = app.element.children[0];
    assert.throws(() => app.setState({ value: 'bad' }), /unavailable|Unknown component/);
    assert.equal(app.state.value, 'old'); assert.equal(app.element.children[0], before);
    assert.equal(before.textContent, 'old'); assert.equal(errors.length, 1);
    app.setState({ value: 'new' }); assert.equal(before.textContent, 'new'); assert.equal(app.error, null);
    assert.throws(() => app.setState({ value: undefined }), /JSON/);
    assert.equal(app.state.value, 'new');
});

test('render writes and async render functions are rejected with observable ready failure', async t => {
    const { scope } = setup(t);
    const a = scope.mount({ target: document.body, state: {}, render: (_, app) => { app.setState({ x: 1 }); return text('bad'); } });
    await assert.rejects(a.ready, error => error.code === 'UI_RENDER_WRITE');
    assert.equal(a.status, 'failed'); assert.equal(a.signal.aborted, true);
    const b = scope.mount({ target: document.body, render: async () => text('bad') });
    await assert.rejects(b.ready, /synchronous/);
    assert.equal(b.element.isConnected, false);
});

test('mount waits for a late selector, default slot mounts multiple apps, cancellation removes pending work', async t => {
    const { scope } = setup(t);
    const app = scope.mount({ target: '#late-author', timeoutMs: 500, state: { value: 1 }, render: state => text(state.value) });
    app.setState({ value: 2 });
    const target = document.createElement('div'); target.id = 'late-author'; document.body.append(target);
    await app.ready; assert.equal(app.element.textContent, '2');
    const panel = document.createElement('div'); panel.id = 'loom_panel';
    const content = document.createElement('div'); content.className = 'loom_panel_content'; panel.append(content); document.body.append(panel);
    const one = scope.mount({ render: () => text('one') }), two = scope.mount({ render: () => text('two') });
    await Promise.all([one.ready, two.ready]); assert.equal(content.children.length, 2);
    const waiting = scope.mount({ target: '#never-author', render: () => text('no') });
    waiting.destroy(); await assert.rejects(waiting.ready, error => error.code === 'UI_APP_DISPOSED');
    assert.equal(waiting.status, 'disposed');
});

test('timeout, invalid selector and pre-aborted signals are observable and leave no view', async t => {
    const { scope } = setup(t);
    const app = scope.mount({ target: '#missing-author', timeoutMs: 1, render: () => text('no') });
    await assert.rejects(app.ready, error => error.code === 'UI_MOUNT_TIMEOUT');
    assert.equal(app.status, 'failed'); assert.equal(listViews(app.extensionId).length, 0);
    const controller = new AbortController(); controller.abort();
    const cancelled = scope.mount({ target: document.body, signal: controller.signal, render: () => text('no') });
    await assert.rejects(cancelled.ready); assert.equal(cancelled.element, null);
});

test('state updater re-entry cannot overwrite a nested state commit', async t => {
    const { scope } = setup(t);
    const app = scope.mount({ target: document.body, state: { value: 0 }, render: state => text(state.value) });
    await app.ready;
    assert.throws(() => app.setState(() => { app.setState({ value: 1 }); return { value: 2 }; }), error => error.code === 'UI_STATE_REENTRY');
    assert.equal(app.state.value, 0); assert.equal(app.element.textContent, '0');
    app.setState({ value: 3 }); assert.equal(app.state.value, 3);
});

test('actions deduplicate, publish busy/error and retry with current state', async t => {
    const { scope } = setup(t); const gate = deferred(); let calls = 0, fail = false;
    const app = scope.mount({ target: document.body, state: { value: 0 }, actions: {
        load: async context => { calls++; if (fail) throw new Error('expected failure'); await gate.promise; context.setState(({ value }) => ({ value: value + 1 })); return context.state.value; },
    }, render: (state, app) => text(app.actions.load.pending ? 'busy' : app.actions.load.error?.message ?? state.value) });
    await app.ready;
    const first = app.actions.load.run(); assert.equal(app.actions.load.run(), first);
    assert.equal(app.actions.load.pending, true); assert.equal(app.element.textContent, 'busy');
    gate.resolve(); assert.deepEqual(await first, { success: true, data: 1 }); assert.equal(calls, 1);
    assert.equal(app.element.textContent, '1'); assert.equal(app.actions.load.pending, false);
    fail = true; const result = await app.actions.load.run(); assert.equal(result.success, false); assert.match(app.actions.load.error.message, /expected failure/);
    fail = false; assert.equal((await app.actions.load.run()).success, true); assert.equal(app.state.value, 2);
});

test('cancel promptly settles an uncooperative action and blocks its late state write', async t => {
    const { scope } = setup(t); const gate = deferred(); let late;
    const app = scope.mount({ target: document.body, state: { value: 'old' }, actions: { load: async context => { await gate.promise; try { context.setState({ value: 'late' }); } catch (error) { late = error.code; } } }, render: state => text(state.value) });
    await app.ready; const running = app.actions.load.run(); await turn();
    assert.equal(app.actions.load.cancel(), true);
    assert.equal((await running).error.code, 'UI_ACTION_CANCELLED');
    gate.resolve(); await turn(); assert.equal(late, 'UI_ACTION_CANCELLED'); assert.equal(app.state.value, 'old');
});

test('owner direct deactivation destroys apps, pending actions and scoped components; new generation stays independent', async t => {
    const { scope, owner } = setup(t, true); const gate = deferred();
    scope.registerComponent({ id: 'custom', name: 'custom', props: {}, mount: () => document.createElement('span') });
    const app = scope.mount({ target: document.body, actions: { load: async () => gate.promise }, render: () => text('active') });
    await app.ready; const running = app.actions.load.run(); await turn();
    core.deactivateExtension(owner);
    assert.equal(app.signal.aborted, true); assert.equal(scope.signal.aborted, true);
    assert.equal(app.element.isConnected, false); assert.equal(listComponents(owner).length, 0);
    assert.equal((await running).error.code, 'UI_ACTION_CANCELLED');
    core.activateExtension(owner); const fresh = forExtension(owner);
    const replacement = fresh.mount({ name: 'new', target: document.body, render: () => text('fresh') });
    await replacement.ready; assert.equal(replacement.element.textContent, 'fresh');
    gate.resolve('old'); await turn(); assert.equal(replacement.element.textContent, 'fresh');
    fresh.dispose();
});

test('action capability calls combine caller and action cancellation signals', { timeout: 2000 }, async t => {
    const { scope, owner } = setup(t);
    const entered = [deferred(), deferred()];
    const signals = [];
    let count = 0;
    core.registerCapability(owner, {
        id: 'wait', name: 'wait', input: { type: 'null' }, output: { type: 'integer' },
        execute(_, context) {
            const index = count++;
            signals[index] = context.signal;
            entered[index].resolve();
            return new Promise(resolve => {
                const finish = () => resolve(1);
                context.signal.addEventListener('abort', finish, { once: true });
                if (context.signal.aborted) finish();
            });
        },
    });
    const external = [new AbortController(), new AbortController()];
    let invocation = 0;
    const app = scope.mount({ target: document.body, actions: {
        invoke: async context => {
            const result = await context.call(owner, 'wait', null, { signal: external[invocation++].signal });
            if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
            return result.data;
        },
    }, render: () => text('wait') });
    await app.ready;

    const callerCancelled = app.actions.invoke.run();
    await entered[0].promise;
    external[0].abort();
    assert.equal((await callerCancelled).error.code, 'CALL_CANCELLED');
    assert.equal(signals[0].aborted, true, 'caller signal cancels the Core request');

    const actionCancelled = app.actions.invoke.run();
    await entered[1].promise;
    app.actions.invoke.cancel();
    assert.equal((await actionCancelled).error.code, 'UI_ACTION_CANCELLED');
    assert.equal(signals[1].aborted, true, 'action cancellation also cancels the Core request');
});

test('action calls use existing Core permissions and cannot borrow provider grants', async t => {
    const { scope, owner } = setup(t);
    core.registerCapability(owner, { id: 'protected', name: 'protected', permissions: ['author.write'], input: { type: 'null' }, output: { type: 'integer' }, execute: () => 1 });
    const app = scope.mount({ target: document.body, actions: { call: async context => { const result = await context.call(owner, 'protected', null); if (!result.success) throw Object.assign(new Error(result.error.message), result.error); return result.data; } }, render: () => text('permission') });
    await app.ready; const denied = await app.actions.call.run(); assert.equal(denied.error.code, 'PERMISSION_DENIED');
    core.grantPermission(owner, 'author.write'); assert.deepEqual(await app.actions.call.run(), { success: true, data: 1 });
});
