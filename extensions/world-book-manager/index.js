/**
 * 世界书管理器 —— 一个用户可见的 Loom 扩展示例。
 *
 * 演示：
 * - 整本书启停使用全局选择；分组业务与数据属于本扩展；
 * - 用 `worlds.list` / `worlds.entries`（分页 + 搜索）/ `worlds.export` 读取；
 * - 用 `worlds.entry.update` 写回；
 * - 用 LoomUI 声明式视图渲染界面，事件处理器更新状态后重建视图；
 * - 把权限被拒等真实结果如实显示给用户。
 *
 * 列表用 `worlds.entries` 分页（内容截断到 2000 字只用于展示）；选中条目后
 * 才用 `worlds.export` 取完整内容，避免为列表加载整本书。
 */

import { normalizeGroups, createGroup, updateGroup, removeGroup, groupSelection } from './groups.js';

const HOST = 'loom-host';
const PANEL_ID = 'loom_wbm_panel';
const BUTTON_ID = 'loom_wbm_button';
const PAGE_SIZE = 8;

const GROUP_KEY = 'worldBookGroups';
const makeState = () => ({
    books: [],
    names: [],
    selectionReady: false,
    busy: false,
    mode: 'manage',
    bookQuery: '',
    groups: normalizeGroups(null),
    groupId: '',
    groupName: '',
    book: '',
    entries: [],
    total: 0,
    offset: 0,
    hasMore: false,
    query: '',
    uid: null,
    comment: '',
    enabled: true,
    content: '',
    status: '选择一本世界书开始。',
    cacheBook: '',
    cache: {},
});
let state = makeState();

let extensionId = null;
let view = null;
let session = null;
let unsubscribe = null;

export default {
    activate({ id }) {
        if (!globalThis.Loom?.createCapabilityClient || !globalThis.LoomUI?.createView) return;
        extensionId = id;
        session = { client: globalThis.Loom.createCapabilityClient(id) };
        state = makeState();
        state.groups = normalizeGroups(session.client.getState(GROUP_KEY));
        mountLauncher();
        renderPanel();
        unsubscribe = globalThis.Loom.subscribe(id, 'host:worldinfo:selection:changed', () => {
            if (!state.busy && document.getElementById(PANEL_ID)?.style.display !== 'none') void loadBooks();
        });
    },

    deactivate() {
        session = null;
        unsubscribe?.();
        unsubscribe = null;
        view?.destroy?.();
        view = null;
        document.getElementById(PANEL_ID)?.remove();
        document.getElementById(BUTTON_ID)?.remove();
        document.getElementById('loom_wbm_style')?.remove();
        extensionId = null;
    },
};

function mountLauncher() {
    document.getElementById(BUTTON_ID)?.remove();
    const button = document.createElement('button');
    button.type = 'button';
    button.id = BUTTON_ID;
    button.title = '世界书管理器';
    button.textContent = '世界书';
    button.style.cssText = [
        'position:fixed', 'right:16px', 'z-index:30000', 'padding:8px 12px', 'border-radius:999px',
        // Anchored from the top: on phones `bottom` resolves against a zero-height
        // transformed root, which would push the button off screen.
        'top:calc(100vh - 52px)', 'top:calc(100dvh - 52px)',
    ].join(';');
    button.addEventListener('click', () => {
        const panel = document.getElementById(PANEL_ID);
        if (!panel) return;
        const hidden = panel.style.display === 'none';
        panel.style.display = hidden ? '' : 'none';
        if (hidden) void loadBooks();
    });
    document.body.append(button);
}

