/**
 * Scene groups belong to this extension, not the host. A group is a saved set
 * of world-book names; applying it changes the host's global selection only.
 * These helpers never mutate their inputs and never remove missing references
 * while reading persisted groups: the user can repair them after a rename.
 */

const GROUP_LIMIT = 100;
const BOOK_LIMIT = 5000;
const NAME_LIMIT = 60;
const BOOK_NAME_LIMIT = 128;
const ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;

function fail(code, message, details) {
    const error = new Error(message);
    error.code = code;
    if (details) error.details = details;
    throw error;
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function groupName(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > NAME_LIMIT) {
        fail('INVALID_GROUP', `分组名称需为 1–${NAME_LIMIT} 个字符。`);
    }
    return value.trim();
}

function groupId(value) {
    if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
        fail('INVALID_GROUP', '分组 ID 无效。');
    }
    return value;
}

function bookNames(value) {
    if (!Array.isArray(value) || value.length > BOOK_LIMIT) {
        fail('INVALID_GROUP', `世界书列表需为最多 ${BOOK_LIMIT} 个有效书名。`);
    }
    for (const name of value) {
        if (typeof name !== 'string' || !name.trim() || name.length > BOOK_NAME_LIMIT) {
            fail('INVALID_GROUP', `世界书列表需为最多 ${BOOK_LIMIT} 个有效书名。`);
        }
    }
    // World names are exact host identifiers. In particular, do not trim them.
    return [...new Set(value)];
}

function cardAvatars(value = []) {
    if (!Array.isArray(value) || value.length > 500) fail('INVALID_GROUP', '角色卡绑定列表无效。');
    if (value.some(avatar => typeof avatar !== 'string' || !avatar.trim() || avatar.length > 200)) fail('INVALID_GROUP', '角色卡绑定需使用有效头像文件标识。');
    return [...new Set(value)];
}

function chatIds(value = []) {
    if (!Array.isArray(value) || value.length > 5000) fail('INVALID_GROUP', '对话绑定列表无效。');
    if (value.some(id => typeof id !== 'string' || !id.trim() || id.length > 512)) fail('INVALID_GROUP', '对话绑定需使用有效对话 ID。');
    return [...new Set(value)];
}

function tags(value = []) {
    if (!Array.isArray(value) || value.length > 50) fail('INVALID_GROUP', 'Tag 规则最多包含 50 个 Tag。');
    if (value.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 100)) fail('INVALID_GROUP', 'Tag 规则包含无效 Tag。');
    return [...new Set(value.map(tag => tag.trim()))];
}

function parseGroup(value) {
    if (!isRecord(value)) fail('INVALID_GROUP', '分组数据无效。');
    const tagMode = value.tagMode ?? 'any';
    if (!['any', 'all'].includes(tagMode)) fail('INVALID_GROUP', 'Tag 匹配模式无效。');
    return {
        id: groupId(value.id), name: groupName(value.name), books: bookNames(value.books),
        cardAvatars: cardAvatars(value.cardAvatars), chatIds: chatIds(value.chatIds),
        tags: tags(value.tags), tagMode,
    };
}

function ensureUnique(groups, candidate, exceptId) {
    if (groups.some(group => group.id !== exceptId && group.id === candidate.id)) {
        fail('GROUP_EXISTS', '分组 ID 已存在。');
    }
    if (groups.some(group => group.id !== exceptId && group.name.toLowerCase() === candidate.name.toLowerCase())) {
        fail('GROUP_EXISTS', `分组“${candidate.name}”已存在，请使用其他名称。`);
    }
}

/**
 * Recover the supported persisted schema. Malformed groups are skipped as a
 * whole so a damaged members list cannot silently become an empty scene.
 * Valid names remain even when the current host no longer lists that book.
 */
