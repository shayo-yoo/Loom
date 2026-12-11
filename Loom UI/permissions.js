/**
 * Pure permission models and markup for the Loom panel.
 *
 * A capability's permissions constrain its callers; they do not declare what
 * its provider needs. Main rows therefore belong to each registered extension's
 * manifest, requests and grants. The remaining capability catalogue is optional.
 */
import { escapeHtml } from './dom.js';

export const PERMISSION_SECTION_ID = 'loom_permissions';
export const PERMISSION_TOGGLE_CLASS = 'loom_permission_toggle';

const STATE_LABELS = Object.freeze({
    active: '已启用',
    activating: '正在启用',
    loaded: '已载入',
    inactive: '已停用',
    deactivating: '正在停用',
    failed: '运行失败',
    unmanaged: '已注册',
});

/**
 * @typedef {Object} PermissionRow
 * @property {string} permission
 * @property {boolean} granted
 * @property {boolean} declared
 * @property {boolean} requested
 * @property {string[]} requestIds Open request ids for this extension/permission.
 * @property {string} reason Distinct request reasons, joined by newlines.
 * @property {string[]} requiredBy Capability ids whose callers need this grant.
 */

/**
 * Join registered identities with their own manifest, open requests and grants.
 * No group is created solely for an unregistered grant or request.
 *
 * @param {{ capabilities?: Array, extensions?: Array, states?: Array, granted?: Array, requests?: Array }} state
 * @returns {Array<{ extensionId: string, name: string, state: string, permissions: PermissionRow[], availablePermissions: PermissionRow[] }>}
 */
export function summarizePermissions({ capabilities = [], extensions = [], states = [], granted = [], requests = [] } = {}) {
    const required = new Map();
    for (const capability of capabilities) {
        for (const permission of new Set([...(capability.permissions ?? []), ...(capability.servicePermissions ?? [])])) {
            if (!required.has(permission)) required.set(permission, new Set());
            required.get(permission).add(`${capability.extensionId}:${capability.id}`);
        }
    }

    const grants = new Map();
    for (const entry of granted) {
        if (!grants.has(entry.extensionId)) grants.set(entry.extensionId, new Set());
        for (const permission of entry.permissions ?? []) grants.get(entry.extensionId).add(permission);
    }
    const pending = new Map();
    for (const request of requests) {
        if (!pending.has(request.extensionId)) pending.set(request.extensionId, new Map());
        const byPermission = pending.get(request.extensionId);
        if (!byPermission.has(request.permission)) byPermission.set(request.permission, []);
        byPermission.get(request.permission).push(request);
    }
    const byState = new Map(states.map(state => [state.id, state]));
    const registered = new Map(extensions.map(extension => [extension.id, extension]));
    return [...registered.values()]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(extension => {
            const state = byState.get(extension.id);
            const declared = new Set(state?.permissions ?? extension.permissions ?? []);
            const held = grants.get(extension.id) ?? new Set();
            const requested = pending.get(extension.id) ?? new Map();
            const primary = new Set([...declared, ...requested.keys(), ...held]);
            const makeRow = permission => {
                const open = requested.get(permission) ?? [];
                return {
                    permission,
                    granted: held.has(permission),
                    declared: declared.has(permission),
                    requested: open.length > 0,
                    requestIds: [...new Set(open.map(request => request.id))].sort(),
                    reason: [...new Set(open.map(request => request.reason).filter(reason => typeof reason === 'string' && reason !== ''))].join('\n'),
                    requiredBy: [...(required.get(permission) ?? [])].sort(),
                };
            };
            return {
                extensionId: extension.id,
                name: extension.name || extension.id,
                state: state?.state ?? 'unmanaged',
                permissions: [...primary].sort().map(makeRow),
                availablePermissions: [...required.keys()].filter(permission => !primary.has(permission)).sort().map(makeRow),
            };
        });
}

