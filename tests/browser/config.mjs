import path from 'node:path';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';

/** Only the top-level, scalar dataRoot used by ST is supported; never guess YAML. */
export function parseDataRoot(text) {
    const declarations = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => /^dataRoot\s*:/.test(line));
    if (declarations.length !== 1) throw new Error('config.yaml must declare exactly one top-level dataRoot; set LOOM_ST_DATA_ROOT explicitly.');
    const scalar = declarations[0].replace(/^dataRoot\s*:\s*/, '');
    let value;
    if (scalar.startsWith('"')) {
        const match = scalar.match(/^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/);
        if (match) { try { value = JSON.parse(match[1]); } catch { /* rejected below */ } }
    } else if (scalar.startsWith("'")) {
        const match = scalar.match(/^'((?:[^']|'')*)'\s*(?:#.*)?$/);
        if (match) value = match[1].replace(/''/g, "'");
    } else {
        value = scalar.replace(/\s+#.*$/, '').trim();
        if (/^[!&*|>\[\]{},?]/.test(value) || /:\s/.test(value) || /^(?:null|~|true|false|[+-]?\d+(?:\.\d+)?)$/i.test(value)) value = undefined;
    }
    if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/.test(value)) {
        throw new Error('Unsupported config.yaml dataRoot scalar; set LOOM_ST_DATA_ROOT explicitly.');
    }
    return value;
}

export function safeSegment(value, label = 'path segment') {
    if (typeof value !== 'string' || !value || value === '.' || value === '..'
        || /[<>:"/\\|?*\x00-\x1f]/.test(value) || /[ .]$/.test(value)
        || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
        throw new Error(`Invalid ${label}: expected one safe filename segment.`);
    }
    return value;
}

/** Pure resolution, independent of the harness working directory and filesystem. */
export function resolveBrowserPaths(env, configText = '', pathApi = path) {
    const stRoot = env.LOOM_ST_ROOT;
    if (typeof stRoot !== 'string' || !pathApi.isAbsolute(stRoot) || /[\0\r\n]/.test(stRoot)) {
        throw new Error('LOOM_ST_ROOT must be an absolute SillyTavern installation path.');
    }
    const user = safeSegment(env.LOOM_ST_USER, 'LOOM_ST_USER');
    const override = env.LOOM_ST_DATA_ROOT;
    if (override !== undefined && (typeof override !== 'string' || !pathApi.isAbsolute(override) || /[\0\r\n]/.test(override))) {
        throw new Error('LOOM_ST_DATA_ROOT must be an absolute path when provided.');
    }
    const root = pathApi.normalize(stRoot);
    const dataRoot = override === undefined ? pathApi.resolve(root, parseDataRoot(configText)) : pathApi.normalize(override);
    const userRoot = pathApi.join(dataRoot, user);
    return Object.freeze({ stRoot: root, dataRoot, user, userRoot,
        charactersDir: pathApi.join(userRoot, 'characters'), chatsDir: pathApi.join(userRoot, 'chats'),
        worldsDir: pathApi.join(userRoot, 'worlds'), settingsFile: pathApi.join(userRoot, 'settings.json') });
}

export function loadBrowserPaths(env = process.env) {
    // Validate required fields before trying to read a possibly relative filename.
    resolveBrowserPaths({ ...env, LOOM_ST_DATA_ROOT: env.LOOM_ST_DATA_ROOT ?? path.resolve('.') });
    const configText = env.LOOM_ST_DATA_ROOT === undefined
        ? readFileSync(path.join(env.LOOM_ST_ROOT, 'config.yaml'), 'utf8') : '';
    return resolveBrowserPaths(env, configText);
}

export function isWithin(root, target, pathApi = path) {
    const relative = pathApi.relative(root, target);
    return relative === '' || (!pathApi.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + pathApi.sep));
}

/** All host-data reads and removals go through this boundary and fixture allowlist. */
export function createBrowserDataAccess(paths, { characters = [], worlds = [] } = {}) {
    if (!lstatSync(paths.stRoot).isDirectory()) throw new Error('LOOM_ST_ROOT is not a directory.');
    const dataRoot = realpathSync(paths.dataRoot);
    const characterNames = new Set(characters.map(name => safeSegment(name, 'fixture name')));
    const worldNames = new Set(worlds.map(name => safeSegment(name, 'fixture name')));
    const guard = target => {
        if (!isWithin(paths.dataRoot, target)) throw new Error('Host-data path escapes LOOM_ST_DATA_ROOT.');
        const relative = path.relative(paths.dataRoot, target);
        let current = paths.dataRoot;
        for (const segment of ['', ...relative.split(path.sep).filter(Boolean)]) {
            current = segment ? path.join(current, segment) : current;
            let stat;
            try { stat = lstatSync(current); } catch (error) {
                if (error.code === 'ENOENT') break;
                throw error;
            }
            if (stat.isSymbolicLink()) throw new Error(`Host-data symlinks/junctions are not allowed: ${current}`);
            if (!isWithin(dataRoot, realpathSync(current))) throw new Error('Host-data real path escapes LOOM_ST_DATA_ROOT.');
        }
        return target;
    };
    for (const directory of [paths.userRoot, paths.charactersDir, paths.chatsDir, paths.worldsDir]) {
        if (!lstatSync(guard(directory)).isDirectory()) throw new Error(`Required ST data directory is missing: ${directory}`);
    }
    const requireFixture = (names, name) => {
        if (!names.has(name)) throw new Error('Refusing access to a non-reserved fixture.');
        return name;
    };
    const characterFile = avatar => guard(path.join(paths.charactersDir, safeSegment(avatar, 'character avatar')));
    const chatDirectory = name => guard(path.join(paths.chatsDir, requireFixture(characterNames, name)));
    const worldFile = name => guard(path.join(paths.worldsDir, requireFixture(worldNames, name) + '.json'));
    for (const name of characterNames) {
        if (existsSync(characterFile(name + '.png')) || existsSync(chatDirectory(name))) throw new Error(`Fixture already exists; no data was removed: ${name}`);
    }
    for (const name of worldNames) {
        if (existsSync(worldFile(name))) throw new Error(`Fixture already exists; no data was removed: ${name}`);
    }
    return Object.freeze({
        characterFile, chatDirectory, worldFile,
        chatFile(directory, filename) {
            if (![...characterNames].some(name => directory === chatDirectory(name))) throw new Error('Not a reserved fixture chat directory.');
            return guard(path.join(directory, safeSegment(filename, 'chat filename')));
        },
        guardFile(file) {
            if (!isWithin(paths.userRoot, file)) throw new Error('Host-data file escapes configured user.');
            return guard(file);
        },
        async removeChat(name) { await rm(chatDirectory(name), { recursive: true, force: true }); },
    });
}
