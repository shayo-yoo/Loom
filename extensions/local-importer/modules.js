import { parse } from './vendor/acorn.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });
const jsFile = path => /\.(?:m?js)$/i.test(path);
const mimeOf = path => ({ js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', txt: 'text/plain', html: 'text/html', woff2: 'font/woff2' }[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream');

function fail(message) { throw new Error(message); }
function isMeta(node) { return node?.type === 'MetaProperty' && node.meta.name === 'import' && node.property.name === 'meta'; }
function isMetaUrl(node) { return node?.type === 'MemberExpression' && !node.computed && isMeta(node.object) && node.property.name === 'url'; }
function literal(node) { return node?.type === 'Literal' && typeof node.value === 'string'; }

/** A package path, never a host-relative filesystem path. */
export function resolvePackagePath(from, specifier) {
    if (!/^\.\.?\//.test(specifier)) fail(`包内引用必须使用相对路径：${specifier}`);
    if (/[\\?#\u0000-\u001f]/.test(specifier)) fail(`不支持的包内路径：${specifier}`);
    let decoded;
    try { decoded = decodeURIComponent(specifier); } catch { fail(`路径编码无效：${specifier}`); }
    if (/[\\?#\u0000-\u001f]/.test(decoded) || /%2f|%5c/i.test(specifier)) fail(`不支持的包内路径：${specifier}`);
    const parts = from.split('/').slice(0, -1);
    for (const part of decoded.split('/')) {
        if (part === '.' || part === '') continue;
        if (part === '..') { if (!parts.length) fail(`引用超出包目录：${specifier}`); parts.pop(); }
        else parts.push(part);
    }
    if (!parts.length) fail(`无效包内引用：${specifier}`);
    return parts.join('/').normalize('NFC');
}

/** Parse without executing. The AST prevents edits inside comments/strings/regexes. */
export function analyzePackage(pkg, { hostBase = globalThis.location?.href ?? 'http://localhost/', coreUrl = new URL('../../Loom%20Core/index.js', import.meta.url).href } = {}) {
    const files = new Map(pkg.files.map(file => [file.path, file.data]));
    const modules = new Map();
    const externalImports = new Set();
    function visit(path) {
        if (modules.has(path)) return;
        if (!files.has(path)) fail(`包内文件不存在：${path}`);
        if (!jsFile(path)) fail(`模块必须是 .js 或 .mjs：${path}`);
        let source, ast;
        try { source = decoder.decode(files.get(path)); ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }); }
        catch (error) { fail(`无法解析模块 ${path}：${error.message}`); }
        const links = [];
        modules.set(path, { path, source, links }); // before recursion: ESM cycles are legal
        function moduleReference(node) {
            const specifier = node.value;
            if (/^\.\.?\//.test(specifier)) {
                const target = resolvePackagePath(path, specifier);
                if (!files.has(target)) fail(`包内文件不存在：${target}（${path}）`);
                if (jsFile(target)) visit(target);
                else if (!target.endsWith('.json')) fail(`ESM 仅支持 JavaScript/JSON 模块：${target}`);
                links.push({ start: node.start, end: node.end, path: target, kind: 'module' });
            } else {
                let url;
                if (specifier === '@loom/core') url = coreUrl;
                else if (/^(?:https?:\/\/|\/[^/])/.test(specifier)) url = new URL(specifier, hostBase).href;
                else fail(`不支持的模块引用 ${specifier}；请使用包内相对路径、@loom/core 或打包依赖。`);
                externalImports.add(url);
                links.push({ start: node.start, end: node.end, url, kind: 'external' });
            }
        }
        function walk(node) {
            if (!node || typeof node !== 'object') return;
            if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || (node.type === 'ExportNamedDeclaration' && node.source)) {
                moduleReference(node.source);
            } else if (node.type === 'ImportExpression') {
                if (!literal(node.source)) fail(`不支持计算式 import()（${path}）；请使用字符串字面量或预先打包。`);
                moduleReference(node.source);
            } else if (node.type === 'NewExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'URL' && isMetaUrl(node.arguments[1])) {
                if (node.arguments.length !== 2 || !literal(node.arguments[0])) fail(`资源 URL 必须使用 new URL('相对文件', import.meta.url)（${path}）。`);
                const target = resolvePackagePath(path, node.arguments[0].value);
                if (!files.has(target)) fail(`资源不存在：${target}`);
                links.push({ start: node.start, end: node.end, path: target, kind: 'asset' });
                return; // consumes import.meta; do not emit overlapping replacements
            } else if (isMeta(node)) {
                fail(`仅支持 new URL('相对文件', import.meta.url) 形式的 import.meta（${path}）。`);
            }
            for (const [key, value] of Object.entries(node)) {
                if (key === 'start' || key === 'end') continue;
                if (Array.isArray(value)) { for (const child of value) if (child?.type) walk(child); }
                else if (value?.type) walk(value);
            }
        }
        walk(ast);
    }
    visit(pkg.manifest.entry);
    return { modules: [...modules.values()], externalImports: [...externalImports].sort() };
}

/** Real file bytes + paths, independent of ZIP compression and directory wrapper. */
export async function fingerprintPackage(pkg) {
    const encoder = new TextEncoder();
    const chunks = [];
    let size = 0;
    for (const file of [...pkg.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
        const name = encoder.encode(file.path);
        const header = new Uint8Array(8);
        const view = new DataView(header.buffer);
        view.setUint32(0, name.length); view.setUint32(4, file.data.byteLength);
        chunks.push(header, name, file.data); size += header.length + name.length + file.data.length;
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return `sha256:${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

function appendImportMap(imports) {
    if (!globalThis.HTMLScriptElement?.supports?.('importmap')) fail('此浏览器不支持原生 import map，请更新浏览器后重试。');
    const script = document.createElement('script');
    script.type = 'importmap';
    script.textContent = JSON.stringify({ imports });
    document.head.append(script);
    return () => script.remove();
}

/** Allocate runtime resources only after validation; no module is evaluated here. */
export function materializePackage(pkg, { plan = analyzePackage(pkg), namespace = `https://loom-local.invalid/${crypto.randomUUID()}/`, createUrl = blob => URL.createObjectURL(blob), revokeUrl = url => URL.revokeObjectURL(url), installMap = appendImportMap } = {}) {
    const urls = new Set();
    const resources = new Map();
    let removeMap = null;
    let released = false;
    const virtual = path => namespace + path.split('/').map(encodeURIComponent).join('/');
    function make(data, path) { const url = createUrl(new Blob([data], { type: mimeOf(path) })); urls.add(url); return url; }
    function release() {
        if (released) return;
        released = true;
        removeMap?.();
        for (const url of urls) revokeUrl(url);
        urls.clear();
    }
    try {
        // Assets retain their original bytes; JS modules get separate rewritten blobs.
        for (const file of pkg.files) resources.set(file.path, make(file.data, file.path));
        const imports = Object.fromEntries([...resources].map(([path, url]) => [virtual(path), url]));
        for (const module of plan.modules) {
            let source = module.source;
            for (const link of [...module.links].sort((a, b) => b.start - a.start)) {
                const value = link.kind === 'asset' ? `(new URL(${JSON.stringify(resources.get(link.path))}))`
                    : JSON.stringify(link.url ?? virtual(link.path));
                source = source.slice(0, link.start) + value + source.slice(link.end);
            }
            source += `\n//# sourceURL=${virtual(module.path)}\n`;
            imports[virtual(module.path)] = make(source, module.path);
        }
        removeMap = installMap(imports);
        return { entry: imports[virtual(pkg.manifest.entry)], namespace, release };
    } catch (error) { release(); throw error; }
}
