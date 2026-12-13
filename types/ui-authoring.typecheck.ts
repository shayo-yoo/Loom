/// <reference types="./loom-ui" />

// This fixture is compiled without importing an SDK or runtime module.
// The declaration is available to both JS triple-slash users and TS projects.

interface SettingsState {
    query: string;
    enabled: boolean;
    count: number;
}

const scoped = LoomUI.forExtension('example.settings');
const app = scoped.mount<SettingsState, {
    search: (context: LoomUI.ActionContext<SettingsState>, query: string) => Promise<{ matches: number }>;
}>({
    name: 'settings',
    slot: 'panel',
    state: { query: '', enabled: true, count: 0 },
    render(state, ui) {
        const query = ui.bind('query');
        const enabled = ui.bind('enabled');
        return {
            component: 'column',
            props: { gap: 8 },
            children: [
                { component: 'field', props: { label: 'Search', hint: 'Find entries' }, children: [
                    { component: 'input', props: { value: query.value, disabled: false }, on: {
                        input: (event: LoomUI.UIEvent<{ value: string }>) => query.set(event.payload.value),
                        change: (event: LoomUI.UIEvent<{ value: string }>) => query.set(event.payload.value),
                    } },
                ] },
                { component: 'toggle', props: { label: 'Enabled', checked: enabled.value }, on: {
                    change: (event: LoomUI.UIEvent<{ checked: boolean }>) => enabled.set(event.payload.checked),
                } },
                { component: 'button', props: { label: state.query ? 'Search' : 'Search all' }, on: {
                    click: (event: LoomUI.UIEvent<Record<string, never>>) => {
                        event.payload;
                        void ui.actions.search.run(query.value).then(result => {
                            if (result.success) result.data.matches.toFixed();
                        });
                    },
                } },
                ({ component: 'example.settings.custom-panel', props: { arbitrary: true } } as unknown as LoomUI.CustomViewNode<'example.settings.custom-panel'>),
            ],
        };
    },
    actions: {
        async search(context, query) {
            context.setState({ query });
            const coreResult = await context.call<{ matches: number }>('example.target', 'capability.id', {}, { contractVersion: 1, timeoutMs: 1000 });
            if (coreResult.success) coreResult.data.matches.toFixed();
            return { matches: query.length };
        },
    },
});

const helperButton = LoomUI.nodes.button('Search', event => { event.payload; });
app.state.query.toUpperCase();
app.setState(previous => ({ count: previous.count + 1 }));
app.ready.then(readyApp => readyApp.refresh());

const legacy = LoomUI.createView('example.settings', { id: 'legacy-view', root: { component: 'text', props: { text: 'Legacy' } } });
const customLegacy = LoomUI.createView('example.settings', { root: ({ component: 'example.settings.panel', props: { title: 'custom' } } as unknown as LoomUI.CustomViewNode<'example.settings.panel'>) });
legacy.destroy();
LoomUI.registerComponent({ id: 'example.settings.legacy', name: 'Legacy', mount: () => document.createElement('div') });
LoomUI.registerCompositeComponent({ id: 'example.settings.comp', name: 'Compound', build: () => ({ component: 'text', props: { text: 'x' } }) });
LoomUI.mountToSlot('settings', { root: { component: 'text', props: { text: 'slot' } } });
LoomUI.getView('legacy-view');

// Deliberate type failures: keep these errors visible to tsc.
// @ts-expect-error boolean state cannot be patched with a string
app.setState({ enabled: 'yes' });
// @ts-expect-error state has no misspelled property
app.setState({ qurey: 'typo' });
const boundQuery = app.bind('query');
// @ts-expect-error string binding cannot accept boolean
boundQuery.set(false);
const boundEnabled = app.bind('enabled');
// @ts-expect-error boolean binding cannot accept string
boundEnabled.set('true');
const badButton: LoomUI.ViewNode = {
    component: 'button',
    // @ts-expect-error button label is required and must be string; no arbitrary prop
    props: { label: 7, unexpected: true },
};
const badInputEvent: LoomUI.ViewNode = {
    component: 'input',
    props: { value: '' },
    on: {
        // @ts-expect-error input emits value string, not checked boolean
        input: event => event.payload.checked.toUpperCase(),
    },
};
void [badButton, badInputEvent];

