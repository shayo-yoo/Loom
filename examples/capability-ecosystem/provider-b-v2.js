/** A deliberately incompatible update of B; replace B to exercise version refusal. */
export default {
    id: 'capability-example-b', name: 'Capability example B v2', version: '2.0.0',
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'double', name: 'Double v2', contractVersion: 2, effects: ['pure'],
            input: {
                type: 'object', required: ['value'], additionalProperties: false,
                properties: { value: { type: 'integer', minimum: -1000, maximum: 1000 } },
            },
            output: {
                type: 'object', required: ['doubled'], additionalProperties: false,
                properties: { doubled: { type: 'integer' } },
            },
            execute: input => ({ doubled: input.value * 2 }),
        });
    },
};
