import { registerNativeWorlds } from './native-worlds.js';
import { managerStyles } from './styles.js';
import { entriesFromBook, visibleEntries, filterBooks, bulkSelection, replaceContent, entryTitle, SORT_OPTIONS, DEFAULT_SORT } from './model.js';
import { createEntryDraft, draftPatch, mountEntryEditor, applyEntryPatch } from './editor.js';
import { normalizeGroups, createGroup, updateGroup, removeGroup, groupSelection, matchingGroups } from './groups.js';

const PANEL_ID = 'loom_wbm_panel';
const BUTTON_ID = 'loom_wbm_button';
const ROW_HEIGHT = 58;
const GROUP_KEY = 'worldBookGroups';
let owner = null, client = null, panel = null, launcher = null, nodes = {}, generation = 0;
let books = [], entries = [], selectedBook = '', selectedUid = null, draft = null, selectedBooks = new Set();
let loading = false, saving = false, mutating = false, exporting = false, dirty = false, bookQuery = '', query = '', enabled = 'all', sort = 'default';
let filtered = [], resizeObserver, booksGeneration = 0;
let pane = 'books', stopViewport = null, stopNativeWorlds = null, unsubscribeSelection = null, unsubscribeChat = null, unsubscribeCharacter = null;
let lastMobile = null;
let groups = normalizeGroups(null), groupId = '', groupName = '', selectedWorlds = [], tagDraft = '';
let detectingProfile = false, profileDetectionPending = false, profileDetectionAuto = false;
let sortPriority = [...DEFAULT_SORT], entryFold = { enabled: true, disabled: true };
let bookEnabledSnapshot = new Set();
let entryEnabledSnapshot = new Map();

