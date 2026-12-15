import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { writeFile, mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
const root='C:/Users/34544/AppData/Local/Temp/loom-st-verify-5819-b0f0113abd9b4016b9fe3161f2e32527';
const base='http://127.0.0.1:5819/';
const importerPath='/scripts/extensions/third-party/Loom/extensions/local-importer/';
const evidence='E:/DSH/Loom/docs/engineering-governance/reviews/evidence';
const suffix=randomUUID().replaceAll('-','').slice(0,10);
const activeId='verify-restart-active-'+suffix,disabledId='verify-restart-disabled-'+suffix;
const ids=[activeId,disabledId],legacyScope='["default-user","1234567890123"]';
const result={run:suffix,ids,legacyScope,checks:[],startedAt:new Date().toISOString()};
const check=(name,ok,detail)=>{result.checks.push({name,ok:Boolean(ok),detail});console.log((ok?'PASS':'FAIL')+' '+name+' '+JSON.stringify(detail??''));if(!ok)throw new Error(name)};
const ps=command=>execFileSync('powershell.exe',['-NoProfile','-Command',command],{encoding:'utf8',windowsHide:true}).trim();
const listener=()=>{const lines=execFileSync('netstat.exe',['-ano','-p','tcp'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/);for(const line of lines){if(/127\.0\.0\.1:5819\s+.*LISTENING\s+(\d+)\s*$/i.test(line)){return Number(line.match(/(\d+)\s*$/)[1]);}}return null};
const firstPid=listener();check('dedicated isolated initial service is listening',Number.isInteger(firstPid),{pid:firstPid});
let chrome,ws,nextId=0,restartedPid=null,restartWrapper=null,success=false;
const pending=new Map(),errors=[];let profile;
async function send(method,params={}){return new Promise((resolve,reject)=>{const id=++nextId;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method))},45000);pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});ws.send(JSON.stringify({id,method,params}));});}
async function page(fn,arg){const r=await send('Runtime.evaluate',{expression:'(async()=>('+fn.toString()+')('+JSON.stringify(arg)+'))()',awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
async function wait(fn,arg,label,timeout=30000){const deadline=Date.now()+timeout;let last;while(Date.now()<deadline){try{const value=await page(fn,arg);if(value)return value;}catch(e){last=e.message;}await delay(150)}throw new Error('Timed out '+label+(last?' '+last:''));}
async function click(selector){const point=await wait(selector=>{const el=document.querySelector(selector);if(!el||el.disabled)return false;el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);return r.width&&r.height&&hit&&el.contains(hit)?{x,y}:false},selector,'click '+selector,6000);await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});}
async function idle(){await wait(()=>{const r=document.querySelector('.loom-local-importer');return r?.getAttribute('aria-busy')==='false'&&!r.querySelector('[data-action="choose-zip"]')?.disabled},null,'importer idle');}
async function ready(){await wait(()=>{try{return window.LoomUI?.isReady?.()===true&&Array.isArray(window.SillyTavern?.getContext?.()?.chat)&&typeof window.Loom?.listPermissionRequests==='function'&&typeof window.Loom?.getRuntimeInfo==='function'}catch{return false}},null,'host, Loom runtime, and UI ready',60000);await page(()=>{for(const r of window.Loom.listPermissionRequests())window.Loom.resolvePermissionRequest(r.id,{approved:false});return true});await wait(()=>![...document.querySelectorAll('[class*="dialogue_popup"]')].some(e=>getComputedStyle(e).display!=='none'&&e.getBoundingClientRect().height>0),null,'no host initial popup',20000);await page(()=>{if(!document.querySelector('.loom_panel.open'))document.getElementById('loom_extension_button')?.click();return true});await idle();}
function files(id,name){return [{path:'manifest.json',data:JSON.stringify({id,name,version:'1.0.0',author:'loom-restart-acceptance',entry:'index.js',dependencies:[],permissions:[]})},{path:'index.js',data:"import { registerCapability } from '@loom/core'; export default { activate({id}) { registerCapability(id, {id:'ping',name:'restart probe',contractVersion:1,effects:['pure'],execute:()=> 'restart-ok'}); } };"}];}
async function account(){return page(async()=>{const user=await(await fetch('/api/users/me')).json();const {accountsEnabled}=await import('/scripts/user.js');const single=accountsEnabled===false&&user.handle==='default-user';return{created:user.created,handle:user.handle,accountsEnabled,single,scope:JSON.stringify(single?[user.handle]:[user.handle,String(user.created)])}});}
async function snapshot(scope){
 return page(async({scope,ids,activeId,disabledId,importerPath})=>{
  const{openPackageStore}=await import(importerPath+'storage.js');
  const{fingerprintPackage}=await import(importerPath+'modules.js');
  const{normalizePackage}=await import(importerPath+'archive.js');
  const store=await openPackageStore({scope});
  let records;
  try{
   records=[];
   for(const id of ids){
    const r=await store.get(id);
    records.push(!r?null:{id,enabled:r.enabled,storedHash:r.contentHash,
     computedHash:await fingerprintPackage(normalizePackage(r.files)),byteLength:r.byteLength,
     files:r.files.map(f=>({path:f.path,length:f.data.byteLength}))});
   }
  }finally{store.close()}
  return{records,activeState:window.Loom.getExtensionState(activeId)?.state??null,
   disabledState:window.Loom.getExtensionState(disabledId)?.state??null,
   capability:await window.Loom.executeCapability(activeId,'ping',null,{contractVersion:1}),
   rows:ids.map(id=>({id,text:document.querySelector('[data-package-id="'+id+'"]')?.textContent??null})),
   counts:document.querySelector('.loom-local-importer [data-local-import="counts"]')?.textContent,
   locks:(await navigator.locks.query()).held.map(x=>({name:x.name,mode:x.mode})),
   databases:(await indexedDB.databases()).map(x=>x.name)}
 },{scope,ids,activeId,disabledId,importerPath});
}async function screenshot(name,width,height){await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});await delay(200);await page(()=>{const more=document.querySelector('.loom-local-importer [data-import-more]');if(more)more.open=false;document.querySelector('.loom-local-importer')?.scrollIntoView({block:'start',behavior:'instant'});return true});const metrics=await page(()=>{const root=document.querySelector('.loom-local-importer'),r=root.getBoundingClientRect();return{viewport:{width:innerWidth,height:innerHeight},rect:{x:r.x,y:r.y,width:r.width,height:r.height},clientWidth:root.clientWidth,scrollWidth:root.scrollWidth,moreOpen:root.querySelector('[data-import-more]')?.open,buttons:[...root.querySelectorAll('[data-action="choose-zip"]')].map(x=>({height:x.getBoundingClientRect().height,text:x.textContent}))}});const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});const file=path.join(evidence,name);await writeFile(file,Buffer.from(shot.data,'base64'));return{file,metrics};}
async function removeFixtures(){for(const id of ids){const selector='.loom-local-importer [data-package-id="'+id+'"] [data-action="remove"]';if(await page(s=>Boolean(document.querySelector(s)),selector)){await click(selector);await idle();}}}
try{
 await mkdir(evidence,{recursive:true});profile=await mkdtemp(path.join(root,'restart-066-chrome-'));result.profile=profile;
 chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--window-size=1280,900','--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{stdio:'ignore',windowsHide:true});
 let port;for(let i=0;i<200;i++){if(existsSync(path.join(profile,'DevToolsActivePort'))){port=Number(readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/)[0]);if(port)break}await delay(100)}if(!port)throw new Error('Chrome port unavailable');
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(targets.find(x=>x.type==='page').webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)}}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);else if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errors.push(m.params.args.map(x=>x.value??x.description).join(' '));};
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.navigate',{url:base});await ready();
 const beforeAccount=await account();check('single-user authenticated scope is stable form',beforeAccount.single&&beforeAccount.scope==='["default-user"]',beforeAccount);
 check('fresh profile starts without fixture packages',!(await page(ids=>ids.some(id=>window.Loom.getExtensionState(id)||document.querySelector('[data-package-id="'+id+'"]')),ids)));
 const newFiles=files(activeId,'后端重启验证 · 已启用');
 await page(input=>{const dt=new DataTransfer();for(const f of input)dt.items.add(new File([f.data],f.path,{type:f.path.endsWith('.json')?'application/json':'text/javascript'}));const el=document.querySelector('.loom-local-importer input[data-local-import="files"]');el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}));return true},newFiles);await idle();
 check('real root-files change previews without executing',await page(id=>Boolean(document.querySelector('.loom-local-importer [data-action="install"]'))&&!window.Loom.getExtensionState(id),activeId));
 await click('.loom-local-importer [data-action="install"]');await idle();check('confirmed new package activates',await page(id=>window.Loom.getExtensionState(id)?.state==='active',activeId));
 const legacyFiles=files(disabledId,'旧包恢复验证 · 保持停用');
 const legacySeed=await page(async({files,scope,importerPath})=>{const {normalizePackage}=await import(importerPath+'archive.js');const{fingerprintPackage}=await import(importerPath+'modules.js');const{openPackageStore}=await import(importerPath+'storage.js');const pkg=normalizePackage(files.map(f=>({path:f.path,data:new TextEncoder().encode(f.data)})));const contentHash=await fingerprintPackage(pkg);const now=Date.now();const record={schemaVersion:1,id:pkg.manifest.id,manifest:pkg.manifest,files:pkg.files,byteLength:pkg.byteLength,contentHash,enabled:false,installedAt:now,updatedAt:now};const store=await openPackageStore({scope});try{await store.put(record)}finally{store.close()}return{id:record.id,contentHash,enabled:record.enabled,byteLength:record.byteLength}}, {files:legacyFiles,scope:legacyScope,importerPath});result.legacySeed=legacySeed;
 await click('.loom-local-importer [data-import-more] > summary');await click('.loom-local-importer [data-action="find-legacy"]');await idle();
 check('legacy discovery leaves package uninstalled',await page(id=>Boolean(document.querySelector('.loom-local-importer [data-action="preview-legacy"]'))&&!document.querySelector('[data-package-id="'+id+'"]'),disabledId));
 await click('.loom-local-importer [data-action="preview-legacy"]');await idle();check('legacy preview requires confirmation and preserves disabled choice',await page(()=>document.querySelector('.loom-local-importer [data-action="install"]')?.textContent==='恢复并保持停用'));
 await click('.loom-local-importer [data-action="install"]');await idle();
 const before=await snapshot(beforeAccount.scope);result.before={pid:firstPid,account:beforeAccount,...before};check('restored legacy package stays disabled and bytes verified',before.records[1]?.enabled===false&&before.records[1]?.storedHash===legacySeed.contentHash&&before.disabledState===null&&before.records.every(r=>r&&r.storedHash===r.computedHash),before);
 check('new installed capability is usable',before.activeState==='active'&&before.capability.success&&before.capability.data==='restart-ok',before.capability);
 result.desktop=await screenshot('VERIFY-20261216-066-importer-desktop.png',1280,900);result.mobile=await screenshot('VERIFY-20261216-066-importer-mobile390.png',390,844);check('compact mobile panel has no internal horizontal overflow',result.mobile.metrics.scrollWidth<=result.mobile.metrics.clientWidth,result.mobile.metrics);
 check('exclusive lock uses stable account scope',before.locks.some(x=>x.name==='loom-local-importer:["default-user"]'),before.locks);
  ps('Stop-Process -Id '+firstPid+' -Force');await delay(400);check('old dedicated listener stops',listener()===null);
 restartWrapper=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'start-isolated.ps1')],{stdio:'ignore',windowsHide:true});result.restartWrapper=restartWrapper.pid;
 for(let i=0;i<300;i++){try{const response=await fetch(base);if(response.ok){restartedPid=listener();break}}catch{}await delay(200)}if(!restartedPid)throw new Error('Restarted dedicated service never listened');check('dedicated backend PID changes',restartedPid!==firstPid,{before:firstPid,after:restartedPid});
  await page(()=>{window.__restartVerifyBeforeReload=true;return true});await send('Page.reload',{ignoreCache:true});await wait(()=>window.__restartVerifyBeforeReload!==true&&document.readyState==='complete',null,'new document after reload',60000);await ready();const afterAccount=await account();const after=await snapshot(afterAccount.scope);result.after={pid:restartedPid,account:afterAccount,...after};
 check('backend restart changes single-user created timestamp',beforeAccount.created!==afterAccount.created,{before:beforeAccount.created,after:afterAccount.created});check('single-user scope remains unchanged',beforeAccount.scope===afterAccount.scope,afterAccount.scope);
 check('both package records and exact byte fingerprints survive backend restart',JSON.stringify(before.records)===JSON.stringify(after.records),{before:before.records,after:after.records});check('enabled package auto-restores and capability executes',after.activeState==='active'&&after.capability.success&&after.capability.data==='restart-ok',after.capability);check('restored disabled package remains inactive',after.disabledState===null&&after.records[1].enabled===false&&after.rows[1].text.includes('已停用'),after.rows[1]);check('legacy source is retained',after.databases.includes('loom-local-importer-v1:'+legacyScope),after.databases);
 await removeFixtures();const cleaned=await snapshot(afterAccount.scope);check('only owned current fixtures were removed',cleaned.records.every(r=>r===null)&&cleaned.activeState===null&&cleaned.disabledState===null,cleaned.records);result.cleaned=true;success=true;
}catch(error){result.error=error.stack;console.error(error.stack);process.exitCode=1;try{if(ws?.readyState===WebSocket.OPEN){await removeFixtures();result.failureCleanup=true;}}catch(cleanup){result.failureCleanupError=cleanup.message}}
finally{result.errors=errors;result.finishedAt=new Date().toISOString();result.success=success;try{if(ws?.readyState===WebSocket.OPEN){await send('Browser.close');}}catch{}if(chrome)chrome.kill();{const actual=listener();if(actual===restartedPid||actual===firstPid){ps('Stop-Process -Id '+actual+' -Force');result.stoppedPid=actual;}if(restartWrapper&&!restartWrapper.killed)restartWrapper.kill();result.listenerAfterCleanup=listener();}await writeFile(path.join(root,'restart-066-result.json'),JSON.stringify(result,null,2));console.log('RESULT '+JSON.stringify({success,before:result.before?.account,after:result.after?.account,firstPid,restartedPid,stoppedPid:result.stoppedPid,desktop:result.desktop?.file,mobile:result.mobile?.file,evidence:path.join(root,'restart-066-result.json')}));}
