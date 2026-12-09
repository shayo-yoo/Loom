/** B: an ordinary provider; install this module without changing Core. */
export default {
    id: 'capability-example-b', name: 'Capability example B', version: '1.0.0',
    description: 'Pure arithmetic provider and explicit self-call example.',
    activate({ id }) {
        const runtime = globalThis.Loom;
        const input = {
            type: 'object', required: ['value'], additionalProperties: false,
            properties: { value: { type: 'integer', minimum: -1000, maximum: 1000 } },
        };
        const output = {
            type: 'object', required: ['value'], additionalProperties: false,
            properties: { value: { type: 'integer' } },
        };
        runtime.registerCapability(id, {
            id: 'double', name: 'Double a number', contractVersion: 1, effects: ['pure'],
            description: 'Returns twice the supplied value without modifying state or host data.',
            input, output, execute: input => ({ value: input.value * 2 }),
        });
        runtime.registerCapability(id, {
            id: 'self', name: 'Call B from B', contractVersion: 1, effects: ['pure'], input, output,
            async execute(input, context) {
                const result = await context.call(id, 'double', input, { contractVersion: 1 });
                if (!result.success) throw Object.assign(new Error(result.error.message), result.error);
                return result.data;
            },
        });
    },
};