export default {
    activate({ id }) {
        if (document.getElementById(PANEL_ID) || document.getElementById(BUTTON_ID)) throw new Error('请先停用旧世界书管理器，再启用此独立版。');
        stopNativeWorlds = registerNativeWorlds(id);
        owner = id;
        client = globalThis.Loom.createCapabilityClient(id);
        try { const saved = JSON.parse(globalThis.localStorage.getItem('loom-world-book-manager.sort-priority') || 'null'); if (Array.isArray(saved) && saved.length) sortPriority = saved.filter(item => SORT_OPTIONS.some(([key]) => key === item.key) && ['asc','desc'].includes(item.direction)); } catch { sortPriority = [...DEFAULT_SORT]; }
        groups = normalizeGroups(client.getState(GROUP_KEY)); groupId = ''; groupName = ''; selectedWorlds = [];
        books = []; entries = []; selectedBook = ''; selectedUid = null; draft = null; selectedBooks = new Set();
        loading = saving = mutating = exporting = dirty = detectingProfile = profileDetectionPending = profileDetectionAuto = false; bookQuery = query = ''; enabled = 'all'; sort = 'default';
        pane = 'books'; tagDraft = ''; mount();
        unsubscribeSelection = globalThis.Loom.subscribe(id, 'host:worldinfo:selection:changed', () => {
            if (owner && !panel?.hidden && !mutating) void loadBooks();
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
function renderSortPriority() {
    if (!nodes.sortOrder) return;
    const labels = new Map(SORT_OPTIONS);
    const orderedKeys = [...sortPriority.map(item => item.key), ...SORT_OPTIONS.map(([key]) => key).filter(key => !sortPriority.some(item => item.key === key))];
    nodes.sortOrder.replaceChildren(...orderedKeys.map(key => {
        const label = labels.get(key);
        const item = sortPriority.find(value => value.key === key);
        const option = element('option', (item ? (sortPriority.indexOf(item) + 1) + '. ' : '— ') + label + (item ? (item.direction === 'asc' ? ' · 升序' : ' · 降序') : ''), null, { value: key });
        option.selected = Boolean(item); return option;
    }));
    const previousTarget = nodes.sortTarget.value;
    nodes.sortTarget.replaceChildren(...sortPriority.map(item => element('option', labels.get(item.key), null, { value: item.key })));
    if (sortPriority.some(item => item.key === previousTarget)) nodes.sortTarget.value = previousTarget;
    const index = sortPriority.findIndex(item => item.key === nodes.sortTarget.value);
    nodes.sortUp.disabled = index <= 0;
    nodes.sortDown.disabled = index < 0 || index >= sortPriority.length - 1;
    nodes.sortDirection.value = sortPriority[index]?.direction ?? 'desc';
}
function saveSortPriority() {
    try { globalThis.localStorage.setItem('loom-world-book-manager.sort-priority', JSON.stringify(sortPriority)); } catch { /* private browsing may deny storage */ }
}
function moveSortPriority(delta) {
    const index = sortPriority.findIndex(item => item.key === nodes.sortTarget.value), next = index + delta;
    if (index < 0 || next < 0 || next >= sortPriority.length) return;
    [sortPriority[index], sortPriority[next]] = [sortPriority[next], sortPriority[index]];
    nodes.sortTarget.value = sortPriority[next].key;
    saveSortPriority(); renderSortPriority(); renderEntries(true);
}
async function replaceEntryContent() {
    if (dirty) { status('请先保存或撤销当前条目修改，再执行正文替换。'); return; }
    const find = nodes.replaceFind.value;
    if (!find) { status('请输入需要查找的正文内容。'); return; }
    try { if (nodes.replaceRegex.checked) new RegExp(find, 'gu'); }
    catch (error) { status('正则表达式无效：' + error.message); return; }
    const changes = entries.map(entry => {
        const source = String(entry.content ?? '');
        const result = replaceContent(source, find, nodes.replaceWith.value, nodes.replaceRegex.checked);
        return result === source ? null : { entry, content: result };
    }).filter(Boolean);
    if (!changes.length) { status('当前世界书没有匹配内容。'); return; }
    if (!globalThis.confirm('将在「' + selectedBook + '」中修改 ' + changes.length + ' 条目的正文。此操作会立即保存，继续吗？')) return;
    return mutate(async (activation, capabilityClient) => {
        const completed = [], failed = [];
        for (const { entry, content } of changes) {
            try { await host('worlds.entry.update', { name: selectedBook, uid: String(entry.uid), patch: { content } }, activation, capabilityClient); completed.push(String(entry.uid)); }
            catch (error) { failed.push(String(entry.uid) + ': ' + error.message); }
        }
        if (completed.length) {
            const changed = new Map(changes.filter(item => completed.includes(String(item.entry.uid))).map(item => [String(item.entry.uid), item.content]));
            entries = entries.map(entry => changed.has(String(entry.uid)) ? { ...entry, content: changed.get(String(entry.uid)), searchText: [entry.uid, entry.comment, ...(entry.key ?? []), ...(entry.keysecondary ?? []), changed.get(String(entry.uid))].join(' ').normalize('NFKC').toLocaleLowerCase() } : entry);
            draft = null; selectedUid = null; dirty = false; updateEditor(); renderEntries(true);
        }
        status('已替换 ' + completed.length + ' 条目。' + (failed.length ? '失败：' + failed.join('；') : ''));
    });
}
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
    nodes.bulk = element('div', '', bookCol, { class: 'wbm-bulk' });
    const selectAllLabel = element('label', '', nodes.bulk, { class: 'wbm-select-all' });
    nodes.selectAll = element('input', '', selectAllLabel, { type: 'checkbox', 'aria-label': '选择当前显示的世界书' });
    element('span', '全选', selectAllLabel);
    nodes.selectAll.addEventListener('change', () => {
        const visible = filterBooks(books, bookQuery);
        for (const name of visible) nodes.selectAll.checked ? selectedBooks.add(name) : selectedBooks.delete(name);
        renderBooks();
    });
    nodes.selectedCount = element('small', '已选 0 本', nodes.bulk);
    nodes.bulkAction = element('select', '', nodes.bulk, { 'aria-label': '批量操作' });
    for (const [value, label] of [['', '批量操作…'], ['enable', '全局启用'], ['disable', '全局停用'], ['export', '导出'], ['remove', '删除']]) element('option', label, nodes.bulkAction, { value });
    nodes.bulkAction.addEventListener('change', () => renderBooks());
    nodes.applyBulk = action('执行', nodes.bulk, () => void applyBulkAction());
    nodes.importButton = action('导入', nodes.bulk, () => nodes.importFile.click());
    nodes.importFile = element('input', '', nodes.bulk, { type: 'file', accept: '.json,application/json', multiple: '', 'aria-label': '选择世界书 JSON 文件' });
    nodes.importFile.addEventListener('change', () => { const files = [...nodes.importFile.files]; nodes.importFile.value = ''; if (files.length) void importWorldBooks(files); });
    const bookContent = element('div', '', bookCol, { class: 'loom-wbm-scroll wbm-book-content' });
    const groupBox = element('details', '', bookContent, { class: 'wbm-group-box' });
    nodes.groupBox = groupBox;
    groupBox.open = !mobile();
    element('summary', '场景分组与全局启用', groupBox);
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
    nodes.books = element('div', '', bookContent, { class: 'wbm-book-list', 'aria-label': '世界书列表' });
    nodes.enabledBooks = element('details', '', nodes.books, { class: 'wbm-state-group', open: '' });
    element('summary', '已启用世界书', nodes.enabledBooks);
    nodes.enabledBookRows = element('div', '', nodes.enabledBooks, { class: 'wbm-state-rows' });
    nodes.disabledBooks = element('details', '', nodes.books, { class: 'wbm-state-group', open: '' });
    element('summary', '未启用世界书', nodes.disabledBooks);
    nodes.disabledBookRows = element('div', '', nodes.disabledBooks, { class: 'wbm-state-rows' });
    const listCol = nodes.listCol = element('div', '', layout, { class: 'loom-wbm-column' });
    nodes.search = input('搜索条目', listCol, event => { query = event.target.value; renderEntries(true); });
    nodes.search.placeholder = '正文 / 名称 / 关键词 / UID';
    const filters = element('div', '', listCol, { class: 'loom-wbm-filters' });
    nodes.filter = element('select', '', filters, { 'aria-label': '启用状态筛选' });
    for (const [value, label] of [['all','全部条目'],['enabled','仅启用'],['disabled','仅未启用']]) element('option',label,nodes.filter,{value});
    nodes.filter.addEventListener('change', () => { enabled = nodes.filter.value; renderEntries(true); });
    nodes.sortSettings = element('details', '', filters, { class: 'wbm-sort-settings' });
    element('summary', '排序优先级设置', nodes.sortSettings);
    nodes.sortOrder = element('select', '', nodes.sortSettings, { class: 'wbm-sort-order', multiple: '', 'aria-label': '选择排序条件，选择的多个条件按列表顺序比较' });
    const sortActions = element('div', '', nodes.sortSettings, { class: 'wbm-sort-actions' });
    nodes.sortTarget = element('select', '', sortActions, { 'aria-label': '选择要移动或调整方向的排序条件' });
    nodes.sortUp = action('上移', sortActions, () => moveSortPriority(-1));
    nodes.sortDown = action('下移', sortActions, () => moveSortPriority(1));
    nodes.sortDirection = element('select', '', sortActions, { 'aria-label': '所选排序项方向' });
    element('option', '降序', nodes.sortDirection, { value: 'desc' }); element('option', '升序', nodes.sortDirection, { value: 'asc' });
    nodes.sortDirection.addEventListener('change', () => { const item = sortPriority.find(value => value.key === nodes.sortTarget.value); if (item) { item.direction = nodes.sortDirection.value; saveSortPriority(); renderEntries(true); renderSortPriority(); } });
    nodes.sortTarget.addEventListener('change', renderSortPriority);
    nodes.sortOrder.addEventListener('change', () => {
        const selected = new Set([...nodes.sortOrder.selectedOptions].map(option => option.value));
        sortPriority = [...sortPriority.filter(item => selected.delete(item.key)), ...[...selected].map(key => ({ key, direction: 'desc' }))];
        saveSortPriority(); renderSortPriority(); renderEntries(true);
    });
    try {
        const saved = JSON.parse(globalThis.localStorage.getItem('loom-world-book-manager.sort-priority') || 'null');
        if (Array.isArray(saved) && saved.length) sortPriority = saved.filter(item => SORT_OPTIONS.some(([key]) => key === item.key) && ['asc', 'desc'].includes(item.direction));
    } catch { /* use defaults */ }
    renderSortPriority();
    nodes.replaceBox = element('details', '', filters, { class: 'wbm-replace' });
    element('summary', '正文搜索与替换', nodes.replaceBox);
    nodes.replaceFind = element('input', '', nodes.replaceBox, { placeholder: '查找正文', 'aria-label': '查找正文' });
    nodes.replaceWith = element('input', '', nodes.replaceBox, { placeholder: '替换为', 'aria-label': '替换为' });
    const regexLabel = element('label', '', nodes.replaceBox, { class: 'wbm-regex-label' });
    nodes.replaceRegex = element('input', '', regexLabel, { type: 'checkbox', 'aria-label': '使用正则表达式' }); element('span', '正则表达式', regexLabel);
    nodes.replaceButton = action('替换当前世界书正文', nodes.replaceBox, () => void replaceEntryContent());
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
    if (lastMobile !== small) { if (nodes.groupBox) nodes.groupBox.open = !small; lastMobile = small; }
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
    const visible = filterBooks(books, bookQuery); nodes.enabledBookRows.replaceChildren(); nodes.disabledBookRows.replaceChildren();
    selectedBooks = new Set([...selectedBooks].filter(name => books.includes(name)));
    nodes.bookCount.textContent = selectedWorlds.length + ' 本全局启用 · 显示 ' + visible.length + ' / ' + books.length + ' 本';
    nodes.selectedCount.textContent = '已选 ' + selectedBooks.size + ' 本';
    nodes.selectAll.checked = visible.length > 0 && visible.every(name => selectedBooks.has(name));
    nodes.selectAll.indeterminate = !nodes.selectAll.checked && visible.some(name => selectedBooks.has(name));
    nodes.bulkAction.disabled = mutating || exporting || saving || loading || selectedBooks.size === 0;
    nodes.applyBulk.disabled = mutating || exporting || saving || loading || selectedBooks.size === 0 || !nodes.bulkAction.value || (nodes.bulkAction.value !== 'export' && !globalThis.Loom.checkPermission(owner, 'host.worldinfo.manage'));
    nodes.importButton.disabled = mutating || exporting || saving || loading || !globalThis.Loom.checkPermission(owner, 'host.worldinfo.manage');
    nodes.importButton.title = nodes.importButton.disabled ? '需要 host.worldinfo.manage 权限' : '批量导入 JSON 世界书';
    for (const name of visible) {
        const row = element('div', '', bookEnabledSnapshot.has(name) ? nodes.enabledBookRows : nodes.disabledBookRows, { class: 'wbm-book-row', 'data-book': name });
        const selectLabel = element('label', '', row, { class: 'wbm-book-select' });
        const select = element('input', '', selectLabel, { type: 'checkbox', 'aria-label': '选择 ' + name });
        select.checked = selectedBooks.has(name); select.disabled = mutating || loading;
        select.addEventListener('change', () => { select.checked ? selectedBooks.add(name) : selectedBooks.delete(name); renderBooks(); });
        element('span', name, row, { class: 'wbm-book-title', title: name });
        const label = element('label', '', row, { class: 'wbm-book-enabled', title: '全局启用/停用' });
        const toggle = element('input', '', label, { type: 'checkbox', 'aria-label': '全局启用 ' + name });
        toggle.checked = selectedWorlds.includes(name); toggle.disabled = mutating || loading;
        toggle.addEventListener('change', () => void toggleBook(name, toggle.checked));
        const edit = action('编辑', row, () => { if (name === selectedBook) { showPane('entries'); return; } if (canNavigate()) void loadBook(name); });
        edit.title = name; edit.dataset.book = name; edit.setAttribute('aria-pressed', String(name === selectedBook));
        if (name === selectedBook) edit.className = 'loom-wbm-selected';
        const group = selectedGroup();
        if (group) action(group.books.includes(name) ? '移出分组' : '加入分组', row, () => void toggleMember(name));
    }
    if (!visible.some(name => bookEnabledSnapshot.has(name))) element('small', '没有匹配的世界书', nodes.enabledBookRows);
    if (!visible.some(name => !bookEnabledSnapshot.has(name))) element('small', '没有匹配的世界书', nodes.disabledBookRows);
    renderGroupControls();
}
async function applyBulkAction() {
    const names = books.filter(name => selectedBooks.has(name)), operation = nodes.bulkAction.value;
    if (!names.length || !operation) return;
    if (operation === 'export') return exportWorldBooks(names);
    if (operation === 'remove' && !globalThis.confirm('将永久删除 ' + names.length + ' 本世界书：\n' + names.join('、') + '\n\n此操作无法撤销。继续吗？')) return;
    return mutate(async (activation, capabilityClient) => {
        const completed = [], failed = [];
        if (operation === 'enable' || operation === 'disable') {
            try {
                const current = await host('worlds.selection.get', null, activation, capabilityClient);
                const next = bulkSelection(current.names, names, operation);
                await writeSelection(next, activation, capabilityClient);
                completed.push(...names);
            } catch (error) { failed.push(...names.map(name => name + '：' + error.message)); }
        } else {
            for (const name of names) {
                try {
                    await host('worlds.remove', { name, confirm: name }, activation, capabilityClient);
                    selectedBooks.delete(name);
                    completed.push(name);
                } catch (error) { failed.push(name + '：' + error.message); }
            }
        }
        if (operation === 'remove') {
            const selection = await host('worlds.selection.get', null, activation, capabilityClient);
            const remaining = selection.names.filter(name => !completed.includes(name));
            if (remaining.length !== selection.names.length) await writeSelection(remaining, activation, capabilityClient);
            books = await host('worlds.list', null, activation, capabilityClient);
            if (!books.includes(selectedBook)) { selectedBook = ''; entries = []; selectedUid = null; draft = null; dirty = false; }
        }
        nodes.bulkAction.value = '';
        renderBooks();
        status((operation === 'enable' ? '已全局启用 ' : operation === 'disable' ? '已全局停用 ' : '已删除 ') + completed.length + ' 本。' + (failed.length ? '失败：' + failed.join('；') : ''));
    });
}
async function exportWorldBooks(names) {
    if (exporting) return;
    const activation = owner;
    exporting = true; renderBooks();
    try {
        const worldBooks = [];
        for (const name of names) {
            const result = await host('worlds.export', { name });
            worldBooks.push({ name, data: result.data });
        }
        const payload = worldBooks.length === 1 ? worldBooks[0].data : { format: 'loom-world-book-bundle', version: 1, worldBooks };
        const filename = worldBooks.length === 1
            ? worldBooks[0].name.replace(/[<>:"/\|?*\u0000-\u001f]/g, '_').slice(0, 120) + '.json'
            : 'world-books-' + new Date().toISOString().slice(0, 10) + '.json';
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = element('a', '', document.body, { download: filename, href: url });
        link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        status('已导出 ' + worldBooks.length + ' 本世界书。');
    } catch (error) { status('导出失败：' + error.message); }
    finally { if (activation === owner) { exporting = false; renderBooks(); } }
}
async function importWorldBooks(files) {
    return mutate(async (activation, capabilityClient) => {
        let imported = 0; const failed = [];
        for (const file of files) {
            try {
                if (file.size > 5_000_000) throw new Error('单个文件不能超过 5 MB');
                const parsed = JSON.parse(await file.text());
                if (parsed?.format === 'loom-world-book-bundle' && parsed.version !== 1) throw new Error('不支持的世界书包版本');
                const items = parsed?.format === 'loom-world-book-bundle' && Array.isArray(parsed.worldBooks)
                    ? parsed.worldBooks : [{ name: file.name.replace(/\.json$/i, ''), data: parsed }];
                if (!items.length) throw new Error('文件中没有世界书');
                for (const item of items) {
                    const name = String(item?.name ?? '').trim();
                    if (!name || !item.data || typeof item.data !== 'object') { failed.push(file.name + '：格式无效'); continue; }
                    try { await host('worlds.import', { name, data: item.data }, activation, capabilityClient); imported++; }
                    catch (error) { failed.push(name + '：' + error.message); }
                }
            } catch (error) { failed.push(file.name + '：' + error.message); }
        }
        books = await host('worlds.list', null, activation, capabilityClient);
        renderBooks();
        status('已导入 ' + imported + ' 本。' + (failed.length ? '未导入：' + failed.join('；') : ''));
    });
}
function renderEntries(reset = false) {
    if (reset) filtered = visibleEntries(entries, { query, enabled, sortPriority });
    else {
        const latest = new Map(entries.map(entry => [String(entry.uid), entry]));
        filtered = filtered.map(entry => latest.get(String(entry.uid)) ?? entry).filter(entry => enabled === 'all' || entry.enabled === (enabled === 'enabled'));
    }
    nodes.count.textContent = filtered.length + ' / ' + entries.length + ' 条';
    if (reset) nodes.list.scrollTop = 0;
    renderWindow();
}
function renderWindow() {
    if (!nodes.list) return;
    const list = nodes.list, scroll = list.scrollTop;
    const focusedControl = list.contains(document.activeElement) ? { uid: document.activeElement.closest('[data-uid]')?.dataset.uid, toggle: document.activeElement.matches('.loom-wbm-entry-toggle input') } : null;
    const groups = [
        { key: 'enabled', label: '已启用条目', rows: filtered.filter(entry => entryEnabledSnapshot.get(String(entry.uid)) ?? entry.enabled) },
        { key: 'disabled', label: '未启用条目', rows: filtered.filter(entry => !(entryEnabledSnapshot.get(String(entry.uid)) ?? entry.enabled)) },
    ];
    const fragment = document.createDocumentFragment(); let groupTop = 0;
    for (const group of groups) {
      const details = element('details', '', fragment, { class: 'wbm-state-group wbm-entry-state-group' });
      details.open = entryFold[group.key];
      details.addEventListener('toggle', () => {
        if (!list.contains(details) || nodes.list !== list || entryFold[group.key] === details.open) return;
        entryFold[group.key] = details.open;
        renderWindow();
      });
      const summary = element('summary', group.label + ' · ' + group.rows.length, details);
      const summaryHeight = 44;
      if (details.open) {
        const body = element('div', '', details, { class: 'wbm-entry-group-rows' });
        const start = Math.min(group.rows.length, Math.max(0, Math.floor((scroll - groupTop - summaryHeight) / ROW_HEIGHT) - 3));
        const end = Math.min(group.rows.length, start + Math.ceil((list.clientHeight || 480) / ROW_HEIGHT) + 8);
        const top = element('div', '', body); top.style.height = (start * ROW_HEIGHT) + 'px';
        for (const entry of group.rows.slice(start,end)) {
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
        body.append(row);
        }
        const bottom = element('div', '', body); bottom.style.height = ((group.rows.length - end) * ROW_HEIGHT) + 'px';
        groupTop += summaryHeight + group.rows.length * ROW_HEIGHT;
      } else groupTop += summaryHeight;
    }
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
            const permission = ['worlds.selection.set', 'worlds.import', 'worlds.remove'].includes(capability) ? 'host.worldinfo.manage' : 'host.worldinfo.write';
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
        books = listed; selectedWorlds = selection.names; bookEnabledSnapshot = new Set(selection.names); groups = normalizeGroups(client.getState(GROUP_KEY));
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
        entries = entriesFromBook(result.data); entryEnabledSnapshot = new Map(entries.map(entry => [String(entry.uid), entry.enabled])); status('已载入「' + name + '」：' + entries.length + ' 条。');
    } catch (error) { if (ticket === generation && owner) status(error.message); }
    finally { if (ticket === generation && owner) { loading = false; renderBooks(); renderEntries(true); } }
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
        const updated = { ...current, enabled, disable: !enabled };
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
