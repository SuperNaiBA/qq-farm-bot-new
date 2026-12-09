const test = require('node:test');
const assert = require('node:assert/strict');

const ff = require('../src/services/farm-friends');

test('extractFriends 解析文档返回 {data:[{open_id,uin,nickname,avatar_url}]}', () => {
    const r = ff.extractFriends({ ok: true, data: [{ open_id: 'ABC1234567890DEF', uin: 10574, nickname: '无敌007', avatar_url: 'x' }] });
    assert.equal(r.length, 1);
    assert.equal(r[0].openId, 'ABC1234567890DEF');
    assert.equal(r[0].uin, 10574);
    assert.equal(r[0].gid, 0);
    assert.equal(r[0].name, '无敌007');
});

test('extractFriends 也兼容带 gid 的 {friends:[{gid}]} 与纯数组', () => {
    const a = ff.extractFriends({ data: { friends: [{ gid: 1224040094, nickname: 'A' }] } });
    assert.equal(a[0].gid, 1224040094);
    const b = ff.extractFriends({ game_friends: [{ gid: 111 }] });
    assert.equal(b[0].gid, 111);
});

test('extractFriends 非法输入返回空数组', () => {
    assert.deepEqual(ff.extractFriends(null), []);
    assert.deepEqual(ff.extractFriends({}), []);
    assert.deepEqual(ff.extractFriends('nope'), []);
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