function renderPanel() {
    document.getElementById(PANEL_ID)?.remove();
    const container = document.createElement('div');
    container.id = PANEL_ID;
    container.style.cssText = [
        // Fits a phone and avoids bottom-anchoring, which a transformed root breaks.
        'position:fixed', 'right:16px', 'top:64px', 'width:min(480px, calc(100vw - 32px))',
        'max-height:calc(100vh - 160px)', 'max-height:calc(100dvh - 160px)',
        'overflow:auto', 'z-index:30000', 'padding:12px', 'border-radius:12px', 'box-sizing:border-box',
        'border:1px solid var(--SmartThemeBorderColor, #777)',
        'background:var(--SmartThemeBlurTintColor, #1e1e1e)',
        'display:none', 'box-shadow:0 4px 16px rgba(0,0,0,.4)',
    ].join(';');
    document.body.append(container);
    document.getElementById('loom_wbm_style')?.remove();
    const style = document.createElement('style');
    style.id = 'loom_wbm_style';
    style.textContent = `
        #${PANEL_ID} .loom-row { flex-wrap:wrap; min-width:0; }
        #${PANEL_ID} .loom-column, #${PANEL_ID} .loom-field { min-width:0; }
        #${PANEL_ID} .loom-input, #${PANEL_ID} .loom-select, #${PANEL_ID} .loom-textarea { min-width:0; width:100%; box-sizing:border-box; }
        #${PANEL_ID} .loom-button { min-height:32px; padding:5px 9px; }
        #${PANEL_ID} .loom-text { overflow-wrap:anywhere; }
        #${PANEL_ID} .wbm-title { flex:1; font-weight:600; }
        #${PANEL_ID} .wbm-book-list { max-height:310px; overflow:auto; overscroll-behavior:contain; }
        #${PANEL_ID} .wbm-book-row { padding:6px 0; border-bottom:1px solid var(--SmartThemeBorderColor,#555); }
        #${PANEL_ID} .wbm-book-row .loom-toggle { flex:1 1 180px; min-width:0; min-height:32px; }
        #${PANEL_ID} .wbm-book-row .loom-toggle span { overflow-wrap:anywhere; }
        #${PANEL_ID} .wbm-status { font-size:0.9em; opacity:0.9; }
        #${PANEL_ID} .wbm-group-box { padding:10px; border:1px solid var(--SmartThemeBorderColor,#555); border-radius:8px; }
        @media(max-width:600px), (pointer:coarse) {
            #${PANEL_ID} .loom-button, #${PANEL_ID} .loom-input, #${PANEL_ID} .loom-select, #${PANEL_ID} .loom-toggle { min-height:44px; }
            #${PANEL_ID} .wbm-book-row .loom-toggle { flex-basis:100%; min-height:44px; }
        }
    `;
    document.head.append(style);

    view = globalThis.LoomUI.createView(extensionId, { target: container, root: buildTree() });
}

/** Rebuild the whole tree: every interaction already went through `change`/click. */
function refresh() {
    try {
        view?.setRoot(buildTree());
    } catch {
        // A destroyed view must not break the extension.
    }
}

function rangeLabel() {
    if (state.total === 0) return '0 / 0';
    const start = state.offset + 1;
    const end = state.offset + state.entries.length;
    return `${start}–${end} / ${state.total}`;
}

function text(value, className = '') {
    return { component: 'text', className, props: { text: value } };
}

function button(label, click, disabled = false) {
    return { component: 'button', props: { label, disabled: state.busy || disabled }, on: { click } };
}

function field(label, control) {
    return { component: 'field', props: { label }, children: [control] };
}

function selectedGroup() {
    return state.groups.groups.find(group => group.id === state.groupId);
}

function buildTree() {
    return { component: 'column', props: { gap: 10 }, children: [
        { component: 'row', props: { gap: 6 }, children: [
            text('世界书管理器', 'wbm-title'),
            button('刷新', () => void loadBooks()),
            button('关闭', () => { document.getElementById(PANEL_ID).style.display = 'none'; }),
        ] },
        { component: 'row', props: { gap: 6 }, children: [
            button('世界书管理', () => { state.mode = 'manage'; refresh(); }),
            button('条目编辑', () => { state.mode = 'editor'; refresh(); }),
        ] },
        ...(state.mode === 'manage' ? buildManagementTree() : [buildEditorTree()]),
    ] };
}

