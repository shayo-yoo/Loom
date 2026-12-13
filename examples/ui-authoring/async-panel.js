/** Read-only Host call plus local failure/cancellation examples. */
export const manifest = {
    id: 'ui-example-async', name: 'Loom UI 示例：异步', version: '1.0.0',
    author: 'loom-examples', description: '只读宿主快照与可取消的本地异步动作。',
    dependencies: ['loom-ui'], permissions: [],
};

function delay(milliseconds, signal) {
    return new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('本地等待已取消。'), { code: 'UI_ACTION_CANCELLED' }));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        }, milliseconds);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
    });
}

export default {
    ...manifest,
    activate({ id }) {
        const { nodes } = globalThis.LoomUI;
        globalThis.LoomUI.forExtension(id).mount({
            name: 'async', slot: 'panel',
            state: { snapshot: null, message: '点击读取快照；本示例不修改宿主数据。', waitMessage: '本地等待尚未开始。' },
            actions: {
                async snapshot(ctx) {
                    ctx.setState({ message: '' });
                    const result = await ctx.call('loom-host', 'context.snapshot', null, { contractVersion: 1 });
                    // Core failures are resolved envelopes: inspect success before using data.
                    if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
                    ctx.setState({ snapshot: result.data, message: '已读取只读宿主快照。' });
                    return result.data;
                },
                async fail(ctx) {
                    await delay(400, ctx.signal);
                    throw Object.assign(new Error('这是预期的本地失败演示，可再次点击重试。'), { code: 'EXAMPLE_FAILURE' });
                },
                async wait(ctx) {
                    ctx.setState({ waitMessage: '本地等待中；可点击取消等待。' });
                    await delay(3000, ctx.signal);
                    ctx.setState({ waitMessage: '本地等待完成。' });
                    return '本地等待完成。';
                },
            },
            render(state, app) {
                const snapshot = state.snapshot;
                return nodes.card('Loom UI 示例：异步', [
                    nodes.actionButton(app.actions.snapshot, { label: '读取宿主快照', busyLabel: '读取中…', key: 'snapshot-button' }),
                    nodes.feedback({ pending: app.actions.snapshot.pending, error: app.actions.snapshot.error, message: state.message, key: 'snapshot-feedback' }),
                    nodes.column(snapshot ? [
                        nodes.text('聊天：' + (snapshot.hasChat ? snapshot.chatId : '未打开'), { key: 'chat' }),
                        nodes.text('角色：' + (snapshot.characterName || '未选择'), { key: 'character' }),
                        nodes.text('消息 ' + snapshot.messageCount + ' · 角色 ' + snapshot.characterCount + ' · 世界书 ' + snapshot.worldCount, { key: 'counts' }),
                    ] : [nodes.text('尚无快照。', { key: 'no-snapshot' })], { key: 'snapshot' }),
                    nodes.actionButton(app.actions.fail, { label: '演示失败', busyLabel: '等待失败…', key: 'fail-button' }),
                    nodes.feedback({ pending: app.actions.fail.pending, error: app.actions.fail.error, key: 'fail-feedback' }),
                    nodes.row([
                        nodes.actionButton(app.actions.wait, { label: '开始本地等待', busyLabel: '等待中…', key: 'wait-button' }),
                        nodes.button('取消等待', () => {
                            if (app.actions.wait.cancel()) app.setState({ waitMessage: '已取消本地等待；不会提交完成状态。' });
                        }, { disabled: !app.actions.wait.pending, key: 'cancel-button' }),
                    ], { key: 'wait-buttons' }),
                    nodes.feedback({ message: state.waitMessage, error: app.actions.wait.error, key: 'wait-feedback' }),
                ]);
            },
        });
    },
};
