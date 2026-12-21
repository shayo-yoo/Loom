import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePackage, fingerprintPackage, materializePackage, resolvePackagePath } from './modules.js';

const encode = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
function pkg(sources) { return { manifest: { id: 'module-test', name: 'Module Test', version: '1', entry: 'index.js' }, files: Object.entries(sources).map(([path, source]) => ({ path, data: encode(source) })) }; }

test('AST discovers static/re-export/literal dynamic imports, preserves comments and cycles', () => {
    const result = analyzePackage(pkg({
        'index.js': `// import './missing.js'\nconst text="import './also-missing.js'"; export { n } from './lib/a.js'; export const later=()=>import('./b.mjs');`,
        'lib/a.js': `import '../index.js'; export const n=3;`,
        'b.mjs': 'export default 4;',
    }));
    assert.equal(result.modules.length, 3);
    assert.equal(result.modules.find(module => module.path === 'index.js').links.length, 2);
    assert.equal(result.modules.find(module => module.path === 'lib/a.js').links[0].path, 'index.js');
});

test('literal asset URLs are whole-expression edits and binary files need no parser', () => {
    const result = analyzePackage(pkg({ 'index.js': `export const asset = new URL('./图标.png', import.meta.url);`, '图标.png': 'binary' }));
    assert.equal(result.modules[0].links[0].kind, 'asset');
    assert.equal(result.modules[0].links[0].path, '图标.png');
    assert.equal(result.modules[0].links.length, 1);
});

test('preview rejects malformed syntax/missing files/bare deps/computed imports without evaluation', () => {
    for (const source of ['export const = 1;', `import './missing.js';`, `import x from 'lodash';`, `import('./'+name);`, 'console.log(import.meta.url);', `new URL(...paths, import.meta.url);`, `new URL(name, import.meta.url, 'extra');`]) {
        assert.throws(() => analyzePackage(pkg({ 'index.js': `globalThis.__neverPreview = true;\n${source}` })));
    }
    assert.equal(globalThis.__neverPreview, undefined);
});

test('path resolution contains decoded traversal and accepts relative parent inside package', () => {
    assert.equal(resolvePackagePath('lib/a.js', '../b.js'), 'b.js');
    assert.equal(resolvePackagePath('index.js', './%E4%B8%AD.js'), '中.js');
    for (const value of ['../outside.js', './%2fetc.js', './x\\y.js', './%5cy.js', './a.js?x', './%00.js']) assert.throws(() => resolvePackagePath('index.js', value));
});

test('public Core alias and explicit HTTP/root imports resolve for this host', () => {
    const result = analyzePackage(pkg({ 'index.js': `import '@loom/core'; import '/scripts/extensions.js'; import 'https://example.test/a.js';` }), { coreUrl: 'https://st.test/Loom/Core.js', hostBase: 'https://st.test/' });
    assert.deepEqual(result.externalImports, ['https://example.test/a.js', 'https://st.test/Loom/Core.js', 'https://st.test/scripts/extensions.js']);
});

test('fingerprint covers path and every asset byte, independent of input ordering', async () => {
    const a = pkg({ 'index.js': 'export default {};', 'a.txt': 'one' });
    const first = await fingerprintPackage(a);
    assert.match(first, /^sha256:[a-f0-9]{64}$/);
    assert.equal(await fingerprintPackage({ ...a, files: [...a.files].reverse() }), first);
    assert.notEqual(await fingerprintPackage(pkg({ 'index.js': 'export default {};', 'a.txt': 'two' })), first);
    assert.notEqual(await fingerprintPackage(pkg({ 'index.js': 'export default {};', 'b.txt': 'one' })), first);
});

test('package references normalize NFD filenames to the same NFC archive paths', () => {
    assert.equal(resolvePackagePath('index.js', './e\u0301.js'), 'é.js');
    const result = analyzePackage(pkg({ 'index.js': "import './e\u0301.js';", 'é.js': 'export const n=1;' }));
    assert.equal(result.modules[0].links[0].path, 'é.js');
});

test('fingerprint does not consult locale-sensitive collation', async () => {
    const input = pkg({ 'index.js': 'export default {};', 'ä.txt': 'one', 'z.txt': 'two' });
    const first = await fingerprintPackage(input);
    const collate = String.prototype.localeCompare;
    try {
        String.prototype.localeCompare = () => { throw new Error('Locale collation must not define package identity'); };
        assert.equal(await fingerprintPackage({ ...input, files: [...input.files].reverse() }), first);
    } finally { String.prototype.localeCompare = collate; }
});

