import { PACKAGE_LIMITS } from './archive.js';

const api = 'https://api.github.com/repos/';
const raw = 'https://raw.githubusercontent.com/';
const validSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function normalizeGitHubRepo(input) {
    const repo = typeof input === 'string' ? input.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '') : '';
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(repo) || /\/(?:\.|\.\.)$|\.git$/i.test(repo)) {
        throw new Error('请输入 owner/repo 或 https://github.com/owner/repo 公开仓库地址。');
    }
    return repo;
}

// Bound decoded bytes even for compressed or chunked responses without Content-Length.
async function bytes(url, limit, signal) {
    signal?.throwIfAborted();
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error('GitHub 请求失败 (HTTP ' + response.status + ')，请检查公开仓库地址或稍后重试。');
    }
    const reader = response.body.getReader();
    const data = new Uint8Array(limit);
    let offset = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            signal?.throwIfAborted();
            if (done) return data.subarray(0, offset);
            if (offset + value.length > limit) throw new Error('GitHub 响应超出大小限制或文件大小不符。');
            data.set(value, offset);
            offset += value.length;
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally { reader.releaseLock(); }
}

async function json(url, limit, signal) {
    const data = await bytes(url, limit, signal);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
}

export async function resolveGitHub(input, signal) {
    const repo = normalizeGitHubRepo(input);
    // Omitting the sha parameter starts the list at the default branch tip.
    const commits = await json(api + repo + '/commits?per_page=1', 512 * 1024, signal);
    const sha = Array.isArray(commits) && commits[0]?.sha;
    if (typeof sha !== 'string' || !validSha(sha.toLowerCase())) throw new Error('无法解析 GitHub 默认分支提交。');
    return { repo, sha: sha.toLowerCase() };
}

function validateTree(result) {
    if (result?.truncated !== false || !Array.isArray(result.tree) || result.tree.length > 4096) {
        throw new Error('GitHub 文件树不完整或过大。');
    }
    const seen = new Set();
    const blobs = [];
    let total = 0;
    for (const entry of result.tree) {
        const path = entry?.path;
        if (typeof path !== 'string' || path.length > 1024 || /[\\\x00-\x1f\x7f:%?#]/.test(path)
            || path.split('/').some(part => ['', '.', '..', '.git', 'node_modules'].includes(part))) {
            throw new Error('GitHub 仓库包含不支持的路径。');
        }
        const key = path.normalize('NFC');
        if (seen.has(key)) throw new Error('GitHub 仓库路径重复。');
        seen.add(key);
        if (entry.type === 'tree' && entry.mode === '040000') continue;
        if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) || !validSha(entry.sha)) {
            throw new Error('GitHub 仅支持普通文件，不支持符号链接、子模块或无效文件记录。');
        }
        if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > PACKAGE_LIMITS.fileBytes
            || blobs.length >= PACKAGE_LIMITS.files || (total += entry.size) > PACKAGE_LIMITS.totalBytes) {
            throw new Error('GitHub 文件大小无效或仓库超过扩展包限制。');
        }
        blobs.push(entry);
    }
    if (!blobs.length) throw new Error('GitHub 仓库没有可下载文件。');
    return blobs;
}

async function verifyBlob(entry, data) {
    if (data.length !== entry.size) throw new Error('GitHub 文件大小不符：' + entry.path);
    const header = new TextEncoder().encode('blob ' + entry.size + '\0');
    const object = new Uint8Array(header.length + data.length);
    object.set(header);
    object.set(data, header.length);
    const digest = await crypto.subtle.digest('SHA-1', object);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== entry.sha) throw new Error('GitHub 文件校验失败：' + entry.path);
}

export async function downloadGitHub({ repo, sha }, signal) {
    if (normalizeGitHubRepo(repo) !== repo || !validSha(sha)) throw new Error('GitHub 仓库或提交标识无效。');
    const tree = await json(api + repo + '/git/trees/' + sha + '?recursive=1', 2 * 1024 * 1024, signal);
    const blobs = validateTree(tree);
    const files = [];
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    let next = 0;
    async function worker() {
        while (next < blobs.length) {
            const index = next++;
            const entry = blobs[index];
            const path = entry.path.split('/').map(encodeURIComponent).join('/');
            const data = await bytes(raw + repo + '/' + sha + '/' + path, entry.size, controller.signal);
            await verifyBlob(entry, data);
            controller.signal.throwIfAborted();
            files[index] = { path: entry.path, data };
        }
    }
    try {
        await Promise.all(Array.from({ length: Math.min(4, blobs.length) }, worker));
        return files;
    } finally {
        signal?.removeEventListener('abort', cancel);
        controller.abort();
    }
}