function buildManagementTree() {
    const group = selectedGroup();
    const query = state.bookQuery.toLocaleLowerCase();
    const books = state.books.filter(name => name.toLocaleLowerCase().includes(query));
    const missing = group?.books.filter(name => !state.books.includes(name)) ?? [];
    return [
        text(`全局启用 ${state.names.length} / ${state.books.length} 本。角色、聊天及人设绑定独立生效。`),
        { component: 'column', className: 'wbm-group-box', props: { gap: 8 }, children: [
            field('场景分组', {
                component: 'select', className: 'wbm-group-select',
                props: { disabled: state.busy, value: state.groupId, options: [
                    { value: '', label: '选择一个场景分组' },
                    ...state.groups.groups.map(item => ({ value: item.id, label: `${item.name} · ${item.books.length} 本` })),
                ] },
                on: { change: event => {
                    state.groupId = event.payload.value;
                    state.groupName = selectedGroup()?.name ?? '';
                    refresh();
                } },
            }),
            { component: 'row', props: { gap: 6 }, children: [
                button('切换到此组', () => void applyGroup('replace'), !group || !state.selectionReady),
                button('启用整组', () => void applyGroup('enable'), !group || !state.selectionReady),
                button('关闭整组', () => void applyGroup('disable'), !group || !state.selectionReady),
            ] },
            text(group
                ? `切换会替换全部全局启用；启用/关闭整组保留其他世界书。${group.books.length ? '' : '此组为空，切换将清空全局启用。'}`
                : '输入名称，用当前全局启用创建分组；也可用书目右侧按钮调整成员。'),
            field('分组名称', { component: 'input', className: 'wbm-group-name',
                props: { value: state.groupName, placeholder: '如：日常 / 战斗 / 某个角色', disabled: state.busy },
                on: { change: event => { state.groupName = event.payload.value; } } }),
            { component: 'row', props: { gap: 6 }, children: [
                button('新建分组', () => void editGroup('create'), !state.selectionReady),
                button('重命名', () => void editGroup('rename'), !group),
                button('保存当前启用', () => void editGroup('capture'), !group || !state.selectionReady),
                button('删除分组', () => void editGroup('remove'), !group),
            ] },
            ...missing.map(name => ({ component: 'row', key: `missing:${name}`, props: { gap: 6 }, children: [
                text(`已失效：${name}`), button('移出分组', () => void toggleMember(name)),
            ] })),
        ] },
        field('搜索世界书', { component: 'input', className: 'wbm-book-search',
            props: { value: state.bookQuery, placeholder: '按书名筛选', disabled: state.busy },
            on: { change: event => { state.bookQuery = String(event.payload.value ?? '').trim(); refresh(); } } }),
        { component: 'column', className: 'wbm-book-list', props: { gap: 0 }, children: books.length
            ? books.map(name => ({ component: 'row', className: 'wbm-book-row', key: `book:${name}`, props: { gap: 6 }, children: [
                { component: 'toggle', props: { label: name, checked: state.names.includes(name), disabled: state.busy || !state.selectionReady },
                    on: { change: event => void toggleBook(name, event.payload.checked) } },
                button('编辑', () => { state.mode = 'editor'; void selectBook(name); }),
                ...(group ? [button(group.books.includes(name) ? '移出分组' : '加入分组', () => void toggleMember(name))] : []),
            ] })) : [text(state.books.length ? '没有匹配的世界书。' : '没有世界书。')] },
        text(state.busy ? '处理中…' : state.status, 'wbm-status'),
    ];
}

function buildEditorTree() {
    return {
        component: 'card',
        className: 'wbm-editor',
        props: { title: '世界书管理器', subtitle: '分页与搜索，保存后显示真实结果' },
        children: [
            {
                component: 'column',
                props: { gap: 6 },
                children: [
                    {
                        component: 'select',
                        props: {
                            disabled: state.busy,
                            options: [{ value: '', label: '选择世界书' }, ...state.books.map(name => ({ value: name, label: name }))],
                            value: state.book,
                        },
                        on: { change: event => void selectBook(event.payload.value) },
                    },
                    {
                        component: 'input',
                        props: { value: state.query, placeholder: '搜索备注 / 关键词 / 内容', disabled: state.busy },
                        on: { change: event => void search(event.payload.value) },
                    },
                    {
                        component: 'select',
                        props: {
                            disabled: state.busy,
                            options: [{ value: '', label: '选择条目' }, ...state.entries.map(entry => ({
                                value: String(entry.uid),
                                label: `${entry.uid} · ${entry.comment || '(无备注)'}`,
                            }))],
                            value: state.uid === null ? '' : String(state.uid),
                        },
                        on: { change: event => void selectEntry(event.payload.value) },
                    },
                    {
                        component: 'row',
                        props: { gap: 6 },
                        children: [
                            button('上一页', () => void goPage(-1), state.offset === 0),
                            button('下一页', () => void goPage(1), !state.hasMore),
                            { component: 'text', props: { text: rangeLabel() } },
                        ],
                    },
                    {
                        component: 'row',
                        props: { gap: 6 },
                        children: [
                            {
                                component: 'input',
                                props: { value: state.comment, placeholder: '备注（comment）', disabled: state.busy },
                                on: { change: event => { state.comment = event.payload.value; } },
                            },
                            {
                                component: 'toggle',
                                props: { checked: state.enabled, label: '启用条目', disabled: state.busy },
                                on: { change: event => { state.enabled = event.payload.checked; } },
                            },
                        ],
                    },
                    {
                        component: 'textarea',
                        props: { value: state.content, placeholder: '条目内容（content）', rows: 10, disabled: state.busy },
                        on: { change: event => { state.content = event.payload.value; } },
                    },
                    {
                        component: 'row',
                        props: { gap: 6 },
                        children: [
                            text(state.status, 'wbm-status'),
                            button('保存', () => void saveEntry(), state.uid === null),
                        ],
                    },
                ],
            },
        ],
    };
}

