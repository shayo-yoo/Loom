/** Browser acceptance for whole-world activation and scenario groups. */
const TIMEOUT = 20_000;
const PANEL = '#loom_wbm_panel';
const STATE_KEY = 'worldBookGroups';

export async function probeWorldBookGroups(cdp, assertThat, { books, runId, url, hostReady }) {
    const [book, second, outside] = books;
    const owner = 'verify-wbm-' + runId;
    const names = ['Scene A ' + runId, 'Scene B ' + runId];
    let baseline, metrics = false, failure;
    const created = new Set();
    const page = (fn, arg = {}) => cdp.evaluate('return (' + fn.toString() + ')(' + JSON.stringify(arg) + ');', TIMEOUT);
    const check = (name, ok, detail = '') => {
        const value = typeof detail === 'string' ? detail : JSON.stringify(detail);
        assertThat('world-book groups: ' + name, Boolean(ok), value);
        if (!ok) throw new Error(name + ': ' + value);
    };
    const same = (a, b) => Array.isArray(a) && a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);
    const call = (id, input = null) => page(async ({ owner, id, input }) => {
        if (!Loom.getExtensionState(owner)) Loom.registerExtension({ id: owner, name: 'World-book group acceptance' });
        for (const permission of ['host.worldinfo.manage', 'host.worldinfo.write']) {
            if (!Loom.checkPermission(owner, permission)) Loom.grantPermission(owner, permission);
        }
        return Loom.executeCapability('loom-host', id, input, { caller: owner });
    }, { owner, id, input });
    const selected = async () => {
        const result = await call('worlds.selection.get');
        if (!result.success) throw new Error(JSON.stringify(result.error));
        return result.data.names;
    };
    const waitNames = async (expected, label) => {
        const value = await cdp.waitFor('const r=await Loom.executeCapability("loom-host","worlds.selection.get",null);const e=' + JSON.stringify([...expected].sort()) + ';const a=r.data?.names?.slice().sort();return r.success&&a.length===e.length&&a.every((n,i)=>n===e[i])?a:false;', TIMEOUT, label);
        check(label, same(value, expected), value);
    };
    const click = async query => {
        const point = await cdp.waitFor('const q=' + JSON.stringify(query) + ';const p=document.querySelector("#loom_wbm_panel");const row=q.book?[...p.querySelectorAll(".wbm-book-row")].find(e=>[...e.querySelectorAll("label span")].some(s=>s.textContent===q.book)):p;const e=q.selector?document.querySelector(q.selector):q.toggle?row?.querySelector("label"):[...(row?.querySelectorAll("button")||[])].find(b=>b.textContent.trim()===q.text);e?.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});const r=e?.getBoundingClientRect();if(!r||e.disabled||r.width<=0||r.height<=0)return false;const x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return h&&e.contains(h)?{x,y}:false;', TIMEOUT, 'coordinate target ' + JSON.stringify(query));
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    };
    const input = (selector, value) => page(({ selector, value }) => {
        const e = document.querySelector(selector);
        if (!e) throw new Error('Missing input ' + selector);
        e.focus(); e.value = value;
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
        e.blur();
    }, { selector, value });
    const waitGroups = predicate => cdp.waitFor('const s=Loom.getState("world-book-manager",' + JSON.stringify(STATE_KEY) + ');return s&&(' + predicate.toString() + ')(s)?s:false;', TIMEOUT, 'group state');
    const choose = async id => { await input(PANEL + ' .wbm-group-select', id); };
    const open = async () => {
        if (await page(() => document.querySelector('#loom_wbm_panel')?.style.display === 'none')) await click({ selector: '#loom_wbm_button' });
        await cdp.waitFor('return !!document.querySelector("#loom_wbm_panel .wbm-book-row");', TIMEOUT, 'manager rows');
    };
    try {
        baseline = await page(({ key }) => ({
            state: Loom.getState('world-book-manager', key) ?? null,
            statePresent: Loom.getState('world-book-manager', key) !== undefined,
            permission: Loom.checkPermission('world-book-manager', 'host.worldinfo.manage'),
        }), { key: STATE_KEY });
        baseline.names = await selected();
        const collision = await page(({ books }) => books.filter(n => SillyTavern.getContext().getWorldInfoNames().includes(n)), { books: [second, outside] });
        check('additional scratch names have no collision', !collision.length, collision);
        for (const name of [second, outside]) {
            const result = await call('worlds.create', { name });
            if (result.success) created.add(name);
            check('create ' + name, result.success, result.error ?? result.data);
        }
        await page(({ key }) => {
            Loom.deleteState('world-book-manager', key);
            if (Loom.checkPermission('world-book-manager', 'host.worldinfo.manage')) Loom.revokePermission('world-book-manager', 'host.worldinfo.manage');
            document.getElementById('loom_close')?.click();
        }, { key: STATE_KEY });
        await page(async () => LoomUI.reloadExtension('world-book-manager'));
        await cdp.waitFor('return Loom.getExtensionState("world-book-manager")?.state==="active"&&!!document.querySelector("#loom_wbm_button");', TIMEOUT, 'manager with clean group state');
        const seed = await call('worlds.selection.set', { names: [outside] });
        check('initial global fixture selection saves', seed.success, seed.error ?? seed.data);
        await open();
        const native = await page(({ books }) => books.map(name => {
            const e = [...document.querySelectorAll('#world_info option')].find(o => o.textContent === name);
            return { name, value: e?.value, selected: e?.selected };
        }), { books });
        check('real ST options use numeric values and show selected world', native.every(e => /^\d+$/.test(e.value)) && native.find(e => e.name === outside)?.selected, native);
        await click({ book, toggle: true });
        await cdp.waitFor('return /权限|授权|PERMISSION_DENIED/.test(document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"");', TIMEOUT, 'permission denial');
        const denied = await page(({ book }) => {
            const row = [...document.querySelectorAll('#loom_wbm_panel .wbm-book-row')].find(e => [...e.querySelectorAll('label span')].some(s => s.textContent === book));
            return { checked: row?.querySelector('input')?.checked, text: document.querySelector('#loom_wbm_panel .wbm-status')?.textContent };
        }, { book });
        check('denied toggle explains permission and leaves selection unchanged', !denied.checked && same(await selected(), [outside]), denied);
        await page(() => Loom.grantPermission('world-book-manager', 'host.worldinfo.manage'));
        await click({ book, toggle: true });
        await waitNames([outside, book], 'single book enable preserves unrelated selection');
        await click({ book, toggle: true });
        await waitNames([outside], 'single book disable');
        const entries = await call('worlds.entries', { name: book });
        check('whole-book toggles preserve enabled entry flags', entries.success && entries.data.total === 12 && entries.data.entries.every(e => e.enabled), entries.data ?? entries.error);
        for (const name of [book, second, outside]) {
            await click({ book: name, toggle: true });
            await waitNames(name === book ? [outside, book] : name === second ? [outside, book, second] : [book, second], 'prepare first group ' + name);
        }
        await input(PANEL + ' .wbm-group-name', names[0]);
        await click({ text: '新建分组' });
        let state = await waitGroups(s => s.groups.length === 1);
        const first = state.groups[0].id;
        check('new group captures selected books with stable id', state.version === 1 && Boolean(first) && state.groups[0].name === names[0] && same(state.groups[0].books, [book, second]), state);
        await input(PANEL + ' .wbm-group-name', names[0] + ' renamed');
        await click({ text: '重命名' });
        state = await waitGroups(s => s.groups[0].name.endsWith(' renamed'));
        check('rename preserves group id and members', state.groups[0].id === first && same(state.groups[0].books, [book, second]), state);
        await click({ book: second, text: '移出分组' });
        state = await waitGroups(s => s.groups[0].books.length === 1);
        check('member removal does not change global selection', same(state.groups[0].books, [book]) && same(await selected(), [book, second]), state);
        await click({ book: second, text: '加入分组' });
        await waitGroups(s => s.groups[0].books.length === 2);
        await click({ book: second, toggle: true });
        await waitNames([book], 'prepare captured selection');
        await click({ text: '保存当前启用' });
        state = await waitGroups(s => s.groups[0].books.length === 1);
        check('save current enabled replaces group membership', same(state.groups[0].books, [book]), state);
        await click({ book: second, text: '加入分组' });
        await waitGroups(s => s.groups[0].books.length === 2);
        await click({ book, toggle: true });
        await waitNames([], 'prepare second scenario');
        await click({ book: outside, toggle: true });
        await waitNames([outside], 'second scenario selection');
        await input(PANEL + ' .wbm-group-name', names[1]);
        await click({ text: '新建分组' });
        state = await waitGroups(s => s.groups.length === 2);
        const secondGroup = state.groups.find(g => g.name === names[1]);
        check('second group has independent membership', Boolean(secondGroup) && same(secondGroup.books, [outside]), state);
        await choose(first); await click({ text: '切换到此组' });
        await waitNames([book, second], 'switch replaces full global selection');
        const nativeSelected = await page(() => [...document.querySelectorAll('#world_info option:checked')].map(e => e.textContent));
        check('switch updates the real native selector', same(nativeSelected, [book, second]), nativeSelected);
        await choose(secondGroup.id); await click({ text: '启用整组' });
        await waitNames([book, second, outside], 'enable group merges current selection');
        await choose(first); await click({ text: '关闭整组' });
        await waitNames([outside], 'disable group preserves other selected books');
        const saves = cdp.settingsSaves;
        await page(() => SillyTavern.getContext().saveSettingsDebounced());
        check('group changes flush before full reload', await cdp.waitForSettingsSave(saves, 12_000));
        const expectedState = await page(({ key }) => Loom.getState('world-book-manager', key), { key: STATE_KEY });
        await cdp.send('Page.navigate', { url });
        await hostReady(cdp, 'world-book groups after reload');
        await cdp.waitFor('return Loom?.getExtensionState("world-book-manager")?.state==="active";', TIMEOUT, 'manager after reload');
        const restored = await page(({ key }) => Loom.getState('world-book-manager', key), { key: STATE_KEY });
        check('groups and stable ids survive full page reload', JSON.stringify(restored) === JSON.stringify(expectedState), restored);
        check('global selection survives full page reload', same(await selected(), [outside]), await selected());
        await open();
        const options = await page(() => [...document.querySelectorAll('#loom_wbm_panel .wbm-group-select option')].map(e => ({ value: e.value, label: e.textContent })));
        check('persisted groups return to manager menu', options.some(e => e.value === first && e.label.includes(' renamed')) && options.some(e => e.value === secondGroup.id), options);
        await choose(secondGroup.id); await click({ text: '删除分组' });
        state = await waitGroups(s => s.groups.length === 1);
        check('group deletion does not change selected books', state.groups[0].id === first && same(await selected(), [outside]), state);
        await choose(first);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); metrics = true;
        const mobile = await page(() => {
            const panel = document.querySelector('#loom_wbm_panel'), r = panel.getBoundingClientRect();
            const controls = [...panel.querySelectorAll('button,input,select')].map(e => e.matches('input[type=checkbox]') ? e.closest('label') : e);
            return { left: r.left, right: r.right, client: panel.clientWidth, scroll: panel.scrollWidth, controls: controls.filter(e => e.getBoundingClientRect().width > 0).map(e => { const b = e.getBoundingClientRect(); return { w: b.width, h: b.height, text: e.textContent.slice(0, 55) }; }) };
        });
        check('390px layout has 44px touch targets and no horizontal overflow', mobile.left >= -1 && mobile.right <= 391 && mobile.scroll <= mobile.client + 1 && mobile.controls.length > 0 && mobile.controls.every(e => e.w >= 44 && e.h >= 44), mobile);
        await cdp.send('Emulation.clearDeviceMetricsOverride'); metrics = false;
        const missingName = '__loom_verify_' + runId + '_missing_world__';
        const missingId = 'verify-missing-' + runId;
        await page(async ({ key, missingId, missingName }) => {
            const value = Loom.getState('world-book-manager', key);
            Loom.setState('world-book-manager', key, { version: 1, groups: [...value.groups, { id: missingId, name: 'Missing fixture', books: [missingName] }] });
            await LoomUI.reloadExtension('world-book-manager');
        }, { key: STATE_KEY, missingId, missingName });
        await open(); await choose(missingId);
        check('stale group references are visible for repair', await page(({ missingName }) => document.querySelector('#loom_wbm_panel')?.textContent.includes('已失效：' + missingName), { missingName }));
        await click({ text: '切换到此组' });
        await cdp.waitFor('return /不存在|失效/.test(document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"");', TIMEOUT, 'stale group failure');
        check('stale group switch leaves selection unchanged', same(await selected(), [outside]));
        await click({ text: '移出分组' });
        await waitGroups(s => s.groups.at(-1).books.length === 0);
        check('empty group explicitly explains that switching clears global activation', await page(() => document.querySelector('#loom_wbm_panel')?.textContent.includes('此组为空，切换将清空全局启用')));
        await click({ text: '切换到此组' });
        await waitNames([], 'empty group switch clears global selection');
        await page(async () => LoomUI.setExtensionEnabled('world-book-manager', false));
        check('disabling removes manager panel, launcher and scoped style', await page(() => !document.querySelector('#loom_wbm_panel') && !document.querySelector('#loom_wbm_button') && !document.querySelector('#loom_wbm_style')));
        await page(async () => LoomUI.setExtensionEnabled('world-book-manager', true));
        check('reenabling mounts exactly one panel and launcher', await page(() => document.querySelectorAll('#loom_wbm_panel').length === 1 && document.querySelectorAll('#loom_wbm_button').length === 1));
    } catch (error) { failure = error; }
    finally {
        if (metrics) try { await cdp.send('Emulation.clearDeviceMetricsOverride'); } catch (error) { failure ??= error; }
        try {
            if (baseline) {
                const restored = await call('worlds.selection.set', { names: baseline.names });
                if (!restored.success) throw new Error('Restore selection failed: ' + JSON.stringify(restored.error));
                await page(({ key, baseline }) => {
                    if (baseline.statePresent) Loom.setState('world-book-manager', key, baseline.state);
                    else Loom.deleteState('world-book-manager', key);
                    if (!baseline.permission && Loom.checkPermission('world-book-manager', 'host.worldinfo.manage')) Loom.revokePermission('world-book-manager', 'host.worldinfo.manage');
                    if (baseline.permission && !Loom.checkPermission('world-book-manager', 'host.worldinfo.manage')) Loom.grantPermission('world-book-manager', 'host.worldinfo.manage');
                }, { key: STATE_KEY, baseline });
                await page(async () => LoomUI.reloadExtension('world-book-manager'));
            }
            for (const name of created) {
                const result = await call('worlds.remove', { name, confirm: name });
                if (!result.success) throw new Error('Fixture removal failed: ' + name + ': ' + JSON.stringify(result.error));
            }
            await page(({ owner }) => { if (Loom.getExtensionState(owner)) Loom.unregisterExtension(owner); }, { owner });
            check('cleanup restores original selection and removes extra fixture books', !baseline || same(await page(async () => (await Loom.executeCapability('loom-host', 'worlds.selection.get', null)).data?.names), baseline.names));
        } catch (error) { failure = failure ? new AggregateError([failure, error], 'group probe and cleanup failed') : error; }
    }
    if (failure) throw failure;
}
