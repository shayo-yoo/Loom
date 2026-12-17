import test from 'node:test';
import assert from 'node:assert/strict';
import { createGroup, groupSelection, matchingGroups, normalizeGroups, removeGroup, updateGroup } from './groups.js';

const empty = () => ({ version: 1, groups: [] });
const scene = () => ({ id: 'scene-1', name: '旅途', books: ['地图', '城市'], cardAvatars: [], chatIds: [], tags: [], tagMode: 'any' });
const stored = () => ({ version: 1, groups: [scene()] });

test('normalization accepts only the supported persisted schema', () => {
    for (const raw of [null, undefined, [], 'bad', {}, { version: 2, groups: [scene()] }, { version: 1, groups: {} }]) {
        assert.deepEqual(normalizeGroups(raw), empty());
    }
});

test('normalization keeps missing references and exact book names, and detaches data', () => {
    const raw = { version: 1, groups: [{ id: 'scene-1', name: '  旅途  ', books: ['地图', '已被改名的书', '地图', ' 城市 '] }] };
    const result = normalizeGroups(raw);
    assert.deepEqual(result, { version: 1, groups: [{ ...scene(), name: '旅途', books: ['地图', '已被改名的书', ' 城市 '] }] });
    result.groups[0].books.push('新书');
    assert.deepEqual(raw.groups[0].books, ['地图', '已被改名的书', '地图', ' 城市 ']);
});

test('malformed scenes are omitted as a whole rather than converted into empty groups', () => {
    const malformed = [null, { ...scene(), id: 'bad id' }, { ...scene(), name: '' }, { ...scene(), name: 'x'.repeat(61) },
        { ...scene(), books: ['地图', 1] }, { ...scene(), books: '地图' }, { ...scene(), books: new Array(2) }];
    assert.deepEqual(normalizeGroups({ version: 1, groups: [...malformed, scene()] }), stored());
});

test('normalization keeps the first unique id and case-insensitive name', () => {
    assert.deepEqual(normalizeGroups({ version: 1, groups: [
        { id: 'first', name: 'Camp', books: [] },
        { id: 'first', name: '海港', books: ['地图'] },
        { id: 'other', name: 'camp', books: ['城市'] },
        { id: 'last', name: '地牢', books: ['怪物'] },
    ] }).groups.map(group => group.id), ['first', 'last']);
});

test('create, update and remove keep ids stable and do not mutate input snapshots', () => {
    const before = stored();
    const created = createGroup(before, { id: 'scene-2', name: '  地牢  ', books: ['怪物', '怪物'] });
    assert.deepEqual(before, stored());
    assert.deepEqual(created.groups[1], { ...scene(), id: 'scene-2', name: '地牢', books: ['怪物'] });
    const updated = updateGroup(created, 'scene-2', { name: '地下城', books: [] });
    assert.deepEqual(updated.groups[1], { ...scene(), id: 'scene-2', name: '地下城', books: [] });
    assert.deepEqual(created.groups[1], { ...scene(), id: 'scene-2', name: '地牢', books: ['怪物'] });
    const removed = removeGroup(updated, 'scene-1');
    assert.deepEqual(removed.groups, [updated.groups[1]]);
    removed.groups[0].books.push('新书');
    assert.deepEqual(updated.groups[1].books, []);
});

test('empty member lists are valid saved groups', () => {
    const snapshot = createGroup(empty(), { id: 'blank', name: '无全局世界书', books: [] });
    assert.deepEqual(snapshot.groups[0].books, []);
    assert.deepEqual(groupSelection({ current: ['地图'], members: [], available: ['地图'], mode: 'replace' }), []);
});

test('create and rename reject duplicate names, and ids cannot be overwritten', () => {
    const snapshot = createGroup(empty(), { id: 'camp', name: 'Camp', books: [] });
    assert.throws(() => createGroup(snapshot, { id: 'camp', name: 'other', books: [] }), { code: 'GROUP_EXISTS' });
    assert.throws(() => createGroup(snapshot, { id: 'second', name: ' CAMP ', books: [] }), { code: 'GROUP_EXISTS' });
    const two = createGroup(snapshot, { id: 'second', name: 'other', books: [] });
    assert.throws(() => updateGroup(two, 'second', { name: 'camp' }), { code: 'GROUP_EXISTS' });
    assert.equal(updateGroup(snapshot, 'camp', { name: 'CAMP' }).groups[0].name, 'CAMP', 'own name may change case');
});

test('write paths reject malformed group arguments and unsupported patch keys', () => {
    for (const value of [null, {}, { ...scene(), id: 'bad id' }, { ...scene(), name: ' ' },
        { ...scene(), name: 'x'.repeat(61) }, { ...scene(), books: undefined }, { ...scene(), books: [''] },
        { ...scene(), books: ['x'.repeat(129)] }, { ...scene(), books: ['地图', false] }]) {
        assert.throws(() => createGroup(empty(), value), { code: 'INVALID_GROUP' });
    }
    for (const patch of [null, [], { id: 'replacement' }, { name: undefined }, { books: ['地图', null] }]) {
        assert.throws(() => updateGroup(stored(), 'scene-1', patch), { code: 'INVALID_GROUP' });
    }
    assert.throws(() => updateGroup(stored(), 'missing', { name: '场景' }), { code: 'GROUP_NOT_FOUND' });
    assert.throws(() => removeGroup(stored(), 'missing'), { code: 'GROUP_NOT_FOUND' });
});

