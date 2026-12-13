/** Fixed, trusted-author HTML templates managed by the existing view lifecycle.
 * This is a restricted markup format, not an isolation boundary for same-page JS.
 */
import { addCleanup } from '../Loom%20Core/index.js';
import { registerComponent } from './components.js';
import { prepareCompositeCss, createCompositeStyle } from './composite-styles.js';

const TAGS = new Set('div span p section article header footer main aside nav h1 h2 h3 h4 h5 h6 strong em b i small code pre blockquote ul ol li dl dt dd br hr label input textarea select option optgroup button details summary table caption thead tbody tfoot tr th td'.split(' '));
const ATTRS = new Set('class id title role tabindex hidden dir lang name type value checked disabled readonly placeholder rows cols min max step minlength maxlength multiple selected required for autocomplete spellcheck open colspan rowspan scope headers'.split(' '));
const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password']);
let nextInstance = 0;
const IDREFS = ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant', 'aria-details', 'aria-errormessage', 'aria-flowto', 'headers'];
const MARKERS = new Set(['data-loom-text', 'data-loom-value', 'data-loom-checked', 'data-loom-children', 'data-loom-on-click', 'data-loom-on-input', 'data-loom-on-change']);

function prepare(definition) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) throw new TypeError('HTML component definition must be an object.');
    if (typeof definition.html !== 'string') throw new TypeError('HTML component html must be a string.');
    const props = definition.props ?? {};
    if (!props || typeof props !== 'object' || Array.isArray(props)) throw new TypeError('HTML component props must be an object.');
    const events = definition.events ?? [];
    if (!Array.isArray(events) || events.some(event => typeof event !== 'string' || !event) || new Set(events).size !== events.length) throw new TypeError('HTML component events must be distinct non-empty strings.');
    const css = prepareCompositeCss(definition.css ?? '');
    if (typeof document === 'undefined') throw new Error('HTML components require a browser document.');
    const template = document.createElement('template');
    template.innerHTML = definition.html;
    const elements = [...template.content.querySelectorAll('*')];
    const bindings = [], listeners = [];
    let outlet = -1;
    const ids = new Set();
    const propType = name => typeof props[name] === 'string' ? props[name] : props[name]?.type ?? 'string';
    for (const [index, element] of elements.entries()) {
        const tag = element.localName;
        if (element.hasAttribute('id')) {
            if (!element.id || /\s/.test(element.id) || ids.has(element.id)) throw new TypeError('HTML template IDs must be non-empty, whitespace-free and unique.');
            ids.add(element.id);
        }
        if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !TAGS.has(tag)) throw new TypeError('Unsupported HTML template element: ' + tag);
        for (const attribute of [...element.attributes]) {
            const name = attribute.name;
            if (name.startsWith('data-loom-') && !MARKERS.has(name)) throw new TypeError('Unknown HTML template marker: ' + name);
            if (!ATTRS.has(name) && !name.startsWith('aria-') && !name.startsWith('data-')) throw new TypeError('Unsupported HTML template attribute: ' + name);
        }
        if (tag === 'input' && !TEXT_TYPES.has(element.type) && element.type !== 'checkbox') throw new TypeError('HTML template input type must be text-like or checkbox.');
        // Avoid implicit form submission when a template is embedded in a host form.
        if (tag === 'button') element.setAttribute('type', 'button');
        const markers = ['text', 'value', 'checked'].filter(kind => element.hasAttribute('data-loom-' + kind));
        if (markers.length > 1) throw new TypeError('An HTML element may have only one data binding.');
        for (const kind of markers) {
            const prop = element.getAttribute('data-loom-' + kind);
            if (!Object.hasOwn(props, prop)) throw new TypeError('HTML binding references undeclared prop: ' + prop);
            const type = propType(prop);
            if (kind === 'text') {
                if (!['string', 'number', 'boolean'].includes(type) || element.children.length || ['input', 'textarea', 'select'].includes(tag)) throw new TypeError('HTML text binding requires a leaf element and scalar prop.');
            } else if (kind === 'value') {
                if (type !== 'string' || !(tag === 'textarea' || tag === 'select' || tag === 'input' && TEXT_TYPES.has(element.type))) throw new TypeError('HTML value binding requires a string prop and text input, textarea or select.');
            } else if (type !== 'boolean' || tag !== 'input' || element.type !== 'checkbox') throw new TypeError('HTML checked binding requires a boolean prop and checkbox.');
            bindings.push({ index, kind, prop, type });
        }
        if (element.hasAttribute('data-loom-children')) {
            if (outlet !== -1 || markers.length || element.childNodes.length || ['input', 'textarea', 'select', 'option', 'button', 'br', 'hr'].includes(tag)) throw new TypeError('HTML template requires at most one empty container children outlet.');
            outlet = index;
        }
        for (const native of ['click', 'input', 'change']) {
            if (!element.hasAttribute('data-loom-on-' + native)) continue;
            const event = element.getAttribute('data-loom-on-' + native);
            if (!events.includes(event)) throw new TypeError('HTML marker references undeclared event: ' + event);
            if (native !== 'click' && !['input', 'textarea', 'select'].includes(tag)) throw new TypeError('HTML input/change events require a form control.');
            listeners.push({ index, native, event });
        }
    }
    return { template, bindings, listeners, outlet, css, props, events };
}

