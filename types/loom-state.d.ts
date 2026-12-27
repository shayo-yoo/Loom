/** Owned-state subset of Loom 0.53. Include alongside the extension's own declarations. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Payload = { present: true; value: Json } | { present: false; value: null };
export type ReceiptQuery = Readonly<{ operationId: string; revision: number }>;
export type Receipt = ReceiptQuery & Readonly<{ contractVersion: 1; readback: true; durable: true }>;

export interface RevisionHost {
    readonly contractVersion: 1;
    read(): number;
    commit(expectedRevision: number, payload: Payload): number;
}
export interface BrowserRevisionHost {
    readonly contractVersion: 2;
    read(): number;
    commit(expectedRevision: number, payload: Payload, operationId: string | null): number;
    readReceipt(query: ReceiptQuery, signal: AbortSignal): Promise<Receipt>;
}
export interface OwnedStateClient {
    readonly signal: AbortSignal;
    getState(key: string): Json | undefined;
    setState<T extends Json>(key: string, value: T): T;
    deleteState(key: string): boolean;
    openVersionedState(key: string, options: { storage: 'browser' }): BrowserRevisionHost;
    openVersionedState(key: string): RevisionHost | BrowserRevisionHost;
}
export interface OwnedStateRuntime {
    createCapabilityClient(owner: string): OwnedStateClient;
}
