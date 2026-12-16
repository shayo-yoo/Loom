import { ENTRY_PATCH_PROPERTIES, applyEntryPatch } from './world-entry-fields.js';
const typedError = (code, message) => Object.assign(new Error(message), {code});
/** Register only under the activating extension's provider; never modify loom-host. */
export function registerNativeWorlds(id) {
    let active = true;
    globalThis.Loom.registerCapability(id, {
        id: 'worlds.entry.update', name: '更新原生世界书条目', effects: ['write'], permissions: ['host.worldinfo.write'],
        input: {type:'object',required:['name','uid','patch'],properties:{name:{type:'string',minLength:1},uid:{type:'string',minLength:1},patch:{type:'object',properties:ENTRY_PATCH_PROPERTIES,additionalProperties:false}},additionalProperties:false},
        output: {type:'object',required:['name','uid','updated'],properties:{name:{type:'string'},uid:{type:'string'},updated:{type:'array',items:{type:'string'}}},additionalProperties:false},
        execute: async (input, contextInfo) => {
            const assertActive = () => { contextInfo?.assertActive?.(); if (!active) throw typedError('CANCELLED', 'World-book manager is inactive.'); };
            assertActive();
            const context = globalThis.SillyTavern?.getContext?.();
            if (!context) throw typedError('HOST_UNAVAILABLE', 'SillyTavern host context is unavailable.');
            if (typeof context.loadWorldInfo !== 'function' || typeof context.saveWorldInfo !== 'function') throw typedError('HOST_UNSUPPORTED', 'This host does not expose loadWorldInfo()/saveWorldInfo().');
            const updated = Object.keys(input.patch);
            if (!updated.length) return {name:input.name,uid:input.uid,updated:[]};
            const data = structuredClone(await context.loadWorldInfo(input.name));
            assertActive();
            const entries = data?.entries;
            if (!entries || typeof entries !== 'object' || !Object.keys(entries).length) throw typedError('WORLD_NOT_FOUND', 'World book not found or empty: ' + input.name);
            const match = Object.entries(entries).find(([key,entry]) => String(entry?.uid ?? key) === input.uid);
            if (!match || !match[1] || typeof match[1] !== 'object') throw typedError('ENTRY_NOT_FOUND', 'World entry not found: ' + input.uid);
            const [key, entry] = match;
            applyEntryPatch(entry, input.patch);
            assertActive();
            // Immediate host save; transport acknowledgement and host cache behaviour remain native.
            await context.saveWorldInfo(input.name, data, true);
            assertActive();
            return {name:input.name,uid:String(entry.uid ?? key),updated:updated.sort()};
        },
    });
    return () => { active = false; };
}