async function callHost(capabilityId, input, owner = session) {
    if (!owner || owner !== session) throw new Error('扩展已停止。');
    const result = await owner.client.call(HOST, capabilityId, input);
    if (owner !== session) throw new Error('扩展已停止。');
    if (!result.success) {
        const error = result.error ?? {};
        if (error.code === 'PERMISSION_DENIED') {
            const permission = capabilityId === 'worlds.selection.set' ? 'host.worldinfo.manage' : 'host.worldinfo.write';
            throw new Error(`没有写入权限：请先在 Loom 面板授权 ${permission}。`);
        }
        throw new Error(`${error.code ?? 'ERROR'}: ${error.message ?? '调用失败'}`);
    }
    return result.data;
}

async function loadBooks() {
    return perform(async owner => {
        state.books = await callHost('worlds.list', null, owner);
        state.selectionReady = false;
        const selection = await callHost('worlds.selection.get', null, owner);
        state.names = selection.names;
        state.selectionReady = true;
        state.status = state.books.length ? `共 ${state.books.length} 本世界书。` : '没有世界书。';
    });
}

/** One user mutation at a time; a retired activation cannot update a new view. */
async function perform(action) {
    if (!session || state.busy) return;
    const owner = session;
    state.busy = true;
    refresh();
    try { await action(owner); }
    catch (error) { if (owner === session) state.status = error.message; }
    finally { if (owner === session) { state.busy = false; refresh(); } }
}

async function writeSelection(names, owner) {
    const result = await callHost('worlds.selection.set', { names }, owner);
    state.names = result.names;
    state.selectionReady = true;
}

async function toggleBook(name, enabled) {
    return perform(async owner => {
        const current = (await callHost('worlds.selection.get', null, owner)).names;
        await writeSelection(enabled ? [...new Set([...current, name])] : current.filter(item => item !== name), owner);
        state.status = `已${enabled ? '全局启用' : '从全局关闭'}「${name}」。`;
    });
}

async function applyGroup(mode) {
    const group = selectedGroup();
    if (!group) return;
    return perform(async owner => {
        const current = (await callHost('worlds.selection.get', null, owner)).names;
        state.books = await callHost('worlds.list', null, owner);
        const names = groupSelection({ current, members: group.books, available: state.books, mode });
        await writeSelection(names, owner);
        state.status = `${mode === 'replace' ? '已切换到' : mode === 'enable' ? '已启用整组' : '已关闭整组'}「${group.name}」，全局启用 ${state.names.length} 本。`;
    });
}

function saveGroups(next, owner) {
    // Core's owned state is persisted by the Host settings store. This is not a
    // separate browser database and needs no additional settings-write grant.
    owner.client.setState(GROUP_KEY, next);
    state.groups = next;
}

