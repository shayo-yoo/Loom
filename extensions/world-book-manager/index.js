import { registerNativeWorlds } from './native-worlds.js';
import { managerStyles } from './styles.js';
import { entriesFromBook, visibleEntries, filterBooks, entryTitle } from './model.js';
import { createEntryDraft, draftPatch, mountEntryEditor, applyEntryPatch } from './editor.js';
import { normalizeGroups, createGroup, updateGroup, removeGroup, groupSelection, matchingGroups } from './groups.js';

const PANEL_ID = 'loom_wbm_panel';
const BUTTON_ID = 'loom_wbm_button';
const ROW_HEIGHT = 58;
const GROUP_KEY = 'worldBookGroups';
let owner = null, client = null, panel = null, launcher = null, nodes = {}, generation = 0;
let books = [], entries = [], selectedBook = '', selectedUid = null, draft = null;
let loading = false, saving = false, mutating = false, dirty = false, bookQuery = '', query = '', enabled = 'all', sort = 'default';
let filtered = [], resizeObserver, booksGeneration = 0;
let pane = 'books', stopViewport = null, stopNativeWorlds = null, unsubscribeSelection = null, unsubscribeChat = null, unsubscribeCharacter = null;
let groups = normalizeGroups(null), groupId = '', groupName = '', selectedWorlds = [], tagDraft = '';
let detectingProfile = false, profileDetectionPending = false, profileDetectionAuto = false;

