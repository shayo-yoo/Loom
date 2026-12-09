/**
 * Live composition verification. The caller owns Chrome, the host and result output.
 * This probe uses the installed window.Loom/LoomUI APIs and actual computed CSS.
 */
export async function probeCompositions(cdp, assertThat, runId) {
    async function pageProbe(runId) {
        const checks = [];
        const check = (name, condition, detail = '') => checks.push({
            name, ok: Boolean(condition), detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
        });
        const errorText = error => error instanceof Error ? error.message : String(error);
        const reject = operation => {
            try { operation(); return { rejected: false, error: '' }; }
            catch (error) { return { rejected: true, error: errorText(error) }; }
        };
        const clone = value => JSON.parse(JSON.stringify(value));
        const equal = (first, second) => JSON.stringify(first) === JSON.stringify(second);
        const Loom = window.Loom;
        const UI = window.LoomUI;
        const suffix = window.crypto.randomUUID().replaceAll('-', '').slice(0, 10);
        const prefix = 'verify-composition-' + runId + '-' + suffix;
        const provider = prefix + '-provider';
        const consumer = prefix + '-consumer';
        const archive = prefix + '-archive';
        const owners = [provider, consumer, archive];
        const swatchId = prefix + '-swatch';
        const innerId = prefix + '-inner';
        const panelId = prefix + '-panel';
        const importedId = prefix + '-imported';
        const missingHookId = prefix + '-missing-hook';
        const invalidId = prefix + '-invalid';
        const dependentId = prefix + '-dependent';
        const urlId = prefix + '-url';
        const swatchClass = prefix + '-color';
        const outerInline = 'rgb(91, 92, 93)';
        const innerInline = 'rgb(34, 45, 56)';
        const outsideInline = 'rgb(67, 78, 89)';
        const outerInitial = 'rgb(21, 87, 155)';
        const outerEdited = 'rgb(123, 67, 89)';
        const innerEdited = 'rgb(70, 80, 90)';
        const cssFor = color => '.' + swatchClass + ' { background-color: ' + color + ' !important; }';
        const baselineStyles = new Set(document.querySelectorAll('style[data-loom-composite-style]'));
        const previousFocus = document.activeElement;
        const previousRange = previousFocus instanceof HTMLInputElement || previousFocus instanceof HTMLTextAreaElement
            ? { start: previousFocus.selectionStart, end: previousFocus.selectionEnd, direction: previousFocus.selectionDirection }
            : null;
        const handles = [];
        const createdOwners = new Set();
        const tokens = new Set();
        const cleanupErrors = [];
        let host = null;
        let phase = 'API availability';
        let mountedSwatches = 0;
        let cleanedSwatches = 0;
        const remember = handle => { handles.push(handle); return handle; };
        const styleFor = token => [...document.querySelectorAll('style[data-loom-composite-style]')]
            .find(style => style.dataset.loomCompositeStyle === token);
        const rememberTokens = element => {
            for (const node of [element, ...element.querySelectorAll('[data-loom-scope]')]) {
                if (node.dataset.loomScope) tokens.add(node.dataset.loomScope);
            }
        };
        const background = element => getComputedStyle(element).backgroundColor;
        try {
            const required = [
                ['Loom', Loom, ['registerExtension', 'unregisterExtension', 'listExtensions', 'setState', 'getState', 'listStateKeys']],
                ['LoomUI', UI, ['registerComponent', 'listComponents', 'registerCompositeComponent',
                    'describeCompositeComponent', 'updateCompositeComponent', 'exportCompositeComponent',
                    'importCompositeComponent', 'createView', 'getView', 'listViews', 'destroyAllViews']],
            ];
            for (const [label, api, methods] of required) {
                const missing = methods.filter(method => typeof api?.[method] !== 'function');
                if (missing.length) throw new Error(label + ' missing: ' + missing.join(', '));
            }
            for (const id of owners) {
                Loom.registerExtension({ id, name: 'Composition verification ' + id });
                createdOwners.add(id);
            }
            host = document.createElement('div');
            host.id = prefix + '-host';
            host.dataset.loomCompositionProbe = prefix;
            host.style.cssText = 'position:fixed;left:12px;top:12px;z-index:2147483646;width:380px;max-height:80vh;overflow:auto;background:white;';
            const outside = document.createElement('div');
            outside.className = swatchClass;
            outside.dataset.compositionSwatch = 'outside';
            outside.style.backgroundColor = outsideInline;
            outside.style.transition = 'none';
            outside.textContent = 'Outside the composition';
            host.append(outside);
            document.body.append(host);

            phase = 'declarative registration and component references';
            const applySwatch = (element, props) => {
                element.className = swatchClass;
                element.dataset.compositionSwatch = props.role;
                element.style.backgroundColor = props.fill;
                element.style.transition = 'none';
                element.textContent = props.text;
            };
            UI.registerComponent(provider, {
                id: swatchId, name: 'Composition verification swatch',
                props: { role: 'string', fill: 'string', text: 'string' },
                mount(props, context) {
                    const element = document.createElement('div');
                    applySwatch(element, props);
                    mountedSwatches += 1;
                    context.onCleanup(() => { cleanedSwatches += 1; });
                    return element;
                },
                update: applySwatch,
            });
            UI.registerCompositeComponent(provider, {
                id: innerId, name: 'Nested verification composition',
                props: { text: { type: 'string', default: 'Inner' } }, css: '',
                structure: { component: swatchId, props: { role: 'inner', fill: innerInline }, bind: { text: 'text' } },
            });
            const originalHooks = [];
            const importedHooks = [];
            const forwarded = [];
            const acted = [];
            const importedEvents = [];
            UI.registerCompositeComponent(provider, {
                id: panelId, name: 'Editable verification composition',
                props: {
                    value: { type: 'string', default: 'saved' },
                    label: { type: 'string', default: 'Act' },
                    tag: { type: 'string', default: 'source data' },
                },
                events: ['changed', 'acted'], css: cssFor(outerInitial),
                hooks: { localAction(event, props, context) {
                    originalHooks.push({ event: event.event, label: props.label, tag: props.tag });
                    context.emit('acted', { label: props.label, tag: props.tag });
                } },
                structure: { component: 'column', children: [
                    { component: 'text', key: 'heading', props: { text: 'Before edit' } },
                    { component: 'input', key: 'editor', bind: { value: 'value' }, on: { change: { emit: 'changed' } } },
                    { component: 'button', key: 'action', bind: { label: 'label' }, on: { click: { hook: 'localAction' } } },
                    { component: swatchId, key: 'outer', props: { role: 'outer', fill: outerInline, text: 'Outer' } },
                    { component: innerId, key: 'inner', props: { text: 'Nested reference' } },
                ] },
            });
            const mountPanel = (id, props, component = panelId, on = {}) => remember(UI.createView(consumer, {
                id, target: host, root: { component, props, on },
            }));
            const first = mountPanel(prefix + '-first', { value: 'saved A', label: 'Action A', tag: 'data A' }, panelId, {
                changed: event => forwarded.push({ event: event.event, payload: event.payload, path: event.path,
                    viewId: event.viewId, extensionId: event.extensionId }),
                acted: event => acted.push(event.payload),
            });
            const second = mountPanel(prefix + '-second', { value: 'saved B', label: 'Action B', tag: 'data B' });
            const firstInput = first.element.querySelector('input');
            const secondInput = second.element.querySelector('input');
            const firstButton = first.element.querySelector('button');
            if (!firstInput || !secondInput || !firstButton) throw new Error('Declared input/button did not mount');
            check('declarative bind and nested component references mount',
                firstInput.value === 'saved A' && secondInput.value === 'saved B' && firstButton.textContent === 'Action A'
                    && first.element.textContent.includes('Nested reference'),
                { first: firstInput.value, second: secondInput.value, button: firstButton.textContent });
            firstInput.value = 'draft alpha A';
            secondInput.value = 'draft beta B';
            firstInput.dispatchEvent(new Event('change', { bubbles: true }));
            firstButton.click();
            check('declared event forwarding reaches the consumer node',
                forwarded.length === 1 && forwarded[0].event === 'changed' && forwarded[0].payload.value === 'draft alpha A'
                    && equal(forwarded[0].path, []) && forwarded[0].viewId === first.id && forwarded[0].extensionId === consumer,
                forwarded);
            check('local hooks receive resolved data and emit through the existing hook context',
                originalHooks.length === 1 && originalHooks[0].event === 'click'
                    && originalHooks[0].label === 'Action A' && originalHooks[0].tag === 'data A'
                    && acted[0]?.label === 'Action A' && acted[0]?.tag === 'data A',
                { hooks: originalHooks, acted });

            phase = 'CSS scope, independent instances and nested boundary';
            const outerSwatches = [first, second].map(view => view.element.querySelector('[data-composition-swatch="outer"]'));
            const innerSwatches = [first, second].map(view => view.element.querySelector('[data-composition-swatch="inner"]'));
            const innerRoots = [first, second].map(view => view.element.querySelector('[data-composite="' + innerId + '"]'));
            const outerTokens = [first.element.dataset.loomScope, second.element.dataset.loomScope];
            const innerTokens = innerRoots.map(element => element?.dataset.loomScope);
            rememberTokens(first.element);
            rememberTokens(second.element);
            check('each mounted composite owns a distinct scope token and style resource',
                [...outerTokens, ...innerTokens].every(Boolean) && new Set([...outerTokens, ...innerTokens]).size === 4
                    && outerTokens.every(token => Boolean(styleFor(token))) && innerTokens.every(token => !styleFor(token)),
                { outerTokens, innerTokens });
            check('computed non-inherited CSS is scoped and leaves external matching nodes unchanged',
                outerSwatches.every(element => background(element) === outerInitial) && background(outside) === outsideInline,
                { outer: outerSwatches.map(background), outside: background(outside) });
            check('empty inner CSS stops outer important rules before inline inner styles',
                innerSwatches.every(element => background(element) === innerInline),
                { inner: innerSwatches.map(background), expectedInline: innerInline, outerImportant: outerInitial });

            phase = 'structure and CSS hot edits preserve two editors';
            secondInput.setSelectionRange(1, 5, 'backward');
            firstInput.focus({ preventScroll: true });
            firstInput.setSelectionRange(2, 8, 'forward');
            const ranges = [firstInput, secondInput].map(input => [input.selectionStart, input.selectionEnd, input.selectionDirection]);
            const controlState = expectedFocus => ({
                same: first.element.querySelector('input') === firstInput && second.element.querySelector('input') === secondInput,
                drafts: firstInput.value === 'draft alpha A' && secondInput.value === 'draft beta B',
                selection: equal([firstInput, secondInput].map(input => [input.selectionStart, input.selectionEnd, input.selectionDirection]), ranges),
                focus: document.activeElement === expectedFocus,
            });
            const edited = UI.exportCompositeComponent(panelId).structure;
            const [heading, editor, action, outer, inner] = edited.children;
            heading.props.text = 'After edit';
            edited.children = [heading, action, editor, outer, inner, { component: 'text', key: 'extra', props: { text: 'New section' } }];
            UI.updateCompositeComponent(provider, panelId, { structure: edited });
            const structureState = controlState(firstInput);
            check('structure hot edit preserves both input identities, drafts, focus and selection',
                Object.values(structureState).every(Boolean) && first.element.textContent.includes('New section')
                    && second.element.textContent.includes('After edit'), structureState);
            secondInput.focus({ preventScroll: true });
            UI.updateCompositeComponent(provider, panelId, { css: cssFor(outerEdited) });
            const cssState = controlState(secondInput);
            check('CSS hot edit preserves both editors and applies the new actual cascade',
                Object.values(cssState).every(Boolean) && outerSwatches.every(element => background(element) === outerEdited)
                    && innerSwatches.every(element => background(element) === innerInline) && background(outside) === outsideInline,
                { ...cssState, outer: outerSwatches.map(background), inner: innerSwatches.map(background) });
            UI.updateCompositeComponent(provider, innerId, { css: cssFor(innerEdited) });
            check('nested composition CSS edits independently of its parent',
                innerSwatches.every(element => background(element) === innerEdited)
                    && outerSwatches.every(element => background(element) === outerEdited) && background(outside) === outsideInline
                    && innerTokens.every(token => Boolean(styleFor(token))),
                { outer: outerSwatches.map(background), inner: innerSwatches.map(background), outside: background(outside) });

            phase = 'per-instance style cleanup and CSS removal';
            const disposable = mountPanel(prefix + '-disposable', { value: 'temporary', label: 'Temporary' });
            rememberTokens(disposable.element);
            const disposableTokens = [disposable.element, ...disposable.element.querySelectorAll('[data-loom-scope]')]
                .map(element => element.dataset.loomScope).filter(Boolean);
            const disposableHadStyles = disposableTokens.length === 2 && disposableTokens.every(token => Boolean(styleFor(token)));
            disposable.destroy();
            check('destroying one instance removes only its own styles',
                disposableHadStyles && disposableTokens.every(token => !styleFor(token))
                    && [...outerTokens, ...innerTokens].every(token => Boolean(styleFor(token))),
                { disposableTokens, surviving: [...outerTokens, ...innerTokens].filter(token => Boolean(styleFor(token))).length });
            UI.updateCompositeComponent(provider, panelId, { css: '' });
            check('removing outer CSS deletes each instance style and retains nested boundaries',
                outerTokens.every(token => !styleFor(token)) && [first, second].every((view, index) => view.element.dataset.loomScope === outerTokens[index])
                    && outerSwatches.every(element => background(element) === outerInline)
                    && innerSwatches.every(element => background(element) === innerEdited),
                { outer: outerSwatches.map(background), inner: innerSwatches.map(background) });
            UI.updateCompositeComponent(provider, innerId, { css: '' });
            check('removing inner CSS leaves no instance style resources',
                [...outerTokens, ...innerTokens].every(token => !styleFor(token))
                    && innerRoots.every((element, index) => element.dataset.loomScope === innerTokens[index])
                    && innerSwatches.every(element => background(element) === innerInline),
                { remainingStyles: [...outerTokens, ...innerTokens].filter(token => Boolean(styleFor(token))).length });
            UI.updateCompositeComponent(provider, panelId, { css: cssFor(outerEdited) });
            UI.updateCompositeComponent(provider, innerId, { css: cssFor(innerEdited) });

            phase = 'strict resource export, Core save and explicit hook rebind';
            const exported = UI.exportCompositeComponent(panelId);
            const json = JSON.stringify(exported);
            const saved = JSON.parse(json);
            Loom.setState(archive, 'component', saved);
            const restored = Loom.getState(archive, 'component');
            const description = UI.describeCompositeComponent(panelId);
            const serializedView = first.serialize();
            check('exported JSON saves through public Core state without embedding live behavior',
                equal(restored, exported) && JSON.stringify(restored) === json
                    && restored.kind === 'loom.composite' && restored.schemaVersion === 1 && !Object.hasOwn(restored, 'hooks')
                    && restored.structure.children.find(node => node.key === 'action').on.click.hook === 'localAction'
                    && Loom.listStateKeys(archive).includes('component')
                    && description.editable.structure === true && description.editable.css === true
                    && serializedView.component === panelId && !Object.hasOwn(serializedView, 'on'),
                { kind: restored.kind, schemaVersion: restored.schemaVersion, stateKeys: Loom.listStateKeys(archive), mode: description.mode });
            const missingHooks = reject(() => UI.importCompositeComponent(archive, restored, { id: missingHookId }));
            check('resource import requires explicit local hook rebinding',
                missingHooks.rejected && /Missing local composite hook/.test(missingHooks.error)
                    && !UI.listComponents().some(component => component.id === missingHookId), missingHooks);
            UI.importCompositeComponent(archive, clone(restored), { id: importedId, hooks: {
                localAction(event, props, context) {
                    importedHooks.push({ event: event.event, label: props.label, tag: props.tag });
                    context.emit('acted', { label: props.label, tag: props.tag, rebound: true });
                },
            } });
            const imported = mountPanel(prefix + '-import-view', { value: 'imported value', label: 'Imported action', tag: 'import data' }, importedId, {
                acted: event => importedEvents.push(event.payload),
            });
            rememberTokens(imported.element);
            imported.element.querySelector('button').click();
            check('saved JSON imports as a new component with rebound hooks and data',
                importedHooks.length === 1 && importedHooks[0].label === 'Imported action'
                    && importedEvents[0]?.rebound === true && importedEvents[0]?.tag === 'import data'
                    && originalHooks.length === 1 && imported.element.querySelector('input').value === 'imported value'
                    && UI.exportCompositeComponent(importedId).id === importedId,
                { hooks: importedHooks, events: importedEvents });
            imported.destroy();

            phase = 'invalid edits and declarations keep mounted state usable';
            const priorDefinition = UI.exportCompositeComponent(panelId);
            const priorStyles = [...outerTokens, ...innerTokens].map(styleFor);
            const invalidStructure = reject(() => UI.updateCompositeComponent(provider, panelId, { structure: { component: prefix + '-unknown' } }));
            const invalidCss = reject(() => UI.updateCompositeComponent(provider, panelId, { css: '@import "data:text/css,.x{}";' }));
            const invalidResource = clone(priorDefinition);
            invalidResource.id = invalidId;
            invalidResource.structure.children[0].props.callback = () => 'not JSON';
            const invalidImport = reject(() => UI.importCompositeComponent(archive, invalidResource, { hooks: { localAction() {} } }));
            UI.registerCompositeComponent(provider, {
                id: dependentId, name: 'Cycle detection dependency', structure: { component: panelId },
            });
            const cycle = reject(() => UI.updateCompositeComponent(provider, panelId, { structure: { component: dependentId } }));
            const wrongOwner = reject(() => UI.updateCompositeComponent(consumer, panelId, { css: '' }));
            check('invalid resource, CSS, cycle and ownership edits fail before replacing the definition',
                invalidStructure.rejected && /Unknown component/.test(invalidStructure.error)
                    && invalidCss.rejected && /Unsupported composite CSS at-rule/.test(invalidCss.error)
                    && invalidImport.rejected && /only JSON values/.test(invalidImport.error)
                    && !UI.listComponents().some(component => component.id === invalidId)
                    && cycle.rejected && /Circular composite reference/.test(cycle.error)
                    && wrongOwner.rejected && equal(UI.exportCompositeComponent(panelId), priorDefinition),
                { invalidStructure, invalidCss, invalidImport, cycle, wrongOwner });
            firstInput.dispatchEvent(new Event('change', { bubbles: true }));
            first.element.querySelector('button').click();
            const failureState = controlState(secondInput);
            check('rejected changes retain old editors, live hooks, CSS resources and computed styles',
                Object.values(failureState).every(Boolean)
                    && [...outerTokens, ...innerTokens].every((token, index) => styleFor(token) === priorStyles[index])
                    && outerSwatches.every(element => background(element) === outerEdited)
                    && innerSwatches.every(element => background(element) === innerEdited)
                    && forwarded.at(-1)?.payload.value === 'draft alpha A' && originalHooks.length === 2,
                { ...failureState, hooks: originalHooks.length, forwarded: forwarded.length });

            phase = 'URL CSS uses real browser CSSOM';
            const urlCss = '.' + swatchClass + ' { background-image: url(/assets/icon@2x.png); }'
                + '.' + swatchClass + '::before { content: "@font-face"; background-image: url("/assets/icon@2x.png"); }';
            UI.registerCompositeComponent(provider, {
                id: urlId, name: 'URL scanning verification', structure: { component: 'text', props: { text: 'URL registration' } }, css: urlCss,
            });
            const nestedCssId = prefix + '-nested-css';
            const nestedCss = '.' + swatchClass + ' { & .inner { color: red; } color: blue; }';
            const nestedCssResult = reject(() => UI.registerCompositeComponent(provider, {
                id: nestedCssId, name: 'Nested CSS declarations verification',
                structure: { component: 'text', props: { text: 'Nested CSSOM registration' } }, css: nestedCss,
            }));
            check('real CSSOM accepts quoted and unquoted URL data containing at signs',
                UI.exportCompositeComponent(urlId).css === urlCss && UI.describeCompositeComponent(urlId).mode === 'structure');
            check('real CSSOM accepts a valid nested rule followed by its parent declaration',
                !nestedCssResult.rejected, nestedCssResult);

            phase = 'provider unload across consumer-owned views';
            const nestedIds = UI.listViews(provider).map(view => view.id);
            const styleCountBeforeUnload = [...outerTokens, ...innerTokens].filter(token => Boolean(styleFor(token))).length;
            const unloaded = Loom.unregisterExtension(provider);
            check('provider unload removes nested views and styles inside consumer-owned roots',
                unloaded.removed === true && unloaded.cleanupErrors.length === 0 && nestedIds.length >= 4
                    && styleCountBeforeUnload === 4 && UI.listViews(provider).length === 0
                    && nestedIds.every(id => !UI.getView(id)) && [...outerTokens, ...innerTokens].every(token => !styleFor(token))
                    && !first.element.hasAttribute('data-loom-scope') && !second.element.hasAttribute('data-loom-scope')
                    && Boolean(UI.getView(first.id)) && Boolean(UI.getView(second.id)) && mountedSwatches === cleanedSwatches,
                { nestedBefore: nestedIds.length, stylesBefore: styleCountBeforeUnload, nestedAfter: UI.listViews(provider).length,
                    stylesAfter: [...outerTokens, ...innerTokens].filter(token => Boolean(styleFor(token))).length,
                    mountedSwatches, cleanedSwatches, cleanupErrors: unloaded.cleanupErrors });
            const firstDestroyed = first.destroy();
            const secondDestroyed = second.destroy();
            check('independent consumer view handles remain safely destroyable after provider unload',
                firstDestroyed === true && secondDestroyed === true && !UI.getView(first.id) && !UI.getView(second.id));
        } catch (error) {
            check('probe completes all composition phases', false, { phase, error: errorText(error), stack: String(error?.stack ?? '') });
        } finally {
            for (const handle of handles.reverse()) {
                try { handle.destroy(); } catch (error) { cleanupErrors.push('view ' + handle.id + ': ' + errorText(error)); }
            }
            for (const owner of [...createdOwners].reverse()) {
                try {
                    const result = Loom.unregisterExtension(owner);
                    for (const error of result.cleanupErrors) cleanupErrors.push(owner + ': ' + error.message);
                } catch (error) { cleanupErrors.push(owner + ': ' + errorText(error)); }
            }
            // Run fallback cleanup before measuring net leaks. Keep the leak
            // snapshot visible to assertions, then force-remove orphaned resources.
            for (const owner of createdOwners) {
                try { UI.destroyAllViews(owner); } catch (error) { cleanupErrors.push(errorText(error)); }
            }
            const remainingViews = UI?.listViews?.().filter(view => view.extensionId.startsWith(prefix)) ?? [];
            const remainingComponents = UI?.listComponents?.().filter(component => component.extensionId.startsWith(prefix)) ?? [];
            const remainingOwners = Loom?.listExtensions?.().filter(extension => extension.id.startsWith(prefix)) ?? [];
            const addedStyles = [...document.querySelectorAll('style[data-loom-composite-style]')].filter(style => !baselineStyles.has(style));
            const remainingScopes = [...document.querySelectorAll('[data-loom-scope]')].filter(element => tokens.has(element.dataset.loomScope));
            check('net cleanup releases every probe owner, view, component, style and scope marker',
                cleanupErrors.length === 0 && remainingViews.length === 0 && remainingComponents.length === 0
                    && remainingOwners.length === 0 && addedStyles.length === 0 && remainingScopes.length === 0
                    && mountedSwatches === cleanedSwatches,
                { cleanupErrors, views: remainingViews.map(view => view.id), components: remainingComponents.map(component => component.id),
                    owners: remainingOwners.map(extension => extension.id), styles: addedStyles.map(style => style.dataset.loomCompositeStyle),
                    scopes: remainingScopes.length, mountedSwatches, cleanedSwatches });
            // Force-remove resources only after recording any cleanup leaks.
            for (const style of addedStyles) style.remove();
            host?.remove();
            if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
                try {
                    previousFocus.focus({ preventScroll: true });
                    if (previousRange?.start !== null && previousRange?.start !== undefined) {
                        previousFocus.setSelectionRange(previousRange.start, previousRange.end, previousRange.direction);
                    }
                } catch { /* Some input types cannot carry a selection. */ }
            }
            check('probe DOM is removed even after unexpected errors', !document.getElementById(prefix + '-host'));
        }
        return { prefix, checks };
    }
    const result = await cdp.evaluate('return (' + pageProbe.toString() + ')(' + JSON.stringify(runId) + ');', 20_000);
    assertThat('composition probe returns live-browser checks', Array.isArray(result?.checks) && result.checks.length > 0);
    for (const check of result?.checks ?? []) assertThat('compositions: ' + check.name, check.ok, check.detail);
    return result;
}
