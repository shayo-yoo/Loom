import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntryDraft, draftPatch, ENTRY_FIELD_DEFINITIONS, applyEntryPatch } from './editor.js';
import { entriesFromBook } from './model.js';

test('every shared setting produces a typed differential patch and native mapping', () => {
    for (const field of ENTRY_FIELD_DEFINITIONS) {
        const original = { uid: 1, disable: false, vendor: { unknown: ['keep'] } };
        const draft = createEntryDraft(original);
        let raw, expected;
        if (field.options) expected = field.options.at(-1).value, raw = String(expected);
        else if (field.type === 'boolean') expected = !draft.values[field.key], raw = expected;
        else if (field.type === 'array') expected = [field.items?.enum?.[0] || '/a,b/i'], raw = expected.join('\n');
        else if (field.type === 'object') expected = {isExclude:false,names:['Alice'],tags:[]}, raw = JSON.stringify(expected);
        else if (['integer','number'].includes(field.type)) expected = Math.min(field.max ?? 999, Math.max(field.min ?? 0, 7)), raw = String(expected);
        else expected = 'edited ' + field.key, raw = expected;
        draft.values[field.key] = raw;
        const result = draftPatch(draft);
        assert.deepEqual(result.errors, {}, field.key);
        assert.deepEqual(result.patch, {[field.key]:expected}, field.key);
        applyEntryPatch(original, result.patch);
        assert.deepEqual(original[field.native], field.key === 'enabled' ? !expected : expected, field.key);
        assert.deepEqual(original.vendor, {unknown:['keep']});
        assert.deepEqual(draftPatch(createEntryDraft(original)).patch, {}, field.key);
    }
});

test('untouched projections, absent settings, legacy booleans and unknown data never become patch fields', () => {
    const raw = { uid:1, delayUntilRecursion:true, characterFilter:{legacy:true}, unexpected:['keep'] };
    const projected = entriesFromBook({entries:{1:raw}})[0];
    const draft = createEntryDraft(projected);
    assert.equal(draft.values.delayUntilRecursion, '1');
    assert.deepEqual(draftPatch(draft), {patch:{},errors:{},dirty:false});
    draft.values.content = 'changed';
    assert.deepEqual(draftPatch(draft).patch, {content:'changed'});
    const saved = structuredClone(raw); applyEntryPatch(saved, draftPatch(draft).patch);
    assert.equal(Object.hasOwn(saved, 'depth'), false);
    assert.deepEqual(saved.characterFilter, {legacy:true});
    assert.deepEqual(saved.unexpected, ['keep']);
});

test('nullable settings distinguish inheritance from explicit false and zero', () => {
    for (const field of ENTRY_FIELD_DEFINITIONS.filter(field => field.nullable)) {
        const draft = createEntryDraft({[field.native]:field.type === 'boolean' ? true : field.type === 'object' ? {isExclude:false,names:[],tags:[]} : 5});
        draft.values[field.key] = null;
        assert.deepEqual(draftPatch(draft).patch, {[field.key]:null}, field.key);
        const inherited = createEntryDraft({[field.native]:null});
        if (field.type === 'object') continue;
        inherited.values[field.key] = field.type === 'boolean' ? false : '0';
        assert.deepEqual(draftPatch(inherited).patch, {[field.key]:field.type === 'boolean' ? false : 0}, field.key);
    }
});

test('invalid numbers, enums and filter structure cannot enter a patch; equivalent formatting stays clean', () => {
    for (const [key, raw] of [['depth','1.5'],['depth','1001'],['depth','Infinity'],['depth',''],['probability','101'],['groupWeight','0'],['role','9'],['triggers','unsupported'],['characterFilter','{}'],['characterFilter','{"isExclude":false,"names":[],"tags":[],"unknown":1}']]) {
        const draft = createEntryDraft({}); draft.values[key] = raw;
        assert.ok(draftPatch(draft).errors[key], key + ':' + raw);
        assert.equal(Object.hasOwn(draftPatch(draft).patch,key), false);
    }
    const draft = createEntryDraft({depth:4,key:['/a,b/i']}); draft.values.depth = '04'; draft.values.keys = '/a,b/i\n';
    assert.deepEqual(draftPatch(draft), {patch:{},errors:{},dirty:false});
});
