import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entriesFromBook, visibleEntries, filterBooks, bulkSelection, creationTime, entryTitle, DEFAULT_SORT, replaceContent } from './model.js';
const rows = entriesFromBook({entries:{
    1:{uid:1,comment:'B',content:'x'.repeat(3000)+'全文尾部',key:['Dragon'],depth:20,createdAt:'2026-01-01'},
    2:{uid:2,comment:'A',disable:true,depth:100,createdAt:'2026-12-01'},
    3:{uid:3,comment:'C',depth:2,createdAt:'2026-02-01'},
    4:{uid:4,comment:'D',depth:30,createdAt:'2026-02-01'},
}});
const ids = (options) => visibleEntries(rows,options).map(row=>row.uid);
test('bulk world-book enable merges selected books and preserves unrelated choices',()=>{
    assert.deepEqual(bulkSelection(['A','B'],['B','C','C'],'enable'),['A','B','C']);
});
test('bulk world-book disable removes only selected books and rejects unknown modes',()=>{
    assert.deepEqual(bulkSelection(['A','B','C'],['B','D'],'disable'),['A','C']);
    assert.throws(()=>bulkSelection([],[],'delete'),/Unsupported bulk/);
});
test('default sorts enabled, newest, then deepest without mutating source',()=>{
    assert.deepEqual(ids(),['4','3','1','2']);
    assert.deepEqual(rows.map(row=>row.uid),['1','2','3','4']);
});
test('default priority is enabled, blue constant, then green vector match',()=>{
    const sorted=entriesFromBook({entries:{1:{uid:1},2:{uid:2,constant:true},3:{uid:3,vectorized:true},4:{uid:4,disable:true,constant:true,vectorized:true}}});
    assert.deepEqual(visibleEntries(sorted).map(row=>row.uid),['2','3','1','4']);
    assert.deepEqual(DEFAULT_SORT.map(item=>item.key),['enabled','constant','vectorized']);
});
test('custom priority follows user-selected direction and role order',()=>{
    const sorted=entriesFromBook({entries:{1:{uid:1,role:0,depth:2},2:{uid:2,role:1,depth:9},3:{uid:3,role:2,depth:4}}});
    assert.deepEqual(visibleEntries(sorted,{sortPriority:[{key:'depth',direction:'desc'},{key:'role',direction:'asc'}]}).map(row=>row.uid),['2','3','1']);
    assert.deepEqual(visibleEntries(sorted,{sortPriority:[{key:'role',direction:'asc'}]}).map(row=>row.uid),['1','2','3']);
});
test('body replacement handles literal repeated matches and global regular expressions',()=>{
    assert.equal(replaceContent('foo foo','foo','bar'),'bar bar');
    assert.equal(replaceContent('A1 b2','[A-Za-z][0-9]','X',true),'X X');
    assert.throws(()=>replaceContent('text','','x'),/required/);
    assert.throws(()=>replaceContent('text','[','x',true),SyntaxError);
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
