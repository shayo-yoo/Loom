/** Static HTML + scoped CSS + ordinary Loom children; no Host business data. */
export const manifest = {
    id: 'ui-example-styled', name: 'Loom UI 示例：样式模板', version: '1.0.0',
    author: 'loom-examples', description: '可复用HTML组件、实例样式与Loom控件嵌入。',
    dependencies: ['loom-ui'], permissions: [],
};
export default {
    ...manifest,
    activate({ id }) {
        const { nodes } = globalThis.LoomUI;
        const scope = globalThis.LoomUI.forExtension(id);
        const card = scope.registerHtmlComponent({
            id: 'profile', name: '可复用展示卡',
            props: { title: { type: 'string', default: '' }, subtitle: { type: 'string', default: '' } },
            html: '<article class="profile"><header><span class="eyebrow">LOOM / COMPONENT</span><h3 data-loom-text="title"></h3><p data-loom-text="subtitle"></p></header><div data-loom-children></div></article>',
            css: '.profile { padding: 20px; border: 1px solid var(--profile-accent, #87bfff); border-radius: 18px; background: linear-gradient(135deg, #1a2945, #22202f); color: #eef5ff; } .eyebrow { letter-spacing: .14em; font-size: 11px; color: var(--profile-accent, #87bfff); } h3 { margin: 10px 0; font-size: 24px; } p { opacity: .75; overflow-wrap: anywhere; }',
        });
        scope.mount({
            name: 'styled', state: { name: '星海旅人', warm: false },
            css: '.template-demo { gap: 16px; } .demo-note { font-size: 12px; opacity: .75; } @media (max-width: 600px) { .template-demo { padding: 4px; } }',
            render(state, app) {
                return nodes.column([
                    { component: card.id, key: 'profile',
                        style: { '--profile-accent': state.warm ? '#ffbd87' : '#87bfff' },
                        props: { title: state.name || '尚未命名', subtitle: 'HTML定义结构，CSS控制外观，下面嵌入已有Loom控件。' },
                        children: [nodes.field('显示名称', nodes.input(app.bind('name'), { event: 'input', key: 'name' })),
                            nodes.button('切换强调色', () => app.setState({ warm: !state.warm }), { key: 'color' })] },
                    nodes.text('组件也可以由其他扩展通过完整ID引用；此示例只使用本地状态。', { className: 'demo-note' }),
                ], { className: 'template-demo' });
            },
        });
    },
};