test('materialization uses unique import maps, keeps cycles, revokes all resources once', async () => {
    const input = pkg({ 'index.js': `import './a.js'; export const x=new URL('./a.txt',import.meta.url);`, 'a.js': `import './index.js';`, 'a.txt': 'resource' });
    const blobs = new Map(), revoked = []; let map, removed = 0;
    const runtime = materializePackage(input, { namespace: 'https://loom-local.invalid/test/', createUrl(blob) { const id = `blob:test-${blobs.size}`; blobs.set(id, blob); return id; }, revokeUrl: url => revoked.push(url), installMap(imports) { map = imports; return () => { removed++; }; } });
    const entry = await blobs.get(runtime.entry).text();
    assert.match(entry, /https:\/\/loom-local.invalid\/test\/a.js/);
    assert.match(entry, /new URL\("blob:test-2"\)/);
    assert.match(await blobs.get(map['https://loom-local.invalid/test/a.js']).text(), /https:\/\/loom-local.invalid\/test\/index.js/);
    assert.equal(revoked.length, 0);
    runtime.release(); runtime.release();
    assert.equal(revoked.length, blobs.size);
    assert.equal(new Set(revoked).size, blobs.size);
    assert.equal(removed, 1);
});


// Node cannot import blob ESM. Keep real blob assets/fetch and substitute only
// the generated helper import with an equivalent data ESM for runtime tests.
async function evaluateMaterialized(t, input) {
    const blobs = new Map();
    const runtime = materializePackage(input, {
        createUrl(blob) { const url = URL.createObjectURL(blob); blobs.set(url, blob); return url; },
        installMap() { return () => {}; },
    });
    t.after(() => runtime.release());
    const source = await blobs.get(runtime.entry).text();
    const match = source.match(/^import __loomLocalResourceURL_* from ("blob:[^"]+");/m);
    const helperUrl = JSON.parse(match[1]);
    const helperData = 'data:text/javascript;base64,' + Buffer.from(await blobs.get(helperUrl).text()).toString('base64');
    const rewritten = source.replace(match[1], JSON.stringify(helperData));
    return { runtime, source, module: await import('data:text/javascript;base64,' + Buffer.from(rewritten).toString('base64')) };
}

test('preview accepts variable/template/concatenated resources without running path expressions', () => {
    const input = pkg({ 'index.js': "export const a = new URL((globalThis.__neverPreview = './x.txt'), import.meta.url);\nexport const b = name => new URL(`./assets/${name}.txt`, import.meta.url);\nexport const c = name => new URL('./assets/' + name, import.meta.url);" });
    const plan = analyzePackage(input);
    assert.equal(plan.modules[0].links.filter(link => link.kind === 'asset-constructor').length, 3);
    assert.equal(plan.notes.length, 1);
    assert.match(plan.notes[0], /运行时.*index.js/);
    assert.equal(globalThis.__neverPreview, undefined);
});

test('literal resource templates and paths without leading dot validate during preview', () => {
    const input = pkg({ 'index.js': 'export const a = new URL(\u0060assets/a.txt\u0060, import.meta.url);', 'assets/a.txt': 'hello' });
    assert.equal(analyzePackage(input).modules[0].links[0].path, 'assets/a.txt');
    assert.throws(() => analyzePackage(pkg({ 'index.js': 'new URL(\u0060./missing.txt\u0060, import.meta.url);' })), /资源不存在/);
});

test('computed resources execute once, retain expression syntax, and fetch original bytes', async t => {
    const input = pkg({
        'index.js': "export let calls = 0;\nconst __loomLocalResourceURL = 'kept';\nexport const choose = value => new /* keep */ URL((calls++, value), (import.meta.url));\nexport const template = name => new URL(`./assets/${name}.txt`, import.meta.url);\nexport const concat = name => new URL('assets/' + name + '.txt', import.meta.url);\nexport const collision = (__loomLocalResourceURL_) => new URL(__loomLocalResourceURL_, import.meta.url);",
        'assets/a.txt': 'original asset bytes',
    });
    const { module } = await evaluateMaterialized(t, input);
    const url = module.choose('./assets/a.txt');
    assert.ok(url instanceof URL);
    assert.equal(module.calls, 1);
    assert.equal(await (await fetch(url)).text(), 'original asset bytes');
    for (const url of [module.template('a'), module.concat('a'), module.collision('./assets/a.txt')]) {
        assert.equal(await (await fetch(url)).text(), 'original asset bytes');
    }
    let coercions = 0;
    assert.equal(await (await fetch(module.choose({ toString() { coercions++; return './assets/a.txt'; } }))).text(), 'original asset bytes');
    assert.equal(coercions, 1);
});

test('runtime resources resolve module parents and percent-encoded NFC names without changing binary bytes', async t => {
    const input = pkg({ 'lib/reader.mjs': 'export const resource = name => new URL(name, import.meta.url);', 'assets/é.bin': 'placeholder' });
    input.manifest.entry = 'lib/reader.mjs';
    input.files.find(file => file.path === 'assets/é.bin').data = new Uint8Array([0, 1, 127, 128, 255]);
    const { module } = await evaluateMaterialized(t, input);
    for (const name of ['../assets/é.bin', '../assets/e%CC%81.bin']) {
        assert.deepEqual(new Uint8Array(await (await fetch(module.resource(name))).arrayBuffer()), new Uint8Array([0, 1, 127, 128, 255]));
    }
});

test('runtime resource failures name missing files and refuse traversal/invalid path forms', async t => {
    const { module } = await evaluateMaterialized(t, pkg({ 'index.js': 'export const resource = name => new URL(name, import.meta.url);', 'a.txt': 'ok' }));
    assert.throws(() => module.resource('./missing.txt'), /资源不存在：missing.txt（index.js）/);
    for (const name of ["../outside.txt","./%2e%2e/outside.txt","./%2fetc","./%5cetc","./bad\\name","./a.txt?v=1","./a.txt#part","./%00bad","https://example.test/a.txt","/a.txt"]) {
        assert.throws(() => module.resource(name), undefined, name);
    }
    assert.throws(() => module.resource(Symbol('a.txt')), TypeError);
    const url = module.resource('./a.txt');
    assert.equal(await (await fetch(url)).text(), 'ok');
});

test('runtime helper injection preserves hashbang and avoids names shadowed in nested scopes', async t => {
    const { module, source } = await evaluateMaterialized(t, pkg({
        'index.js': "#!/usr/bin/env node\nexport const resource = (__loomLocalResourceURL, __loomLocalResourceURL_) => new URL(__loomLocalResourceURL, import.meta.url);",
        'a.txt': 'hashbang preserved',
    }));
    assert.ok(source.startsWith("#!/usr/bin/env node\nimport __loomLocalResourceURL__ "));
    assert.equal(await (await fetch(module.resource('./a.txt', null))).text(), 'hashbang preserved');
});

for (const lineEnding of ['\r', '\r\n', '\u2028', '\u2029']) {
    test('hashbang helper insertion accepts line terminator ' + JSON.stringify(lineEnding), async t => {
        const { module, source } = await evaluateMaterialized(t, pkg({
            'index.js': '#!/usr/bin/env node' + lineEnding + 'export const resource = p => new URL(p, import.meta.url);',
            'a.txt': 'line ending preserved',
        }));
        assert.ok(source.startsWith('#!/usr/bin/env node' + lineEnding + 'import '));
        assert.equal(await (await fetch(module.resource('./a.txt'))).text(), 'line ending preserved');
    });
}

test('helper names account for Unicode-escaped bindings in nested scopes', async t => {
    const { module } = await evaluateMaterialized(t, pkg({
        'index.js': "export const resource = (__loomLocal\\u0052esourceURL, __loomLocal\\u0052esourceURL_) => new URL(__loomLocal\\u0052esourceURL, import.meta.url);",
        'a.txt': 'escaped binding',
    }));
    assert.equal(await (await fetch(module.resource('./a.txt', null))).text(), 'escaped binding');
});

test('nested literal imports inside computed resource paths receive non-overlapping edits', async () => {
    const input = pkg({ 'index.js': "export const resource = async () => new URL((await import('./choice.js')).default, import.meta.url);", 'choice.js': "export default './a.txt';", 'a.txt': 'ok' });
    const blobs = new Map(); let imports;
    const runtime = materializePackage(input, { createUrl(blob) { const url = 'blob:nested-' + blobs.size; blobs.set(url, blob); return url; }, revokeUrl() {}, installMap(value) { imports = value; return () => {}; } });
    const source = await blobs.get(runtime.entry).text();
    const { parse } = await import('./vendor/acorn.mjs');
    assert.doesNotThrow(() => parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
    assert.ok(source.includes(JSON.stringify(runtime.namespace + 'choice.js')));
    assert.ok(imports[runtime.namespace + 'choice.js']);
    runtime.release();
});

test('dynamic helper resources are reclaimed once on normal release and map failure', () => {
    const input = pkg({ 'index.js': 'export const resource = path => new URL(path, import.meta.url);', 'a.txt': 'ok' });
    for (const broken of [false, true]) {
        const created = [], revoked = [];
        const options = { createUrl() { const id = 'blob:cleanup-' + created.length; created.push(id); return id; }, revokeUrl: id => revoked.push(id), installMap() { if (broken) throw new Error('map failure'); return () => {}; } };
        if (broken) assert.throws(() => materializePackage(input, options), /map failure/);
        else { const runtime = materializePackage(input, options); runtime.release(); runtime.release(); }
        assert.equal(created.length, input.files.length + 2, 'one helper and one rewritten entry');
        assert.deepEqual(revoked, created);
    }
});

test('failed import-map allocation reclaims blobs before returning error', () => {
    let created = 0, revoked = 0;
    assert.throws(() => materializePackage(pkg({ 'index.js': 'export default {};' }), { createUrl: () => `blob:${created++}`, revokeUrl: () => { revoked++; }, installMap() { throw new Error('map blocked'); } }), /map blocked/);
    assert.equal(revoked, created);
});