test('group and member limits prevent oversized state', () => {
    const groups = Array.from({ length: 101 }, (_, index) => ({ id: 'g-' + index, name: '组' + index, books: [] }));
    const snapshot = normalizeGroups({ version: 1, groups });
    assert.equal(snapshot.groups.length, 100);
    assert.throws(() => createGroup(snapshot, { id: 'extra', name: '新增', books: [] }), { code: 'GROUP_LIMIT' });
    assert.throws(() => createGroup(empty(), { ...scene(), books: Array.from({ length: 5001 }, (_, index) => '书' + index) }), { code: 'INVALID_GROUP' });
    assert.equal(createGroup(empty(), { ...scene(), name: 'x'.repeat(60), books: ['x'.repeat(128)] }).groups.length, 1);
});

test('replace selects exactly a scene, ordered and deduplicated like the host', () => {
    const current = ['背景', '城市'];
    const members = ['怪物', '地图', '怪物'];
    const available = ['背景', '地图', '城市', '怪物'];
    assert.deepEqual(groupSelection({ current, members, available, mode: 'replace' }), ['地图', '怪物']);
    assert.deepEqual(current, ['背景', '城市']);
    assert.deepEqual(members, ['怪物', '地图', '怪物']);
    assert.deepEqual(available, ['背景', '地图', '城市', '怪物']);
});

test('enable and disable preserve unrelated globally active books', () => {
    const available = ['背景', '地图', '城市', '怪物'];
    assert.deepEqual(groupSelection({ current: ['城市', '背景'], members: ['地图', '城市'], available, mode: 'enable' }), ['背景', '地图', '城市']);
    assert.deepEqual(groupSelection({ current: ['地图', '背景', '城市'], members: ['地图', '怪物'], available, mode: 'disable' }), ['背景', '城市']);
    assert.deepEqual(groupSelection({ current: ['城市'], members: [], available, mode: 'enable' }), ['城市']);
    assert.deepEqual(groupSelection({ current: ['城市'], members: [], available, mode: 'disable' }), ['城市']);
});

test('a missing scene member fails every operation before any selection is produced', () => {
    for (const mode of ['replace', 'enable', 'disable']) {
        assert.throws(() => groupSelection({ current: ['背景'], members: ['地图', '改名前的书'], available: ['背景', '地图'], mode }), error => {
            assert.equal(error.code, 'WORLD_NOT_FOUND');
            assert.deepEqual(error.details.names, ['改名前的书']);
            assert.match(error.message, /改名前的书/);
            return true;
        });
    }
});

test('stale current selections block merge operations, while replace can repair them', () => {
    const input = { current: ['已删除'], members: ['地图'], available: ['地图'] };
    assert.throws(() => groupSelection({ ...input, mode: 'enable' }), { code: 'WORLD_NOT_FOUND' });
    assert.throws(() => groupSelection({ ...input, mode: 'disable' }), { code: 'WORLD_NOT_FOUND' });
    assert.deepEqual(groupSelection({ ...input, mode: 'replace' }), ['地图']);
});

test('invalid selection modes and invalid names are rejected', () => {
    const input = { current: [], members: ['地图'], available: ['地图'], mode: 'replace' };
    assert.throws(() => groupSelection({ ...input, mode: 'unknown' }), { code: 'INVALID_GROUP_MODE' });
    assert.throws(() => groupSelection({ ...input, members: [null] }), { code: 'INVALID_GROUP' });
    assert.throws(() => groupSelection({ ...input, current: new Array(1) }), { code: 'INVALID_GROUP' });
    assert.throws(() => groupSelection({ ...input, available: '地图' }), { code: 'INVALID_GROUP' });
});

test('profiles retain card and chat links plus card-tag rules across normalization', () => {
    const profile = { ...scene(), cardAvatars: ['alice.png'], chatIds: ['chat-1'], tags: ['fantasy', 'quest'], tagMode: 'all' };
    const state = { version: 1, groups: [profile] };
    assert.deepEqual(matchingGroups(state, { chatId: 'chat-1', avatar: 'alice.png', currentTags: ['fantasy'] }), { automatic: [profile], chat: [profile], cards: [profile], suggested: [] });
    assert.deepEqual(matchingGroups(state, { currentTags: ['fantasy', 'quest'] }).suggested, [profile]);
    assert.deepEqual(matchingGroups(state, { currentTags: ['fantasy'] }).suggested, []);
    assert.deepEqual(normalizeGroups(state), state);
});

test('malformed profile bindings are rejected without losing valid legacy groups', () => {
    const legacy = { id: 'old', name: '旧场景', books: ['地图'] };
    const valid = { ...scene(), cardAvatars: ['alice.png'], chatIds: ['chat-1'], tags: ['fantasy'], tagMode: 'any' };
    assert.deepEqual(normalizeGroups({ version: 1, groups: [legacy, { ...valid, chatIds: [null] }, valid] }).groups, [
        { ...legacy, cardAvatars: [], chatIds: [], tags: [], tagMode: 'any' }, valid,
    ]);
});