export function normalizeGroups(value) {
    const snapshot = { version: 1, groups: [] };
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.groups)) return snapshot;
    for (const raw of value.groups) {
        if (snapshot.groups.length === GROUP_LIMIT) break;
        try {
            const group = parseGroup(raw);
            ensureUnique(snapshot.groups, group);
            snapshot.groups.push(group);
        } catch {
            // Persisted data is untrusted. Editing paths below are strict.
        }
    }
    return snapshot;
}

/** Create a scene group. The caller supplies the stable id (e.g. a UUID). */
export function createGroup(snapshot, value) {
    const next = normalizeGroups(snapshot);
    const group = parseGroup(value);
    ensureUnique(next.groups, group);
    if (next.groups.length >= GROUP_LIMIT) fail('GROUP_LIMIT', `最多保存 ${GROUP_LIMIT} 个分组。`);
    next.groups.push(group);
    return next;
}

/** Rename or replace a group's members without changing its stable id. */
export function updateGroup(snapshot, id, patch) {
    groupId(id);
    const next = normalizeGroups(snapshot);
    const index = next.groups.findIndex(group => group.id === id);
    if (index < 0) fail('GROUP_NOT_FOUND', '该分组已不存在，请重新选择。');
    const allowed = new Set(['name', 'books', 'cardAvatars', 'chatIds', 'tags', 'tagMode']);
    if (!isRecord(patch) || Object.keys(patch).some(key => !allowed.has(key))) {
        fail('INVALID_GROUP', '分组更新字段无效。');
    }
    const group = parseGroup({ ...next.groups[index], ...patch });
    ensureUnique(next.groups, group, id);
    next.groups[index] = group;
    return next;
}

/** Resolve explicit context links separately from Tag suggestions. */
export function matchingGroups(snapshot, { chatId = null, avatar = null, currentTags = [] } = {}) {
    const groups = normalizeGroups(snapshot).groups;
    const chat = groups.filter(group => chatId && group.chatIds.includes(chatId));
    const cards = groups.filter(group => avatar && group.cardAvatars.includes(avatar));
    const automatic = chat.length ? chat : cards;
    const normalizedTags = new Set(tags(currentTags));
    const suggested = groups.filter(group => group.tags.length > 0 && (group.tagMode === 'all'
        ? group.tags.every(tag => normalizedTags.has(tag))
        : group.tags.some(tag => normalizedTags.has(tag))));
    return { automatic, chat, cards, suggested };
}

/** Removing a group only changes saved configuration, never host selection. */
export function removeGroup(snapshot, id) {
    groupId(id);
    const next = normalizeGroups(snapshot);
    const index = next.groups.findIndex(group => group.id === id);
    if (index < 0) fail('GROUP_NOT_FOUND', '该分组已不存在，请重新选择。');
    next.groups.splice(index, 1);
    return next;
}

/**
 * Compute the desired global selection, ordered like the host's book list.
 * A missing member is a repairable error, not permission to apply a smaller
 * group. In particular an unavailable scene must never disable all books.
 */
export function groupSelection({ current, members, available, mode }) {
    const order = bookNames(available);
    const previous = bookNames(current);
    const books = bookNames(members);
    if (!['replace', 'enable', 'disable'].includes(mode)) {
        fail('INVALID_GROUP_MODE', '未知的分组切换方式。');
    }
    const known = new Set(order);
    const missing = books.filter(name => !known.has(name));
    if (missing.length) {
        fail('WORLD_NOT_FOUND', `分组包含不存在的世界书：${missing.join('、')}。请先移除或修复引用。`, { names: missing });
    }
    const stale = mode === 'replace' ? [] : previous.filter(name => !known.has(name));
    if (stale.length) {
        fail('WORLD_NOT_FOUND', `当前启用列表已变化，请刷新后重试：${stale.join('、')}。`, { names: stale });
    }
    const selection = new Set(mode === 'replace' ? books : previous);
    if (mode === 'enable') for (const name of books) selection.add(name);
    if (mode === 'disable') for (const name of books) selection.delete(name);
    return order.filter(name => selection.has(name));
}
