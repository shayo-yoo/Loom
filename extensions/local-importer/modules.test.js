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

test('preview rejects malformed syntax/missing files/bare deps/computed relocation without evaluation', () => {
    for (const source of ['export const = 1;', `import './missing.js';`, `import x from 'lodash';`, `import('./'+name);`, 'console.log(import.meta.url);', `new URL(name, import.meta.url);`]) {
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

test('failed import-map allocation reclaims blobs before returning error', () => {
    let created = 0, revoked = 0;
    assert.throws(() => materializePackage(pkg({ 'index.js': 'export default {};' }), { createUrl: () => `blob:${created++}`, revokeUrl: () => { revoked++; }, installMap() { throw new Error('map blocked'); } }), /map blocked/);
    assert.equal(revoked, created);
});
