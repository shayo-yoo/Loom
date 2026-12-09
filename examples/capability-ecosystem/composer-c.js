/** C: compose B's public contract, then publish a new public operation. */
export default {
    id: 'capability-example-c', name: 'Capability example C', version: '1.0.0',
    description: 'A composer with an explicit hard dependency on B.',
    dependencies: ['capability-example-b'],
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'compose', name: 'Double then add one', contractVersion: 1, effects: ['pure'],
            input: {
                type: 'object', required: ['value'], additionalProperties: false,
                properties: { value: { type: 'integer', minimum: -1000, maximum: 1000 } },
            },
            output: {
                type: 'object', required: ['value'], additionalProperties: false,
                properties: { value: { type: 'integer' } },
            },
            async execute(input, context) {
                const result = await context.call('capability-example-b', 'double', input, { contractVersion: 1 });
                if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
                return { value: result.data.value + 1 };
            },
        });
    },
};