// Styles belong to node metadata, including custom nodes and every helper option.
const styledNode: LoomUI.ViewNode = { component: 'text', props: { text: 'Styled' }, className: 'headline', style: { color: 'red', '--accent': '#abc' } };
const styledCustom = { component: 'example.settings.html', props: { title: 'Custom' } } as unknown as LoomUI.CustomViewNode<'example.settings.html'>;
styledCustom.className = 'custom';
styledCustom.style = { padding: '4px' };
const styling: LoomUI.NodeBase = { key: 'styled', className: 'accent', style: { 'font-weight': '600' } };
const styledHelpers: LoomUI.AnyViewNode[] = [
    LoomUI.nodes.text('Text', { ...styling, tone: 'muted' }),
    LoomUI.nodes.button('Button', () => {}, { ...styling, disabled: false }),
    LoomUI.nodes.row([], { ...styling, gap: 4 }),
    LoomUI.nodes.column([], { ...styling, gap: 4 }),
    LoomUI.nodes.card('Card', [], { ...styling, subtitle: 'Details' }),
    LoomUI.nodes.input(boundQuery, { ...styling, event: 'input' }),
    LoomUI.nodes.textarea(boundQuery, { ...styling, rows: 3 }),
    LoomUI.nodes.toggle('Enabled', boundEnabled, styling),
    LoomUI.nodes.select(['one'], boundQuery, styling),
    LoomUI.nodes.field('Field', styledNode, { ...styling, hint: 'Hint' }),
    LoomUI.nodes.actionButton({ pending: false, run: async () => ({ success: true, data: null }) }, { ...styling, label: 'Run' }),
    LoomUI.nodes.feedback({ ...styling, message: 'Saved' }),
];
scoped.mount({ css: '.headline { color: red; }', render: () => styledNode });

const htmlDefinition: LoomUI.HtmlComponentDefinition = {
    id: 'example.settings.html', name: 'HTML card', description: 'Reusable template',
    props: { title: 'string', count: { type: 'number', required: true, default: 0, description: 'Count' }, enabled: 'boolean', items: 'array', metadata: 'object' },
    events: ['save'],
    html: '<section><h2 data-loom-text="title"></h2><button data-loom-on-click="save">Save</button></section>',
    css: 'h2 { margin: 0; }',
};
const htmlSnapshot: LoomUI.ComponentSnapshot = scoped.registerHtmlComponent(htmlDefinition);
LoomUI.registerHtmlComponent('example.settings', htmlDefinition);
LoomUI.registerHtmlComponent({ id: 'example.settings.minimal-html', name: 'Minimal', html: '<div></div>' });
window.LoomUI.registerHtmlComponent(htmlDefinition);
const htmlApi: Pick<LoomUI.Api, 'registerHtmlComponent'> = LoomUI;
htmlApi.registerHtmlComponent(htmlDefinition);
// Marker spelling and schema references inside HTML remain runtime concerns.
scoped.registerHtmlComponent({ id: 'runtime-markers', name: 'Runtime validation', html: '<div data-loom-unknown="undeclared"></div>' });

// @ts-expect-error className is a string, not an array
const badClassName: LoomUI.NodeBase = { className: ['accent'] };
// @ts-expect-error style values require strings, including numeric CSS values
const badStyle: LoomUI.ViewNode = { component: 'text', props: { text: 'Bad' }, style: { opacity: 0.5 } };
// @ts-expect-error helper metadata rejects numeric className
LoomUI.nodes.text('Bad', { className: 1 });
// @ts-expect-error helper metadata rejects numeric CSS values
LoomUI.nodes.feedback({ style: { gap: 8 } });
// @ts-expect-error actionButton uses the same style metadata
LoomUI.nodes.actionButton({ pending: false, run: async () => ({ success: true, data: null }) }, { label: 'Run', style: 'color: red' });
// @ts-expect-error app CSS must be a string
scoped.mount({ css: { color: 'red' }, render: () => styledNode });
// @ts-expect-error HTML is required
scoped.registerHtmlComponent({ id: 'missing-html', name: 'Missing HTML' });
// @ts-expect-error HTML must be a static string
LoomUI.registerHtmlComponent({ id: 'bad-html', name: 'Bad HTML', html: () => '<div></div>' });
// @ts-expect-error owner must be an extension id string
LoomUI.registerHtmlComponent(42, htmlDefinition);
// @ts-expect-error props reuse the existing component schema type union
scoped.registerHtmlComponent({ ...htmlDefinition, props: { title: { type: 'integer' } } });
// @ts-expect-error shorthand props also reuse the existing component schema
scoped.registerHtmlComponent({ ...htmlDefinition, props: { title: 'date' } });
// @ts-expect-error events must be event names
LoomUI.registerHtmlComponent({ ...htmlDefinition, events: [42] });
// @ts-expect-error component CSS must be a string
LoomUI.registerHtmlComponent('example.settings', { ...htmlDefinition, css: false });
void [styledCustom, styledHelpers, htmlSnapshot, badClassName, badStyle];
