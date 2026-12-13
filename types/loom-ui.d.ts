/** Public authoring declarations for Loom UI. Include via triple-slash reference or TS project files. */

/** Private type-only brand; it has no corresponding runtime export. */
declare const customNodeBrand: unique symbol;

declare global {
class LoomUI { private constructor(); }
namespace LoomUI {
    type JsonPrimitive = string | number | boolean | null;
    type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
    type JsonObject = { [key: string]: JsonValue };
    type DeepReadonly<T> = T extends (...args: never[]) => unknown ? T
        : T extends readonly (infer U)[] ? readonly DeepReadonly<U>[]
        : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

    type UIError = Readonly<{ code: string; message: string; details?: JsonValue }>;
    type ActionOutcome<R> = Readonly<{ success: true; data: R } | { success: false; error: UIError }>;
    type StatePatch<S extends object> = { [K in keyof S]?: S[K] };
    type StateUpdater<S extends object> = (state: DeepReadonly<S>) => StatePatch<S>;
    type StateUpdate<S extends object> = StatePatch<S> | StateUpdater<S>;
    type MaybePromise<T> = T | PromiseLike<T>;

    interface UIEvent<P> { readonly event: string; readonly payload: P; readonly path: readonly number[]; readonly viewId: string; readonly extensionId: string; }
    interface EventMap {
        click: Record<string, never>;
        change: { value: string } | { checked: boolean } | Record<string, never>;
        input: { value: string };
        close: Record<string, never>;
        load: { src: string };
        error: { src: string; message?: string };
        select: { id: string };
    }
    type EventHandler<P> = (event: UIEvent<P>) => void;
    type BuiltinName = 'text' | 'button' | 'input' | 'textarea' | 'toggle' | 'select' | 'field' | 'card' | 'row' | 'column' | 'grid' | 'divider' | 'list' | 'badge' | 'image' | 'tabs' | 'modal' | 'menu';
    type NodeKey = string | number;
    interface NodeBase { key?: NodeKey; className?: string; style?: Record<string, string>; }
    interface TextNode extends NodeBase { component: 'text'; props: { text: string; variant?: string; tone?: string }; children?: never; on?: never; }
    interface ButtonNode extends NodeBase { component: 'button'; props: { label: string; variant?: string; disabled?: boolean }; children?: never; on?: { click?: EventHandler<Record<string, never>> }; }
    interface InputNode extends NodeBase { component: 'input'; props?: { value?: string; placeholder?: string; type?: string; disabled?: boolean }; children?: never; on?: { input?: EventHandler<{ value: string }>; change?: EventHandler<{ value: string }> }; }
    interface TextareaNode extends NodeBase { component: 'textarea'; props?: { value?: string; placeholder?: string; rows?: number; disabled?: boolean }; children?: never; on?: { input?: EventHandler<{ value: string }>; change?: EventHandler<{ value: string }> }; }
    interface ToggleNode extends NodeBase { component: 'toggle'; props?: { checked?: boolean; label?: string; disabled?: boolean }; children?: never; on?: { change?: EventHandler<{ checked: boolean }> }; }
    type SelectOption = string | { value: string; label?: string };
    interface SelectNode extends NodeBase { component: 'select'; props: { options: SelectOption[]; value?: string; disabled?: boolean }; children?: never; on?: { change?: EventHandler<{ value: string }> }; }
    interface FieldNode extends NodeBase { component: 'field'; props: { label: string; hint?: string; error?: string }; children: [AnyViewNode]; on?: never; }
    interface CardNode extends NodeBase { component: 'card'; props?: { title?: string; subtitle?: string }; children?: AnyViewNode[]; on?: never; }
    interface RowNode extends NodeBase { component: 'row'; props?: { gap?: number }; children?: AnyViewNode[]; on?: never; }
    interface ColumnNode extends NodeBase { component: 'column'; props?: { gap?: number }; children?: AnyViewNode[]; on?: never; }
    interface GridNode extends NodeBase { component: 'grid'; props?: { columns?: number; responsive?: boolean; gap?: number }; children?: AnyViewNode[]; on?: never; }
    interface DividerNode extends NodeBase { component: 'divider'; props?: Record<string, never>; children?: never; on?: never; }
    interface ListNode extends NodeBase { component: 'list'; props: { items: readonly unknown[]; ordered?: boolean }; children?: never; on?: never; }
    interface BadgeNode extends NodeBase { component: 'badge'; props: { text: string; tone?: string }; children?: never; on?: never; }
    interface ImageNode extends NodeBase { component: 'image'; props: { src: string; alt: string; caption?: string; fit?: string }; children?: never; on?: { load?: EventHandler<{ src: string }>; error?: EventHandler<{ src: string }> }; }
    interface TabsNode extends NodeBase { component: 'tabs'; props: { labels: readonly string[]; active?: number }; children: AnyViewNode[]; on?: { change?: EventHandler<{ index: number }> }; }
    interface ModalNode extends NodeBase { component: 'modal'; props?: { open?: boolean; title?: string; closable?: boolean }; children?: AnyViewNode[]; on?: { close?: EventHandler<Record<string, never>> }; }
    interface MenuNode extends NodeBase { component: 'menu'; props: { items: readonly { id: string; label: string }[] }; children?: never; on?: { select?: EventHandler<{ id: string }> }; }
    type BuiltinNode = TextNode | ButtonNode | InputNode | TextareaNode | ToggleNode | SelectNode | FieldNode | CardNode | RowNode | ColumnNode | GridNode | DividerNode | ListNode | BadgeNode | ImageNode | TabsNode | ModalNode | MenuNode;
    /** Default nodes are the strictly checked builtin union. */
    type ViewNode = BuiltinNode;
    /** Custom nodes need an explicit `unknown as CustomViewNode<...>` assertion; this is only a type boundary. */
    type CustomViewNode<C extends string> = NodeBase & { readonly [customNodeBrand]: true; component: C; props?: JsonObject; children?: AnyViewNode[]; on?: Record<string, EventHandler<unknown>> };
    type AnyViewNode = ViewNode | CustomViewNode<string>;

    interface Binding<T, S extends object = object> { readonly value: T; set(value: T): DeepReadonly<S>; }
    interface ActionContext<S extends object> {
        readonly signal: AbortSignal;
        readonly state: DeepReadonly<S>;
        setState(patch: StateUpdate<S>): DeepReadonly<S>;
        call<R = JsonValue>(targetId: string, capabilityId: string, input?: JsonValue, options?: { signal?: AbortSignal; contractVersion?: number; timeoutMs?: number }): Promise<ActionOutcome<R>>;
    }
    interface ActionHandle<A extends readonly unknown[], R> {
        readonly pending: boolean;
        readonly error: UIError | null;
        readonly result: R | undefined;
        run(...args: A): Promise<ActionOutcome<R>>;
        cancel(): boolean;
    }
    type ActionDefinition<S extends object, A extends readonly unknown[], R> = (context: ActionContext<S>, ...args: A) => MaybePromise<R>;
    type ActionDefinitions<S extends object> = Record<string, (context: ActionContext<S>, ...args: never[]) => MaybePromise<unknown>>;
    type Handles<S extends object, D> = { [K in keyof D]: D[K] extends (context: ActionContext<S>, ...args: infer A) => infer R ? ActionHandle<A, Awaited<R>> : never };
    interface App<S extends object, D extends ActionDefinitions<S> = {}> {
        readonly id: string;
        readonly extensionId: string;
        readonly ready: Promise<App<S, D>>;
        readonly signal: AbortSignal;
        readonly state: DeepReadonly<S>;
        readonly status: 'waiting' | 'mounted' | 'failed' | 'disposed';
        readonly error: UIError | null;
        readonly element: HTMLElement | null;
        readonly actions: Handles<S, D>;
        setState(patch: StateUpdate<S>): DeepReadonly<S>;
        bind<K extends Extract<keyof S, string>>(key: K): Binding<S[K], S>;
        refresh(): this;
        destroy(): boolean;
    }
    interface MountOptions<S extends object, D extends ActionDefinitions<S>> {
        name?: string;
        css?: string;
        slot?: 'panel' | 'settings' | 'settings2' | 'menu' | 'leftNav';
        target?: string | Element;
        timeoutMs?: number;
        signal?: AbortSignal;
        state?: S;
        actions?: D;
        render(state: DeepReadonly<S>, app: App<S, D>): AnyViewNode;
        onError?(error: UIError, app: App<S, D>): void;
    }
    interface ScopedUI {
        readonly extensionId: string;
        readonly signal: AbortSignal;
        componentId(name: string): string;
        registerComponent(definition: ComponentDefinition): ComponentSnapshot;
        registerHtmlComponent(definition: HtmlComponentDefinition): ComponentSnapshot;
        registerCompositeComponent(definition: CompositeDefinition): ComponentSnapshot;
        mount<S extends object = {}, D extends ActionDefinitions<S> = {}>(options: MountOptions<S, D>): App<S, D>;
        dispose(): void;
    }
    interface PropDefinition { type?: 'array' | 'boolean' | 'number' | 'object' | 'string'; required?: boolean; default?: JsonValue; description?: string; }
    interface ComponentDefinition {
        id: string; name: string; description?: string; container?: boolean;
        props?: Record<string, PropDefinition | PropDefinition['type']>;
        events?: string[];
        mount(props: JsonObject, context: ComponentContext): Element | { element: Element; content?(index: number): Element };
        update?(element: Element, props: JsonObject, context: ComponentContext): void;
        unmount?(element: Element, props: JsonObject, context: ComponentContext): void;
    }
    /** Static data-loom-* template markers are validated at runtime, not by TypeScript. */
    interface HtmlComponentDefinition {
        id: string; name: string; description?: string;
        props?: ComponentDefinition['props'];
        events?: ComponentDefinition['events'];
        html: string;
        css?: string;
    }
    interface ComponentContext { emit(event: string, payload?: JsonValue): void; onMount(callback: () => void): void; onCleanup(callback: () => void): void; }
    interface ComponentSnapshot { readonly id: string; readonly extensionId: string; readonly name: string; readonly description: string; readonly container: boolean; readonly props: readonly unknown[]; readonly events: readonly string[]; }
    interface CompositeDefinition { id: string; name: string; description?: string; props?: Record<string, PropDefinition | PropDefinition['type']>; events?: string[]; build?(props: JsonObject, context: unknown): AnyViewNode; structure?: JsonValue; css?: string; }
    interface View { readonly id: string; readonly extensionId: string; readonly element: Element; setProps(path: number[], props: JsonObject): this; setChildren(path: number[], children: AnyViewNode[]): this; reconcileRoot(node: AnyViewNode): this; destroy(): boolean; }
    interface CreateViewOptions { id?: string; target?: Element | string; root: AnyViewNode; }
    interface Pagination<T> { readonly items: T[]; readonly total: number; readonly page: number; readonly pages: number; readonly pageSize: number; readonly hasPrevious: boolean; readonly hasNext: boolean; }
    interface NodeHelpers {
        text(text: string, props?: NodeBase & { variant?: string; tone?: string }): TextNode;
        button(label: string, onClick: EventHandler<Record<string, never>>, props?: NodeBase & { variant?: string; disabled?: boolean }): ButtonNode;
        row(children: AnyViewNode[], props?: NodeBase & { gap?: number }): RowNode;
        column(children: AnyViewNode[], props?: NodeBase & { gap?: number }): ColumnNode;
        card(title: string, children: AnyViewNode[], props?: NodeBase & { subtitle?: string }): CardNode;
        input<S extends object>(binding: Binding<string, S>, props?: NodeBase & { placeholder?: string; type?: string; disabled?: boolean; event?: 'change' | 'input' }): InputNode;
        textarea<S extends object>(binding: Binding<string, S>, props?: NodeBase & { placeholder?: string; rows?: number; disabled?: boolean; event?: 'change' | 'input' }): TextareaNode;
        toggle<S extends object>(label: string, binding: Binding<boolean, S>, props?: NodeBase & { disabled?: boolean }): ToggleNode;
        select<S extends object>(options: SelectOption[], binding: Binding<string, S>, props?: NodeBase & { disabled?: boolean }): SelectNode;
        field(label: string, control: AnyViewNode, props?: NodeBase & { hint?: string; error?: string }): FieldNode;
        actionButton(action: Pick<ActionHandle<[], unknown>, 'pending' | 'run'>, options: NodeBase & { label: string; busyLabel?: string; variant?: string; disabled?: boolean }): ButtonNode;
        feedback(options?: NodeBase & { pending?: boolean; error?: UIError | null; message?: string; empty?: boolean; pendingMessage?: string; emptyMessage?: string }): ViewNode;
    }
    const nodes: NodeHelpers;
    function paginate<T>(items: readonly T[], options?: { page?: number; pageSize?: number }): Pagination<T>;
    function forExtension(extensionId: string): ScopedUI;

    // Frequently used legacy facade methods. This is a deliberately partial surface.
    function createView(options: CreateViewOptions): View;
    function createView(extensionId: string, options: CreateViewOptions): View;
    interface ViewDescription { readonly id: string; readonly extensionId: string; readonly root: unknown; }
    function getView(id: string): View | null;
    function listViews(extensionId?: string): readonly ViewDescription[];
    function destroyAllViews(extensionId?: string): number;
    function mountToSlot(slot: string, options: CreateViewOptions): View | null;
    function mountToSlot(extensionId: string, slot: string, options: CreateViewOptions): View | null;
    function registerComponent(definition: ComponentDefinition): ComponentSnapshot;
    function registerComponent(extensionId: string, definition: ComponentDefinition): ComponentSnapshot;
    function registerHtmlComponent(definition: HtmlComponentDefinition): ComponentSnapshot;
    function registerHtmlComponent(extensionId: string, definition: HtmlComponentDefinition): ComponentSnapshot;
    function registerCompositeComponent(definition: CompositeDefinition): ComponentSnapshot;
    function registerCompositeComponent(extensionId: string, definition: CompositeDefinition): ComponentSnapshot;
    function listComponents(extensionId?: string): readonly ComponentSnapshot[];
    function getComponent(id: string): ComponentSnapshot | null;
    export interface Api {
        forExtension: typeof forExtension; nodes: typeof nodes; paginate: typeof paginate;
        createView: typeof createView; getView: typeof getView; listViews: typeof listViews;
        destroyAllViews: typeof destroyAllViews; mountToSlot: typeof mountToSlot;
        registerComponent: typeof registerComponent; registerCompositeComponent: typeof registerCompositeComponent;
        registerHtmlComponent: typeof registerHtmlComponent;
        listComponents: typeof listComponents; getComponent: typeof getComponent;
    }
}
    interface Window { LoomUI: typeof LoomUI; }
}

export {};
