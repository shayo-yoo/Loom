/** A: optional providers are chosen explicitly and failures degrade to data. */
export default {
    id: 'capability-example-a', name: 'Capability example A', version: '1.0.0',
    description: 'Caller with an explicit B/C choice and a predictable degraded result.',
    activate({ id }) {
        globalThis.Loom.registerCapability(id, {
            id: 'run', name: 'Use B or C', contractVersion: 1, effects: ['pure'],
            input: {
                type: 'object', required: ['value', 'via'], additionalProperties: false,
                properties: {
                    value: { type: 'integer', minimum: -1000, maximum: 1000 },
                    via: { type: 'string', enum: ['b', 'c'] },
                },
            },
            output: {
                type: 'object', required: ['status', 'via'], additionalProperties: false,
                properties: {
                    status: { type: 'string', enum: ['ready', 'degraded'] },
                    via: { type: 'string', enum: ['b', 'c'] },
                    value: { type: 'integer' }, reason: { type: 'string' },
                },
            },
            async execute(input, context) {
                const target = 'capability-example-' + input.via;
                const operation = input.via === 'b' ? 'double' : 'compose';
                const result = await context.call(target, operation, { value: input.value }, { contractVersion: 1 });
                if (!result.success) return { status: 'degraded', via: input.via, reason: result.error.code };
                return { status: 'ready', via: input.via, value: result.data.value };
            },
        });
    },
};
