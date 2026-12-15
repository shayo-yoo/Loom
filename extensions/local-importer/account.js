// ST 1.18 sets accountsEnabled before loading extensions. Its built-in
// single-user profile receives a new created value on every server start.
export function packageAccount(user, accountsEnabled) {
    const { handle, created } = user ?? {};
    if (typeof handle !== 'string' || !handle.trim() || !(Number.isFinite(created) || (typeof created === 'string' && created.trim()))) {
        throw new Error('酒馆未提供可用的账户标识，未打开共享包库。');
    }
    if (handle === 'default-user' && typeof accountsEnabled !== 'boolean') {
        throw new Error('无法确认酒馆账户模式，请完整刷新页面并检查酒馆版本。');
    }
    const single = accountsEnabled === false && handle === 'default-user';
    // Disjoint from every legacy [handle, created] pair, including a real
    // multi-user account named default-user. Use this key for Web Locks too.
    return { single, scope: JSON.stringify(single ? [handle] : [handle, String(created)]) };
}
