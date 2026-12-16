import test, {beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../Loom Core/index.js';
import {registerNativeWorlds} from './native-worlds.js';
import {ENTRY_FIELD_DEFINITIONS as fields, ENTRY_PATCH_PROPERTIES, WORLD_ENTRY_DEFAULTS, applyEntryPatch} from './world-entry-fields.js';
const id='wbm-fields-test';
let stop;
beforeEach(()=>{globalThis.Loom=core;core.loadExtension({id,name:id,activate:()=>{stop=registerNativeWorlds(id);},deactivate:()=>stop?.()});core.grantPermission(id,'host.worldinfo.write');assert.equal(core.activateExtension(id).state,'active');});
afterEach(()=>{core.unregisterExtension(id);delete globalThis.SillyTavern;});
const filter={isExclude:true,names:['Alice'],tags:['tag-id']};
function host(){
 const book={metadata:{thirdParty:true},entries:{0:{uid:0,content:'before',hash:9,displayIndex:7,filters:{vendor:['keep']},vendor:{nested:true},characterFilter:{...filter,vendor:true}},8:{uid:8,content:'other'}}};
 const saved=[];globalThis.SillyTavern={getContext:()=>({loadWorldInfo:async()=>book,saveWorldInfo:async(name,data,immediate)=>saved.push({name,data,immediate})})};return {book,saved};
}
const call=(patch, extra={})=>core.executeCapability(id,'worlds.entry.update',{name:'Lore',uid:'0',patch,...extra},{caller:id});
function valid(field){if(field.options)return field.options.at(-1).value;if(field.type==='object')return structuredClone(filter);if(field.type==='array')return field.key==='triggers'?['normal','quiet']:['/a,b/i','第二关键词'];if(field.type==='string')return '内容 / 字段';if(field.type==='boolean')return true;return Math.max(2,field.min??0);}
test('contract retains forty fields and exact native template keys, nullable settings and alias mapping',()=>{
 const keys='key keysecondary comment content constant vectorized selective selectiveLogic addMemo order position disable ignoreBudget excludeRecursion preventRecursion matchPersonaDescription matchCharacterDescription matchCharacterPersonality matchCharacterDepthPrompt matchScenario matchCreatorNotes delayUntilRecursion probability useProbability depth outletName group groupOverride groupWeight scanDepth caseSensitive matchWholeWords useGroupScoring automationId role sticky cooldown delay triggers'.split(' ');
 assert.equal(fields.length,40);assert.deepEqual(Object.keys(WORLD_ENTRY_DEFAULTS).sort(),keys.sort());
 assert.deepEqual(fields.filter(f=>f.nullable).map(f=>f.key).sort(),['scanDepth','caseSensitive','matchWholeWords','useGroupScoring','sticky','cooldown','delay','characterFilter'].sort());
 for(const key of ['uid','hash','displayIndex','filters','key','keysecondary','disable'])assert.equal(Object.hasOwn(ENTRY_PATCH_PROPERTIES,key),false);
 const entry={uid:0,vendor:true}, patch={keys:['a'],secondaryKeys:['b'],enabled:false,characterFilter:structuredClone(filter)};
 assert.equal(applyEntryPatch(entry,patch),entry);patch.keys.push('changed');patch.characterFilter.names.push('changed');assert.deepEqual(entry.key,['a']);assert.deepEqual(entry.keysecondary,['b']);assert.equal(entry.disable,true);assert.deepEqual(entry.characterFilter,filter);
 assert.throws(()=>applyEntryPatch(entry,{content:'bad',raw:{}}),TypeError);assert.equal(Object.hasOwn(entry,'content'),false);
});
for(const field of fields)test('native update validates, writes, isolates and handles null: '+field.key,async()=>{
 const {book,saved}=host(),before=structuredClone(book),value=valid(field);
 const result=await call({[field.key]:value});assert.equal(result.success,true,JSON.stringify(result));assert.equal(saved.length,1);
 const entry=saved[0].data.entries[0];assert.deepEqual(entry[field.native],field.key==='enabled'?!value:value);
 assert.deepEqual(book,before);assert.deepEqual(saved[0].data.metadata,before.metadata);assert.deepEqual(saved[0].data.entries[8],before.entries[8]);assert.deepEqual(entry.filters,before.entries[0].filters);assert.deepEqual(entry.vendor,before.entries[0].vendor);assert.equal(entry.hash,9);assert.equal(entry.displayIndex,7);if(field.key!=='characterFilter')assert.deepEqual(entry.characterFilter,before.entries[0].characterFilter);assert.equal(saved[0].immediate,true);
 saved.length=0;assert.equal((await call({[field.key]:field.type==='string'?{}:'wrong type'})).error?.code,'INVALID_INPUT');assert.equal(saved.length,0);
 const nullable=await call({[field.key]:null});assert.equal(nullable.success,Boolean(field.nullable),JSON.stringify(nullable));assert.equal(saved.length,field.nullable?1:0);
});
test('invalid bounds enums and nested filters reject before touching host',async()=>{
 const {saved}=host();const invalid=[{position:8},{role:3},{selectiveLogic:4},{depth:-1},{depth:1001},{scanDepth:1001},{probability:101},{probability:-1},{groupWeight:0},{sticky:-1},{cooldown:1000000},{delay:1.5},{delayUntilRecursion:-1},{keys:[1]},{secondaryKeys:[null]},{triggers:['unknown']},{characterFilter:{}},{characterFilter:{...filter,tags:[1]}},{characterFilter:{...filter,names:'Alice'}},{characterFilter:{...filter,isExclude:1}},{characterFilter:{...filter,raw:{}}},{filters:{}},{uid:8},{hash:8},{displayIndex:8},{key:[]},{disable:true}];
 for(const patch of invalid)assert.equal((await call(patch)).error?.code,'INVALID_INPUT',JSON.stringify(patch));assert.equal(saved.length,0);
 for(const flag of [true,false,0,3])assert.equal((await call({delayUntilRecursion:flag})).success,true);
 for(const key of ['position','role','selectiveLogic'])for(const option of fields.find(f=>f.key===key).options)assert.equal((await call({[key]:option.value})).success,true);
});
test('permission revocation blocks self provider and a distinct public caller',async()=>{
 const {saved}=host();core.revokePermission(id,'host.worldinfo.write');const denied=await call({depth:8});assert.equal(denied.success,false);assert.equal(saved.length,0);
 core.registerExtension({id:'portable-other',name:'other'});try{const result=await core.executeCapability(id,'worlds.entry.update',{name:'Lore',uid:'0',patch:{depth:8}},{caller:'portable-other'});assert.equal(result.success,false);assert.equal(saved.length,0);}finally{core.unregisterExtension('portable-other');}
});
test('typed unavailable unsupported missing entry and empty patch behaviour',async()=>{
 assert.equal((await call({depth:2})).error?.code,'HOST_UNAVAILABLE');globalThis.SillyTavern={getContext:()=>({})};assert.equal((await call({depth:2})).error?.code,'HOST_UNSUPPORTED');
 const {saved}=host();assert.deepEqual((await call({})).data,{name:'Lore',uid:'0',updated:[]});assert.equal(saved.length,0);assert.equal((await call({depth:2},{uid:'missing'})).error?.code,'ENTRY_NOT_FOUND');
 globalThis.SillyTavern={getContext:()=>({loadWorldInfo:async()=>({entries:{}}),saveWorldInfo(){}})};assert.equal((await call({depth:2})).error?.code,'WORLD_NOT_FOUND');
});
test('failed save preserves loaded cache object and retry starts clean',async()=>{
 const {book}=host(),before=structuredClone(book),context=globalThis.SillyTavern.getContext();let submitted;context.saveWorldInfo=async(_,data)=>{submitted=data;throw Object.assign(new Error('disk unavailable'),{code:'DISK_FULL'});};globalThis.SillyTavern.getContext=()=>context;
 assert.equal((await call({content:'failed',characterFilter:filter})).error?.code,'DISK_FULL');assert.deepEqual(book,before);assert.notEqual(submitted,book);
 context.saveWorldInfo=async(_,data)=>{submitted=data;};assert.equal((await call({role:2,position:4,depth:12})).success,true);assert.equal(submitted.entries[0].content,'before');assert.equal(submitted.entries[0].depth,12);
});
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
for(const kind of ['deactivate','revoke'])test(kind+' during delayed load cancels without save or cache mutation',async()=>{
 const {book,saved}=host(),before=structuredClone(book),gate=deferred(),started=deferred(),context=globalThis.SillyTavern.getContext();context.loadWorldInfo=async()=>{started.resolve();return gate.promise;};globalThis.SillyTavern.getContext=()=>context;
 const pending=call({depth:19});await started.promise;if(kind==='deactivate')core.deactivateExtension(id);else core.revokePermission(id,'host.worldinfo.write');
 const result=await pending;assert.equal(result.success,false);gate.resolve(book);await new Promise(r=>setImmediate(r));assert.equal(saved.length,0);assert.deepEqual(book,before);
});
test('deactivation during submitted save reports cancellation and no second write',async()=>{
 const {book}=host(),before=structuredClone(book),gate=deferred(),started=deferred(),context=globalThis.SillyTavern.getContext();let saves=0;context.saveWorldInfo=async()=>{saves++;started.resolve();await gate.promise;};globalThis.SillyTavern.getContext=()=>context;
 const pending=call({depth:19});await started.promise;core.deactivateExtension(id);assert.equal((await pending).success,false);gate.resolve();await new Promise(r=>setImmediate(r));assert.equal(saves,1);assert.deepEqual(book,before);
});
test('portable provider accepts a different activating id with no loom-host registration',async()=>{
 const other='world-book-manager-portable';core.registerExtension({id:other,name:other});const release=registerNativeWorlds(other);core.grantPermission(other,'host.worldinfo.write');const {saved}=host();try{assert.equal((await core.executeCapability(other,'worlds.entry.update',{name:'Lore',uid:'0',patch:{depth:15}},{caller:other})).success,true);assert.equal(saved[0].data.entries[0].depth,15);}finally{release();core.unregisterExtension(other);}
});
