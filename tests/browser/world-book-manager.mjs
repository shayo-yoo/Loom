/** Browser acceptance for whole-world activation and scenario groups. */
const TIMEOUT = 20_000;
const PANEL = '#loom_wbm_panel';
const STATE_KEY = 'worldBookGroups';

export async function probeWorldBookGroups(cdp, assertThat, { books, runId, url, hostReady }) {
    const [book, second, outside] = books;
    const owner = 'verify-wbm-' + runId;
    const names = ['Scene A ' + runId, 'Scene B ' + runId];
    let baseline, cardBaseline, metrics = false, failure;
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
        for (const permission of ['host.worldinfo.manage', 'host.worldinfo.write', 'host.characters.write']) {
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
        const point = await cdp.waitFor('const q=' + JSON.stringify(query) + ';const p=document.querySelector("#loom_wbm_panel");const row=q.book?[...p.querySelectorAll(".wbm-book-row")].find(e=>e.dataset.book===q.book):p;const e=q.selector?document.querySelector(q.selector):q.toggle?row?.querySelector(".wbm-book-enabled input"):q.selectBook?row?.querySelector(".wbm-book-select input"):[...(row?.querySelectorAll("button")||[])].find(b=>b.textContent.trim()===q.text);e?.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=e?.getBoundingClientRect();if(!r||e.disabled||r.width<=0||r.height<=0)return false;const x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return h&&e.contains(h)?{x,y}:false;', TIMEOUT, 'coordinate target ' + JSON.stringify(query));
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
    const waitGroups = (predicate, values = {}) => cdp.waitFor('const s=Loom.getState("world-book-manager",' + JSON.stringify(STATE_KEY) + ');const q=' + JSON.stringify(values) + ';return s&&(' + predicate.toString() + ')(s,q)?s:false;', TIMEOUT, 'group state');
    const waitIdle = () => cdp.waitFor('return !document.querySelector("#loom_wbm_panel .wbm-group-select")?.disabled;', TIMEOUT, 'group controls ready');
    const choose = async id => { await input(PANEL + ' .wbm-group-select', id); };
    const clickMemberAction = (book, text) => click({ book, text });
    const open = async () => {
        if (await page(() => document.querySelector('#loom_wbm_panel')?.style.display === 'none')) {
            const unobstructed = await page(() => { const button = document.querySelector('#loom_wbm_button'), rect = button?.getBoundingClientRect(); return Boolean(rect && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))); });
            if (unobstructed) await click({ selector: '#loom_wbm_button' });
            else await page(() => document.querySelector('#loom_wbm_button')?.click());
        }
        await cdp.waitFor('return !!document.querySelector("#loom_wbm_panel .wbm-book-row");', TIMEOUT, 'manager rows');
    };
    try {
        baseline = await page(({ key }) => ({
            state: Loom.getState('world-book-manager', key) ?? null,
            statePresent: Loom.getState('world-book-manager', key) !== undefined,
            permission: Loom.checkPermission('world-book-manager', 'host.worldinfo.manage'),
        }), { key: STATE_KEY });
        baseline.names = await selected();
        const contextSnapshot = await call('context.snapshot');
        if (contextSnapshot.success && contextSnapshot.data.characterName) {
            const card = await call('characters.get', { name: contextSnapshot.data.characterName });
            if (card.success && card.data) cardBaseline = { name: card.data.avatar, tags: card.data.tags };
        }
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
        check('book list separates globally enabled and disabled books into foldable sections', await page(() => document.querySelectorAll('#loom_wbm_panel .wbm-book-list > .wbm-state-group').length === 2));
        check('entry toolbar exposes configurable sorting and body replacement', await page(() => document.querySelector('#loom_wbm_panel .wbm-sort-order')?.options.length === 9 && Boolean(document.querySelector('#loom_wbm_panel .wbm-replace'))));
        const native = await page(({ books }) => books.map(name => {
            const e = [...document.querySelectorAll('#world_info option')].find(o => o.textContent === name);
            return { name, value: e?.value, selected: e?.selected };
        }), { books });
        check('real ST options use numeric values and show selected world', native.every(e => /^\d+$/.test(e.value)) && native.find(e => e.name === outside)?.selected, native);
        const expandedLayout = await page(() => {
            const panel = document.querySelector('#loom_wbm_panel');
            const group = panel?.querySelector('.wbm-group-box');
            const list = panel?.querySelector('.wbm-book-list');
            return { open: group?.open, groupHeight: group?.getBoundingClientRect().height, listTop: list?.getBoundingClientRect().top + (list?.parentElement.scrollTop ?? 0) };
        });
        await click({ selector: PANEL + ' .wbm-group-box > summary' });
        await cdp.waitFor('return document.querySelector("#loom_wbm_panel .wbm-group-box")?.open===false;', TIMEOUT, 'desktop group collapse');
        const collapsedLayout = await page(() => {
            const panel = document.querySelector('#loom_wbm_panel');
            const group = panel?.querySelector('.wbm-group-box');
            const summary = panel?.querySelector('.wbm-group-box > summary');
            const list = panel?.querySelector('.wbm-book-list');
            return { groupHeight: group?.getBoundingClientRect().height, summaryHeight: summary?.getBoundingClientRect().height, listTop: list?.getBoundingClientRect().top + (list?.parentElement.scrollTop ?? 0), listHeight: list?.getBoundingClientRect().height };
        });
        check('desktop collapsed group releases its reserved blank area', expandedLayout.open && collapsedLayout.groupHeight <= collapsedLayout.summaryHeight + 24 && collapsedLayout.listHeight > 0, { expandedLayout, collapsedLayout });
        await click({ selector: PANEL + ' .wbm-group-box > summary' });
        await cdp.waitFor('return document.querySelector("#loom_wbm_panel .wbm-group-box")?.open===true;', TIMEOUT, 'desktop group expand');
        const reopenedLayout = await page(() => {
            const panel = document.querySelector('#loom_wbm_panel');
            const group = panel?.querySelector('.wbm-group-box');
            const list = panel?.querySelector('.wbm-book-list');
            return { groupHeight: group?.getBoundingClientRect().height, listTop: list?.getBoundingClientRect().top + (list?.parentElement.scrollTop ?? 0) };
        });
        check('desktop expanded group pushes the world-book list down', reopenedLayout.groupHeight > collapsedLayout.groupHeight + 24 && reopenedLayout.listTop > collapsedLayout.listTop + 12, { collapsedLayout, reopenedLayout });
        await click({ book, toggle: true });
        await cdp.waitFor('return /权限|授权|PERMISSION_DENIED/.test(document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"");', TIMEOUT, 'permission denial');
        const denied = await page(({ book }) => {
            const row = document.querySelector('#loom_wbm_panel .wbm-book-row[data-book="' + CSS.escape(book) + '"]');
            return { checked: row?.querySelector('.wbm-book-enabled input')?.checked, text: document.querySelector('#loom_wbm_panel .wbm-status')?.textContent };
        }, { book });
        check('denied toggle explains permission and leaves selection unchanged', !denied.checked && same(await selected(), [outside]), denied);
        await page(() => Loom.grantPermission('world-book-manager', 'host.worldinfo.manage'));
        await click({ book, selectBook: true });
        await click({ book: second, selectBook: true });
        await input(PANEL + ' .wbm-bulk select', 'enable');
        await click({ text: '执行' });
        await waitNames([...new Set([...seed.data.names, book, second])], 'bulk enable merges selected books');
        await input(PANEL + ' .wbm-bulk select', 'disable');
        await click({ text: '执行' });
        await waitNames(seed.data.names.filter(name => name !== book && name !== second), 'bulk disable removes selected books');
        await click({ book, selectBook: true });
        await click({ book: second, selectBook: true });
        const bulkImportNames = ['Import A ' + runId, 'Import B ' + runId];
        const importPayload = { format: 'loom-world-book-bundle', version: 1, worldBooks: bulkImportNames.map((name, index) => ({ name, data: { entries: { 0: { uid: 0, comment: name, content: 'bulk import fixture ' + index } } } })) };
        await page(({ payload }) => {
            const input = document.querySelector('#loom_wbm_panel .wbm-bulk input[type=file]');
            const transfer = new DataTransfer();
            transfer.items.add(new File([JSON.stringify(payload)], 'bulk-fixture.json', { type: 'application/json' }));
            input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
        }, { payload: importPayload });
        const importedList = await cdp.waitFor('const r=await Loom.executeCapability("loom-host","worlds.list",null);const names=' + JSON.stringify(bulkImportNames) + ';return r.success&&names.every(n=>r.data.includes(n))?r.data:false;', TIMEOUT, 'multi-file import creates all bundle books');
        for (const name of bulkImportNames) created.add(name);
        check('bulk importer creates every book in an exported bundle', Boolean(importedList), importedList);
        await cdp.waitFor('return (document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"").includes("已导入 2 本");', TIMEOUT, 'bulk import status');
        await waitIdle();
        await click({ book: bulkImportNames[0], selectBook: true });
        await click({ book: bulkImportNames[1], selectBook: true });
        await page(() => {
            window.__wbmOldCreateObjectURL = URL.createObjectURL; window.__wbmOldAnchorClick = HTMLAnchorElement.prototype.click;
            URL.createObjectURL = blob => { window.__wbmExportBlob = blob; return 'blob:wbm-test'; };
            HTMLAnchorElement.prototype.click = function () { window.__wbmDownloadName = this.download; };
        });
        await input(PANEL + ' .wbm-bulk select', 'export');
        await click({ text: '执行' });
        await cdp.waitFor('return (document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"").includes("已导出 2 本");', TIMEOUT, 'bulk export status');
        const exported = await page(async () => ({ name: window.__wbmDownloadName, payload: JSON.parse(await window.__wbmExportBlob.text()) }));
        await page(() => { URL.createObjectURL = window.__wbmOldCreateObjectURL; HTMLAnchorElement.prototype.click = window.__wbmOldAnchorClick; delete window.__wbmOldCreateObjectURL; delete window.__wbmOldAnchorClick; });
        check('bulk export downloads a round-trip bundle with both source books', exported.name?.endsWith('.json') && exported.payload.format === 'loom-world-book-bundle' && same(exported.payload.worldBooks.map(item => item.name), bulkImportNames) && exported.payload.worldBooks.every((item, index) => item.data?.entries?.[0]?.content === 'bulk import fixture ' + index), exported);
        await waitIdle();
        await page(() => { window.__wbmOldConfirm = window.confirm; window.confirm = () => true; });
        await input(PANEL + ' .wbm-bulk select', 'remove');
        await click({ text: '执行' });
        await cdp.waitFor('const r=await Loom.executeCapability("loom-host","worlds.list",null);return r.success&&!r.data.includes(' + JSON.stringify(bulkImportNames[0]) + ')&&!r.data.includes(' + JSON.stringify(bulkImportNames[1]) + ');', TIMEOUT, 'bulk delete removes selected books');
        await page(() => { window.confirm = window.__wbmOldConfirm; delete window.__wbmOldConfirm; });
        await waitIdle();
        created.delete(bulkImportNames[0]); created.delete(bulkImportNames[1]);
        const resetBulkSelection = await call('worlds.selection.set', { names: seed.data.names });
        check('bulk operations restore the pre-operation global selection', resetBulkSelection.success && same(resetBulkSelection.data.names, seed.data.names));
        await click({ book, text: '编辑' });
        await cdp.waitFor('return !!document.querySelector("#loom_wbm_panel .loom-wbm-entry-row");', TIMEOUT, 'entry rows loaded');
        check('entry list separates enabled and disabled entries into foldable sections', await page(() => document.querySelectorAll('#loom_wbm_panel .wbm-entry-state-group').length === 2));
        const initialEntry = await page(async ({ book }) => {
            const result = await Loom.executeCapability('loom-host', 'worlds.export', { name: book }, { caller: 'verify-probe' });
            const [key, entry] = Object.entries(result.data?.data?.entries ?? {})[0] ?? [];
            return entry ? { uid: String(entry.uid ?? key), enabled: entry.disable !== true, content: entry.content ?? '' } : null;
        }, { book });
        check('entry fixture is readable for quick-toggle acceptance', Boolean(initialEntry), initialEntry);
        await click({ selector: PANEL + ' .loom-wbm-entry-row[data-uid="' + initialEntry.uid + '"] .loom-wbm-entry' });
        const enabledAccent = await page(() => getComputedStyle(document.querySelector('#loom_wbm_panel [data-field=enabled]')).accentColor);
        check('entry enabled checkbox uses a green filled accent', enabledAccent === 'rgb(34, 197, 94)', enabledAccent);
        await input(PANEL + ' [data-field=content]', initialEntry.content + ' draft quick-toggle test');
        const draftBeforeToggle = await page(() => ({ value: document.querySelector('#loom_wbm_panel [data-field=content]')?.value, disabled: document.querySelector('#loom_wbm_panel [data-field=content]')?.disabled, saveDisabled: [...document.querySelectorAll('#loom_wbm_panel button')].find(button => button.textContent === '保存')?.disabled, status: document.querySelector('#loom_wbm_panel .wbm-status')?.textContent }));
        check('editing another field creates a saveable draft before quick toggle', draftBeforeToggle.value?.endsWith(' draft quick-toggle test') && draftBeforeToggle.saveDisabled === false, draftBeforeToggle);
        await click({ selector: PANEL + ' .loom-wbm-entry-row[data-uid="' + initialEntry.uid + '"] .loom-wbm-entry-toggle input' });
        const toggledEntry = await cdp.waitFor('const r=await Loom.executeCapability("loom-host","worlds.export",' + JSON.stringify({ name: book }) + ',{caller:"verify-probe"});const e=Object.values(r.data?.data?.entries||{}).find(x=>String(x.uid)===' + JSON.stringify(initialEntry.uid) + ');return e&&((e.disable!==true)!==' + JSON.stringify(initialEntry.enabled) + ')?{enabled:e.disable!==true,content:e.content}:false;', TIMEOUT, 'entry toggle persisted');
        await cdp.waitFor('return (document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"").includes("并立即保存");', TIMEOUT, 'entry toggle UI completes');
        const draftState = await page(() => ({ value: document.querySelector('#loom_wbm_panel [data-field=content]')?.value, saveDisabled: [...document.querySelectorAll('#loom_wbm_panel button')].find(button => button.textContent === '保存')?.disabled }));
        check('entry row switch immediately persists only enabled and keeps other edits as draft', toggledEntry?.enabled === !initialEntry.enabled && toggledEntry?.content === initialEntry.content && draftState.value?.endsWith(' draft quick-toggle test') && draftState.saveDisabled === false, { saved: toggledEntry, draft: draftState });
        await click({ text: '撤销未保存修改' });
        await click({ selector: PANEL + ' .loom-wbm-entry-row[data-uid="' + initialEntry.uid + '"] .loom-wbm-entry-toggle input' });
        await cdp.waitFor('const r=await Loom.executeCapability("loom-host","worlds.export",' + JSON.stringify({ name: book }) + ',{caller:"verify-probe"});const e=Object.values(r.data?.data?.entries||{}).find(x=>String(x.uid)===' + JSON.stringify(initialEntry.uid) + ');return e&&(e.disable!==true)===' + JSON.stringify(initialEntry.enabled) + ';', TIMEOUT, 'entry toggle baseline restored');
        await cdp.waitFor('return (document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"").includes("并立即保存");', TIMEOUT, 'entry toggle restore UI completes');
        await open();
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
        await waitIdle();
        const first = state.groups[0].id;
        check('new group captures selected books with stable id', state.version === 1 && Boolean(first) && state.groups[0].name === names[0] && same(state.groups[0].books, [book, second]), state);
        await input(PANEL + ' .wbm-group-box textarea', 'verify-tag-' + runId);
        await click({ text: '保存 Tag 规则' });
        state = await waitGroups((s, q) => s.groups[0].tags[0] === q.tag, { tag: 'verify-tag-' + runId });
        await cdp.waitFor('return (document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"").includes("已保存角色卡 Tag 规则");', TIMEOUT, 'Tag rule save UI completes');
        await waitIdle();
        check('Tag rule is stored on the selected profile for card-tag preview matching', state.groups[0].tagMode === 'any' && state.groups[0].tags.length === 1, state.groups[0]);
        await input(PANEL + ' .wbm-group-name', names[0] + ' renamed');
        await click({ text: '重命名' });
        state = await waitGroups((s, q) => s.groups[0].name.endsWith(q.suffix), { suffix: ' renamed' });
        await waitIdle();
        check('rename preserves group id and members', state.groups[0].id === first && same(state.groups[0].books, [book, second]), state);
        const renamedUi = await page(({ second }) => { const row = [...document.querySelectorAll('#loom_wbm_panel .wbm-book-row')].find(item => item.dataset.book === second); const button = [...(row?.querySelectorAll('button') || [])].find(item => item.textContent.trim() === '移出分组'); const r = button?.getBoundingClientRect(); return { group: document.querySelector('#loom_wbm_panel .wbm-group-select')?.value, groupDisabled: document.querySelector('#loom_wbm_panel .wbm-group-select')?.disabled, rows: [...document.querySelectorAll('#loom_wbm_panel .wbm-book-row')].map(item => ({ book: item.dataset.book, actions: [...item.querySelectorAll('button')].map(action => action.textContent.trim()) })), buttonDisabled: button?.disabled, rect: r && { x: r.x, y: r.y, w: r.width, h: r.height }, hit: r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.outerHTML?.slice(0, 180) }; }, { second });
        check('renamed group stays selected and renders member actions', renamedUi.group === first && renamedUi.rows.find(row => row.book === second)?.actions.includes('移出分组'), renamedUi);
        await clickMemberAction(second, '移出分组');
        state = await waitGroups(s => s.groups[0].books.length === 1);
        await waitIdle();
        check('member removal does not change global selection', same(state.groups[0].books, [book]) && same(await selected(), [book, second]), state);
        await clickMemberAction(second, '加入分组');
        await waitGroups(s => s.groups[0].books.length === 2);
        await waitIdle();
        await click({ book: second, toggle: true });
        await waitNames([book], 'prepare captured selection');
        await click({ text: '保存当前启用' });
        state = await waitGroups(s => s.groups[0].books.length === 1);
        await waitIdle();
        check('save current enabled replaces group membership', same(state.groups[0].books, [book]), state);
        await clickMemberAction(second, '加入分组');
        await waitGroups(s => s.groups[0].books.length === 2);
        await waitIdle();
        await click({ book, toggle: true });
        await waitNames([], 'prepare second scenario');
        await click({ book: outside, toggle: true });
        await waitNames([outside], 'second scenario selection');
        await input(PANEL + ' .wbm-group-name', names[1]);
        await click({ text: '新建分组' });
        state = await waitGroups(s => s.groups.length === 2);
        await waitIdle();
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
        const context = await page(async () => (await Loom.executeCapability('loom-host', 'context.snapshot', null)).data);
        if (context?.chatId) {
            await choose(first); await click({ text: '绑定当前对话' });
            state = await waitGroups((s, q) => s.groups.find(g => g.id === q.first)?.chatIds.includes(q.chatId), { first, chatId: context.chatId });
            await waitIdle();
            await page(async () => Loom.emit('host:chat:changed', { source: 'acceptance' }));
            await waitNames([book, second], 'chat change auto applies its bound profile');
            check('chat binding is stored by current chat id', state.groups.find(g => g.id === first).chatIds.includes(context.chatId), state.groups.find(g => g.id === first));
            await click({ text: '绑定当前对话' });
            await waitGroups((s, q) => !s.groups.find(g => g.id === q.first)?.chatIds.includes(q.chatId), { first, chatId: context.chatId });
            await waitIdle();
            const reset = await call('worlds.selection.set', { names: [outside] });
            check('automatic profile fixture is removed and baseline selection restored', reset.success && same(reset.data.names, [outside]), reset.data ?? reset.error);
        } else {
            check('chat profile auto-switch requires an active chat', true, 'No active chat; integration path not exercised.');
        }
        if (cardBaseline) {
            await choose(first); await click({ text: '绑定当前角色卡' });
            state = await waitGroups((s, q) => s.groups.find(g => g.id === q.first)?.cardAvatars.includes(q.avatar), { first, avatar: cardBaseline.name });
            await waitIdle();
            await page(async () => Loom.emit('host:chat:changed', { source: 'acceptance-card-link' }));
            await waitNames([book, second], 'character-card binding auto applies profile after context change');
            check('card profile binding uses the avatar file identity', state.groups.find(g => g.id === first).cardAvatars.includes(cardBaseline.name), state.groups.find(g => g.id === first));
            await click({ text: '绑定当前角色卡' });
            await waitGroups((s, q) => !s.groups.find(g => g.id === q.first)?.cardAvatars.includes(q.avatar), { first, avatar: cardBaseline.name });
            await waitIdle();
            const cardReset = await call('worlds.selection.set', { names: [outside] });
            check('card binding fixture is removed and global selection restored', cardReset.success && same(cardReset.data.names, [outside]), cardReset.data ?? cardReset.error);
            const tagged = await call('characters.update', { name: cardBaseline.name, patch: { tags: ['verify-tag-' + runId] } });
            check('run-owned card receives a temporary tag for preview acceptance', tagged.success, tagged.data ?? tagged.error);
            await page(async () => Loom.emit('host:chat:changed', { source: 'acceptance-tag' }));
            const preview = await cdp.waitFor('const s=document.querySelector("#loom_wbm_panel .wbm-status")?.textContent||"";return s.includes("角色卡 Tag 命中")?s:false;', TIMEOUT, 'tag rule preview');
            check('card-tag rule shows a diff preview without applying automatically', preview && same(await selected(), [outside]), preview);
            await click({ text: '切换到此组' });
            await waitNames([book, second], 'manual tag preview applies selected profile');
            await input(PANEL + ' .wbm-group-box textarea', '');
            await click({ text: '保存 Tag 规则' });
            await waitGroups((s, q) => s.groups.find(g => g.id === q.first)?.tags.length === 0, { first });
            await waitIdle();
            const restoredCard = await call('characters.update', { name: cardBaseline.name, patch: { tags: cardBaseline.tags } });
            check('run-owned card tags are restored after preview acceptance', restoredCard.success, restoredCard.data ?? restoredCard.error);
            const reset = await call('worlds.selection.set', { names: [outside] });
            check('tag profile fixture restores global selection', reset.success && same(reset.data.names, [outside]), reset.data ?? reset.error);
        } else {
            check('card-tag preview acceptance requires a loaded test card', true, 'No loaded character card; integration path not exercised.');
        }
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
            return { left: r.left, right: r.right, client: panel.clientWidth, scroll: panel.scrollWidth, groupCollapsed: !panel.querySelector('.wbm-group-box')?.open, controls: controls.filter(e => e.getBoundingClientRect().width > 0).map(e => { const b = e.getBoundingClientRect(); return { w: b.width, h: b.height, text: e.textContent.slice(0, 55) }; }) };
        });
        check('390px layout folds scene groups, has 44px touch targets and no horizontal overflow', mobile.groupCollapsed && mobile.left >= -1 && mobile.right <= 391 && mobile.scroll <= mobile.client + 1 && mobile.controls.length > 0 && mobile.controls.every(e => e.w >= 44 && e.h >= 44), mobile);
        const mobileCollapsed = await page(() => {
            const g = document.querySelector('#loom_wbm_panel .wbm-group-box'), list = document.querySelector('#loom_wbm_panel .wbm-book-list');
            return { height: g.getBoundingClientRect().height, summary: g.querySelector('summary').getBoundingClientRect().height, listTop: list.getBoundingClientRect().top + list.parentElement.scrollTop, siblings: g.parentElement === list.parentElement };
        });
        await click({ selector: PANEL + ' .wbm-group-box > summary' });
        const mobileExpanded = await page(() => {
            const list = document.querySelector('#loom_wbm_panel .wbm-book-list');
            return { listTop: list.getBoundingClientRect().top + list.parentElement.scrollTop };
        });
        check('mobile groups share the list flow and collapse without reserved space', mobileCollapsed.siblings && mobileCollapsed.height <= mobileCollapsed.summary + 24 && mobileExpanded.listTop > mobileCollapsed.listTop + 100, { mobileCollapsed, mobileExpanded });
        await click({ selector: PANEL + ' .wbm-group-box > summary' });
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
            if (cardBaseline) {
                const cardRestore = await call('characters.update', { name: cardBaseline.name, patch: { tags: cardBaseline.tags } });
                if (!cardRestore.success) throw new Error('Card tag restore failed: ' + JSON.stringify(cardRestore.error));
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
