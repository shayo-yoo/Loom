import { createRequire } from 'node:module';
import { readFile,writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { probeLocalImporter } from './local-importer.mjs';
const require=createRequire(process.env.LOOM_PLAYWRIGHT_PACKAGE || 'C:/Users/34544/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/package.json');
const {chromium}=require('playwright');
const evidence=new URL('../../docs/engineering-governance/reviews/evidence/',import.meta.url);
const browser=await chromium.launch({executablePath:process.env.LOOM_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const page=await browser.newPage({viewport:{width:1280,height:900}});
const checks=[];
const testUrl=process.env.LOOM_ST_URL || 'http://127.0.0.1:5822/';
const check=(name,ok,detail='')=>{checks.push({name,ok,detail});console.log((ok?'PASS ':'FAIL ')+name+(ok?'':' '+JSON.stringify(detail)));};
try {
 for(let i=0;i<60;i++){try{if((await fetch(testUrl)).ok)break;}catch{} await new Promise(r=>setTimeout(r,250));}
 await page.goto(testUrl,{waitUntil:'domcontentloaded',timeout:60000});
 await page.waitForFunction(()=>globalThis.SillyTavern?.getContext?.() && globalThis.LoomUI?.isReady?.(),{},{timeout:120000});
 await page.waitForTimeout(5000);
 await page.waitForFunction(()=>document.querySelector('.loom-local-importer')?.getAttribute('aria-busy')==='false',{},{timeout:30000});
 check('old disabled local-importer preference does not disable built-in service',await page.evaluate(()=>Loom.getState('loom-ui','disabledExtensions').includes('local-importer')&&!Loom.getExtensionState('local-importer')));
 const session=await page.context().newCDPSession(page);
 const cdp={
 send:(method,args)=>session.send(method,args),
 evaluate:async body=>{
  for(let attempt=0;attempt<40;attempt++){
   try{return await page.evaluate(async code=>await new Function('return (async()=>{'+code+'})()')(),body);}
   catch(error){if(!/context was destroyed|not defined/.test(error.message))throw error;await page.waitForTimeout(250);}
  }
  throw new Error('Page context did not stabilize');
 },
 waitFor:async(body,timeout=20000,label='condition')=>{
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){const value=await cdp.evaluate(body);if(value)return value;await page.waitForTimeout(100);}
  throw new Error('Timed out: '+label);
 }
 };
 await probeLocalImporter(cdp,check,'install070');
 await page.evaluate(()=>LoomUI && document.getElementById('loom_extension_button').click());
 const panel=page.locator('.loom-local-importer');
 await panel.scrollIntoViewIfNeeded();
 await page.setViewportSize({width:1280,height:900});
 const metrics=await panel.locator('[data-action="choose-zip"]').evaluate(el=>({height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width}));
 check('desktop ZIP button remains compact',metrics.height>=32&&metrics.height<44,metrics);
 await panel.locator('[data-action="help"]').click();
 await page.mouse.click(10,10);
 check('real backdrop pointer closes help and leaves Loom open',await page.evaluate(()=>!document.querySelector('.loom-local-importer dialog').open&&document.querySelector('.loom_panel').classList.contains('open')));
 await panel.locator('[data-action="help"]').click();
 await page.keyboard.press('Escape');
 check('Escape dismisses help before parent panel',await page.evaluate(()=>!document.querySelector('.loom-local-importer dialog').open&&document.querySelector('.loom_panel').classList.contains('open')));
 await page.screenshot({path:new URL('VERIFY-20261217-070-desktop.png',evidence).pathname.replace(/^\/([A-Za-z]:)/,'$1')});
 await page.setViewportSize({width:390,height:844});
 await panel.scrollIntoViewIfNeeded();
 await panel.locator('[data-action="help"]').click();
 check('touch view help fits viewport',await page.locator('.loom-local-importer dialog').evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}));
 await page.screenshot({path:new URL('VERIFY-20261217-070-help-mobile.png',evidence).pathname.replace(/^\/([A-Za-z]:)/,'$1')});
 await page.keyboard.press('Escape');
 console.log(checks.filter(c=>c.ok).length+'/'+checks.length+' passed');
 await writeFile(new URL('VERIFY-20261217-070-browser.json',evidence),JSON.stringify(checks,null,2));
 if(checks.some(c=>!c.ok))process.exitCode=1;
} finally {await browser.close();}
