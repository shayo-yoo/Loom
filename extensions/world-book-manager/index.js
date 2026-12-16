import { registerNativeWorlds } from './native-worlds.js';
import { managerStyles } from './styles.js';
import { entriesFromBook, visibleEntries, filterBooks, entryTitle } from './model.js';
import { createEntryDraft, draftPatch, mountEntryEditor, applyEntryPatch } from './editor.js';
import { normalizeGroups, createGroup, updateGroup, removeGroup, groupSelection } from './groups.js';

const PANEL_ID = 'loom_wbm_panel';
const BUTTON_ID = 'loom_wbm_button';
const ROW_HEIGHT = 58;
const GROUP_KEY = 'worldBookGroups';
let owner = null, client = null, panel = null, launcher = null, nodes = {}, generation = 0;
let books = [], entries = [], selectedBook = '', selectedUid = null, draft = null;
let loading = false, saving = false, mutating = false, dirty = false, bookQuery = '', query = '', enabled = 'all', sort = 'default';
let filtered = [], resizeObserver, booksGeneration = 0;
let pane = 'books', stopViewport = null, stopNativeWorlds = null, unsubscribeSelection = null;
let groups = normalizeGroups(null), groupId = '', groupName = '', selectedWorlds = [];

export default {
    activate({ id }) {
        if (document.getElementById(PANEL_ID) || document.getElementById(BUTTON_ID)) throw new Error('请先停用旧世界书管理器，再启用此独立版。');
        stopNativeWorlds = registerNativeWorlds(id);
        owner = id;
        client = globalThis.Loom.createCapabilityClient(id);
        groups = normalizeGroups(client.getState(GROUP_KEY)); groupId = ''; groupName = ''; selectedWorlds = [];
        books = []; entries = []; selectedBook = ''; selectedUid = null; draft = null;
        loading = saving = mutating = dirty = false; bookQuery = query = ''; enabled = 'all'; sort = 'default';
        pane = 'books'; mount();
        unsubscribeSelection = globalThis.Loom.subscribe(id, 'host:worldinfo:selection:changed', () => {
            if (owner && !panel?.hidden) void loadBooks();
        });
    },
    deactivate() {
        if (!owner) return;
        unsubscribeSelection?.(); unsubscribeSelection = null;
        stopNativeWorlds?.(); stopNativeWorlds = null;
        hidePanel(false);
        generation++; booksGeneration++; owner = null; client = null; resizeObserver?.disconnect();
        panel?.remove(); launcher?.remove(); document.getElementById('loom_wbm_style')?.remove();
        panel = launcher = null; nodes = {};
    },
};
function element(tag, text, parent, attrs = {}) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    parent?.append(node); return node;
}
function action(text, parent, handler) {
    const node = element('button', text, parent, { type: 'button' });
    node.addEventListener('click', handler); return node;
}
function input(label, parent, handler, tag = 'input') {
    const wrap = element('label', label, parent);
    const node = element(tag, '', wrap, { 'aria-label': label, placeholder: label });
    node.addEventListener('input', handler); return node;
}
function status(text) { if (nodes.status) nodes.status.textContent = text; }
function mount() {
    const style = element('style', '', document.head, { id: 'loom_wbm_style' });
    style.textContent = managerStyles;
    launcher = action('世界书', document.body, () => {
        if (!panel.hidden) { hidePanel(); return; }
        panel.hidden = false; panel.style.display = '';
        watchViewport(); showPane(pane); void loadBooks();
    });
    launcher.id = BUTTON_ID; launcher.title = '世界书管理器'; launcher.dataset.loomLauncher = 'world-book-manager';
    launcher.style.cssText = 'position:fixed;right:16px;top:calc(100dvh - 52px);z-index:30000;padding:8px 12px;border-radius:999px';
    panel = element('section', '', document.body, { id: PANEL_ID, 'aria-label': '世界书管理器' });
    panel.hidden = true; panel.style.display = 'none';
    const header = element('header', '', panel); element('strong', '世界书管理器', header);
    nodes.reload = action('刷新', header, () => { if (canNavigate()) { void loadBooks(); if (selectedBook) void loadBook(selectedBook); } });
    action('关闭', header, () => hidePanel());
    nodes.nav = element('nav', '', panel, { class: 'loom-wbm-nav', 'aria-label': '世界书导航' });
    nodes.back = action('返回世界书', nodes.nav, () => showPane(pane === 'editor' ? 'entries' : 'books'));
    nodes.location = element('strong', '', nodes.nav, { tabindex: '-1' });
    nodes.resume = action('继续编辑', nodes.nav, () => showPane('editor'));
    const layout = element('div', '', panel, { class: 'loom-wbm-layout' });
    const bookCol = nodes.bookCol = element('div', '', layout, { class: 'loom-wbm-column loom-wbm-books' });
    nodes.bookSearch = input('搜索世界书', bookCol, event => { bookQuery = event.target.value; renderBooks(); });
    nodes.bookCount = element('small', '', bookCol);
    const groupBox = element('section', '', bookCol, { class: 'wbm-group-box' });
    element('strong', '全局启用与场景分组', groupBox);
    nodes.groupSelect = element('select', '', groupBox, { class: 'wbm-group-select', 'aria-label': '场景分组' });
    nodes.groupSelect.addEventListener('change', () => {
        groupId = nodes.groupSelect.value;
        groupName = selectedGroup()?.name ?? '';
        if (nodes.groupName) nodes.groupName.value = groupName;
        renderBooks(); renderGroupControls();
    });
    nodes.groupHint = element('small', '', groupBox, { class: 'wbm-group-hint' });
    nodes.groupName = element('input', '', groupBox, { class: 'wbm-group-name', 'aria-label': '分组名称', placeholder: '场景名称' });
    nodes.groupName.addEventListener('input', () => { groupName = nodes.groupName.value; });
    const groupActions = element('div', '', groupBox, { class: 'wbm-group-actions' });
    nodes.switchGroup = action('切换到此组', groupActions, () => void applyGroup('replace'));
    nodes.enableGroup = action('启用整组', groupActions, () => void applyGroup('enable'));
    nodes.disableGroup = action('关闭整组', groupActions, () => void applyGroup('disable'));
    nodes.createGroup = action('新建分组', groupActions, () => void editGroup('create'));
    nodes.renameGroup = action('重命名', groupActions, () => void editGroup('rename'));
    nodes.captureGroup = action('保存当前启用', groupActions, () => void editGroup('capture'));
    nodes.removeGroup = action('删除分组', groupActions, () => void editGroup('remove'));
    nodes.groupStatus = element('small', '', groupBox, { class: 'wbm-group-status' });
    nodes.books = element('div', '', bookCol, { class: 'loom-wbm-scroll', 'aria-label': '世界书列表' });
    const listCol = nodes.listCol = element('div', '', layout, { class: 'loom-wbm-column' });
    nodes.search = input('搜索条目', listCol, event => { query = event.target.value; renderEntries(true); });
    nodes.search.placeholder = '名称 / 关键词 / 全文 / UID';
    const filters = element('div', '', listCol, { class: 'loom-wbm-filters' });
    nodes.filter = element('select', '', filters, { 'aria-label': '启用状态筛选' });
    for (const [value, label] of [['all','全部状态'],['enabled','仅启用'],['disabled','仅未启用']]) element('option',label,nodes.filter,{value});
    nodes.filter.addEventListener('change', () => { enabled = nodes.filter.value; renderEntries(true); });
    nodes.sort = element('select', '', filters, { 'aria-label': '条目排序' });
    for (const [value,label] of [['default','默认：启用 → 新建 → 深度'],['name','按名称排序'],['time','按时间排序（新在前）'],['depth','按深度排序（高在前）']]) element('option',label,nodes.sort,{value});
    nodes.sort.addEventListener('change', () => { sort = nodes.sort.value; renderEntries(true); });
    nodes.count = element('small', '', listCol);
    nodes.list = element('div', '', listCol, { class: 'loom-wbm-scroll', 'aria-label': '条目列表', tabindex: '0' });
    nodes.list.addEventListener('scroll', renderWindow);
    const editor = nodes.editor = element('div', '', layout, { class: 'loom-wbm-column loom-wbm-editor' });
    nodes.selection = element('strong', '选择一个条目', editor, { tabindex: '-1' });
    nodes.fields = mountEntryEditor(editor, changeDraft);
    nodes.save = action('保存', editor, () => void saveEntry());
    nodes.discard = action('撤销未保存修改', editor, () => { if (!saving) selectEntry(selectedUid, true); });
    nodes.status = element('footer', '', panel, { class: 'wbm-status', role:'status','aria-live':'polite' });
    const help = element('details', '', panel, { class: 'loom-wbm-help' });
    element('summary', '搜索与排序说明', help);
    element('small', '搜索覆盖名称、关键词、完整正文及 UID。所有排序均启用优先；无创建时间的旧条目按 UID 估计先后，不代表真实日期。仅调整显示顺序。', help);
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') { hidePanel(); } });
    if (globalThis.ResizeObserver) { resizeObserver = new ResizeObserver(renderWindow); resizeObserver.observe(nodes.list); }
    updateEditor(); renderBooks(); renderGroupControls(); renderEntries(); updateNavigation(); status('选择一本世界书开始。');
}
function mobile() { return (document.defaultView?.innerWidth ?? 1024) <= 650; }
function updateNavigation() {
    if (!nodes.nav) return;
    const small = mobile();
    for (const [node, name] of [[nodes.bookCol, 'books'], [nodes.listCol, 'entries'], [nodes.editor, 'editor']]) node.hidden = small && pane !== name;
    nodes.nav.hidden = !small;
    nodes.back.hidden = pane === 'books';
    nodes.back.textContent = pane === 'editor' ? '返回条目' : '更换世界书';
    nodes.location.textContent = pane === 'books' ? '世界书' : selectedBook + (pane === 'editor' ? ' · 编辑' : ' · 条目');
    nodes.resume.hidden = !draft || pane === 'editor';
    panel.dataset.pane = pane;
}
function showPane(next) {
    pane = next; updateNavigation(); renderWindow();
    if (panel.hidden) return;
    // Never restore list focus into a pane that has just become hidden.
    const target = mobile() ? (pane === 'books' ? nodes.location : pane === 'entries' ? nodes.list : nodes.selection) : nodes.bookSearch;
    target?.focus({ preventScroll: true });
}
function hidePanel(focus = true) {
    if (!panel) return;
    document.activeElement && panel.contains(document.activeElement) && document.activeElement.blur();
    panel.hidden = true; panel.style.display = 'none';
    stopViewport?.(); stopViewport = null;
    if (focus) launcher?.focus({ preventScroll: true });
}
function watchViewport() {
    stopViewport?.();
    const win = document.defaultView, viewport = win.visualViewport;
    const scrollX = win.scrollX, scrollY = win.scrollY;
    const html = document.documentElement, body = document.body;
    const oldHtmlOverflow = html.style.overflow, oldBodyOverflow = body.style.overflow;
    html.style.overflow = 'hidden'; body.style.overflow = 'hidden';
    const sync = () => {
        if (!panel || panel.hidden) return;
        const height = Number(viewport?.height) || win.innerHeight;
        panel.dataset.compact = String(height < 500);
        panel.style.setProperty('--wbm-vv-height', height + 'px');
        panel.style.setProperty('--wbm-vv-top', Math.max(0, Number(viewport?.offsetTop) || 0) + 'px');
        updateNavigation(); renderWindow();
        if (panel.contains(document.activeElement) && document.activeElement.closest('[hidden]')) {
            const target = pane === 'books' ? nodes.location : pane === 'entries' ? nodes.list : nodes.selection;
            target.focus({ preventScroll: true });
        }
    };
    win.addEventListener('resize', sync);
    viewport?.addEventListener('resize', sync); viewport?.addEventListener('scroll', sync);
    sync();
    stopViewport = () => {
        win.removeEventListener('resize', sync);
        viewport?.removeEventListener('resize', sync); viewport?.removeEventListener('scroll', sync);
        html.style.overflow = oldHtmlOverflow; body.style.overflow = oldBodyOverflow;
        panel?.style.removeProperty('--wbm-vv-height'); panel?.style.removeProperty('--wbm-vv-top');
        if (win.scrollX !== scrollX || win.scrollY !== scrollY) win.scrollTo(scrollX, scrollY);
    };
}
function canNavigate() {
    if (saving) { status('正在保存，请稍候。'); return false; }
    if (mutating) { status('正在更新世界书状态，请稍候。'); return false; }
    if (dirty) { status('有未保存修改，请先保存或撤销，再切换条目或刷新。'); return false; }
    return true;
}
function selectedGroup() { return groups.groups.find(group => group.id === groupId); }
function renderGroupControls() {
    if (!nodes.groupSelect) return;
    const group = selectedGroup();
    const options = [['', '选择一个场景分组'], ...groups.groups.map(item => [item.id, item.name + ' · ' + item.books.length + ' 本'])];
    nodes.groupSelect.replaceChildren(...options.map(([value, label]) => {
        const option = element('option', label, null, { value }); option.value = value; return option;
    }));
    nodes.groupSelect.value = groupId;
    nodes.groupName.value = groupName;
    nodes.groupHint.textContent = group
        ? '全局启用 ' + selectedWorlds.length + ' / ' + books.length + ' 本。切换替换全部选择，启用/关闭保留组外书目。' + (group.books.length ? '' : '此组为空，切换将清空全局启用。')
        : '全局启用 ' + selectedWorlds.length + ' / ' + books.length + ' 本。新建分组会保存当前启用集合。';
    const missing = group?.books.filter(name => !books.includes(name)) ?? [];
    nodes.groupStatus.replaceChildren();
    for (const name of missing) {
        const row = element('div', '', nodes.groupStatus, { class: 'wbm-missing-row' });
        element('span', '已失效：' + name, row);
        action('移出分组', row, () => void toggleMember(name));
    }
    for (const node of [nodes.groupSelect, nodes.groupName, nodes.switchGroup, nodes.enableGroup, nodes.disableGroup,
        nodes.renameGroup, nodes.captureGroup, nodes.removeGroup, nodes.createGroup]) node.disabled = saving || loading;
    for (const node of [nodes.groupSelect, nodes.groupName, nodes.switchGroup, nodes.enableGroup, nodes.disableGroup,
        nodes.renameGroup, nodes.captureGroup, nodes.removeGroup, nodes.createGroup]) node.disabled ||= mutating;
    nodes.switchGroup.disabled ||= !group;
    nodes.enableGroup.disabled ||= !group;
    nodes.disableGroup.disabled ||= !group;
    nodes.renameGroup.disabled ||= !group;
    nodes.captureGroup.disabled ||= !group;
    nodes.removeGroup.disabled ||= !group;
}
function renderBooks() {
    const visible = filterBooks(books, bookQuery); nodes.books.replaceChildren();
    nodes.bookCount.textContent = selectedWorlds.length + ' 本全局启用 · 显示 ' + visible.length + ' / ' + books.length + ' 本';
    for (const name of visible) {
        const row = element('div', '', nodes.books, { class: 'wbm-book-row', 'data-book': name });
        const label = element('label', '', row);
        element('span', name, label);
        const toggle = element('input', '', label, { type: 'checkbox', 'aria-label': '全局启用 ' + name });
        toggle.checked = selectedWorlds.includes(name); toggle.disabled = mutating || loading;
        toggle.addEventListener('change', () => void toggleBook(name, toggle.checked));
        const edit = action('编辑', row, () => { if (name === selectedBook) { showPane('entries'); return; } if (canNavigate()) void loadBook(name); });
        edit.title = name; edit.dataset.book = name; edit.setAttribute('aria-pressed', String(name === selectedBook));
        if (name === selectedBook) edit.className = 'loom-wbm-selected';
        const group = selectedGroup();
        if (group) action(group.books.includes(name) ? '移出分组' : '加入分组', row, () => void toggleMember(name));
    }
    if (!visible.length) element('small', '没有匹配的世界书', nodes.books);
    renderGroupControls();
}
function renderEntries(reset = false) {
    filtered = visibleEntries(entries, { query, enabled, sort });
    nodes.count.textContent = filtered.length + ' / ' + entries.length + ' 条';
    if (reset) nodes.list.scrollTop = 0;
    renderWindow();
}
function renderWindow() {
    if (!nodes.list) return;
    const list = nodes.list, scroll = list.scrollTop;
    const focusedUid = list.contains(document.activeElement) ? document.activeElement.dataset.uid : null;
    const start = Math.max(0, Math.floor(scroll / ROW_HEIGHT) - 5);
    const end = Math.min(filtered.length, start + Math.ceil((list.clientHeight || 480) / ROW_HEIGHT) + 12);
    const fragment = document.createDocumentFragment();
    const top = element('div', '', fragment); top.style.height = (start * ROW_HEIGHT) + 'px';
    for (const entry of filtered.slice(start,end)) {
        const button = action((entry.enabled ? '● ' : '○ ') + entryTitle(entry), fragment, () => selectEntry(entry.uid));
        button.className = 'loom-wbm-entry' + (entry.uid === selectedUid ? ' loom-wbm-selected' : '');
        button.dataset.uid = entry.uid; button.title = entryTitle(entry);
        button.setAttribute('aria-pressed', String(entry.uid === selectedUid));
        element('small', 'UID ' + entry.uid + ' · 深度 ' + entry.depth + (entry.createdTime === null ? ' · 时间未知' : ' · ' + new Date(entry.createdTime).toLocaleDateString()), button);
    }
    const bottom = element('div', '', fragment); bottom.style.height = ((filtered.length - end) * ROW_HEIGHT) + 'px';
    if (!filtered.length) element('p', loading ? '正在加载…' : '没有匹配的条目', fragment);
    list.replaceChildren(fragment); list.scrollTop = scroll;
    if (focusedUid && !nodes.listCol.hidden) { const button = [...list.querySelectorAll('button')].find(node => node.dataset.uid === focusedUid); (button || list).focus({preventScroll:true}); }
}
function updateEditor() {
    const entry = entries.find(item => item.uid === selectedUid);
    nodes.selection.textContent = entry ? entryTitle(entry) + ' · UID ' + entry.uid : '选择一个条目';
    nodes.fields.sync(draft, saving);
    nodes.save.disabled = !draft || saving || !dirty || Object.keys(draftPatch(draft).errors).length > 0;
    nodes.discard.disabled = saving || !dirty;
    updateNavigation();
}
function changeDraft(key, value) {
    if (!draft || saving) return;
    draft.values[key] = value;
    const result = nodes.fields.validate(draft);
    dirty = result.dirty;
    nodes.save.disabled = !dirty || Object.keys(result.errors).length > 0; nodes.discard.disabled = !dirty;
    status(Object.values(result.errors)[0] || (dirty ? '有未保存修改。' : '没有未保存修改。'));
}
function selectEntry(uid, discard = false) {
    if (!discard && uid === selectedUid && draft) { showPane('editor'); return; }
    if (!discard && !canNavigate()) return;
    const entry = entries.find(item => item.uid === uid);
    selectedUid = entry?.uid ?? null;
    draft = entry ? createEntryDraft(entry) : null;
    dirty = false; updateEditor(); renderWindow(); if (entry) showPane('editor'); status(entry ? '条目 ' + uid + ' 已载入。' : '选择一个条目。');
}
async function host(capability, data, caller = owner, capabilityClient = client) {
    if (!caller || caller !== owner || !capabilityClient) throw new Error('扩展已停止。');
    const target = capability === 'worlds.entry.update' ? caller : 'loom-host';
    const result = await capabilityClient.call(target, capability, data);
    if (caller !== owner) throw new Error('扩展已停止。');
    if (!result.success) {
        const code = result.error?.code ?? 'ERROR';
        let message = result.error?.message ?? '调用失败';
        if (code === 'PERMISSION_DENIED') {
            const permission = capability === 'worlds.selection.set' ? 'host.worldinfo.manage' : 'host.worldinfo.write';
            message = '没有写入权限：请先在 Loom 面板授权 ' + permission + '。';
        }
        throw new Error(code + ': ' + message);
    }
    return result.data;
}
async function loadBooks() {
    const ticket = ++booksGeneration;
    try {
        const [listed, selection] = await Promise.all([host('worlds.list', null), host('worlds.selection.get', null)]);
        if (ticket !== booksGeneration || !owner) return;
        books = listed; selectedWorlds = selection.names; groups = normalizeGroups(client.getState(GROUP_KEY));
        if (!selectedGroup()) { groupId = ''; groupName = ''; }
        else groupName = selectedGroup().name;
        renderBooks(); renderGroupControls();
    }
    catch (error) { if (ticket === booksGeneration && owner) status(error.message); }
}
async function mutate(action) {
    if (!owner || mutating || saving) return;
    const activation = owner, capabilityClient = client;
    mutating = true; renderBooks();
    try { await action(activation, capabilityClient); }
    catch (error) { if (activation === owner) status(error.message); }
    finally { if (activation === owner) { mutating = false; renderBooks(); } }
}
async function writeSelection(names, activation, capabilityClient) {
    const result = await host('worlds.selection.set', { names }, activation, capabilityClient);
    selectedWorlds = result.names;
}
function toggleBook(name, active) {
    return mutate(async (activation, capabilityClient) => {
        const current = (await host('worlds.selection.get', null, activation, capabilityClient)).names;
        await writeSelection(active ? [...new Set([...current, name])] : current.filter(item => item !== name), activation, capabilityClient);
        status('已' + (active ? '全局启用' : '从全局关闭') + '「' + name + '」。');
    });
}
function applyGroup(mode) {
    const id = groupId;
    return mutate(async (activation, capabilityClient) => {
        const group = groups.groups.find(item => item.id === id);
        if (!group) throw new Error('该分组已不存在，请重新选择。');
        const current = (await host('worlds.selection.get', null, activation, capabilityClient)).names;
        books = await host('worlds.list', null, activation, capabilityClient);
        const names = groupSelection({ current, members: group.books, available: books, mode });
        await writeSelection(names, activation, capabilityClient);
        const label = mode === 'replace' ? '已切换到' : mode === 'enable' ? '已启用整组' : '已关闭整组';
        status(label + '「' + group.name + '」，全局启用 ' + selectedWorlds.length + ' 本。');
    });
}
function saveGroups(next, capabilityClient) {
    capabilityClient.setState(GROUP_KEY, next);
    groups = next;
}
function editGroup(actionName) {
    return mutate(async (activation, capabilityClient) => {
        const group = selectedGroup();
        if (actionName === 'create') {
            const names = (await host('worlds.selection.get', null, activation, capabilityClient)).names;
            const id = 'group-' + globalThis.crypto.randomUUID();
            saveGroups(createGroup(groups, { id, name: groupName, books: names }), capabilityClient);
            groupId = id;
        } else if (group && actionName === 'rename') {
            saveGroups(updateGroup(groups, group.id, { name: groupName }), capabilityClient);
        } else if (group && actionName === 'capture') {
            const names = (await host('worlds.selection.get', null, activation, capabilityClient)).names;
            saveGroups(updateGroup(groups, group.id, { books: names }), capabilityClient);
        } else if (group && actionName === 'remove') {
            saveGroups(removeGroup(groups, group.id), capabilityClient); groupId = '';
        } else return;
        groupName = selectedGroup()?.name ?? '';
        status(actionName === 'remove' ? '分组已删除，当前启用保持；随酒馆设置自动保存。' : '分组「' + selectedGroup().name + '」已更新，随酒馆设置自动保存。');
    });
}
function toggleMember(name) {
    return mutate(() => {
        const group = selectedGroup();
        if (!group) return;
        const members = group.books.includes(name) ? group.books.filter(item => item !== name) : [...group.books, name];
        saveGroups(updateGroup(groups, group.id, { books: members }), client);
        status('分组「' + group.name + '」已更新为 ' + members.length + ' 本，当前启用保持。');
    });
}
async function loadBook(name) {
    const ticket = ++generation; selectedBook = name; selectedUid = null; draft = null; dirty = false;
    showPane('entries');
    entries = []; loading = true; renderBooks(); renderEntries(true); updateEditor(); status('正在载入「' + name + '」…');
    try {
        const result = await host('worlds.export', {name});
        if (ticket !== generation || !owner) return;
        entries = entriesFromBook(result.data); status('已载入「' + name + '」：' + entries.length + ' 条。');
    } catch (error) { if (ticket === generation && owner) status(error.message); }
    finally { if (ticket === generation && owner) { loading = false; renderEntries(true); } }
}
async function saveEntry() {
    if (!draft || saving || !dirty) return;
    const result = nodes.fields.validate(draft);
    if (Object.keys(result.errors).length) { status(Object.values(result.errors)[0]); return; }
    const name = selectedBook, uid = selectedUid, patch = result.patch, ticket = generation;
    saving = true; updateEditor(); status('正在保存…');
    try {
        await host('worlds.entry.update', {name,uid,patch});
        if (ticket !== generation || !owner) return;
        entries = entriesFromBook({entries:Object.fromEntries(entries.map(entry => {
            if (entry.uid !== uid) return [entry.uid, entry];
            const updated = {...entry}; applyEntryPatch(updated, patch); return [entry.uid, updated];
        }))});
        draft = createEntryDraft(entries.find(entry => entry.uid === uid));
        dirty = false; status('条目 ' + uid + ' 已保存。'); renderEntries();
    } catch (error) { if (ticket === generation && owner) status(error.message); }
    finally { if (ticket === generation && owner) { saving = false; updateEditor(); } }
}
