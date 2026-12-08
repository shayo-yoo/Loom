import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseDataRoot, resolveBrowserPaths, createBrowserDataAccess, isWithin } from './browser/config.mjs';

const env = { LOOM_ST_ROOT: 'D:/APP/SilylTavern', LOOM_ST_USER: 'acceptance-user' };

test('host config resolves relative to ST, never repository or default user', () => {
    const paths = resolveBrowserPaths(env, 'port: 8100\ndataRoot: ./data # ST default\n', path.win32);
    assert.equal(paths.dataRoot, path.win32.normalize('D:/APP/SilylTavern/data'));
    assert.equal(paths.charactersDir, path.win32.normalize('D:/APP/SilylTavern/data/acceptance-user/characters'));
    assert.equal(paths.chatsDir, path.win32.normalize('D:/APP/SilylTavern/data/acceptance-user/chats'));
    assert.equal(paths.worldsDir, path.win32.normalize('D:/APP/SilylTavern/data/acceptance-user/worlds'));
    const isolated = resolveBrowserPaths({ ...env, LOOM_ST_DATA_ROOT: 'E:/Run Data' }, 'complex YAML ignored', path.win32);
    assert.equal(isolated.userRoot, path.win32.normalize('E:/Run Data/acceptance-user'));
});

test('dataRoot accepts ordinary quoted scalars and rejects ambiguous YAML', () => {
    assert.equal(parseDataRoot("dataRoot: 'D:/User Data/#local' # comment"), 'D:/User Data/#local');
    assert.equal(parseDataRoot('dataRoot: "./Run Data" # comment'), './Run Data');
    for (const yaml of ['', 'nested:\n  dataRoot: ./wrong', 'dataRoot: ./a\ndataRoot: ./b', 'dataRoot: *other',
        'dataRoot: !env SOMEWHERE', 'dataRoot: >\n  ./data', 'dataRoot: [./data]', 'dataRoot: null', 'dataRoot: "unfinished']) {
        assert.throws(() => parseDataRoot(yaml), /dataRoot/);
    }
});

test('roots and user are validated before filesystem or browser access', () => {
    assert.throws(() => resolveBrowserPaths({}, '', path.win32), /LOOM_ST_ROOT/);
    assert.throws(() => resolveBrowserPaths({ ...env, LOOM_ST_ROOT: '.\\ST' }, '', path.win32), /LOOM_ST_ROOT/);
    assert.throws(() => resolveBrowserPaths({ ...env, LOOM_ST_DATA_ROOT: 'data' }, '', path.win32), /LOOM_ST_DATA_ROOT/);
    for (const user of [undefined, '', '..', '../other', '..\\other', 'D:other', '/absolute', 'CON', 'trailing.', 'space ', 'x\0y']) {
        assert.throws(() => resolveBrowserPaths({ ...env, LOOM_ST_USER: user }, 'dataRoot: ./data', path.win32), /LOOM_ST_USER/);
    }
    assert.equal(isWithin('D:\\data', 'D:\\data-other\\user', path.win32), false);
    assert.equal(isWithin('D:\\data', 'E:\\data\\user', path.win32), false);
    assert.equal(isWithin('D:\\data', 'D:\\data\\user', path.win32), true);
});

function fixture(t) {
    const root = mkdtempSync(path.join(tmpdir(), 'loom-path-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const paths = resolveBrowserPaths({ LOOM_ST_ROOT: root, LOOM_ST_DATA_ROOT: path.join(root, 'data'), LOOM_ST_USER: 'alice' });
    for (const directory of [paths.charactersDir, paths.chatsDir, paths.worldsDir]) mkdirSync(directory, { recursive: true });
    return { root, paths };
}

test('cleanup removes only reserved fixtures and preserves existing conversation', async t => {
    const { paths } = fixture(t);
    const existing = path.join(paths.chatsDir, 'existing-card');
    mkdirSync(existing);
    writeFileSync(path.join(existing, 'history.jsonl'), 'valuable');
    const access = createBrowserDataAccess(paths, { characters: ['run-card'], worlds: ['run-book'] });
    const scratch = access.chatDirectory('run-card');
    mkdirSync(scratch);
    writeFileSync(access.chatFile(scratch, 'probe.jsonl'), 'temporary');
    await assert.rejects(access.removeChat('existing-card'), /non-reserved/);
    assert.throws(() => access.characterFile('../escape.png'), /safe filename/);
    assert.throws(() => access.chatFile(scratch, '..\\escape.jsonl'), /safe filename/);
    assert.throws(() => access.guardFile(path.join(paths.dataRoot, 'bob', 'settings.json')), /configured user/);
    await access.removeChat('run-card');
    assert.equal(existsSync(scratch), false);
    assert.equal(readFileSync(path.join(existing, 'history.jsonl'), 'utf8'), 'valuable');
});

test('occupied fixture namespace is refused without deleting its contents', t => {
    const { paths } = fixture(t);
    const occupied = path.join(paths.chatsDir, 'run-card');
    mkdirSync(occupied);
    writeFileSync(path.join(occupied, 'keep'), 'retain');
    assert.throws(() => createBrowserDataAccess(paths, { characters: ['run-card'] }), /Fixture already exists/);
    assert.equal(readFileSync(path.join(occupied, 'keep'), 'utf8'), 'retain');
});

test('junctions cannot redirect reserved cleanup to user data', async t => {
    const { root, paths } = fixture(t);
    const victim = path.join(root, 'keep-outside');
    mkdirSync(victim);
    writeFileSync(path.join(victim, 'keep'), 'retain');
    const access = createBrowserDataAccess(paths, { characters: ['run-card'] });
    symlinkSync(victim, path.join(paths.chatsDir, 'run-card'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(access.removeChat('run-card'), /symlinks\/junctions/);
    assert.equal(readFileSync(path.join(victim, 'keep'), 'utf8'), 'retain');
});
