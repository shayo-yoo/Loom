/** Deterministic local data: no Host reads, writes or permissions. */
export const manifest = {
    id: 'ui-example-search', name: 'Loom UI 示例：列表', version: '1.0.0',
    author: 'loom-examples', description: '24 项本地数据、实时搜索与分页。',
    dependencies: ['loom-ui'], permissions: [],
};

const items = Array.from({ length: 24 }, (_, index) => ({
    id: index + 1,
    name: '示例项目 ' + String(index + 1).padStart(2, '0'),
    group: ['文档', '界面', '计算'][index % 3],
}));

export default {
    ...manifest,
    activate({ id }) {
        const { nodes, paginate } = globalThis.LoomUI;
        globalThis.LoomUI.forExtension(id).mount({
            name: 'search', slot: 'panel',
            state: { query: '', page: 1 },
            render(state, app) {
                const query = state.query.trim().toLowerCase();
                const matches = items.filter(item => (item.name + ' ' + item.group).toLowerCase().includes(query));
                const page = paginate(matches, { page: state.page, pageSize: 6 });
                const queryBinding = app.bind('query');
                return nodes.card('Loom UI 示例：列表', [
                    nodes.field('搜索项目', nodes.input({
                        value: queryBinding.value,
                        set: value => app.setState({ query: value, page: 1 }),
                    }, { event: 'input', placeholder: '名称或分类，如 01、界面', key: 'query-input' }), {
                        hint: '实时筛选固定的 24 项本地数据；修改搜索会回到第一页。', key: 'query',
                    }),
                    nodes.text('匹配 ' + page.total + ' 项，第 ' + page.page + ' / ' + page.pages + ' 页', { key: 'summary' }),
                    nodes.feedback({ empty: page.total === 0, emptyMessage: '没有匹配项目，请修改搜索词。', key: 'empty' }),
                    nodes.column(page.items.map(item => nodes.text(item.name + ' · ' + item.group, { key: item.id })), { key: 'items' }),
                    nodes.row([
                        nodes.button('上一页', () => app.setState({ page: page.page - 1 }), { disabled: !page.hasPrevious, key: 'previous' }),
                        nodes.button('下一页', () => app.setState({ page: page.page + 1 }), { disabled: !page.hasNext, key: 'next' }),
                    ], { key: 'pager' }),
                ]);
            },
        });
    },
};
