/** Read-only projections: display ordering never changes host injection order. */
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export function entryTitle(entry) {
    const comment = [entry?.comment, entry?.name].map(value => String(value ?? '').trim()).find(Boolean);
    if (comment) return comment;
    for (const keys of [entry?.key ?? entry?.keys, entry?.keysecondary ?? entry?.secondaryKeys]) {
        const text = Array.isArray(keys) ? keys.filter(key => typeof key === 'string' && key.trim()).join(' · ') : '';
        if (text) return text;
    }
    return '条目 ' + String(entry?.uid ?? '?');
}
export function creationTime(entry) {
    const value = entry.createdAt ?? entry.created_at ?? entry.creationDate ?? entry.extensions?.loom?.createdAt;
    if (value === undefined || value === null || value === '') return null;
    const time = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(time) && Number.isFinite(new Date(time).getTime()) ? time : null;
}
export function entriesFromBook(data) {
    return Object.entries(data?.entries ?? {}).filter(([, entry]) => entry && typeof entry === 'object').map(([key, entry]) => ({
        ...entry, uid: String(entry.uid ?? key), enabled: entry.disable !== true,
        depth: Number.isFinite(Number(entry.depth)) ? Number(entry.depth) : 0,
        createdTime: creationTime(entry),
        modifiedTime: creationTime({createdAt: entry.updatedAt ?? entry.updated_at ?? entry.modifiedAt ?? entry.extensions?.loom?.updatedAt}),
        searchText: [entry.uid ?? key, entry.comment, ...(Array.isArray(entry.key) ? entry.key : []), ...(Array.isArray(entry.keysecondary) ? entry.keysecondary : []), entry.content].join(' ').normalize('NFKC').toLocaleLowerCase(),
    }));
}
export function filterBooks(books, query = '') {
    const terms = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return books.filter(name => terms.every(term => name.normalize('NFKC').toLocaleLowerCase().includes(term)));
}
export function replaceContent(text, search, replacement, useRegex = false) {
    if (!search) throw new TypeError('Search text is required.');
    const source = String(text ?? ''), target = String(replacement ?? '');
    if (!useRegex) return source.split(String(search)).join(target);
    return source.replace(new RegExp(String(search), 'gu'), target);
}
/** Merge or remove selected books from SillyTavern's global activation set. */
export function bulkSelection(current, selected, mode) {
    const chosen = new Set(selected);
    if (mode === 'enable') return [...new Set([...current, ...selected])];
    if (mode === 'disable') return current.filter(name => !chosen.has(name));
    throw new TypeError('Unsupported bulk world-book action: ' + mode);
}
export const SORT_OPTIONS = Object.freeze([
    ['enabled', '启用状态'], ['constant', '常驻（蓝灯）'], ['vectorized', '向量匹配（绿灯）'],
    ['probability', '触发概率'], ['depth', '注入深度'], ['role', '注入身份'], ['order', '顺序 / 优先级'],
    ['createdTime', '创建时间'], ['modifiedTime', '修改时间'],
]);
export const DEFAULT_SORT = Object.freeze([
    {key:'enabled', direction:'desc'}, {key:'constant', direction:'desc'}, {key:'vectorized', direction:'desc'},
]);
export function visibleEntries(entries, { query = '', enabled = 'all', sort = 'default', sortPriority = DEFAULT_SORT } = {}) {
    const terms = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const recent = (a, b) => {
        if (a.createdTime !== null || b.createdTime !== null) return (b.createdTime ?? 0) - (a.createdTime ?? 0);
        return Number.isFinite(Number(a.uid)) && Number.isFinite(Number(b.uid)) ? Number(b.uid) - Number(a.uid) : 0;
    };
    const uid = (a, b) => collator.compare(b.uid, a.uid);
    const priority = Array.isArray(sortPriority) && sortPriority.length ? sortPriority : DEFAULT_SORT;
    return entries.filter(entry => (enabled === 'all' || entry.enabled === (enabled === 'enabled')) && terms.every(term => entry.searchText.includes(term))).sort((a, b) => {
        for (const item of priority) {
            const key = typeof item === 'string' ? item : item?.key;
            const direction = typeof item === 'string' ? 'desc' : item?.direction;
            if (!SORT_OPTIONS.some(([supported]) => supported === key)) continue;
            let av = key === 'enabled' ? (!a.enabled ? 0 : a.constant ? 3 : a.vectorized ? 2 : 1) : key === 'role' ? ({0:0,1:1,2:2}[a.role] ?? -1) : a[key];
            let bv = key === 'enabled' ? (!b.enabled ? 0 : b.constant ? 3 : b.vectorized ? 2 : 1) : key === 'role' ? ({0:0,1:1,2:2}[b.role] ?? -1) : b[key];
            if (key.endsWith('Time')) { av ??= -Infinity; bv ??= -Infinity; }
            else if (typeof av === 'boolean' || typeof bv === 'boolean') { av = Number(Boolean(av)); bv = Number(Boolean(bv)); }
            else { av = Number(av) || 0; bv = Number(bv) || 0; }
            const compared = (av === bv ? 0 : av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
            if (compared) return compared;
        }
        if (sort === 'name') return collator.compare(entryTitle(a), entryTitle(b)) || uid(a, b);
        if (sort === 'depth') return b.depth - a.depth || recent(a, b) || uid(a, b);
        if (sort === 'time') return recent(a, b) || uid(a, b) || b.depth - a.depth;
        return recent(a, b) || b.depth - a.depth || uid(a, b);
    });
}
