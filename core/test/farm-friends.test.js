const test = require('node:test');
const assert = require('node:assert/strict');

const ff = require('../src/services/farm-friends');

test('extractGids 解析 {ok,data:{friends:[{gid}]}}', () => {
    const gids = ff.extractGids({ ok: true, data: { friends: [{ gid: 1224040094 }, { gid: '1089123934' }] } });
    assert.deepEqual(gids.sort((a, b) => a - b), [1089123934, 1224040094]);
});

test('extractGids 解析 game_friends / 纯数组 / gids', () => {
    assert.deepEqual(ff.extractGids({ data: { game_friends: [{ gid: 111 }] } }), [111]);
    assert.deepEqual(ff.extractGids({ data: [222, { gid: 333 }] }).sort((a, b) => a - b), [222, 333]);
    assert.deepEqual(ff.extractGids({ gids: ['444', 0, null, 'x'] }), [444]);
});

test('extractGids 非法输入返回空数组', () => {
    assert.deepEqual(ff.extractGids(null), []);
    assert.deepEqual(ff.extractGids({}), []);
    assert.deepEqual(ff.extractGids('nope'), []);
});

test('fetchFarmFriendGids 对微信账号直接返回空（不预取）', async () => {
    const out = await ff.fetchFarmFriendGids({ id: '1', platform: 'wx', uin: 'owNAX' });
    assert.deepEqual(out, []);
});

test('fetchFarmFriendGids 对不可达的 base 8s 内静默返回空并进入冷却', async () => {
    process.env.QQ_CODE_PROVIDER = 'mengka';
    process.env.MENKKA_BASE = 'http://127.0.0.1:1'; // 不可达
    process.env.MENKKA_TOKEN = 'x';
    const t0 = Date.now();
    const out = await ff.fetchFarmFriendGids({ id: 'test-acc', platform: 'qq', uin: '824325312' }, { timeoutMs: 1500 });
    assert.deepEqual(out, []);
    // 第二次应立即返回（冷却命中，不再耗时）
    const t1 = Date.now();
    const out2 = await ff.fetchFarmFriendGids({ id: 'test-acc', platform: 'qq', uin: '824325312' }, { timeoutMs: 1500 });
    assert.deepEqual(out2, []);
    assert.ok(Date.now() - t1 < 200, '冷却命中应立即返回');
});