function permissionRowHtml(row, extensionId) {
    const sources = [row.declared && '清单声明', row.requested && '待处理申请', row.granted && '已有授权'].filter(Boolean);
    const requiredBy = row.requiredBy.map(provider => `<code>${escapeHtml(provider)}</code>`).join('、');
    return `
        <div class="loom_permission">
            <div class="loom_permission_head">
                <code class="loom_permission_name">${escapeHtml(row.permission)}</code>
                <span class="loom_permission_status">${row.granted ? '已授权' : '未授权'}${row.requested ? ' · 待处理' : ''}</span>
                <button type="button" class="menu_button ${PERMISSION_TOGGLE_CLASS}" data-permission="${escapeHtml(row.permission)}" data-extension="${escapeHtml(extensionId)}" data-granted="${row.granted === true}" aria-pressed="${row.granted === true}" aria-label="${escapeHtml(`${row.granted ? '撤销' : '授权'} ${row.permission}`)}">${row.granted ? '撤销' : '授权'}</button>
            </div>
            ${sources.length ? `<p class="loom_permission_required">${sources.join(' · ')}</p>` : ''}
            ${row.reason ? `<p class="loom_permission_reason">申请原因：${escapeHtml(row.reason)}</p>` : ''}
            ${requiredBy ? `<p class="loom_permission_required">调用这些能力时需要：${requiredBy}</p>` : ''}
        </div>
    `;
}

/** Build collapsible extension groups without applying any grant decisions. */
export function buildPermissionSectionHtml(rows = [], { openExtensions = [] } = {}) {
    if (rows.length === 0) return '<p class="loom_empty">没有已注册扩展可管理权限。</p>';
    const open = new Set(openExtensions);
    return rows.map(group => {
        const held = group.permissions.filter(row => row.granted).length;
        const pending = group.permissions.filter(row => row.requested).length;
        return `
            <details class="loom_permission_extension" data-permission-extension="${escapeHtml(group.extensionId)}"${open.has(group.extensionId) ? ' open' : ''}>
                <summary tabindex="0">
                    <span class="loom_permission_extension_name">${escapeHtml(group.name)}</span>
                    <span class="loom_permission_extension_counts">已授权 ${held}/${group.permissions.length} · 待处理 ${pending}</span>
                    <span class="loom_permission_extension_state">${escapeHtml(STATE_LABELS[group.state] ?? group.state)}</span>
                </summary>
                <p class="loom_permission_extension_id"><code>${escapeHtml(group.extensionId)}</code></p>
                ${group.permissions.length ? `
                    <div class="loom_permission_batch">
                        <button type="button" class="menu_button" data-permission-batch="grant" data-extension="${escapeHtml(group.extensionId)}">授权所列权限</button>
                        <button type="button" class="menu_button" data-permission-batch="revoke" data-extension="${escapeHtml(group.extensionId)}">撤销所列权限</button>
                    </div>
                    <div class="loom_permission_list">${group.permissions.map(row => permissionRowHtml(row, group.extensionId)).join('')}</div>
                ` : '<p class="loom_empty">该扩展当前无需权限。</p>'}
                ${group.availablePermissions.length ? `
                    <details class="loom_permission_advanced" data-permission-advanced="${escapeHtml(group.extensionId)}">
                        <summary tabindex="0">其他能力权限（高级）</summary>
                        <p class="loom_permission_required">以下来自能力目录，仅在此扩展需要调用相关能力时手动授权；不在所列权限批量操作范围内。</p>
                        ${group.availablePermissions.map(row => permissionRowHtml(row, group.extensionId)).join('')}
                    </details>
                ` : ''}
            </details>
        `;
    }).join('');
}

/** Count distinct granted extension/permission pairs across both lists. */
export function countGranted(rows = []) {
    const pairs = new Map();
    for (const group of rows) {
        if (!pairs.has(group.extensionId)) pairs.set(group.extensionId, new Set());
        for (const row of [...group.permissions, ...group.availablePermissions]) {
            if (row.granted) pairs.get(group.extensionId).add(row.permission);
        }
    }
    return [...pairs.values()].reduce((total, permissions) => total + permissions.size, 0);
}

/**
 * Apply one explicit operator decision and retire older prompts for the pair.
 * Kept inside the UI module: it does not alter Core's direct grant semantics.
 */
export function applyPermissionDecision(runtime, extensionId, permission, approved) {
    if (!runtime.listExtensions().some(extension => extension.id === extensionId)) {
        throw new Error('扩展当前未注册，请启用后再管理权限。');
    }
    for (const request of runtime.listPermissionRequests().filter(request => request.extensionId === extensionId && request.permission === permission)) {
        runtime.resolvePermissionRequest(request.id, { approved: false });
    }
    if (approved === true) runtime.grantPermission(extensionId, permission);
    else runtime.revokePermission(extensionId, permission);
    return runtime.checkPermission(extensionId, permission);
}
