const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 萌卡配置：面板可改（data/mengka-config.json），环境变量只作默认值。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqfb-mengka-'));
process.env.FARM_DATA_DIR = dataDir;
process.env.QQ_CODE_PROVIDER = 'mengka';
process.env.MENKKA_BASE = 'http://127.0.0.1:7880';
process.env.MENKKA_TOKEN = 'env-token';
process.env.MENKKA_PROTOCOL_ID = '2';
process.env.MENKKA_SELF_ID = '824325312';

const cfg = require('../src/models/mengka-config');

test('env vars act as defaults before the panel saves anything', () => {
    const value = cfg.getMengkaConfig();
    assert.equal(value.enabled, true);
    assert.equal(value.base, 'http://127.0.0.1:7880');
    assert.equal(value.token, 'env-token');
    assert.equal(value.protocolId, 2);
    assert.equal(value.selfId, '824325312');
    assert.equal(cfg.isMengkaEnabled(), true);
});

test('panel values override env and persist to their own file', () => {
    cfg.setMengkaConfig({ base: 'http://10.0.0.99:7880/', token: 'panel-token', protocolId: 3, selfId: '123456789' });
    const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'mengka-config.json'), 'utf8'));
    assert.equal(stored.base, 'http://10.0.0.99:7880', '尾部斜杠应被去掉');
    assert.equal(stored.token, 'panel-token');
    assert.equal(stored.protocolId, 3);
    assert.equal(stored.selfId, '123456789');
});

test('saving an empty token keeps the stored token (form saves must not wipe it)', () => {
    cfg.setMengkaConfig({ base: 'http://127.0.0.1:7880', token: 'panel-token', protocolId: 1, selfId: '123456789' });
    cfg.setMengkaConfig({ base: 'http://127.0.0.1:7880', token: '', protocolId: 1 });
    assert.equal(cfg.getMengkaConfig().token, 'panel-token', '空 Token 保存应保留已存 Token');
    assert.equal(cfg.isMengkaEnabled(), true, '保留 Token 后仍应判定为启用');
});

test('disabling in the panel wins over the env switch', () => {
    cfg.setMengkaConfig({ enabled: false });
    assert.equal(cfg.getMengkaConfig().enabled, false);
    assert.equal(cfg.isMengkaEnabled(), false);
});
