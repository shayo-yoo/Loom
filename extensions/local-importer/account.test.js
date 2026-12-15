import test from 'node:test';
import assert from 'node:assert/strict';
import { packageAccount } from './account.js';

const user = { handle: 'default-user', created: 123 };
const reboot = { ...user, created: 456 };

test('single-user server restarts retain one stable storage and lock scope', () => {
    assert.deepEqual(packageAccount(user, false), { single: true, scope: '["default-user"]' });
    assert.deepEqual(packageAccount(user, false), packageAccount(reboot, false));
});

test('real accounts retain existing keys, including a real default-user and recreated accounts', () => {
    assert.deepEqual(packageAccount(user, true), { single: false, scope: '["default-user","123"]' });
    assert.notEqual(packageAccount(user, true).scope, packageAccount(reboot, true).scope);
    assert.deepEqual(packageAccount({ ...user, handle: 'alice' }, false), { single: false, scope: '["alice","123"]' });
});

test('missing mode or invalid identity never opens the single-user store', () => {
    for (const mode of [undefined, null, 'false', 0]) assert.throws(() => packageAccount(user, mode));
    for (const created of [NaN, Infinity, undefined, ' ']) assert.throws(() => packageAccount({ ...user, created }, false));
    assert.throws(() => packageAccount(null, false));
});
