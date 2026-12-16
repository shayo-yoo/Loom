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
        searchText: [entry.uid ?? key, entry.comment, ...(Array.isArray(entry.key) ? entry.key : []), ...(Array.isArray(entry.keysecondary) ? entry.keysecondary : []), entry.content].join(' ').normalize('NFKC').toLocaleLowerCase(),
    }));
}
export function filterBooks(books, query = '') {
    const terms = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return books.filter(name => terms.every(term => name.normalize('NFKC').toLocaleLowerCase().includes(term)));
}
export function visibleEntries(entries, { query = '', enabled = 'all', sort = 'default' } = {}) {
    const terms = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const recent = (a, b) => {
        if (a.createdTime !== null || b.createdTime !== null) return (b.createdTime ?? 0) - (a.createdTime ?? 0);
        return Number.isFinite(Number(a.uid)) && Number.isFinite(Number(b.uid)) ? Number(b.uid) - Number(a.uid) : 0;
    };
    const uid = (a, b) => collator.compare(b.uid, a.uid);
    return entries.filter(entry => (enabled === 'all' || entry.enabled === (enabled === 'enabled')) && terms.every(term => entry.searchText.includes(term))).sort((a, b) => {
        const group = Number(b.enabled) - Number(a.enabled);
        if (group) return group;
        if (sort === 'name') return collator.compare(entryTitle(a), entryTitle(b)) || uid(a, b);
        if (sort === 'depth') return b.depth - a.depth || recent(a, b) || uid(a, b);
        if (sort === 'time') return recent(a, b) || uid(a, b) || b.depth - a.depth;
        return recent(a, b) || b.depth - a.depth || uid(a, b);
    });
}
