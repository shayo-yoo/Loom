/**
 * Permission consent prompt.
 *
 * Core emits `core:permission:requested` when an extension asks for a grant.
 * This module turns open requests into a declarative Loom UI tree, which the
 * panel renders through the framework's own view engine (`LoomUI.createView`) —
 * the first real consumer of that system rather than hand-written markup.
 *
 * Builders are pure: no DOM access, so the prompt structure stays unit testable.
 */

export const CONSENT_CONTAINER_ID = 'loom_consent';
export const CONSENT_VIEW_ID = 'loom-consent';

/**
 * One-line summary of a capability schema, for a consent prompt that has to stay
 * readable. Full JSON contracts stay in the panel; here the user only needs
 * "what will it send and what will it get back".
 */
export function describeContract(schema) {
    if (schema === null || schema === undefined) return '无';
    if (typeof schema !== 'object' || Array.isArray(schema)) return '未知';

    const typeOf = value => {
        if (value === null) return '任意';
        if (Array.isArray(value.type)) return value.type.join('|');
        if (typeof value.type === 'string') return value.type;
        return '任意';
    };

    if (schema.type === 'array') {
        return `数组<${typeOf(schema.items ?? {})}>`;
    }
    if (schema.type === 'object' || Array.isArray(schema.required) || schema.properties) {
        const required = Array.isArray(schema.required) ? schema.required.filter(key => typeof key === 'string') : [];
        if (required.length === 0) {
            const properties = schema.properties && typeof schema.properties === 'object'
                ? Object.keys(schema.properties)
                : [];
            return properties.length > 0 ? `{ ${properties.join(', ')} }` : '空对象';
        }
        const shown = required.slice(0, 4).join(', ');
        const suffix = required.length > 4 ? `, +${required.length - 4}` : '';
        return `{ ${shown}${suffix} }`;
    }
    if (schema.enum) return `${typeOf(schema)} 枚举`;
    return typeOf(schema);
}

/**
 * Join open requests with extension names, the capabilities that declare each
 * permission, and a readable summary of those capabilities' contracts.
 *
 * @param {{ requests?: Array, extensions?: Array, capabilities?: Array }} state
 */
export function summarizeRequests({ requests = [], extensions = [], capabilities = [] } = {}) {
    const extensionNames = new Map(extensions.map(extension => [extension.id, extension.name || extension.id]));
    const declaredBy = new Map();
    for (const capability of capabilities) {
        for (const permission of new Set([...(capability.permissions ?? []), ...(capability.servicePermissions ?? [])])) {
            if (!declaredBy.has(permission)) declaredBy.set(permission, new Map());
            declaredBy.get(permission).set(
                `${capability.extensionId}:${capability.id}`,
                {
                    id: `${capability.extensionId}:${capability.id}`,
                    input: describeContract(capability.input),
                    output: describeContract(capability.output),
                },
            );
        }
    }

    return requests
        .map(request => {
            const contracts = [...(declaredBy.get(request.permission)?.values() ?? [])]
                .sort((left, right) => left.id.localeCompare(right.id));
            return {
                id: request.id,
                extensionId: request.extensionId,
                extensionName: extensionNames.get(request.extensionId) ?? request.extensionId,
                permission: request.permission,
                reason: typeof request.reason === 'string' ? request.reason : '',
                declaredBy: contracts.map(contract => contract.id),
                contracts,
            };
        })
        .sort((left, right) => (
            left.extensionName.localeCompare(right.extensionName) || left.permission.localeCompare(right.permission)
        ));
}

/**
 * Keep automatic requests compact. Grants are edited in the shared permission
 * section, so a long queue never becomes a second permission management UI.
 */
export function buildConsentNodes(summaries = [], handlers = {}) {
    if (summaries.length === 0) return null;
    const groups = new Map();
    for (const summary of summaries) {
        if (!groups.has(summary.extensionId)) groups.set(summary.extensionId, {
            extensionId: summary.extensionId, name: summary.extensionName, requestIds: [],
        });
        groups.get(summary.extensionId).requestIds.push(summary.id);
    }
    const entries = [...groups.values()];
    const rows = entries.slice(0, 3).map(group => ({
        component: 'column', key: group.extensionId,
        props: { gap: 4 },
        children: [
            { component: 'text', props: {
                text: `${group.name} · ${group.requestIds.length} 项未授权`, variant: 'caption',
            } },
            { component: 'row', props: { gap: 8 }, children: [
                { component: 'button', props: { label: '管理权限', variant: 'primary' },
                    on: { click: () => handlers.review?.(group.extensionId) } },
                { component: 'button', props: { label: '暂不授权' },
                    on: { click: () => handlers.deny?.([...group.requestIds]) } },
            ] },
        ],
    }));
    if (entries.length > 3) rows.push({
        component: 'button', props: { label: `查看全部 ${entries.length} 个扩展` },
        on: { click: () => handlers.review?.(null) },
    });
    return {
        component: 'card',
        props: {
            title: 'Loom 权限请求',
            subtitle: `${entries.length} 个扩展 · ${summaries.length} 项待处理。新权限保持关闭，请按需授权。`,
        },
        children: rows,
    };
}