export default {
    activate({ id }) {
        if (document.getElementById(PANEL_ID) || document.getElementById(BUTTON_ID)) throw new Error('请先停用旧世界书管理器，再启用此独立版。');
        stopNativeWorlds = registerNativeWorlds(id);
        owner = id;
        client = globalThis.Loom.createCapabilityClient(id);
        groups = normalizeGroups(client.getState(GROUP_KEY)); groupId = ''; groupName = ''; selectedWorlds = [];
        books = []; entries = []; selectedBook = ''; selectedUid = null; draft = null;
        loading = saving = mutating = dirty = detectingProfile = profileDetectionPending = profileDetectionAuto = false; bookQuery = query = ''; enabled = 'all'; sort = 'default';
        pane = 'books'; tagDraft = ''; mount();
        unsubscribeSelection = globalThis.Loom.subscribe(id, 'host:worldinfo:selection:changed', () => {
            if (owner && !panel?.hidden) void loadBooks();
        });
        unsubscribeChat = globalThis.Loom.subscribe(id, 'host:chat:changed', () => {
            if (owner) void detectProfileForContext(true);
        });
        unsubscribeCharacter = globalThis.Loom.subscribe(id, 'host:character:edited', () => {
            if (owner && !panel?.hidden) void detectProfileForContext(false);
        });
    },
    deactivate() {
        if (!owner) return;
        unsubscribeSelection?.(); unsubscribeSelection = null;
        unsubscribeChat?.(); unsubscribeChat = null;
        unsubscribeCharacter?.(); unsubscribeCharacter = null;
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
        watchViewport(); showPane(pane); void loadBooks(); void detectProfileForContext(false);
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
        tagDraft = (selectedGroup()?.tags ?? []).join('\n');
        if (nodes.groupName) nodes.groupName.value = groupName;
        renderBooks(); renderGroupControls();
    });
    nodes.groupHint = element('small', '', groupBox, { class: 'wbm-group-hint' });
    nodes.groupName = element('input', '', groupBox, { class: 'wbm-group-name', 'aria-label': '分组名称', placeholder: '场景名称' });
    nodes.groupName.addEventListener('input', () => { groupName = nodes.groupName.value; });
    nodes.profileTags = input('角色卡 Tag 条件（每行一个）', groupBox, event => { tagDraft = event.target.value; }, 'textarea');
    nodes.profileTagMode = element('select', '', groupBox, { 'aria-label': 'Tag 匹配方式' });
    element('option', '匹配任一 Tag', nodes.profileTagMode, { value: 'any' });
    element('option', '匹配全部 Tag', nodes.profileTagMode, { value: 'all' });
    const groupActions = element('div', '', groupBox, { class: 'wbm-group-actions' });
    nodes.switchGroup = action('切换到此组', groupActions, () => void applyGroup('replace'));
    nodes.enableGroup = action('启用整组', groupActions, () => void applyGroup('enable'));
    nodes.disableGroup = action('关闭整组', groupActions, () => void applyGroup('disable'));
    nodes.createGroup = action('新建分组', groupActions, () => void editGroup('create'));
    nodes.renameGroup = action('重命名', groupActions, () => void editGroup('rename'));
    nodes.captureGroup = action('保存当前启用', groupActions, () => void editGroup('capture'));
    nodes.removeGroup = action('删除分组', groupActions, () => void editGroup('remove'));
    nodes.bindCard = action('绑定当前角色卡', groupActions, () => void bindCurrentContext('card'));
    nodes.bindChat = action('绑定当前对话', groupActions, () => void bindCurrentContext('chat'));
    nodes.saveTags = action('保存 Tag 规则', groupActions, () => void saveTagRule());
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
    if (document.activeElement !== nodes.profileTags) {
        tagDraft = (group?.tags ?? []).join('\n');
        nodes.profileTags.value = tagDraft;
    }
    nodes.profileTagMode.value = group?.tagMode ?? 'any';
    nodes.groupHint.textContent = group
        ? '全局启用 ' + selectedWorlds.length + ' / ' + books.length + ' 本。卡片：' + (group.cardAvatars.join('、') || '无') + '；对话：' + (group.chatIds.join('、') || '无') + '；Tag：' + (group.tags.join('、') || '无') + '。切换替换全部选择；' + (group.books.length ? '' : '此组为空，切换将清空全局启用。')
        : '全局启用 ' + selectedWorlds.length + ' / ' + books.length + ' 本。新建分组会保存当前启用集合。';
    const missing = group?.books.filter(name => !books.includes(name)) ?? [];
    nodes.groupStatus.replaceChildren();
    for (const name of missing) {
        const row = element('div', '', nodes.groupStatus, { class: 'wbm-missing-row' });
        element('span', '已失效：' + name, row);
        action('移出分组', row, () => void toggleMember(name));
    }
    for (const node of [nodes.groupSelect, nodes.groupName, nodes.switchGroup, nodes.enableGroup, nodes.disableGroup,
        nodes.renameGroup, nodes.captureGroup, nodes.removeGroup, nodes.createGroup, nodes.profileTags, nodes.profileTagMode, nodes.bindCard, nodes.bindChat, nodes.saveTags]) node.disabled = saving || loading;
    for (const node of [nodes.groupSelect, nodes.groupName, nodes.switchGroup, nodes.enableGroup, nodes.disableGroup,
        nodes.renameGroup, nodes.captureGroup, nodes.removeGroup, nodes.createGroup, nodes.profileTags, nodes.profileTagMode, nodes.bindCard, nodes.bindChat, nodes.saveTags]) node.disabled ||= mutating;
    nodes.switchGroup.disabled ||= !group;
    nodes.enableGroup.disabled ||= !group;
    nodes.disableGroup.disabled ||= !group;
    nodes.renameGroup.disabled ||= !group;
    nodes.captureGroup.disabled ||= !group;
    nodes.removeGroup.disabled ||= !group;
    nodes.bindCard.disabled ||= !group; nodes.bindChat.disabled ||= !group;
    nodes.profileTags.disabled ||= !group; nodes.profileTagMode.disabled ||= !group; nodes.saveTags.disabled ||= !group;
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
    const focusedControl = list.contains(document.activeElement) ? { uid: document.activeElement.closest('[data-uid]')?.dataset.uid, toggle: document.activeElement.matches('.loom-wbm-entry-toggle input') } : null;
    const start = Math.max(0, Math.floor(scroll / ROW_HEIGHT) - 5);
    const end = Math.min(filtered.length, start + Math.ceil((list.clientHeight || 480) / ROW_HEIGHT) + 12);
    const fragment = document.createDocumentFragment();
    const top = element('div', '', fragment); top.style.height = (start * ROW_HEIGHT) + 'px';
    for (const entry of filtered.slice(start,end)) {
        const row = element('div', '', fragment, { class: 'loom-wbm-entry-row', 'data-uid': String(entry.uid) });
        const button = action((entry.enabled ? '● ' : '○ ') + entryTitle(entry), row, () => selectEntry(entry.uid));
        button.className = 'loom-wbm-entry' + (entry.uid === selectedUid ? ' loom-wbm-selected' : '');
        button.dataset.uid = entry.uid; button.title = entryTitle(entry);
        button.setAttribute('aria-pressed', String(entry.uid === selectedUid));
        element('small', 'UID ' + entry.uid + ' · 深度 ' + entry.depth + (entry.createdTime === null ? ' · 时间未知' : ' · ' + new Date(entry.createdTime).toLocaleDateString()), button);
        const toggleLabel = element('label', '', row, { class: 'loom-wbm-entry-toggle' });
        const toggle = element('input', '', toggleLabel, { type: 'checkbox', 'aria-label': (entry.enabled ? '关闭' : '启用') + '条目 ' + entryTitle(entry) });
        toggle.checked = entry.enabled; toggle.disabled = mutating || saving || !globalThis.Loom.checkPermission(owner, 'host.worldinfo.write');
        if (toggle.disabled && !mutating && !saving) toggle.title = '需要 host.worldinfo.write 权限';
        toggle.addEventListener('change', () => void toggleEntry(entry, toggle.checked));
    }
    const bottom = element('div', '', fragment); bottom.style.height = ((filtered.length - end) * ROW_HEIGHT) + 'px';
    if (!filtered.length) element('p', loading ? '正在加载…' : '没有匹配的条目', fragment);
    list.replaceChildren(fragment); list.scrollTop = scroll;
    if (focusedControl?.uid && !nodes.listCol.hidden) {
        const row = [...list.querySelectorAll('.loom-wbm-entry-row')].find(node => node.dataset.uid === focusedControl.uid);
        (focusedControl.toggle ? row?.querySelector('.loom-wbm-entry-toggle input') : row?.querySelector('button'))?.focus({ preventScroll: true });
    }
}
function updateEditor() {
    const entry = entries.find(item => item.uid === selectedUid);
    nodes.selection.textContent = entry ? entryTitle(entry) + ' · UID ' + entry.uid : '选择一个条目';
    nodes.fields.sync(draft, saving || mutating);
    nodes.save.disabled = !draft || saving || mutating || !dirty || Object.keys(draftPatch(draft).errors).length > 0;
    nodes.discard.disabled = saving || mutating || !dirty;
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
    mutating = true; renderBooks(); renderEntries(); updateEditor();
    try { await action(activation, capabilityClient); }
    catch (error) { if (activation === owner) status(error.message); }
    finally {
        if (activation === owner) {
            mutating = false; renderBooks(); renderEntries(); updateEditor();
            if (profileDetectionPending) { const automatic = profileDetectionAuto; profileDetectionPending = profileDetectionAuto = false; queueMicrotask(() => void detectProfileForContext(automatic)); }
        }
    }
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
function applyGroup(mode, requestedId = groupId, automatic = false) {
    const id = requestedId;
    return mutate(async (activation, capabilityClient) => {
        const group = groups.groups.find(item => item.id === id);
        if (!group) throw new Error('该分组已不存在，请重新选择。');
        const current = (await host('worlds.selection.get', null, activation, capabilityClient)).names;
        books = await host('worlds.list', null, activation, capabilityClient);
        const names = groupSelection({ current, members: group.books, available: books, mode });
        await writeSelection(names, activation, capabilityClient);
        groupId = id; groupName = group.name;
        renderGroupControls();
        const label = mode === 'replace' ? '已切换到' : mode === 'enable' ? '已启用整组' : '已关闭整组';
        status((automatic ? '对话切换自动应用档案「' + group.name + '」；' : label + '「' + group.name + '」；') + '全局启用 ' + selectedWorlds.length + ' 本。');
    });
}
function saveGroups(next, capabilityClient) {
    capabilityClient.setState(GROUP_KEY, next);
    groups = next;
}
async function currentContext(capabilityClient = client) {
    const snapshot = await host('context.snapshot', null, owner, capabilityClient);
    let character = null;
    if (snapshot.characterName) character = await host('characters.get', { name: snapshot.characterName }, owner, capabilityClient);
    return { snapshot, character };
}
function bindCurrentContext(kind) {
    const id = groupId;
    return mutate(async (activation, capabilityClient) => {
        const group = groups.groups.find(item => item.id === id);
        if (!group) throw new Error('请先选择一个场景档案。');
        const { snapshot, character } = await currentContext(capabilityClient);
        if (kind === 'card') {
            if (!character?.avatar) throw new Error('当前没有可绑定的角色卡。');
            const bound = group.cardAvatars.includes(character.avatar);
            saveGroups(updateGroup(groups, id, { cardAvatars: bound ? group.cardAvatars.filter(avatar => avatar !== character.avatar) : [...group.cardAvatars, character.avatar] }), capabilityClient);
            status('已' + (bound ? '解除' : '绑定') + '角色卡「' + character.name + '」' + (bound ? '' : '；切换到关联对话时会自动应用此档案') + '。');
        } else {
            const chatId = snapshot.chatId;
            if (!chatId) throw new Error('当前没有可绑定的对话。');
            const bound = group.chatIds.includes(chatId);
            saveGroups(updateGroup(groups, id, { chatIds: bound ? group.chatIds.filter(value => value !== chatId) : [...group.chatIds, chatId] }), capabilityClient);
            status('已' + (bound ? '解除' : '绑定') + '当前对话' + (bound ? '' : '；再次切换到此对话时会自动应用此档案') + '。');
        }
        renderGroupControls();
    });
}
function saveTagRule() {
    const id = groupId, values = tagDraft.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    return mutate(async (activation, capabilityClient) => {
        const group = groups.groups.find(item => item.id === id);
        if (!group) throw new Error('请先选择一个场景档案。');
        saveGroups(updateGroup(groups, id, { tags: values, tagMode: nodes.profileTagMode.value }), capabilityClient);
        renderGroupControls();
        status(values.length ? '已保存角色卡 Tag 规则；命中时会先展示预览，不会自动切换。' : '已清除角色卡 Tag 规则。');
    });
}
async function detectProfileForContext(allowAutoApply = false) {
    if (!owner) return;
    if (detectingProfile || mutating || saving) { profileDetectionPending = true; profileDetectionAuto ||= allowAutoApply; return; }
    detectingProfile = true;
    const activation = owner, capabilityClient = client;
    try {
        const { snapshot, character } = await currentContext(capabilityClient);
        if (activation !== owner) return;
        const matches = matchingGroups(groups, { chatId: snapshot.chatId, avatar: character?.avatar, currentTags: character?.tags ?? [] });
        const explicit = [...new Map(matches.automatic.map(group => [group.id, group])).values()];
        if (explicit.length === 1) {
            groupId = explicit[0].id; groupName = explicit[0].name; renderGroupControls();
            if (allowAutoApply) await applyGroup('replace', explicit[0].id, true);
            else status('当前对话/角色卡已关联档案「' + explicit[0].name + '」；点击“切换到此组”应用。');
        } else if (explicit.length > 1) {
            status('当前对话匹配多个档案：' + explicit.map(group => group.name).join('、') + '。请选择后手动应用。');
        } else if (matches.suggested.length === 1) {
            groupId = matches.suggested[0].id; groupName = matches.suggested[0].name; renderGroupControls();
            const [selection, available] = await Promise.all([host('worlds.selection.get', null, activation, capabilityClient), host('worlds.list', null, activation, capabilityClient)]);
            if (activation !== owner) return;
            const target = new Set(matches.suggested[0].books), current = new Set(selection.names), known = new Set(available);
            const add = [...target].filter(name => !current.has(name) && known.has(name));
            const remove = [...current].filter(name => !target.has(name));
            const missing = [...target].filter(name => !known.has(name));
            status('角色卡 Tag 命中「' + groupName + '」预览：启用 ' + (add.join('、') || '无') + '；关闭 ' + (remove.join('、') || '无') + (missing.length ? '；档案引用不存在的书：' + missing.join('、') : '') + '。确认后点击“切换到此组”应用。');
        } else if (matches.suggested.length > 1) {
            status('角色卡 Tag 匹配多个档案：' + matches.suggested.map(group => group.name).join('、') + '。请选择一个后预览应用。');
        }
    } catch (error) {
        if (activation === owner) status('检测当前档案失败：' + error.message);
    } finally {
        if (activation === owner) {
            detectingProfile = false;
            if (profileDetectionPending) { const automatic = profileDetectionAuto; profileDetectionPending = profileDetectionAuto = false; queueMicrotask(() => void detectProfileForContext(automatic)); }
        }
    }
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
    if (!draft || saving || mutating || !dirty) return;
    const result = nodes.fields.validate(draft);
    if (Object.keys(result.errors).length) { status(Object.values(result.errors)[0]); return; }
    const name = selectedBook, uid = selectedUid, patch = result.patch, ticket = generation;
    saving = true; updateEditor(); renderEntries(); status('正在保存…');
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
    finally {
        if (ticket === generation && owner) {
            saving = false; updateEditor(); renderEntries();
            if (profileDetectionPending) { const automatic = profileDetectionAuto; profileDetectionPending = profileDetectionAuto = false; queueMicrotask(() => void detectProfileForContext(automatic)); }
        }
    }
}
function toggleEntry(entry, enabled) {
    const uid = String(entry.uid), name = selectedBook;
    return mutate(async (activation, capabilityClient) => {
        await host('worlds.entry.update', { name, uid, patch: { enabled } }, activation, capabilityClient);
        const current = entries.find(item => String(item.uid) === uid);
        if (!current) throw new Error('条目已不在当前列表，请刷新后重试。');
        const updated = { ...current, enabled };
        entries = entries.map(item => String(item.uid) === uid ? updated : item);
        if (String(selectedUid) === uid && draft) {
            draft.values.enabled = enabled; draft.baseline.enabled = enabled;
            const validation = nodes.fields.validate(draft);
            dirty = validation.dirty;
            updateEditor();
        }
        renderEntries();
        status('条目「' + entryTitle(updated) + '」已' + (enabled ? '启用' : '关闭') + '并立即保存。');
    });
}
