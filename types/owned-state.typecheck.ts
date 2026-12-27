import type { OwnedStateRuntime, OwnedStateClient, Json, Receipt } from './loom-state';

declare const loom: OwnedStateRuntime;
const client: OwnedStateClient = loom.createCapabilityClient('example');
const key = 'probe';
const host = client.openVersionedState(key);
const before: number = host.read();
const value: Json | undefined = client.getState(key);
if (host.contractVersion === 1) {
    const after: number = host.commit(before, { present: true, value: value ?? null });
    // @ts-expect-error a runtime-only provider has no receipts
    host.readReceipt({ operationId: 'test', revision: after }, client.signal);
    // @ts-expect-error an operation id requires v2
    host.commit(before, { present: false, value: null }, 'id');
} else {
    const operationId = crypto.randomUUID();
    const revision = host.commit(before, { present: false, value: null }, operationId);
    const verified: Promise<Receipt> = host.readReceipt({ operationId, revision }, client.signal);
}
const local = client.openVersionedState(key, { storage: 'browser' });
local.commit(local.read(), { present: true, value: { n: [1, null, false] } }, null);
// @ts-expect-error a tombstone cannot carry a value
local.commit(before, { present: false, value: 'kept' }, null);
// @ts-expect-error no non-JSON state
client.setState(key, () => 0);
// @ts-expect-error no caller-chosen extension namespace
client.openVersionedState(key, { storage: 'browser', owner: 'other' });
// @ts-expect-error receipt queries require cancellation
local.readReceipt({ operationId: 'id', revision: before });