async function editGroup(action) {
    return perform(async owner => {
        const group = selectedGroup();
        if (action === 'create') {
            const names = (await callHost('worlds.selection.get', null, owner)).names;
            const id = `group-${globalThis.crypto.randomUUID()}`;
            saveGroups(createGroup(state.groups, { id, name: state.groupName, books: names }), owner);
            state.groupId = id;
        } else if (group && action === 'rename') {
            saveGroups(updateGroup(state.groups, group.id, { name: state.groupName }), owner);
        } else if (group && action === 'capture') {
            const names = (await callHost('worlds.selection.get', null, owner)).names;
            saveGroups(updateGroup(state.groups, group.id, { books: names }), owner);
        } else if (group && action === 'remove') {
            saveGroups(removeGroup(state.groups, group.id), owner);
            state.groupId = '';
        } else return;
        state.groupName = selectedGroup()?.name ?? '';
        state.status = action === 'remove' ? '分组已删除，当前启用保持；随酒馆设置自动保存。' : `分组「${selectedGroup().name}」已更新，随酒馆设置自动保存。`;
    });
}

async function toggleMember(name) {
    return perform(owner => {
        const group = selectedGroup();
        if (!group) return;
        const books = group.books.includes(name) ? group.books.filter(item => item !== name) : [...group.books, name];
        saveGroups(updateGroup(state.groups, group.id, { books }), owner);
        state.status = `分组「${group.name}」已更新为 ${books.length} 本，当前启用保持。`;
    });
}

async function loadEntries(owner, { silent = false } = {}) {
    if (!state.book) {
        state.entries = [];
        state.total = 0;
        state.hasMore = false;
        return;
    }
    const page = await callHost('worlds.entries', {
            name: state.book,
            limit: PAGE_SIZE,
            offset: state.offset,
            ...(state.query ? { query: state.query } : {}),
        }, owner);
        state.entries = page.entries;
        state.total = page.total;
        state.hasMore = page.hasMore;
        // A caller that already has something to say (e.g. "saved") keeps its
        // status; reloading the page must not overwrite the outcome of the write.
        if (!silent) {
            state.status = state.query
                ? `搜索「${state.query}」：${page.total} 条。`
                : `已载入 ${page.total} 个条目。`;
        }
}

async function selectBook(name) {
    return perform(async owner => {
    state.book = name;
    state.uid = null;
    state.offset = 0;
    state.query = '';
    state.entries = [];
    state.total = 0;
    state.content = '';
    state.comment = '';
    state.cacheBook = '';
    state.cache = {};
    await loadEntries(owner);
    });
}

async function search(value) {
    return perform(async owner => {
    state.query = String(value ?? '').trim();
    state.offset = 0;
    await loadEntries(owner);
    });
}

async function goPage(direction) {
    return perform(async owner => {
    const next = state.offset + direction * PAGE_SIZE;
    if (next < 0) return;
    state.offset = next;
    await loadEntries(owner);
    });
}

async function ensureCache(owner) {
    if (state.cacheBook === state.book) return;
    // Full content is only needed once an entry is selected; the list itself is
    // served by worlds.entries, which truncates for display.
    const exported = await callHost('worlds.export', { name: state.book }, owner);
    state.cache = exported.data?.entries ?? {};
    state.cacheBook = state.book;
}

async function selectEntry(value) {
    return perform(async owner => {
    const uid = Number(value);
    state.uid = String(value ?? '') !== '' && Number.isSafeInteger(uid) && uid >= 0 ? uid : null;
    state.content = '';
    state.comment = '';
    if (state.uid !== null) {
        await ensureCache(owner);
        const entry = state.cache[String(state.uid)];
        if (entry) {
            state.content = String(entry.content ?? '');
            state.comment = String(entry.comment ?? '');
            state.enabled = entry.disable !== true;
            state.status = `条目 ${state.uid} 已载入。`;
        } else { state.uid = null; throw new Error('该条目已不存在，请刷新。'); }
    }
    });
}

async function saveEntry() {
    return perform(async owner => {
    if (state.uid === null) {
        state.status = '先选择一个条目。';
        return;
    }
        await callHost('worlds.entry.update', {
            name: state.book,
            uid: String(state.uid),
            patch: { content: state.content, comment: state.comment, enabled: state.enabled },
        }, owner);
        state.cache[String(state.uid)] = {
            ...(state.cache[String(state.uid)] ?? {}),
            content: state.content,
            comment: state.comment,
            disable: !state.enabled,
        };
        await loadEntries(owner, { silent: true });
        state.status = `条目 ${state.uid} 已保存。`;
    });
}
