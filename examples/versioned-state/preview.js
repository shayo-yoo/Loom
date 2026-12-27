// Call from an active extension. Keep this preview only for the current
// client and account. Ask for confirmation in the extension's own UI.
export function previewIncrement(client, key, { browser = false } = {}) {
    if (typeof client.openVersionedState !== 'function') throw Error('UNSUPPORTED');
    const host = browser ? client.openVersionedState(key, { storage: 'browser' }) : client.openVersionedState(key);
    if (![1, 2].includes(host.contractVersion) || (browser && host.contractVersion !== 2)) throw Error('UNSUPPORTED');
    const expected = host.read();
    const previous = client.getState(key);
    if (host.read() !== expected) throw Error('Read again before previewing');
    const before = previous === undefined ? 0 : previous;
    if (!Number.isSafeInteger(before) || before === Number.MAX_SAFE_INTEGER) throw Error('Invalid counter');
    const after = before + 1;
    let used = false;

    async function confirm(signal) {
        if (used) throw Error('Preview already consumed');
        used = true;
        signal.throwIfAborted();
        const operationId = browser ? crypto.randomUUID() : null;
        const payload = { present: true, value: after };
        let revision;
        try {
            // Both versions commit synchronously. Only the proof needs await.
            revision = host.contractVersion === 2
                ? host.commit(expected, payload, operationId)
                : host.commit(expected, payload);
        } catch (error) {
            if (error?.code === 'HOST_REVISION_CONFLICT') return { status: 'conflict' };
            throw error;
        }
        if (!browser) return { status: 'committed', revision };
        try {
            const receipt = await host.readReceipt({ operationId, revision }, signal);
            if (receipt.contractVersion === 1 && receipt.operationId === operationId && receipt.revision === revision &&
                receipt.readback === true && receipt.durable === true && !signal.aborted && !client.signal.aborted &&
                host.read() === revision && client.getState(key) === after) {
                return { status: 'verified', receipt };
            }
        } catch { /* Never restore the old value or retry on uncertain persistence. */ }
        return { status: 'unconfirmed', revision };
    }
    return Object.freeze({ before, after, confirm });
}
