/** Real DOM/CSS acceptance. Composition events are synthetic, not OS IME. */
const TIMEOUT = 20000;
export async function probeUiStyling(cdp, assertThat, runId) {
    const suffix = String(runId).replace(/[^a-z0-9-]/gi, '').toLowerCase();
    if (!suffix) throw new Error('runId is required');
    const provider = 'verify-style-provider-' + suffix, consumer = 'verify-style-consumer-' + suffix;
    const key = '__loomStyling_' + suffix, hostId = consumer + '-target';
    const checks = [];
    const page = (fn, arg = {}) => cdp.evaluate('return (' + fn.toString() + ')(' + JSON.stringify({ key, ...arg }) + ');', TIMEOUT);
    const check = (name, ok, detail = '') => {
        const item = { name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) };
        checks.push(item); assertThat('UI styling: ' + name, item.ok, item.detail);
        if (!item.ok) throw new Error('UI styling assertion failed: ' + name + '\n' + item.detail);
    };
    const click = async selector => {
        const point = await cdp.waitFor('const e=document.querySelector(' + JSON.stringify(selector) + ');if(!e)return null;e.scrollIntoView({block:"center",behavior:"instant"});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return !e.disabled&&r.width>0&&r.height>0&&h&&e.contains(h)?{x,y}:null;', TIMEOUT, selector);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    };
    const input = async (selector, text) => {
        await click(selector);
        for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
        for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await cdp.send('Input.insertText', { text });
    };
    let failure, metrics = false, owned = false;
    const one = '#' + hostId + ' [data-loom-app="' + consumer + '.one"]';
    const two = '#' + hostId + ' [data-loom-app="' + consumer + '.two"]';
    try {
        const collision = await page(({ key, provider, consumer, hostId }) => Boolean(globalThis[key] || document.getElementById(hostId) || Loom.getExtensionState(provider) || Loom.getExtensionState(consumer)), { provider, consumer, hostId });
        check('run-owned extension and DOM IDs do not collide', !collision);
        owned = true;
        const mounted = await page(async ({ key, provider, consumer, hostId }) => {
            const f = globalThis[key] = { apps: [], events: [], tokens: [] };
            Loom.registerExtension({ id: provider, name: 'Styling provider' });
            Loom.registerExtension({ id: consumer, name: 'Styling consumer' });
            const p = LoomUI.forExtension(provider), c = LoomUI.forExtension(consumer), n = LoomUI.nodes;
            const host = document.createElement('div'); host.id = hostId;
            host.style.cssText = 'position:fixed;inset:8px;z-index:2147483646;overflow:auto;background:#fff;color:#111;padding:8px;box-sizing:border-box';
            document.body.append(host); f.host = host;
            const def = p.registerHtmlComponent({ id: 'card', name: 'Reusable styling card',
                props: { title: 'string', value: 'string', checked: 'boolean' }, events: ['edit', 'toggle', 'tap'],
                html: '<article class="template-card"><h3 class="shared" data-loom-text="title"></h3><label for="entry">Template name</label><input id="entry" class="entry" data-loom-value="value" data-loom-on-input="edit"><input class="check" type="checkbox" data-loom-checked="checked" data-loom-on-change="toggle"><button class="tap" data-loom-on-click="tap">Template action</button><div data-loom-children></div></article>',
                css: '.template-card { padding:8px; } .shared { color:rgb(17,34,51); } .entry,.tap { min-height:44px;box-sizing:border-box;max-width:100%; } @media(max-width:600px){.template-card{padding:3px;}}'
            });
            const bomb = c.registerComponent({ id: 'bomb', name: 'Late update failure', props: { fail: 'boolean' },
                mount() { return document.createElement('span'); }, update(element, props) { if (props.fail) throw new Error('intentional styling rollback'); } });
            for (const name of ['one', 'two']) {
                const app = c.mount({ name, target: host, state: { title: name, value: '', checked: false, count: 0, child: '', fail: false, mode: 0 },
                    css: '.shared {color:rgb(' + (name === 'one' ? '101,12,13' : '14,102,15') + ');} .outside {padding:7px;} @media(max-width:600px){.outside{padding:2px;}}',
                    render(s, a) { return n.column([
                        n.text('outside', { key: 'outside', className: 'outside shared' }),
                        { component: def.id, key: 'template', className: s.mode === 0 ? 'old-class' : s.mode === 1 ? 'new-class' : '', style: s.mode < 2 ? { '--probe': s.mode ? 'after' : 'before', 'border-top-width': s.mode ? '5px' : '2px', 'border-top-style': 'solid' } : {},
                            props: { title: s.title, value: s.value, checked: s.checked },
                            on: { edit: e => { f.events.push(e); a.setState({ value: e.payload.value }); }, toggle: e => a.setState({ checked: e.payload.checked }), tap: () => a.setState({ count: a.state.count + 1 }) },
                            children: [n.input(a.bind('child'), { key: 'child', event: 'input', className: 'child-input' }), n.text(s.child + ':' + s.count, { key: 'child-text', className: 'child-text' })] },
                        { component: bomb.id, key: 'last', props: { fail: s.fail } }
                    ]); }
                }); f.apps.push(app);
            }
            await Promise.all(f.apps.map(a => a.ready));
            f.tokens = [...host.querySelectorAll('[data-loom-scope]')].map(e => e.getAttribute('data-loom-scope'));
            return { status: f.apps.map(a => a.status), count: host.querySelectorAll('.template-card').length };
        }, { provider, consumer, hostId });
        check('consumer mounts two instances of provider HTML component', mounted.count === 2 && mounted.status.every(s => s === 'mounted'), mounted);
        const isolation = await page(({ key }) => {
            const roots = [...globalThis[key].host.querySelectorAll('[data-loom-app]')];
            return roots.map(r => { const e = r.querySelector('.entry'); return { id: e.id, label: r.querySelector('label').control === e, outside: getComputedStyle(r.querySelector('.outside')).color, inside: getComputedStyle(r.querySelector('h3')).color }; });
        });
        check('instance IDs and labels are local; app CSS stops at nested template scope', isolation.length === 2 && isolation[0].id !== isolation[1].id && isolation.every(x => x.label && x.inside === 'rgb(17, 34, 51)') && isolation[0].outside === 'rgb(101, 12, 13)' && isolation[1].outside === 'rgb(14, 102, 15)', isolation);
        await click(two + ' label');
        check('coordinate label click focuses second instance only', await page(({ key }) => document.activeElement === globalThis[key].host.querySelectorAll('.entry')[1]));
        await input(one + ' .entry', '<img src=x onerror=alert(1)> & text');
        await click(one + ' .tap'); await click(one + ' .check');
        check('coordinate clicks and keyboard update only first instance', await page(({ key }) => { const [a,b]=globalThis[key].apps;return a.state.value.includes('<img')&&a.state.count===1&&a.state.checked&&b.state.value===''&&b.state.count===0&&!b.state.checked; }));
        const escape = await page(({ key }) => { const f=globalThis[key];f.apps[0].setState({title:f.apps[0].state.value});const h=f.host.querySelector('h3');return {text:h.textContent,children:h.children.length}; });
        check('text binding escapes markup', escape.text === '<img src=x onerror=alert(1)> & text' && escape.children === 0, escape);
        await input(one + ' .child-input', 'nested child');
        check('embedded Loom child input updates in place', await page(({ key }) => globalThis[key].apps[0].state.child === 'nested child' && globalThis[key].host.querySelector('.child-text').textContent === 'nested child:1'));
        await click(one + ' .entry');
        const draft = await page(({ key }) => { const f=globalThis[key],e=f.host.querySelector('.entry');e.value='uncommitted draft';e.setSelectionRange(3,7);f.apps[0].setState({mode:1});return {same:e===f.host.querySelector('.entry'),focus:document.activeElement===e,value:e.value,start:e.selectionStart,end:e.selectionEnd,cls:f.host.querySelector('.loom-html').className,variable:f.host.querySelector('.loom-html').style.getPropertyValue('--probe')}; });
        check('class/style updates preserve same template input, draft, focus and selection', draft.same&&draft.focus&&draft.value==='uncommitted draft'&&draft.start===3&&draft.end===7&&draft.cls.includes('new-class')&&!draft.cls.includes('old-class')&&draft.variable==='after',draft);
        const rollback = await page(({ key }) => { const f=globalThis[key],a=f.apps[0],e=f.host.querySelector('.entry'),html=f.host.innerHTML;let error='';try{a.setState({title:'rejected',value:'rejected',child:'rejected',mode:0,fail:true});}catch(e){error=String(e);}return {error,sameHtml:html===f.host.innerHTML,beforeHtml:html,afterHtml:f.host.innerHTML,value:e.value,focus:document.activeElement===e,start:e.selectionStart,end:e.selectionEnd,state:a.state}; });
        check('later sibling update throw rolls back whole tree, state, styles, draft and focus', rollback.error.includes('intentional styling rollback')&&rollback.sameHtml&&rollback.value==='uncommitted draft'&&rollback.focus&&rollback.start===3&&rollback.end===7&&rollback.state.mode===1&&!rollback.state.fail,rollback);
        check('removing class/style clears managed values and retains component class',await page(({key})=>{const f=globalThis[key];f.apps[0].setState({mode:2});const e=f.host.querySelector('.loom-html');return e.classList.contains('loom-html')&&!e.classList.contains('new-class')&&!e.style.getPropertyValue('--probe')&&!e.style.getPropertyValue('border-top-width');}));
        const ime = await page(({key})=>{const f=globalThis[key],e=f.host.querySelector('.entry'),before=f.events.length;e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));e.value='组合';e.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));f.apps[0].setState({title:'during composition'});const draft=e.value==='组合'&&f.events.length===before;e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'组合'}));e.dispatchEvent(new InputEvent('input',{bubbles:true}));return {draft,value:f.apps[0].state.value,events:f.events.length-before,focus:document.activeElement===e};});
        check('synthetic composition keeps draft and emits once on commit (not OS IME)',ime.draft&&ime.value==='组合'&&ime.events===1&&ime.focus,ime);
        await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});metrics=true;
        const mobile=await page(({key})=>{const f=globalThis[key],r=f.host.getBoundingClientRect();return {width:innerWidth,right:r.right,scroll:f.host.scrollWidth,client:f.host.clientWidth,padding:getComputedStyle(f.host.querySelector('.template-card')).padding,controls:[...f.host.querySelectorAll('.entry,.tap')].map(e=>({height:e.getBoundingClientRect().height,right:e.getBoundingClientRect().right}))};});
        check('390px responsive CSS applies without horizontal overflow',mobile.width===390&&mobile.right<=390&&mobile.scroll<=mobile.client+1&&mobile.padding==='3px'&&mobile.controls.every(e=>e.height>=44&&e.right<=390),mobile);
        await cdp.send('Emulation.clearDeviceMetricsOverride');metrics=false;
        const unload=await page(({key,provider})=>{const f=globalThis[key],a=f.apps[0],entry=f.host.querySelector('.entry'),tap=f.host.querySelector('.tap'),child=f.host.querySelector('.child-input'),count=a.state.count,events=f.events.length,templateTokens=[...f.host.querySelectorAll('.loom-html[data-loom-scope]')].map(e=>e.getAttribute('data-loom-scope'));Loom.unregisterExtension(provider);tap.click();entry.value='after unload';entry.dispatchEvent(new InputEvent('input',{bubbles:true}));let rejected=false;try{a.setState({title:'must reject'});}catch{rejected=true;}return {listeners:a.state.count===count&&f.events.length===events,children:child.isConnected,templates:f.host.querySelectorAll('.template-card').length,stylesGone:templateTokens.every(t=>![...document.querySelectorAll('style[data-loom-composite-style]')].some(e=>e.dataset.loomCompositeStyle===t)),rejected};},{provider});
        check('provider unload releases CSS/listeners, retains consumer children and rejects template updates',unload.listeners&&unload.children&&unload.templates===2&&unload.stylesGone&&unload.rejected,unload);
    } catch(error) { failure=error; }
    finally {
        if(metrics)try{await cdp.send('Emulation.clearDeviceMetricsOverride');}catch(error){failure??=error;}
        if(owned)try{const cleanup=await page(({key,provider,consumer,hostId})=>{const f=globalThis[key],errors=[];for(const id of [consumer,provider])if(Loom.getExtensionState(id))try{Loom.unregisterExtension(id);}catch(e){errors.push(String(e));}document.getElementById(hostId)?.remove();const styles=(f?.tokens||[]).filter(t=>[...document.querySelectorAll('style[data-loom-composite-style]')].some(e=>e.dataset.loomCompositeStyle===t));delete globalThis[key];return {errors,styles,extensions:[provider,consumer].filter(id=>Loom.getExtensionState(id)),host:!!document.getElementById(hostId)};},{provider,consumer,hostId});check('finally removes only run-owned extensions, target and all styles',!cleanup.errors.length&&!cleanup.styles.length&&!cleanup.extensions.length&&!cleanup.host,cleanup);}catch(error){failure=failure?new AggregateError([failure,error],'styling cleanup failed'):error;}
    }
    if(failure)throw failure;
    return {checks,assertions:checks.length};
}
