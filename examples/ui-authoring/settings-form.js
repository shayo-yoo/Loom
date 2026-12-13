/** Independent settings example: UI drafts become Core state only on Save. */
export const manifest = {
    id: 'ui-example-settings', name: 'Loom UI 示例：设置', version: '1.0.0',
    author: 'loom-examples', description: '带校验、显式保存与恢复的设置表单。',
    dependencies: ['loom-ui'], permissions: [],
};

const modes = [
    { value: 'compact', label: '紧凑' },
    { value: 'comfortable', label: '舒适' },
];
function settings(value) {
    return {
        name: typeof value?.name === 'string' ? value.name : '',
        enabled: typeof value?.enabled === 'boolean' ? value.enabled : true,
        mode: modes.some(mode => mode.value === value?.mode) ? value.mode : 'compact',
    };
}

export default {
    ...manifest,
    activate({ id }) {
        const client = globalThis.Loom.createCapabilityClient(id);
        const { nodes } = globalThis.LoomUI;
        const scope = globalThis.LoomUI.forExtension(id);
        // Recovery is explicit; mount never reads or persists Core state for us.
        scope.mount({
            name: 'settings', slot: 'panel',
            state: { ...settings(client.getState('settings')), attempted: false, message: '' },
            actions: {
                async save(ctx) {
                    ctx.setState({ attempted: true, message: '' });
                    if (!ctx.state.name.trim()) {
                        throw Object.assign(new Error('请填写名称后再保存。'), { code: 'VALIDATION_REQUIRED' });
                    }
                    const value = settings({ ...ctx.state, name: ctx.state.name.trim() });
                    client.setState('settings', value);
                    ctx.setState({ ...value, attempted: false, message: '已保存到此扩展的 Core state。' });
                    return value;
                },
                async restore(ctx) {
                    const saved = client.getState('settings');
                    ctx.setState({
                        ...settings(saved), attempted: false,
                        message: saved === undefined ? '尚无已保存设置，已恢复默认值。' : '已从 Core state 恢复。',
                    });
                    return settings(saved);
                },
            },
            render(state, app) {
                return nodes.card('Loom UI 示例：设置', [
                    nodes.field('名称', nodes.input(app.bind('name'), { event: 'input', key: 'name-input' }), {
                        hint: '必填；编辑仅改变本面板草稿。',
                        error: state.attempted && !state.name.trim() ? '名称不能为空。' : '', key: 'name',
                    }),
                    nodes.field('启用', nodes.toggle('启用此示例', app.bind('enabled')), { key: 'enabled' }),
                    nodes.field('显示模式', nodes.select(modes, app.bind('mode')), { key: 'mode' }),
                    nodes.row([
                        nodes.actionButton(app.actions.save, { label: '保存设置', busyLabel: '保存中…', variant: 'primary', key: 'save' }),
                        nodes.actionButton(app.actions.restore, { label: '恢复已保存设置', key: 'restore' }),
                    ], { key: 'buttons' }),
                    nodes.feedback({ pending: app.actions.save.pending || app.actions.restore.pending, error: state.attempted ? app.actions.save.error : app.actions.restore.error, message: state.message, key: 'feedback' }),
                ]);
            },
        });
    },
};