export function registerHtmlComponent(extensionId, definition) {
    const prepared = prepare(definition);
    const instances = new WeakMap();
    return registerComponent(extensionId, {
        id: definition.id, name: definition.name, description: definition.description ?? 'Managed HTML template',
        props: prepared.props, events: prepared.events, container: prepared.outlet !== -1,
        mount(props, context) {
            const element = document.createElement('div');
            element.className = 'loom-html';
            element.append(prepared.template.content.cloneNode(true));
            const elements = [...element.querySelectorAll('*')];
            const prefix = 'loom-html-' + (++nextInstance) + '-';
            const ids = new Map(elements.filter(target => target.id).map(target => [target.id, prefix + target.id]));
            for (const target of elements) {
                if (target.id) target.id = ids.get(target.id);
                for (const attribute of IDREFS) if (target.hasAttribute(attribute)) {
                    target.setAttribute(attribute, target.getAttribute(attribute).split(/\s+/).map(id => ids.get(id) ?? id).join(' '));
                }
            }
            const instance = { disposed: false, values: new Map(), composing: new Set(), compositionValues: new Map(), pendingValues: new Map(), removers: [], style: null, detach: null };
            const dispose = () => {
                if (instance.disposed) return;
                instance.disposed = true;
                for (const remove of instance.removers.splice(0)) remove();
                instance.style?.destroy();
                instance.detach?.();
                instance.composing.clear(); instance.compositionValues.clear(); instance.pendingValues.clear();
            };
            instance.dispose = dispose;
            const listen = (target, type, fn) => {
                target.addEventListener(type, fn);
                instance.removers.push(() => target.removeEventListener(type, fn));
            };
            instance.update = props => {
                if (instance.disposed) throw new Error('HTML component instance has been disposed.');
                // Validate every binding before touching live DOM.
                for (const binding of prepared.bindings) if (typeof props[binding.prop] !== binding.type || binding.type === 'number' && !Number.isFinite(props[binding.prop])) throw new TypeError('Invalid HTML binding value: ' + binding.prop);
                for (const binding of prepared.bindings) {
                    const target = elements[binding.index], value = props[binding.prop];
                    if (binding.kind === 'text') {
                        const text = String(value);
                        if (target.textContent !== text) target.textContent = text;
                    } else if (!instance.values.has(binding.index) || instance.values.get(binding.index) !== value) {
                        if (instance.composing.has(target)) instance.pendingValues.set(target, value);
                        else {
                            instance.pendingValues.delete(target);
                            if (target[binding.kind] !== value) target[binding.kind] = value;
                        }
                    }
                    instance.values.set(binding.index, value);
                }
            };
            context.onCleanup(dispose);
            try {
                instance.detach = addCleanup(extensionId, dispose);
                instance.style = createCompositeStyle(element, prepared.css);
                instance.update(props);
                const inputMappings = new Map(prepared.listeners.filter(item => item.native === 'input').map(item => [elements[item.index], item.event]));
                const textTargets = new Set([...prepared.bindings.filter(item => item.kind === 'value').map(item => elements[item.index]), ...inputMappings.keys()]);
                for (const target of textTargets) {
                    if (target.localName === 'select' || target.type === 'checkbox') continue;
                    listen(target, 'compositionstart', () => { instance.composing.add(target); instance.compositionValues.delete(target); });
                    listen(target, 'compositionend', () => {
                        instance.composing.delete(target);
                        instance.compositionValues.set(target, target.value);
                        const event = inputMappings.get(target);
                        if (event && !instance.disposed) {
                            // A controlled input reports the user's committed draft first.
                            instance.pendingValues.delete(target);
                            context.emit(event, { value: target.value });
                        } else if (instance.pendingValues.has(target)) {
                            // With no live input handler, apply the latest deferred declaration.
                            target.value = instance.pendingValues.get(target);
                            instance.pendingValues.delete(target);
                            instance.compositionValues.delete(target);
                        }
                    });
                }
                for (const mapping of prepared.listeners) {
                    const target = elements[mapping.index];
                    listen(target, mapping.native, event => {
                        if (instance.disposed) return;
                        // Only the declaring control emits; nested Loom children own their events.
                        if (event.target !== target && mapping.native !== 'click') return;
                        if (mapping.native === 'click' && prepared.outlet !== -1 && elements[prepared.outlet].contains(event.target)) return;
                        if (mapping.native === 'input') {
                            if (instance.composing.has(target) || event.isComposing) { instance.composing.add(target); return; }
                            const duplicate = instance.compositionValues.has(target) && instance.compositionValues.get(target) === target.value;
                            instance.compositionValues.delete(target);
                            if (duplicate) return;
                        }
                        const payload = mapping.native === 'click' ? {} : target.type === 'checkbox' ? { checked: target.checked } : { value: target.value };
                        context.emit(mapping.event, payload);
                    });
                }
                instances.set(element, instance);
                return prepared.outlet === -1 ? element : { element, content: elements[prepared.outlet] };
            } catch (error) { dispose(); throw error; }
        },
        update(element, props) {
            const instance = instances.get(element);
            if (!instance) throw new Error('HTML component instance is unavailable.');
            instance.update(props);
        },
        unmount(element) { instances.get(element)?.dispose(); instances.delete(element); },
    });
}
