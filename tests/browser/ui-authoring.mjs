/** Browser acceptance probe for Loom UI authoring examples. */
const TIMEOUT = 20000;
export async function probeUiAuthoring(cdp, assertThat, runId) {
    const suffix = String(runId).replace(/[^a-z0-9-]/gi, '').toLowerCase();
    if (!suffix) throw new Error('runId is required');
    const ids = ['ui-example-settings', 'ui-example-search', 'ui-example-async'];
    const owner = 'verify-ui-authoring-' + suffix;
    const checks = [], owned = new Set();
    const page = (fn, arg = {}) => cdp.evaluate('return (' + fn.toString() + ')(' + JSON.stringify(arg) + ');', TIMEOUT);
    const check = (name, ok, detail = '') => {
        const item = { name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) };
        checks.push(item); assertThat('UI authoring: ' + name, item.ok, item.detail);
        if (!item.ok) throw new Error('UI authoring assertion failed: ' + name + '\n' + item.detail);
    };
    const click = async selector => {
        const point = await cdp.waitFor('const q=' + JSON.stringify(selector) + '; const el=q.startsWith("text:")?[...document.querySelectorAll("button")].find(x=>x.textContent.trim()===q.slice(5)):document.querySelector(q); if(!el)return null; el.scrollIntoView({block:"center",inline:"center",behavior:"instant"}); const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y); return !el.disabled&&r.width>0&&r.height>0&&h&&el.contains(h)?{x,y}:null;', TIMEOUT, 'coordinate target ' + selector);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    };
    const input = async (selector, value) => {
        await click(selector);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await cdp.send('Input.insertText', { text: value });
    };
    let failure = null, metrics = false;
    const panelWasOpen = await page(() => document.getElementById('loom_panel')?.classList.contains('open'));
    try {
        const collision = await page(({ ids, owner }) => ({
            ids: ids.filter(id => Loom.getExtensionState(id) || LoomUI.getInstalledExtensions().some(x => x.id === id)),
            owner: Boolean(Loom.getExtensionState(owner)),
        }), { ids, owner });
        check('fixed example IDs and test owner have no collision', !collision.ids.length && !collision.owner, collision);
        if (collision.ids.length || collision.owner) return { checks };
        check('public facade exposes forExtension, nodes and paginate', await page(() => typeof LoomUI.forExtension === 'function' && typeof LoomUI.nodes === 'object' && typeof LoomUI.paginate === 'function'));
        const base = await page(() => new URL('scripts/extensions/third-party/Loom/examples/ui-authoring/', location.href).href);
        for (const [file, id] of [['settings-form.js', ids[0]], ['search-list.js', ids[1]], ['async-panel.js', ids[2]]]) {
            const url = new URL(file, base).href; owned.add(id);
            const result = await page(async ({ url, id }) => { const entry = await LoomUI.installExtension(url); return { entry, state: Loom.getExtensionState(id), installed: LoomUI.getInstalledExtensions().find(x => x.id === id), url }; }, { url, id });
            check(file + ' installs from absolute module URL as non-bundled', typeof result.entry === 'string' && result.state?.state === 'active' && result.installed?.bundled === false && result.installed?.entry === result.entry, result);
        }
        await cdp.waitFor("return ['ui-example-settings.settings','ui-example-search.search','ui-example-async.async'].every(id=>!!document.querySelector('[data-loom-app=\"'+id+'\"]')&&!!LoomUI.getView(id));", TIMEOUT, 'sample apps mounted');

        await page(() => { if (!document.getElementById('loom_panel')?.classList.contains('open')) document.getElementById('loom_extension_button').click(); });
        const s = '[data-loom-app="ui-example-settings.settings"]';
        await click("text:保存设置");
        await cdp.waitFor('return document.querySelector(' + JSON.stringify(s) + ')?.textContent.includes("名称不能为空");', TIMEOUT, 'required validation');
        check('empty required setting displays validation', await page(({ s }) => document.querySelector(s)?.textContent.includes('名称不能为空'), { s }));
        const labelPoint = await page(({ s }) => { const label=[...document.querySelectorAll(s+' *')].find(e=>e.children.length===0&&e.textContent.trim()==='名称'); if(!label)return null; const r=label.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};},{s});
        if (!labelPoint) throw new Error('Settings field label not found');
        await cdp.send('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...labelPoint });
        await cdp.send('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...labelPoint });
        check('clicking field label focuses associated input', await page(({s})=>document.activeElement===document.querySelector(s+' input'),{s}));
        await input(s+' input','Browser Author');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(s+' input')+')?.value==="Browser Author";',TIMEOUT,'typed name appears');
        await click(s+' input[type="checkbox"]');
        await page(({s})=>{const e=document.querySelector(s+' select');e.focus();e.value='comfortable';e.dispatchEvent(new Event('change',{bubbles:true}));},{s});
        check('real keyboard input, toggle and select update controls', await page(({s})=>document.querySelector(s+' input').value==='Browser Author'&&!document.querySelector(s+' input[type=checkbox]').checked&&document.querySelector(s+' select').value==='comfortable',{s}));
        await click(s+' button');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(s)+')?.textContent.includes("已保存到此扩展");',TIMEOUT,'save success');
        await page(async()=>await LoomUI.reloadExtension('ui-example-settings'));
        await cdp.waitFor('return document.querySelector('+JSON.stringify(s+' input')+')?.value==="Browser Author";',TIMEOUT,'reload restores settings');
        check('settings sample reload restores saved values', await page(({s})=>document.querySelector(s+' input').value==='Browser Author'&&!document.querySelector(s+' input[type=checkbox]').checked&&document.querySelector(s+' select').value==='comfortable',{s}));

        const q='[data-loom-app="ui-example-search.search"]';
        check('search begins with 24 items and page size six',await page(({q})=>document.querySelector(q)?.textContent.includes('匹配 24 项，第 1 / 4 页'),{q}));
        await page(({q})=>{window.__uiAuthorInput=document.querySelector(q+' input');},{q});
        await input(q+' input','界面');
        check('search filters live to two pages and preserves input node/focus',await page(({q})=>document.querySelector(q+' input')===window.__uiAuthorInput&&document.activeElement===window.__uiAuthorInput&&document.querySelector(q).textContent.includes('匹配 8 项，第 1 / 2 页'),{q}));
        const ime = await page(({ q }) => {
            const input = document.querySelector(q + ' input');
            input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            input.value = '界';
            input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
            const draft = input.value === '界' && document.querySelector(q).textContent.includes('匹配 8 项');
            input.value = '界面';
            input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '界面' }));
            input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }));
            return { draft, focused: document.activeElement === input, value: input.value };
        }, { q });
        check('simulated composition preserves draft and confirms live value (not OS IME)', ime.draft && ime.focused && ime.value === '界面', ime);
        await click('text:下一页');
        check('pagination advances',await page(({q})=>document.querySelector(q).textContent.includes('匹配 8 项，第 2 / 2 页'),{q}));
        await input(q+' input','no-such-entry');
        check('empty query shows no-match feedback and input node remains',await page(({q})=>document.querySelector(q+' input')===window.__uiAuthorInput&&document.querySelector(q).textContent.includes('没有匹配项目'),{q}));
        await page(()=>delete window.__uiAuthorInput);

        const a='[data-loom-app="ui-example-async.async"]';
        await click(a+' button');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(a)+')?.textContent.includes("已读取只读宿主快照");',TIMEOUT,'host snapshot');
        check('readonly context.snapshot succeeds',await page(({a})=>document.querySelector(a).textContent.includes('已读取只读宿主快照'),{a}));
        await click('text:演示失败');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(a)+')?.textContent.includes("预期的本地失败演示");',TIMEOUT,'local failure');
        check('local async failure displays feedback',await page(({a})=>document.querySelector(a).textContent.includes('预期的本地失败演示'),{a}));
        await click('text:开始本地等待');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(a)+')?.textContent.includes("本地等待中");',TIMEOUT,'wait busy');
        const busy=await page(({a})=>{const b=[...document.querySelector(a).querySelectorAll('button')];return{wait:b.find(x=>x.textContent.includes('等待中'))?.disabled,cancel:b.find(x=>x.textContent.trim()==='取消等待')?.disabled};},{a});
        check('busy action is disabled against repeat while cancel remains enabled',busy.wait===true&&busy.cancel===false,busy);
        await click('text:取消等待');
        await cdp.waitFor('return document.querySelector('+JSON.stringify(a)+')?.textContent.includes("已取消本地等待");',TIMEOUT,'wait canceled');
        await page(() => new Promise(resolve => setTimeout(resolve, 3100)));
        check('cancel settles without late completion state',await page(({a})=>document.querySelector(a).textContent.includes('已取消本地等待')&&!document.querySelector(a).textContent.includes('本地等待完成'),{a}));

        const styledId = 'ui-example-styled';
        const styledCollision = await page(({id}) => Boolean(Loom.getExtensionState(id) || LoomUI.getInstalledExtensions().some(x=>x.id===id)), {id:styledId});
        check('styled example has no existing install collision', !styledCollision);
        owned.add(styledId);
        await page(async () => LoomUI.installExtension(new URL('scripts/extensions/third-party/Loom/examples/ui-authoring/styled-template.js', location.href).href));
        const styled = '[data-loom-app="ui-example-styled.styled"]';
        await cdp.waitFor('return !!document.querySelector('+JSON.stringify(styled+' input')+');',TIMEOUT,'styled example mounts');
        await page(({s})=>{globalThis.__styledProbeInput=document.querySelector(s+' input');},{s:styled});
        await input(styled+' input','浏览器展示卡');
        check('styled HTML example updates bound title without replacing embedded input',await page(({s})=>document.querySelector(s+' h3').textContent==='浏览器展示卡'&&document.querySelector(s+' input')===globalThis.__styledProbeInput,{s:styled}));
        const cold=await page(({s})=>getComputedStyle(document.querySelector(s+' article')).borderTopColor,{s:styled});
        await click(styled+' button');
        const warm=await page(({s})=>getComputedStyle(document.querySelector(s+' article')).borderTopColor,{s:styled});
        check('styled example button changes component CSS variable appearance',cold!==warm,{cold,warm});
        await page(()=>{delete globalThis.__styledProbeInput;});

        await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true}); metrics=true;
        const mobile=await page(({selectors})=>selectors.map(sel=>{const root=document.querySelector(sel),panel=root?.closest('.loom_panel_body'),r=root?.getBoundingClientRect();const cs=[...(root?.querySelectorAll('button,input,select')||[])].filter(x=>x.getBoundingClientRect().width);return{sel,right:r?.right,client:panel?.clientWidth,scroll:panel?.scrollWidth,controls:cs.map(x=>{const target=x.matches('input[type=checkbox]')?x.closest('label'):x;const b=target.getBoundingClientRect();return[b.width,b.height]})};}),{selectors:[s,q,a]});
        check('390px controls reach 44px and have no horizontal overflow',mobile.every(x=>x.controls.length&&x.controls.every(([w,h])=>w>=44&&h>=44)&&x.right<=391&&x.scroll<=x.client+1),mobile);
        await cdp.send('Emulation.clearDeviceMetricsOverride');metrics=false;

        const pure=await page(async({owner})=>{Loom.registerExtension({id:owner,name:'UI authoring probe'});const scope=LoomUI.forExtension(owner),host=document.createElement('div');host.id=owner+'-target';document.body.append(host);const render=state=>LoomUI.nodes.text(String(state.count));const one=scope.mount({name:'one',target:host,state:{count:1},render}),two=scope.mount({name:'two',target:host,state:{count:2},render});const ctl=new AbortController(),wait=scope.mount({name:'waiting',target:'#'+owner+'-late',timeoutMs:1000,render}),cancel=scope.mount({name:'cancelled',target:'#'+owner+'-absent',signal:ctl.signal,render});ctl.abort();await Promise.all([one.ready,two.ready,cancel.ready.catch(()=>null)]);return{one:one.id,two:two.id,distinct:one!==two,statuses:[one.status,two.status],waiting:wait.status,cancelled:cancel.status,nodes:['field','input','toggle','select','actionButton'].every(k=>typeof LoomUI.nodes[k]==='function')};},{owner});
        check('facade node helpers, independent instances and mount wait/cancel states',pure.distinct&&pure.statuses[0]==='mounted'&&pure.statuses[1]==='mounted'&&pure.nodes&&pure.waiting==='waiting'&&pure.cancelled==='disposed',pure);
        await page(({owner})=>{const e=document.createElement('div');e.id=owner+'-late';document.body.append(e);},{owner});
        await cdp.waitFor('return !!document.querySelector(' + JSON.stringify('[data-loom-app="' + owner + '.waiting"]') + ');', TIMEOUT, 'waiting app mounts after target appears');
        check('waiting app mounts after target appears',await page(({owner})=>!!document.querySelector('[data-loom-app="'+owner+'.waiting"]'),{owner}));
        const life=await page(({owner})=>{const scope=LoomUI.forExtension(owner);Loom.unregisterExtension(owner);let first='';try{scope.mount({target:document.body,render:()=>LoomUI.nodes.text('x')})}catch(e){first=e.code}Loom.registerExtension({id:owner,name:'revived'});let second='';try{scope.mount({target:document.body,render:()=>LoomUI.nodes.text('x')})}catch(e){second=e.code}const gone=!document.querySelector('[data-loom-app^="'+owner+'."]');Loom.unregisterExtension(owner);document.getElementById(owner+'-target')?.remove();document.getElementById(owner+'-late')?.remove();delete globalThis.__uiAuthoringApps;return{gone,first,second};},{owner});
        check('old scope expires after unregister and does not revive on re-register',life.gone&&life.first==='UI_SCOPE_DISPOSED'&&life.second==='UI_SCOPE_DISPOSED',life);
    } catch (error) { failure=error; }
    finally {
        try { const cleanup=await page(async({ids,owner})=>{const errors=[];for(const id of ids){if(!LoomUI.getInstalledExtensions().some(x=>x.id===id))continue;try{await LoomUI.uninstallExtension(id)}catch(e){errors.push(id+': '+String(e))}}if(Loom.getExtensionState(owner))try{Loom.unregisterExtension(owner)}catch(e){errors.push(owner+': '+String(e))}for(const id of [owner+'-target',owner+'-late',owner+'-absent'])document.getElementById(id)?.remove();const installed=LoomUI.getInstalledExtensions().filter(x=>ids.includes(x.id));const runtime=[...ids,owner].filter(id=>Loom.getExtensionState(id));const state=ids.filter(id=>Object.hasOwn(SillyTavern.getContext().extensionSettings.__loom?.state||{},id));return{errors,installed,runtime,state};},{ids:[...owned],owner});check('cleanup removes only this run installs and persisted state',!cleanup.errors.length&&!cleanup.installed.length&&!cleanup.runtime.length&&!cleanup.state.length,cleanup); }
        catch(error){failure=failure?new AggregateError([failure,error],'probe cleanup failed'):error;}
        try { await page(({ panelWasOpen }) => { if (document.getElementById('loom_panel')?.classList.contains('open') !== panelWasOpen) document.getElementById('loom_extension_button').click(); }, { panelWasOpen }); } catch (error) { failure ??= error; }
        if(metrics)try{await cdp.send('Emulation.clearDeviceMetricsOverride')}catch(error){failure=failure?new AggregateError([failure,error],'viewport restore failed'):error;}
    }
    if(failure)throw failure;
    return {checks,assertions:checks.length};
}
