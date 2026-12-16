import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entriesFromBook, visibleEntries, filterBooks, creationTime, entryTitle } from './model.js';
const rows = entriesFromBook({entries:{
    1:{uid:1,comment:'B',content:'x'.repeat(3000)+'全文尾部',key:['Dragon'],depth:20,createdAt:'2026-01-01'},
    2:{uid:2,comment:'A',disable:true,depth:100,createdAt:'2026-12-01'},
    3:{uid:3,comment:'C',depth:2,createdAt:'2026-02-01'},
    4:{uid:4,comment:'D',depth:30,createdAt:'2026-02-01'},
}});
const ids = (options) => visibleEntries(rows,options).map(row=>row.uid);
test('default sorts enabled, newest, then deepest without mutating source',()=>{
    assert.deepEqual(ids(),['4','3','1','2']);
    assert.deepEqual(rows.map(row=>row.uid),['1','2','3','4']);
});
test('name, depth and time retain enabled grouping',()=>{
    assert.deepEqual(ids({sort:'name'}),['1','3','4','2']);
    assert.deepEqual(ids({sort:'depth'}),['4','1','3','2']);
    assert.deepEqual(ids({sort:'time'}),['4','3','1','2']);
    assert.deepEqual(ids({enabled:'disabled'}),['2']);
    assert.deepEqual(ids({enabled:'enabled'}),['4','3','1']);
});
test('search covers complete content, multiple terms, keys and normalized case',()=>{
    assert.deepEqual(ids({query:'ＤＲＡＧＯＮ 全文尾部'}),['1']);
    assert.deepEqual(ids({query:'not-found'}),[]);
    assert.deepEqual(filterBooks(['世界 设定','人物','WORLD'], 'world'),['WORLD']);
});
test('legacy time is unknown and relative order uses uid',()=>{
    const legacy=entriesFromBook({entries:{2:{depth:99},10:{depth:0},5:{disable:true}}});
    assert.deepEqual(visibleEntries(legacy).map(row=>row.uid),['10','2','5']);
    assert.equal(creationTime({}),null);
    assert.equal(creationTime({createdAt:'invalid'}),null);
});
test('ten thousand entries remain searchable and sorted without page limits',()=>{
    const many=entriesFromBook({entries:Object.fromEntries(Array.from({length:10000},(_,uid)=>[uid,{uid,comment:'entry '+uid}]))});
    assert.equal(visibleEntries(many).length,10000);
    assert.equal(visibleEntries(many,{query:'9999'})[0].uid,'9999');
});
test('unnamed entries display keywords and sort by that visible title',()=>{
    assert.equal(entryTitle({uid:1,comment:'  ',key:['dragon','/a,b/i']}),'dragon · /a,b/i');
    assert.equal(entryTitle({uid:2,key:[],keysecondary:['fallback']}),'fallback');
    assert.equal(entryTitle({uid:3}),'条目 3');
    assert.equal(entryTitle({comment:' ',name:'Imported name',key:['keyword']}),'Imported name');
    assert.equal(entryTitle({comment:'Named',key:['hidden']}),'Named');
    const unnamed=entriesFromBook({entries:{1:{key:['Beta']},2:{key:['Alpha']},3:{keysecondary:['Gamma']}}});
    assert.deepEqual(visibleEntries(unnamed,{sort:'name'}).map(row=>row.uid),['2','1','3']);
});
